"""Background exporter. Telemetry fails open: nothing here may block or crash the agent.

Events go into a bounded queue; one daemon thread batches them and POSTs to /v1/ingest.
Network errors, 429 and 5xx are retried with exponential backoff and jitter (honouring
Retry-After); other 4xx responses are not retried. Anything that cannot be delivered is
dropped and counted, and a single warning (never the payload) is logged per cause.
"""

from __future__ import annotations

import contextlib
import json
import logging
import queue
import random
import threading
import time
from typing import Any, Literal

import httpx

from ._version import __version__

logger = logging.getLogger("tracelyth")

EventKind = Literal["span", "incident"]
_Item = tuple[EventKind, dict[str, Any]]

MAX_SPANS_PER_BATCH = 200
MAX_INCIDENTS_PER_BATCH = 100
MAX_BATCH_BYTES = 900_000
RETRY_AFTER_CAP_SECONDS = 30.0
MAX_BACKOFF_SECONDS = 8.0


class Exporter:
    def __init__(
        self,
        *,
        endpoint: str,
        api_key: str,
        max_queue_size: int = 2048,
        linger: float = 0.5,
        max_retries: int = 3,
        timeout: float = 5.0,
        backoff_base: float = 0.5,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        # None is a wake-up sentinel; it is never counted as pending.
        self._queue: queue.Queue[_Item | None] = queue.Queue(max_queue_size)
        self._linger = linger
        self._max_retries = max_retries
        self._backoff_base = backoff_base
        self._client = httpx.Client(
            base_url=endpoint.rstrip("/"),
            timeout=timeout,
            transport=transport,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
                "User-Agent": f"tracelyth-python/{__version__}",
            },
        )
        self._lock = threading.Lock()
        self._idle = threading.Condition(self._lock)
        self._pending = 0
        self._urgent = threading.Event()  # skip lingering: a flush or shutdown is waiting
        self._stopping = threading.Event()
        self._closed = False
        self._warned: set[str] = set()
        self.sent = 0
        self.dropped = 0
        self._thread = threading.Thread(target=self._run, name="tracelyth-exporter", daemon=True)
        self._thread.start()

    # ------------------------------------------------------------------ public

    def submit(self, kind: EventKind, event: dict[str, Any]) -> None:
        if self._stopping.is_set():
            self._drop(
                1, "after_shutdown", "Tracelyth: telemetry recorded after shutdown was dropped"
            )
            return
        with self._lock:
            self._pending += 1
        try:
            self._queue.put_nowait((kind, event))
        except queue.Full:
            with self._lock:
                self._pending -= 1
                self._idle.notify_all()
            self._drop(1, "queue_full", "Tracelyth: export queue is full; dropping telemetry")

    def flush(self, timeout: float = 5.0) -> bool:
        """Waits until every queued event has been sent or dropped. Returns False on timeout."""
        self._urgent.set()
        self._wake()
        with self._idle:
            done = self._idle.wait_for(lambda: self._pending == 0, timeout)
        if not self._stopping.is_set():
            self._urgent.clear()
        return done

    def shutdown(self, timeout: float = 5.0) -> None:
        """Flushes, then stops the worker. Safe to call more than once."""
        with self._lock:
            if self._closed:
                return
            self._closed = True
        deadline = time.monotonic() + timeout
        self.flush(timeout)
        self._stopping.set()
        self._urgent.set()
        self._wake()
        self._thread.join(max(0.0, deadline - time.monotonic()))
        if not self._thread.is_alive():
            self._client.close()

    # ------------------------------------------------------------------ worker

    def _wake(self) -> None:
        # If the queue is full the worker is busy draining it and will not linger.
        with contextlib.suppress(queue.Full):
            self._queue.put_nowait(None)

    def _run(self) -> None:
        while True:
            first = self._queue.get()
            if first is None:
                if self._stopping.is_set() and self._queue.empty():
                    return
                continue
            batch = [first]
            deadline = time.monotonic() + self._linger
            while len(batch) < MAX_SPANS_PER_BATCH:
                wait = 0.0 if self._urgent.is_set() else deadline - time.monotonic()
                try:
                    item = self._queue.get(timeout=wait) if wait > 0 else self._queue.get_nowait()
                except queue.Empty:
                    break
                if item is None:
                    continue  # urgency is read from the event on the next pass
                batch.append(item)
            try:
                self._send_all(batch)
            except Exception as exc:  # the worker must never die
                self._drop(
                    len(batch), "internal", f"Tracelyth: exporter error ({type(exc).__name__})"
                )
            finally:
                with self._lock:
                    self._pending -= len(batch)
                    self._idle.notify_all()
            if self._stopping.is_set() and self._queue.empty():
                return

    def _send_all(self, batch: list[_Item]) -> None:
        for body, count in build_bodies(batch):
            if self._post(body):
                self.sent += count
            else:
                self.dropped += count

    def _post(self, body: bytes) -> bool:
        for attempt in range(self._max_retries + 1):
            delay: float | None = None
            try:
                response = self._client.post("/v1/ingest", content=body)
            except httpx.HTTPError as exc:
                reason = f"network:{type(exc).__name__}"
                message = f"Tracelyth: could not reach the ingest API ({type(exc).__name__})"
            else:
                status = response.status_code
                if 200 <= status < 300:
                    return True
                if status != 429 and status < 500:
                    self._warn_once(f"status:{status}", _status_message(status))
                    return False
                reason, message = f"status:{status}", f"Tracelyth: ingest API returned {status}"
                delay = _retry_after(response)

            if attempt == self._max_retries or self._stopping.is_set():
                self._warn_once(reason, f"{message}; dropped after {attempt + 1} attempt(s)")
                return False
            if delay is None:
                backoff = min(MAX_BACKOFF_SECONDS, self._backoff_base * (2**attempt))
                delay = backoff + random.uniform(0, backoff / 4)  # noqa: S311 (jitter, not crypto)
            self._stopping.wait(delay)
        return False

    # ------------------------------------------------------------------ helpers

    def _drop(self, count: int, reason: str, message: str) -> None:
        self.dropped += count
        self._warn_once(reason, message)

    def _warn_once(self, reason: str, message: str) -> None:
        if reason not in self._warned:
            self._warned.add(reason)
            logger.warning(message)


def _status_message(status: int) -> str:
    if status == 401:
        return "Tracelyth: the API key was rejected (401); telemetry is being dropped"
    if status == 400:
        return "Tracelyth: the ingest API rejected a batch as invalid (400); it was dropped"
    return f"Tracelyth: the ingest API returned {status}; the batch was dropped"


def _retry_after(response: httpx.Response) -> float | None:
    value = response.headers.get("retry-after")
    if value is None:
        return None
    try:
        return max(0.0, min(RETRY_AFTER_CAP_SECONDS, float(value)))
    except ValueError:
        return None


def _dumps(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def build_bodies(batch: list[_Item]) -> list[tuple[bytes, int]]:
    """Splits events into request bodies within the server's count and size limits."""
    sdk = {"name": "tracelyth-python", "version": __version__}
    out: list[tuple[bytes, int]] = []
    spans: list[dict[str, Any]] = []
    incidents: list[dict[str, Any]] = []
    size = 0

    def emit() -> None:
        nonlocal spans, incidents, size
        if spans or incidents:
            body = _dumps({"sdk": sdk, "spans": spans, "incidents": incidents})
            out.append((body, len(spans) + len(incidents)))
        spans, incidents, size = [], [], 0

    for kind, event in batch:
        item_size = len(_dumps(event))
        full = (
            len(spans) >= MAX_SPANS_PER_BATCH
            if kind == "span"
            else len(incidents) >= MAX_INCIDENTS_PER_BATCH
        )
        if full or (size + item_size > MAX_BATCH_BYTES):
            emit()
        (spans if kind == "span" else incidents).append(event)
        size += item_size
    emit()
    return out

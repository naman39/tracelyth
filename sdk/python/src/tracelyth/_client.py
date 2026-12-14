"""The public client: configuration, span scopes, decorators and lifecycle."""

from __future__ import annotations

import atexit
import contextlib
import contextvars
import functools
import inspect
import logging
import os
from collections.abc import Callable, Iterable
from re import Pattern
from types import TracebackType
from typing import Any, TypeVar, cast, overload
from urllib.parse import urlsplit

import httpx

from ._exporter import Exporter
from ._redact import CAPTURE_MODES, Capture, CaptureMode, Redactor
from ._span import Span, SpanKind, _current_span, current_span

logger = logging.getLogger("tracelyth")

F = TypeVar("F", bound=Callable[..., Any])
T = TypeVar("T")

DEFAULT_ENDPOINT = "http://localhost:4000"
_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
_TRUTHY = {"1", "true", "yes", "on"}


class Tracelyth:
    """Records what an AI agent does and sends it to a Tracelyth server.

    Telemetry fails open: if the server is unreachable, spans are retried and then dropped,
    and the agent keeps running. Nothing in this class raises into agent code except for
    configuration mistakes made at construction time.
    """

    def __init__(
        self,
        *,
        api_key: str | None = None,
        endpoint: str | None = None,
        capture: CaptureMode = "redacted",
        environment: str | None = None,
        redact_patterns: Iterable[str | Pattern[str]] = (),
        disabled: bool | None = None,
        allow_insecure: bool = False,
        max_queue_size: int = 2048,
        linger: float = 0.5,
        max_retries: int = 3,
        timeout: float = 5.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        if capture not in CAPTURE_MODES:
            raise ValueError(f"capture must be one of {CAPTURE_MODES}, got {capture!r}")
        self.capture = Capture(capture, Redactor(redact_patterns))
        self.environment = environment
        self.endpoint = (
            endpoint or os.environ.get("TRACELYTH_ENDPOINT") or DEFAULT_ENDPOINT
        ).rstrip("/")
        _check_endpoint(self.endpoint, allow_insecure)

        if disabled is None:
            disabled = os.environ.get("TRACELYTH_DISABLED", "").strip().lower() in _TRUTHY
        key = api_key if api_key is not None else os.environ.get("TRACELYTH_API_KEY")

        self._exporter: Exporter | None = None
        if disabled:
            pass
        elif not key:
            logger.warning(
                "Tracelyth: no API key (set TRACELYTH_API_KEY); spans will not be exported"
            )
        else:
            self._exporter = Exporter(
                endpoint=self.endpoint,
                api_key=key,
                max_queue_size=max_queue_size,
                linger=linger,
                max_retries=max_retries,
                timeout=timeout,
                transport=transport,
            )
            atexit.register(self.shutdown)

    # ---------------------------------------------------------------- properties

    @property
    def exporting(self) -> bool:
        """True when spans are being sent to a server."""
        return self._exporter is not None

    @property
    def stats(self) -> dict[str, int]:
        """Counts of events sent and dropped so far (useful in tests and health checks)."""
        if self._exporter is None:
            return {"sent": 0, "dropped": 0}
        return {"sent": self._exporter.sent, "dropped": self._exporter.dropped}

    # ---------------------------------------------------------------- spans

    def trace(
        self,
        name: str,
        *,
        input: object = None,
        attributes: dict[str, object] | None = None,
        capture_args: bool = True,
        capture_result: bool = True,
    ) -> SpanScope:
        """An agent run. Starts a new trace, or a child agent span when one is already active.

        Use it as a context manager (`with` / `async with`) or as a decorator.
        """
        return SpanScope(self, name, "agent", input, attributes, capture_args, capture_result)

    def span(
        self,
        name: str,
        *,
        kind: SpanKind = "custom",
        input: object = None,
        attributes: dict[str, object] | None = None,
        capture_args: bool = True,
        capture_result: bool = True,
    ) -> SpanScope:
        """One step inside a trace: a model call, tool call, retrieval or custom operation."""
        return SpanScope(self, name, kind, input, attributes, capture_args, capture_result)

    def start_span(self, name: str, *, kind: SpanKind = "custom") -> Span:
        """Low-level: creates a child of the active span without activating it. Call `end()`."""
        span = Span(
            name=name,
            kind=kind,
            parent=current_span(),
            capture=self.capture,
            on_end=self._export_span,
        )
        if span.is_root and self.environment:
            span.set_attribute("tracelyth.environment", self.environment)
        return span

    @staticmethod
    def current_span() -> Span | None:
        return current_span()

    @staticmethod
    def wrap_context(fn: Callable[..., T]) -> Callable[..., T]:
        """Carries the active span into a thread or executor callback.

        Example: `executor.submit(tl.wrap_context(work), item)`.
        """
        ctx = contextvars.copy_context()

        @functools.wraps(fn)
        def run(*args: Any, **kwargs: Any) -> T:
            return ctx.run(fn, *args, **kwargs)

        return run

    def instrument_anthropic(self, client: T) -> T:
        """Records every `client.messages.create` call as an `llm` span. Returns the client."""
        from .integrations.anthropic import instrument

        instrument(self, client)
        return client

    # ---------------------------------------------------------------- lifecycle

    def flush(self, timeout: float = 5.0) -> bool:
        """Blocks until queued telemetry is sent or dropped. Returns False on timeout."""
        if self._exporter is None:
            return True
        return self._exporter.flush(timeout)

    def shutdown(self, timeout: float = 5.0) -> None:
        """Flushes and stops the background worker. Called automatically at exit."""
        if self._exporter is not None:
            self._exporter.shutdown(timeout)

    def _export_span(self, event: dict[str, Any]) -> None:
        if self._exporter is not None:
            try:
                self._exporter.submit("span", event)
            except Exception:  # fail open
                logger.debug("Tracelyth: failed to queue a span", exc_info=True)


class SpanScope:
    """Returned by `Tracelyth.trace()` and `Tracelyth.span()`.

    As a context manager it creates, activates and ends one span. As a decorator it does so
    for every call of the decorated function (sync or async), capturing the arguments and
    return value according to the client's capture mode.
    """

    def __init__(
        self,
        client: Tracelyth,
        name: str,
        kind: SpanKind,
        input: object,
        attributes: dict[str, object] | None,
        capture_args: bool,
        capture_result: bool,
    ) -> None:
        self._client = client
        self._name = name
        self._kind = kind
        self._input = input
        self._attributes = attributes or {}
        self._capture_args = capture_args
        self._capture_result = capture_result
        self._span: Span | None = None
        self._token: contextvars.Token[Span | None] | None = None

    # ----------------------------------------------------- context manager

    def _open(self) -> Span:
        if self._span is not None:
            raise RuntimeError("a span scope can only be entered once; create a new one")
        span = self._client.start_span(self._name, kind=self._kind)
        for key, value in self._attributes.items():
            span.set_attribute(key, value)
        if self._input is not None:
            span.set_input(self._input)
        self._span = span
        self._token = _current_span.set(span)
        return span

    def _close(self, exc: BaseException | None) -> None:
        span = self._span
        if span is None:
            return
        if self._token is not None:
            # A scope exited in a different context than it was entered leaves the variable.
            with contextlib.suppress(ValueError):
                _current_span.reset(self._token)
            self._token = None
        if exc is not None:
            span.record_exception(exc)
        span.end()

    def __enter__(self) -> Span:
        return self._open()

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self._close(exc)

    async def __aenter__(self) -> Span:
        return self._open()

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self._close(exc)

    # ----------------------------------------------------- decorator

    def _fresh(self) -> SpanScope:
        return SpanScope(
            self._client,
            self._name,
            self._kind,
            self._input,
            self._attributes,
            self._capture_args,
            self._capture_result,
        )

    @overload
    def __call__(self, fn: F) -> F: ...

    @overload
    def __call__(self, fn: None = None) -> SpanScope: ...

    def __call__(self, fn: F | None = None) -> F | SpanScope:
        if fn is None:
            return self
        if inspect.isgeneratorfunction(fn) or inspect.isasyncgenfunction(fn):
            raise TypeError("Tracelyth cannot decorate generator functions; use a `with` block")
        signature = _signature(fn)

        def begin(args: tuple[Any, ...], kwargs: dict[str, Any]) -> tuple[SpanScope, Span]:
            scope = self._fresh()
            span = scope._open()
            if self._capture_args and self._input is None:
                span.set_input(_bound_arguments(signature, args, kwargs))
            return scope, span

        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def async_wrapper(*args: Any, **kwargs: Any) -> Any:
                scope, span = begin(args, kwargs)
                try:
                    result = await fn(*args, **kwargs)
                except BaseException as exc:
                    scope._close(exc)
                    raise
                if self._capture_result:
                    span.set_output(result)
                scope._close(None)
                return result

            return cast(F, async_wrapper)

        @functools.wraps(fn)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            scope, span = begin(args, kwargs)
            try:
                result = fn(*args, **kwargs)
            except BaseException as exc:
                scope._close(exc)
                raise
            if self._capture_result:
                span.set_output(result)
            scope._close(None)
            return result

        return cast(F, wrapper)


def _signature(fn: Callable[..., Any]) -> inspect.Signature | None:
    try:
        return inspect.signature(fn)
    except (TypeError, ValueError):
        return None


def _bound_arguments(
    signature: inspect.Signature | None, args: tuple[Any, ...], kwargs: dict[str, Any]
) -> dict[str, Any]:
    if signature is None:
        return {"args": list(args), "kwargs": kwargs}
    try:
        bound = signature.bind_partial(*args, **kwargs)
    except TypeError:
        return {"args": list(args), "kwargs": kwargs}
    return {k: v for k, v in bound.arguments.items() if k not in ("self", "cls")}


def _check_endpoint(endpoint: str, allow_insecure: bool) -> None:
    parts = urlsplit(endpoint)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError(f"endpoint must be an http(s) URL, got {endpoint!r}")
    if parts.username or parts.password:
        raise ValueError("endpoint must not contain credentials; pass api_key instead")
    if parts.scheme == "http" and parts.hostname not in _LOCAL_HOSTS and not allow_insecure:
        raise ValueError(
            "endpoint must use https unless it is localhost; pass allow_insecure=True to override"
        )

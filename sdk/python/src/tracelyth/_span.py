"""Span model and the context-variable that tracks the active span."""

from __future__ import annotations

import contextvars
import threading
import time
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any, Literal, TypeAlias

from ._ids import new_span_id, new_trace_id
from ._json import JSONValue, truncate
from ._redact import Capture

SpanKind = Literal["agent", "llm", "tool", "retrieval", "custom"]
SpanStatus = Literal["ok", "error", "blocked"]
SPAN_KINDS: tuple[SpanKind, ...] = ("agent", "llm", "tool", "retrieval", "custom")

AttributeValue: TypeAlias = "str | int | float | bool | list[str | int | float | bool] | None"

MAX_ATTRIBUTES = 64
MAX_NAME = 200

_current_span: contextvars.ContextVar[Span | None] = contextvars.ContextVar(
    "tracelyth_current_span", default=None
)


def current_span() -> Span | None:
    return _current_span.get()


def _iso(ns: int) -> str:
    stamp = datetime.fromtimestamp(ns // 1000 / 1_000_000, tz=timezone.utc)
    return stamp.isoformat(timespec="microseconds").replace("+00:00", "Z")


def _attribute(value: object) -> AttributeValue:
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return truncate(value, 4096)
    if isinstance(value, (list, tuple)):
        out: list[str | int | float | bool] = []
        for item in list(value)[:64]:
            if isinstance(item, (bool, int, float)):
                out.append(item)
            else:
                out.append(truncate(str(item), 1024))
        return out
    return truncate(str(value), 4096)


class Span:
    """One timed operation. Create spans with `Tracelyth.span()` or `Tracelyth.trace()`."""

    def __init__(
        self,
        *,
        name: str,
        kind: SpanKind,
        parent: Span | None,
        capture: Capture,
        on_end: Callable[[dict[str, Any]], None],
    ) -> None:
        if kind not in SPAN_KINDS:
            raise ValueError(f"kind must be one of {SPAN_KINDS}, got {kind!r}")
        self.name = truncate(name, MAX_NAME) or "span"
        self.kind: SpanKind = kind
        self.trace_id: str = parent.trace_id if parent else new_trace_id()
        self.span_id: str = new_span_id()
        self.parent_span_id: str | None = parent.span_id if parent else None
        self.status: SpanStatus = "ok"
        self.model: str | None = None
        self.tool_name: str | None = None
        self.usage: dict[str, int] | None = None
        self.input: JSONValue = None
        self.output: JSONValue = None
        self.error: dict[str, str] | None = None
        self.guard: dict[str, Any] | None = None
        self.attributes: dict[str, AttributeValue] = {}
        self._capture = capture
        self._on_end = on_end
        self._lock = threading.Lock()
        self._ended = False
        self._start_wall_ns = time.time_ns()
        self._start_perf_ns = time.perf_counter_ns()

    @property
    def is_root(self) -> bool:
        return self.parent_span_id is None

    def set_attribute(self, key: str, value: object) -> None:
        key = truncate(str(key), 128)
        if key not in self.attributes and len(self.attributes) >= MAX_ATTRIBUTES:
            return
        self.attributes[key] = _attribute(value)

    def set_input(self, value: object) -> None:
        """Recorded according to the client's capture mode (redacted by default)."""
        self.input = self._capture.value(value)

    def set_output(self, value: object) -> None:
        self.output = self._capture.value(value)

    def set_model(self, model: str | None) -> None:
        self.model = truncate(model, MAX_NAME) if model else None

    def set_tool_name(self, tool_name: str | None) -> None:
        self.tool_name = truncate(tool_name, MAX_NAME) if tool_name else None

    def set_usage(self, input_tokens: int, output_tokens: int) -> None:
        self.usage = {
            "input_tokens": max(0, int(input_tokens)),
            "output_tokens": max(0, int(output_tokens)),
        }

    def set_status(self, status: SpanStatus) -> None:
        self.status = status

    def record_exception(self, exc: BaseException) -> None:
        self.status = "error"
        self.error = {
            "type": truncate(type(exc).__name__, MAX_NAME),
            "message": self._capture.message(str(exc)),
        }

    def end(self) -> None:
        """Ends the span and queues it for export. Calling it twice has no effect."""
        with self._lock:
            if self._ended:
                return
            self._ended = True
        elapsed = time.perf_counter_ns() - self._start_perf_ns
        event: dict[str, Any] = {
            "trace_id": self.trace_id,
            "span_id": self.span_id,
            "parent_span_id": self.parent_span_id,
            "name": self.name,
            "kind": self.kind,
            "status": self.status,
            "start_time": _iso(self._start_wall_ns),
            "end_time": _iso(self._start_wall_ns + elapsed),
            "model": self.model,
            "tool_name": self.tool_name,
            "usage": self.usage,
            "input": self.input,
            "output": self.output,
            "error": self.error,
            "guard": self.guard,
            "attributes": dict(self.attributes),
        }
        self._on_end(event)

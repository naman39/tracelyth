"""Tracelyth: security-first observability for AI agents."""

from ._client import SpanScope, Tracelyth
from ._guard import ToolBlockedError
from ._policy import GuardDecision, normalize_resource
from ._redact import CaptureMode, Redactor
from ._span import Span, SpanKind, SpanStatus, current_span
from ._version import __version__

__all__ = [
    "CaptureMode",
    "GuardDecision",
    "Redactor",
    "Span",
    "SpanKind",
    "SpanScope",
    "SpanStatus",
    "ToolBlockedError",
    "Tracelyth",
    "__version__",
    "current_span",
    "normalize_resource",
]

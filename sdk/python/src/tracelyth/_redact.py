"""Capture modes and redaction, applied in the agent process before anything is queued.

Pattern-based redaction catches common, well-structured secrets. It cannot recognise
unstructured secrets; use capture="metadata" or "none" for data that must never leave.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from re import Pattern
from typing import Literal

from ._json import JSONValue, to_json, truncate

CaptureMode = Literal["none", "metadata", "redacted", "full"]
CAPTURE_MODES: tuple[CaptureMode, ...] = ("none", "metadata", "redacted", "full")
# One captured input or output; keeps a single span well inside the 1 MiB request limit.
MAX_VALUE_CHARS = 200_000

_SECRET_PATTERNS: list[tuple[str, Pattern[str]]] = [
    (
        "private_key",
        re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----"),
    ),
    ("bearer", re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{8,}")),
    ("jwt", re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}")),
    ("tracelyth_key", re.compile(r"\btlk_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{43}")),
    ("api_key", re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}")),
    ("aws_key", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("github_token", re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})")),
    ("slack_token", re.compile(r"\bxox[abposr]-[A-Za-z0-9-]{10,}")),
    ("email", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")),
]
_CARD_CANDIDATE = re.compile(r"\b\d(?:[ -]?\d){12,18}\b")
_SENSITIVE_KEY = re.compile(
    r"(?i)(pass(word|wd)?|secret|token|api[_-]?key|authorization|cookie|session|credential|private[_-]?key)"
)


def _luhn_valid(digits: str) -> bool:
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = int(ch)
        if i % 2 == 1:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return total % 10 == 0


class Redactor:
    def __init__(self, extra_patterns: Iterable[str | Pattern[str]] = ()) -> None:
        self._patterns = list(_SECRET_PATTERNS)
        for i, pattern in enumerate(extra_patterns):
            compiled = re.compile(pattern) if isinstance(pattern, str) else pattern
            self._patterns.append((f"custom_{i}", compiled))

    def redact_text(self, text: str) -> str:
        for label, pattern in self._patterns:
            text = pattern.sub(f"[REDACTED:{label}]", text)

        def card(match: re.Match[str]) -> str:
            digits = re.sub(r"\D", "", match.group(0))
            return "[REDACTED:card]" if _luhn_valid(digits) else match.group(0)

        return _CARD_CANDIDATE.sub(card, text)

    def is_sensitive_key(self, key: str) -> bool:
        return bool(_SENSITIVE_KEY.search(key))


class Capture:
    """Decides what of a value is recorded, according to the capture mode."""

    def __init__(self, mode: CaptureMode, redactor: Redactor) -> None:
        if mode not in CAPTURE_MODES:
            raise ValueError(f"capture must be one of {CAPTURE_MODES}, got {mode!r}")
        self.mode: CaptureMode = mode
        self.redactor = redactor

    def value(self, value: object) -> JSONValue:
        if self.mode == "none":
            return None
        if self.mode == "metadata":
            return describe(value)
        if self.mode == "redacted":
            converted = to_json(
                value,
                transform=self.redactor.redact_text,
                sensitive_key=self.redactor.is_sensitive_key,
            )
        else:
            converted = to_json(value)
        size = len(json.dumps(converted, ensure_ascii=False))
        if size > MAX_VALUE_CHARS:
            return {"truncated": True, "serialized_chars": size, "shape": describe(value)}
        return converted

    def message(self, text: str, limit: int = 4000) -> str:
        """For error messages: only the exception type survives in none/metadata modes."""
        if self.mode in ("none", "metadata"):
            return "[not captured]"
        if self.mode == "redacted":
            text = self.redactor.redact_text(text)
        return truncate(text, limit)


def describe(value: object) -> JSONValue:
    """Shape without content: type, and length or key names."""
    out: dict[str, JSONValue] = {"type": type(value).__name__}
    if isinstance(value, (str, bytes, bytearray, list, tuple, set, frozenset, dict)):
        out["length"] = len(value)
    if isinstance(value, dict):
        out["keys"] = [truncate(str(k), 128) for k in list(value.keys())[:50]]
    return out

"""OpenTelemetry-compatible identifiers: lowercase hex, never all zeros."""

from __future__ import annotations

import secrets


def _nonzero_hex(n_bytes: int) -> str:
    while True:
        raw = secrets.token_bytes(n_bytes)
        if any(raw):
            return raw.hex()


def new_trace_id() -> str:
    """32 lowercase hex characters (128 bits)."""
    return _nonzero_hex(16)


def new_span_id() -> str:
    """16 lowercase hex characters (64 bits)."""
    return _nonzero_hex(8)

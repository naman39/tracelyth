"""Turns arbitrary Python values into bounded, JSON-safe data that the server will accept.

Limits are deliberately below the server's (8 levels of nesting, 32 KiB strings) so that
character-counting differences between Python and JavaScript can never cause a rejection.
"""

from __future__ import annotations

import dataclasses
import math
from collections.abc import Callable, Mapping
from typing import TypeAlias

JSONValue: TypeAlias = "bool | int | float | str | list[JSONValue] | dict[str, JSONValue] | None"

MAX_DEPTH = 8
MAX_STRING = 8192
MAX_KEY = 128
MAX_ITEMS = 200
TOO_DEEP = "[truncated: nested too deep]"


def truncate(text: str, limit: int = MAX_STRING) -> str:
    if len(text) <= limit:
        return text
    return f"{text[:limit]}…[truncated {len(text) - limit} chars]"


def to_json(
    value: object,
    *,
    transform: Callable[[str], str] | None = None,
    sensitive_key: Callable[[str], bool] | None = None,
    max_depth: int = MAX_DEPTH,
    max_string: int = MAX_STRING,
) -> JSONValue:
    """Bounded conversion. `transform` is applied to every string value (used for redaction);
    values under keys for which `sensitive_key` returns True are replaced entirely."""

    def text(s: str) -> str:
        return truncate(transform(s) if transform else s, max_string)

    def walk(v: object, remaining: int) -> JSONValue:
        if v is None or isinstance(v, bool):
            return v
        if isinstance(v, int):
            return v
        if isinstance(v, float):
            return v if math.isfinite(v) else str(v)
        if isinstance(v, str):
            return text(v)
        if isinstance(v, (bytes, bytearray, memoryview)):
            return f"<{len(bytes(v))} bytes>"

        container = _as_container(v)
        if container is None:
            return text(_safe_repr(v))
        if remaining <= 0:
            return TOO_DEEP

        if isinstance(container, Mapping):
            out: dict[str, JSONValue] = {}
            for i, (key, item) in enumerate(container.items()):
                if i >= MAX_ITEMS:
                    out["…"] = f"[truncated {len(container) - MAX_ITEMS} more keys]"
                    break
                k = truncate(str(key), MAX_KEY)
                if sensitive_key is not None and sensitive_key(k):
                    out[k] = "[REDACTED]"
                else:
                    out[k] = walk(item, remaining - 1)
            return out

        items: list[JSONValue] = []
        for i, item in enumerate(container):
            if i >= MAX_ITEMS:
                items.append(f"[truncated {len(container) - MAX_ITEMS} more items]")
                break
            items.append(walk(item, remaining - 1))
        return items

    return walk(value, max_depth)


def _as_container(v: object) -> Mapping[object, object] | list[object] | None:
    if isinstance(v, Mapping):
        return v
    if isinstance(v, (list, tuple)):
        return list(v)
    if isinstance(v, (set, frozenset)):
        return sorted(v, key=repr)
    if dataclasses.is_dataclass(v) and not isinstance(v, type):
        return {f.name: getattr(v, f.name) for f in dataclasses.fields(v)}
    dump = getattr(v, "model_dump", None)  # pydantic v2 models, Anthropic SDK types
    if callable(dump):
        try:
            dumped = dump()
        except Exception:
            return None
        if isinstance(dumped, Mapping):
            return dumped
    return None


def _safe_repr(v: object) -> str:
    try:
        return repr(v)
    except Exception:
        return f"<unrepresentable {type(v).__name__}>"

"""Records Anthropic Messages API calls as `llm` spans.

Duck-typed: this module never imports `anthropic`, so it works with the sync and async
clients of any recent SDK version and adds no dependency.

What is recorded, subject to the capture mode:
  - model, token usage, stop reason, response id, tool names offered
  - input: the system prompt and messages
  - output: text blocks and tool_use blocks (name, id, input)

Thinking blocks are recorded only as a marker ({"type": "thinking"}); their text is never
captured. Streaming calls (`stream=True`) are recorded without output or usage, because the
response is consumed after `create` returns.
"""

from __future__ import annotations

import functools
import inspect
import logging
from collections.abc import Awaitable
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .._client import Tracelyth
    from .._span import Span

logger = logging.getLogger("tracelyth")
_MARKER = "__tracelyth_instrumented__"
SPAN_NAME = "anthropic.messages.create"


def instrument(tl: Tracelyth, client: object) -> None:
    """Wraps `client.messages.create` and, when present, `client.beta.messages.create`."""
    messages = getattr(client, "messages", None)
    if messages is None or not callable(getattr(messages, "create", None)):
        raise TypeError("instrument_anthropic() expects an anthropic.Anthropic or AsyncAnthropic")
    _wrap(tl, client, "messages")
    beta = getattr(client, "beta", None)
    if beta is not None and callable(getattr(getattr(beta, "messages", None), "create", None)):
        _wrap(tl, beta, "messages")


def _wrap(tl: Tracelyth, owner: object, attribute: str) -> None:
    messages = getattr(owner, attribute)
    original = messages.create
    if getattr(original, _MARKER, False):
        return  # already instrumented

    @functools.wraps(original)
    def create(*args: Any, **kwargs: Any) -> Any:
        span = _start(tl, kwargs)
        try:
            result = original(*args, **kwargs)
        except BaseException as exc:
            span.record_exception(exc)
            span.end()
            raise
        if inspect.isawaitable(result):
            return _finish_async(span, result, streaming=bool(kwargs.get("stream")))
        _finish(span, result, streaming=bool(kwargs.get("stream")))
        return result

    setattr(create, _MARKER, True)
    try:
        messages.create = create
    except AttributeError as exc:
        raise TypeError("could not instrument this client's messages.create") from exc
    if getattr(owner, attribute, None) is not messages:
        raise TypeError("this client does not keep its messages resource; cannot instrument it")


async def _finish_async(span: Span, awaitable: Awaitable[Any], *, streaming: bool) -> Any:
    try:
        result = await awaitable
    except BaseException as exc:
        span.record_exception(exc)
        span.end()
        raise
    _finish(span, result, streaming=streaming)
    return result


def _start(tl: Tracelyth, kwargs: dict[str, Any]) -> Span:
    span = tl.start_span(SPAN_NAME, kind="llm")
    try:
        model = kwargs.get("model")
        if isinstance(model, str):
            span.set_model(model)
        if isinstance(kwargs.get("max_tokens"), int):
            span.set_attribute("llm.max_tokens", kwargs["max_tokens"])
        tools = kwargs.get("tools")
        if isinstance(tools, (list, tuple)):
            names = [_field(t, "name") for t in tools]
            span.set_attribute("llm.tools", [n for n in names if isinstance(n, str)])
        request: dict[str, Any] = {"messages": _request_messages(kwargs.get("messages"))}
        if kwargs.get("system") is not None:
            request["system"] = kwargs["system"]
        span.set_input(request)
    except Exception:  # never let telemetry break the call
        logger.debug("Tracelyth: could not record an Anthropic request", exc_info=True)
    return span


def _finish(span: Span, response: Any, *, streaming: bool) -> None:
    try:
        if streaming:
            span.set_attribute("llm.stream", True)
            span.set_attribute("tracelyth.note", "streaming responses are not captured")
            return
        model = _field(response, "model")
        if isinstance(model, str):
            span.set_model(model)
        stop_reason = _field(response, "stop_reason")
        if isinstance(stop_reason, str):
            span.set_attribute("llm.stop_reason", stop_reason)
        response_id = _field(response, "id")
        if isinstance(response_id, str):
            span.set_attribute("llm.response_id", response_id)
        _record_usage(span, _field(response, "usage"))
        content = _field(response, "content")
        if isinstance(content, (list, tuple)):
            span.set_output([_block(b) for b in content])
    except Exception:
        logger.debug("Tracelyth: could not record an Anthropic response", exc_info=True)
    finally:
        span.end()


def _record_usage(span: Span, usage: Any) -> None:
    if usage is None:
        return

    def count(name: str) -> int:
        value = _field(usage, name)
        return value if isinstance(value, int) and not isinstance(value, bool) else 0

    uncached = count("input_tokens")
    cache_write = count("cache_creation_input_tokens")
    cache_read = count("cache_read_input_tokens")
    # Total prompt tokens processed, however they were billed.
    span.set_usage(uncached + cache_write + cache_read, count("output_tokens"))
    if cache_write:
        span.set_attribute("llm.usage.cache_creation_input_tokens", cache_write)
    if cache_read:
        span.set_attribute("llm.usage.cache_read_input_tokens", cache_read)


def _block(block: Any) -> dict[str, Any]:
    kind = _field(block, "type")
    if kind == "text":
        return {"type": "text", "text": _field(block, "text")}
    if kind == "tool_use":
        return {
            "type": "tool_use",
            "id": _field(block, "id"),
            "name": _field(block, "name"),
            "input": _field(block, "input"),
        }
    # thinking, redacted_thinking, server tool results and anything newer: type only.
    return {"type": kind if isinstance(kind, str) else "unknown"}


def _request_messages(messages: Any) -> Any:
    """The request's messages, with replayed thinking blocks reduced to their type.

    Agent loops send earlier assistant turns back, thinking blocks included. Their
    signatures are opaque and their text is model reasoning: neither is recorded.
    """
    if not isinstance(messages, (list, tuple)):
        return messages
    result: list[Any] = []
    for message in messages:
        content = _field(message, "content")
        if not isinstance(content, (list, tuple)):
            result.append(message)
            continue
        blocks = [
            {"type": _field(b, "type")} if _field(b, "type") in _HIDDEN_BLOCKS else b
            for b in content
        ]
        result.append({"role": _field(message, "role"), "content": blocks})
    return result


_HIDDEN_BLOCKS = frozenset({"thinking", "redacted_thinking"})


def _field(obj: Any, name: str) -> Any:
    if isinstance(obj, dict):
        return obj.get(name)
    return getattr(obj, name, None)

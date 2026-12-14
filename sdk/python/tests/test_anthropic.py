from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from typing import Any

import pytest

from conftest import Recorder
from tracelyth import Tracelyth

RESPONSE: dict[str, Any] = {
    "id": "msg_synthetic_01",
    "type": "message",
    "role": "assistant",
    "model": "claude-opus-5-5",
    "stop_reason": "tool_use",
    "stop_sequence": None,
    "content": [
        {"type": "thinking", "thinking": "private reasoning text", "signature": "sig"},
        {"type": "text", "text": "Let me check order A-1 for bob@example.com."},
        {"type": "tool_use", "id": "toolu_1", "name": "lookup_order", "input": {"id": "A-1"}},
    ],
    "usage": {
        "input_tokens": 100,
        "output_tokens": 40,
        "cache_creation_input_tokens": 0,
        "cache_read_input_tokens": 900,
    },
}

REQUEST: dict[str, Any] = {
    "model": "claude-opus-5-5",
    "max_tokens": 1024,
    "system": "You are a synthetic support agent.",
    "tools": [{"name": "lookup_order", "input_schema": {"type": "object"}}],
    "messages": [
        {"role": "user", "content": "Where is order A-1? My key is sk-ant-abcdefghijklmnopqrst"}
    ],
}


class FakeMessages:
    def __init__(self, response: Any = None, error: Exception | None = None) -> None:
        self.response = response
        self.error = error
        self.calls: list[dict[str, Any]] = []

    def create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return self.response


class FakeAsyncMessages(FakeMessages):
    async def create(self, **kwargs: Any) -> Any:
        await asyncio.sleep(0)
        return super().create(**kwargs)


def assert_llm_span(span: dict[str, Any]) -> None:
    assert span["name"] == "anthropic.messages.create"
    assert span["kind"] == "llm"
    assert span["model"] == "claude-opus-5-5"
    assert span["usage"] == {"input_tokens": 1000, "output_tokens": 40}
    assert span["attributes"]["llm.stop_reason"] == "tool_use"
    assert span["attributes"]["llm.tools"] == ["lookup_order"]
    assert span["attributes"]["llm.max_tokens"] == 1024
    assert span["attributes"]["llm.usage.cache_read_input_tokens"] == 900
    assert span["output"] == [
        {"type": "thinking"},
        {"type": "text", "text": "Let me check order A-1 for [REDACTED:email]."},
        {"type": "tool_use", "id": "toolu_1", "name": "lookup_order", "input": {"id": "A-1"}},
    ]
    assert span["input"]["system"] == "You are a synthetic support agent."
    assert "[REDACTED:api_key]" in json.dumps(span["input"])
    assert "private reasoning text" not in json.dumps(span)


def test_sync_client(tl: Tracelyth, recorder: Recorder) -> None:
    messages = FakeMessages(response=RESPONSE)
    client = SimpleNamespace(messages=messages)
    assert tl.instrument_anthropic(client) is client

    with tl.trace("agent") as root:
        assert client.messages.create(**REQUEST) is RESPONSE
    tl.flush(2)

    assert messages.calls == [REQUEST]
    llm = next(s for s in recorder.spans if s["kind"] == "llm")
    assert llm["parent_span_id"] == root.span_id
    assert_llm_span(llm)


def test_async_client(tl: Tracelyth, recorder: Recorder) -> None:
    client = SimpleNamespace(messages=FakeAsyncMessages(response=RESPONSE))
    tl.instrument_anthropic(client)

    async def main() -> Any:
        async with tl.trace("agent"):
            return await client.messages.create(**REQUEST)

    assert asyncio.run(main()) is RESPONSE
    tl.flush(2)
    assert_llm_span(next(s for s in recorder.spans if s["kind"] == "llm"))


def test_errors_are_recorded_and_reraised(tl: Tracelyth, recorder: Recorder) -> None:
    client = SimpleNamespace(messages=FakeMessages(error=TimeoutError("upstream timed out")))
    tl.instrument_anthropic(client)
    with pytest.raises(TimeoutError):
        client.messages.create(**REQUEST)
    tl.flush(2)
    (span,) = recorder.spans
    assert span["status"] == "error"
    assert span["error"]["type"] == "TimeoutError"


def test_streaming_is_marked_and_not_captured(tl: Tracelyth, recorder: Recorder) -> None:
    stream = object()
    client = SimpleNamespace(messages=FakeMessages(response=stream))
    tl.instrument_anthropic(client)
    assert client.messages.create(**REQUEST, stream=True) is stream
    tl.flush(2)
    (span,) = recorder.spans
    assert span["attributes"]["llm.stream"] is True
    assert span["output"] is None


def test_instrumenting_twice_wraps_once(tl: Tracelyth, recorder: Recorder) -> None:
    client = SimpleNamespace(messages=FakeMessages(response=RESPONSE))
    tl.instrument_anthropic(client)
    tl.instrument_anthropic(client)
    client.messages.create(**REQUEST)
    tl.flush(2)
    assert len(recorder.spans) == 1


def test_rejects_objects_without_messages(tl: Tracelyth) -> None:
    with pytest.raises(TypeError):
        tl.instrument_anthropic(object())


def test_real_sdk_sync_and_async(tl: Tracelyth, recorder: Recorder) -> None:
    """Runs the real `anthropic` package against a mocked HTTP transport (no network)."""
    anthropic = pytest.importorskip("anthropic")
    httpx2 = pytest.importorskip("httpx2")
    sent: list[dict[str, Any]] = []

    def handler(request: Any) -> Any:
        sent.append(json.loads(request.content))
        return httpx2.Response(200, json=RESPONSE)

    async def async_handler(request: Any) -> Any:
        return handler(request)

    sync_client = anthropic.Anthropic(
        api_key="sk-ant-test-not-a-real-key",
        http_client=httpx2.Client(transport=httpx2.MockTransport(handler)),
        max_retries=0,
    )
    async_client = anthropic.AsyncAnthropic(
        api_key="sk-ant-test-not-a-real-key",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(async_handler)),
        max_retries=0,
    )
    tl.instrument_anthropic(sync_client)
    tl.instrument_anthropic(async_client)

    message = sync_client.messages.create(**REQUEST)
    assert message.stop_reason == "tool_use"

    async def main() -> Any:
        return await async_client.messages.create(**REQUEST)

    assert asyncio.run(main()).id == "msg_synthetic_01"
    tl.flush(2)

    assert len(sent) == 2
    llm_spans = [s for s in recorder.spans if s["kind"] == "llm"]
    assert len(llm_spans) == 2
    for span in llm_spans:
        assert_llm_span(span)


def test_real_sdk_beta_messages_with_a_replayed_thinking_block(
    tl: Tracelyth, recorder: Recorder
) -> None:
    """beta.messages.create is instrumented, and replayed thinking is never recorded."""
    anthropic = pytest.importorskip("anthropic")
    httpx2 = pytest.importorskip("httpx2")
    sent: list[dict[str, Any]] = []

    def handler(request: Any) -> Any:
        sent.append(json.loads(request.content))
        return httpx2.Response(200, json=RESPONSE)

    client = anthropic.Anthropic(
        api_key="sk-ant-test-not-a-real-key",
        http_client=httpx2.Client(transport=httpx2.MockTransport(handler)),
        max_retries=0,
    )
    tl.instrument_anthropic(client)
    first = client.beta.messages.create(**REQUEST)
    follow_up = {
        **REQUEST,
        "messages": [
            *REQUEST["messages"],
            {"role": "assistant", "content": first.content},
            {
                "role": "user",
                "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "ok"}],
            },
        ],
    }
    client.beta.messages.create(**follow_up)
    tl.flush(2)

    # The API still receives the thinking block unchanged...
    assert sent[1]["messages"][1]["content"][0]["signature"] == "sig"
    # ...but the recorded request keeps only its type.
    spans = [s for s in recorder.spans if s["kind"] == "llm"]
    assert len(spans) == 2
    replayed = spans[1]["input"]["messages"][1]
    assert replayed["role"] == "assistant"
    assert replayed["content"][0] == {"type": "thinking"}
    assert replayed["content"][2]["name"] == "lookup_order"
    assert "private reasoning text" not in json.dumps(recorder.bodies)
    assert '"sig"' not in json.dumps(spans)

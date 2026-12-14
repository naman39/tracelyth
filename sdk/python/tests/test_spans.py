from __future__ import annotations

import asyncio
import re
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

import pytest

from conftest import Recorder
from tracelyth import Tracelyth, current_span
from tracelyth._ids import new_span_id, new_trace_id

TRACE_ID = re.compile(r"^(?!0{32})[0-9a-f]{32}$")
SPAN_ID = re.compile(r"^(?!0{16})[0-9a-f]{16}$")


def by_name(recorder: Recorder) -> dict[str, dict[str, object]]:
    return {span["name"]: span for span in recorder.spans}


def test_ids_have_the_server_format() -> None:
    for _ in range(200):
        assert TRACE_ID.match(new_trace_id())
        assert SPAN_ID.match(new_span_id())


def test_nested_spans_share_a_trace_and_link_parents(tl: Tracelyth, recorder: Recorder) -> None:
    with tl.trace("agent") as root:
        assert current_span() is root
        with tl.span("search", kind="tool") as child:
            assert current_span() is child
            with tl.span("inner") as grandchild:
                pass
        assert current_span() is root
    assert current_span() is None
    assert tl.flush(2)

    spans = by_name(recorder)
    assert set(spans) == {"agent", "search", "inner"}
    assert spans["agent"]["parent_span_id"] is None
    assert spans["agent"]["kind"] == "agent"
    assert spans["search"]["parent_span_id"] == root.span_id
    assert spans["search"]["kind"] == "tool"
    assert spans["inner"]["parent_span_id"] == child.span_id
    assert {s["trace_id"] for s in spans.values()} == {root.trace_id}
    assert grandchild.trace_id == root.trace_id


def test_span_event_has_valid_timestamps(tl: Tracelyth, recorder: Recorder) -> None:
    with tl.trace("agent"):
        pass
    tl.flush(2)
    (span,) = recorder.spans
    start = datetime.fromisoformat(str(span["start_time"]).replace("Z", "+00:00"))
    end = datetime.fromisoformat(str(span["end_time"]).replace("Z", "+00:00"))
    assert str(span["start_time"]).endswith("Z")
    assert end >= start
    assert TRACE_ID.match(str(span["trace_id"]))
    assert SPAN_ID.match(str(span["span_id"]))


def test_separate_traces_get_separate_ids(tl: Tracelyth, recorder: Recorder) -> None:
    with tl.trace("one"):
        pass
    with tl.trace("two"):
        pass
    tl.flush(2)
    spans = by_name(recorder)
    assert spans["one"]["trace_id"] != spans["two"]["trace_id"]


def test_exceptions_are_recorded_and_reraised(tl: Tracelyth, recorder: Recorder) -> None:
    with pytest.raises(ValueError, match="boom"), tl.trace("agent"):
        raise ValueError("boom for alice@example.com")
    tl.flush(2)
    (span,) = recorder.spans
    assert span["status"] == "error"
    assert span["error"] == {"type": "ValueError", "message": "boom for [REDACTED:email]"}


def test_decorator_captures_arguments_and_result(tl: Tracelyth, recorder: Recorder) -> None:
    @tl.span("lookup", kind="tool")
    def lookup(order_id: str, *, verbose: bool = False) -> dict[str, str]:
        return {"order": order_id, "status": "shipped"}

    assert lookup("A-1", verbose=True) == {"order": "A-1", "status": "shipped"}
    assert lookup.__name__ == "lookup"
    tl.flush(2)
    (span,) = recorder.spans
    assert span["input"] == {"order_id": "A-1", "verbose": True}
    assert span["output"] == {"order": "A-1", "status": "shipped"}


def test_decorator_skips_self_and_honours_capture_flags(tl: Tracelyth, recorder: Recorder) -> None:
    class Agent:
        @tl.trace("run", capture_result=False)
        def run(self, question: str) -> str:
            return "secret answer"

    Agent().run("hi")
    tl.flush(2)
    (span,) = recorder.spans
    assert span["input"] == {"question": "hi"}
    assert span["output"] is None


def test_each_decorated_call_is_its_own_span(tl: Tracelyth, recorder: Recorder) -> None:
    @tl.span("step")
    def step(n: int) -> int:
        return n * 2

    with tl.trace("agent"):
        step(1)
        step(2)
    tl.flush(2)
    steps = [s for s in recorder.spans if s["name"] == "step"]
    assert len(steps) == 2
    assert steps[0]["span_id"] != steps[1]["span_id"]


def test_decorator_rejects_generators(tl: Tracelyth) -> None:
    with pytest.raises(TypeError, match="generator"):

        @tl.span("gen")
        def gen() -> object:
            yield 1


def test_a_scope_cannot_be_entered_twice(tl: Tracelyth) -> None:
    scope = tl.span("once")
    with scope:
        pass
    with pytest.raises(RuntimeError), scope:
        pass


def test_async_spans_nest_and_isolate_concurrent_tasks(tl: Tracelyth, recorder: Recorder) -> None:
    @tl.span("fetch", kind="retrieval")
    async def fetch(n: int) -> int:
        await asyncio.sleep(0.01)
        parent = current_span()
        assert parent is not None and parent.name == "fetch"
        return n

    async def worker(name: str) -> None:
        async with tl.trace(name):
            await asyncio.gather(fetch(1), fetch(2))

    async def main() -> None:
        await asyncio.gather(worker("a"), worker("b"))

    asyncio.run(main())
    tl.flush(2)
    roots = {s["name"]: s for s in recorder.spans if s["parent_span_id"] is None}
    assert set(roots) == {"a", "b"}
    for root in roots.values():
        children = [s for s in recorder.spans if s["parent_span_id"] == root["span_id"]]
        assert len(children) == 2
        assert all(c["trace_id"] == root["trace_id"] for c in children)


def test_async_exception_is_recorded(tl: Tracelyth, recorder: Recorder) -> None:
    @tl.span("fails")
    async def fails() -> None:
        raise RuntimeError("nope")

    with pytest.raises(RuntimeError):
        asyncio.run(fails())
    tl.flush(2)
    (span,) = recorder.spans
    assert span["status"] == "error"


def test_wrap_context_carries_the_parent_into_threads(tl: Tracelyth, recorder: Recorder) -> None:
    def work() -> str | None:
        with tl.span("threaded") as span:
            return span.parent_span_id

    with tl.trace("agent") as root, ThreadPoolExecutor(2) as pool:
        wrapped = pool.submit(tl.wrap_context(work)).result()
        unwrapped = pool.submit(work).result()
    assert wrapped == root.span_id
    assert unwrapped is None  # without wrap_context a thread starts a new trace


def test_spans_from_many_threads_are_all_exported(tl: Tracelyth, recorder: Recorder) -> None:
    def work(i: int) -> None:
        with tl.span(f"t{i}"):
            pass

    threads = [threading.Thread(target=work, args=(i,)) for i in range(50)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert tl.flush(5)
    assert len(recorder.spans) == 50


def test_attributes_are_bounded(tl: Tracelyth, recorder: Recorder) -> None:
    with tl.span("attrs") as span:
        for i in range(100):
            span.set_attribute(f"k{i}", i)
        span.set_attribute("obj", {"nested": True})
        span.set_attribute("list", [1, "a", {"x": 1}])
    tl.flush(2)
    (event,) = recorder.spans
    attributes = event["attributes"]
    assert isinstance(attributes, dict)
    assert len(attributes) == 64
    assert "obj" not in attributes  # the cap was reached first


def test_end_is_idempotent(tl: Tracelyth, recorder: Recorder) -> None:
    span = tl.start_span("manual")
    span.end()
    span.end()
    tl.flush(2)
    assert len(recorder.spans) == 1


def test_environment_is_recorded_on_root_spans(
    make_client: Callable[..., Tracelyth], recorder: Recorder
) -> None:
    tl = make_client(environment="demo")
    with tl.trace("agent"), tl.span("child"):
        pass
    tl.flush(2)
    spans = by_name(recorder)
    assert spans["agent"]["attributes"] == {"tracelyth.environment": "demo"}
    assert spans["child"]["attributes"] == {}

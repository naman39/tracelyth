from __future__ import annotations

import logging
import time

import httpx
import pytest

from conftest import TEST_KEY, Recorder
from tracelyth import Tracelyth
from tracelyth._exporter import MAX_SPANS_PER_BATCH, Exporter, build_bodies


def exporter(recorder: Recorder, **kwargs: object) -> Exporter:
    options: dict[str, object] = {
        "endpoint": "http://localhost:4000",
        "api_key": TEST_KEY,
        "linger": 0.0,
        "backoff_base": 0.001,
        "transport": recorder.transport,
    }
    options.update(kwargs)
    return Exporter(**options)  # type: ignore[arg-type]


def record_waits(ex: Exporter, waits: list[float | None]) -> None:
    def fake_wait(timeout: float | None = None) -> bool:
        waits.append(timeout)
        return False

    ex._stopping.wait = fake_wait  # type: ignore[method-assign]


def span_event(i: int = 0) -> dict[str, object]:
    return {"name": f"s{i}", "payload": "x"}


def test_posts_batches_with_auth_and_sdk_info(recorder: Recorder) -> None:
    ex = exporter(recorder)
    ex.submit("span", span_event())
    assert ex.flush(2)
    (request,) = recorder.requests
    assert request.method == "POST"
    assert request.url.path == "/v1/ingest"
    assert request.headers["authorization"] == f"Bearer {TEST_KEY}"
    assert request.headers["content-type"] == "application/json"
    body = recorder.bodies[0]
    assert body["sdk"]["name"] == "tracelyth-python"
    assert body["spans"] == [span_event()]
    assert body["incidents"] == []
    assert ex.sent == 1
    ex.shutdown()


def test_batches_queued_events(recorder: Recorder) -> None:
    ex = exporter(recorder, linger=0.2)
    for i in range(10):
        ex.submit("span", span_event(i))
    assert ex.flush(2)
    assert sum(len(b["spans"]) for b in recorder.bodies) == 10
    assert len(recorder.requests) < 10
    ex.shutdown()


def test_retries_server_errors_then_succeeds(recorder: Recorder) -> None:
    recorder.responses = [httpx.Response(503), httpx.Response(500)]
    ex = exporter(recorder)
    ex.submit("span", span_event())
    assert ex.flush(2)
    assert len(recorder.requests) == 3
    assert (ex.sent, ex.dropped) == (1, 0)
    ex.shutdown()


def test_honours_retry_after_on_429(recorder: Recorder) -> None:
    recorder.responses = [httpx.Response(429, headers={"Retry-After": "7"})]
    ex = exporter(recorder)
    waits: list[float | None] = []
    record_waits(ex, waits)
    ex.submit("span", span_event())
    assert ex.flush(2)
    assert waits == [7.0]
    assert ex.sent == 1
    ex.shutdown()


def test_caps_a_huge_retry_after(recorder: Recorder) -> None:
    recorder.responses = [httpx.Response(429, headers={"Retry-After": "99999"})]
    ex = exporter(recorder)
    waits: list[float | None] = []
    record_waits(ex, waits)
    ex.submit("span", span_event())
    ex.flush(2)
    assert waits == [30.0]
    ex.shutdown()


@pytest.mark.parametrize("status", [400, 401, 403, 413, 415])
def test_does_not_retry_client_errors(recorder: Recorder, status: int) -> None:
    recorder.responses = [httpx.Response(status)]
    ex = exporter(recorder)
    ex.submit("span", span_event())
    assert ex.flush(2)
    assert len(recorder.requests) == 1
    assert (ex.sent, ex.dropped) == (0, 1)
    ex.shutdown()


def test_network_errors_are_retried_then_dropped_with_one_warning(
    recorder: Recorder, caplog: pytest.LogCaptureFixture
) -> None:
    recorder.responses = [httpx.ConnectError("refused") for _ in range(8)]
    ex = exporter(recorder, max_retries=3)
    with caplog.at_level(logging.WARNING, logger="tracelyth"):
        ex.submit("span", {"secret": "do-not-log"})
        ex.submit("span", span_event())
        assert ex.flush(2)
    assert len(recorder.requests) == 4  # both events went in one batch: 1 try + 3 retries
    assert ex.dropped == 2
    warnings = [r for r in caplog.records if r.name == "tracelyth"]
    assert len(warnings) == 1
    assert "do-not-log" not in caplog.text
    assert TEST_KEY not in caplog.text
    ex.shutdown()


def test_full_queue_drops_instead_of_blocking(recorder: Recorder) -> None:
    gate_open = False

    def slow(request: httpx.Request) -> httpx.Response:
        while not gate_open:
            time.sleep(0.005)
        return httpx.Response(202)

    ex = exporter(recorder, transport=httpx.MockTransport(slow), max_queue_size=5)
    started = time.monotonic()
    for i in range(50):
        ex.submit("span", span_event(i))
    assert time.monotonic() - started < 0.5
    assert ex.dropped >= 40
    gate_open = True
    assert ex.flush(2)
    assert ex.sent + ex.dropped == 50
    ex.shutdown()


def test_shutdown_flushes_is_idempotent_and_later_events_are_dropped(recorder: Recorder) -> None:
    ex = exporter(recorder, linger=5.0)
    ex.submit("span", span_event())
    started = time.monotonic()
    ex.shutdown(timeout=2)
    assert time.monotonic() - started < 1.5  # shutdown cuts the linger short
    assert ex.sent == 1
    ex.shutdown()
    ex.submit("span", span_event())
    assert ex.dropped == 1
    assert len(recorder.requests) == 1


def test_build_bodies_respects_count_and_size_limits() -> None:
    events = [("span", {"i": i}) for i in range(MAX_SPANS_PER_BATCH + 5)]
    bodies = build_bodies(events)  # type: ignore[arg-type]
    assert [count for _, count in bodies] == [MAX_SPANS_PER_BATCH, 5]

    big = [("span", {"blob": "z" * 400_000}) for _ in range(3)]
    sized = build_bodies(big)  # type: ignore[arg-type]
    assert [count for _, count in sized] == [2, 1]
    assert all(len(body) < 1_048_576 for body, _ in sized)


def test_client_without_key_does_not_export(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger="tracelyth"):
        tl = Tracelyth(api_key="", endpoint="http://localhost:4000")
    assert not tl.exporting
    assert "no API key" in caplog.text
    with tl.trace("agent") as span:
        assert span.trace_id
    assert tl.flush()


def test_client_can_be_disabled_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TRACELYTH_DISABLED", "true")
    monkeypatch.setenv("TRACELYTH_API_KEY", TEST_KEY)
    assert not Tracelyth().exporting


@pytest.mark.parametrize(
    "endpoint",
    ["http://tracelyth.example.com", "ftp://localhost", "https://user:pw@tracelyth.example.com"],
)
def test_rejects_unsafe_endpoints(endpoint: str) -> None:
    with pytest.raises(ValueError):
        Tracelyth(api_key="", endpoint=endpoint)


def test_allows_https_and_explicit_insecure() -> None:
    Tracelyth(api_key="", endpoint="https://tracelyth.example.com")
    Tracelyth(api_key="", endpoint="http://10.0.0.5:4000", allow_insecure=True)

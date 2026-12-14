from __future__ import annotations

import asyncio
import json
import threading
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest

from conftest import TEST_KEY
from tracelyth import ToolBlockedError, Tracelyth

# "internal:x" written with fullwidth letters, which NFKC folds back to ASCII.
FULLWIDTH_INTERNAL = "".join(chr(ord(c) + 0xFEE0) for c in "internal") + ":x"
POLICY_ID = "3f0b8f1e-6a52-4c1e-9a43-2b7d0c9e5a10"
TOOL_POLICY: dict[str, Any] = {
    "id": POLICY_ID,
    "name": "restricted-tools",
    "type": "tool_access",
    "mode": "enforce",
    "version": 3,
    "config": {"allow": ["search_public_documents"], "deny": ["delete_*"], "severity": "high"},
}
RESOURCE_POLICY: dict[str, Any] = {
    "name": "no-internal-documents",
    "type": "resource_access",
    "mode": "enforce",
    "version": 1,
    "config": {"deny": ["internal:**"], "severity": "critical"},
}
MONITOR_POLICY: dict[str, Any] = {
    "name": "watch-email",
    "type": "tool_access",
    "mode": "monitor",
    "version": 1,
    "config": {"deny": ["send_email"], "severity": "low"},
}


class FakeServer:
    """Serves GET /v1/policies and records POST /v1/ingest."""

    def __init__(self, policies: list[dict[str, Any]] | None = None, revision: int = 1) -> None:
        self.policies = policies or []
        self.revision = revision
        self.down = False
        self.policy_requests: list[httpx.Request] = []
        self.ingest_bodies: list[dict[str, Any]] = []
        self.lock = threading.Lock()

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/policies":
            with self.lock:
                self.policy_requests.append(request)
            if self.down:
                raise httpx.ConnectError("refused")
            etag = f'"rev-{self.revision}"'
            if request.headers.get("if-none-match") == etag:
                return httpx.Response(304, headers={"ETag": etag})
            return httpx.Response(
                200,
                headers={"ETag": etag},
                json={"revision": self.revision, "policies": self.policies},
            )
        with self.lock:
            self.ingest_bodies.append(json.loads(request.content))
        return httpx.Response(200, json={})

    @property
    def spans(self) -> list[dict[str, Any]]:
        return [s for b in self.ingest_bodies for s in b["spans"]]

    @property
    def incidents(self) -> list[dict[str, Any]]:
        return [i for b in self.ingest_bodies for i in b["incidents"]]


@pytest.fixture
def server() -> FakeServer:
    return FakeServer([TOOL_POLICY, RESOURCE_POLICY, MONITOR_POLICY])


@pytest.fixture
def connect(server: FakeServer) -> Iterator[Callable[..., Tracelyth]]:
    clients: list[Tracelyth] = []

    def make(**kwargs: Any) -> Tracelyth:
        options: dict[str, Any] = {
            "api_key": TEST_KEY,
            "endpoint": "http://localhost:4000",
            "linger": 0.0,
            "transport": httpx.MockTransport(server.handler),
        }
        options.update(kwargs)
        client = Tracelyth(**options)
        clients.append(client)
        return client

    yield make
    for client in clients:
        client.shutdown(timeout=2)


def tools(tl: Tracelyth) -> dict[str, Any]:
    ran: list[str] = []

    @tl.tool()
    def search_public_documents(query: str) -> list[str]:
        ran.append("search")
        return [f"result for {query}"]

    @tl.tool(restricted=True, resource=lambda doc_id: f"internal:{doc_id}")
    def read_internal_document(doc_id: str) -> str:
        ran.append("read_internal")
        return "SYNTHETIC CONFIDENTIAL TEXT"

    @tl.tool(resource=lambda path: path)
    def read_file(path: str) -> str:
        ran.append("read_file")
        return "file contents"

    @tl.tool()
    def send_email(to: str) -> str:
        ran.append("send_email")
        return "sent"

    return {
        "search": search_public_documents,
        "read_internal": read_internal_document,
        "read_file": read_file,
        "send_email": send_email,
        "ran": ran,
    }


def test_allowed_tool_runs_and_records_the_decision(
    connect: Callable[..., Tracelyth], server: FakeServer
) -> None:
    tl = connect()
    t = tools(tl)
    assert t["search"]("weather") == ["result for weather"]
    tl.flush(2)
    (span,) = server.spans
    assert span["kind"] == "tool"
    assert span["tool_name"] == "search_public_documents"
    assert span["status"] == "ok"
    assert span["guard"] == {
        "decision": "allowed",
        "policy_id": POLICY_ID,
        "policy_name": "restricted-tools",
        "policy_version": 3,
        "rule": "tool_allowed",
    }
    assert span["attributes"]["tracelyth.guard.policy_revision"] == 1
    assert "tracelyth.guard.policy_age_s" in span["attributes"]
    assert server.incidents == []


def test_restricted_tool_is_blocked_before_its_body_runs(
    connect: Callable[..., Tracelyth], server: FakeServer
) -> None:
    tl = connect()
    t = tools(tl)
    with tl.trace("agent") as root, pytest.raises(ToolBlockedError) as caught:
        t["read_internal"]("board-memo-q3")
    assert t["ran"] == []

    blocked = caught.value
    # The resource policy is the most severe enforce denial.
    assert blocked.policy_name == "no-internal-documents"
    assert blocked.rule == "resource_denied"
    assert blocked.severity == "critical"
    assert blocked.tool_name == "read_internal_document"
    assert "SYNTHETIC" not in str(blocked)

    tl.flush(2)
    span = next(s for s in server.spans if s["kind"] == "tool")
    assert span["status"] == "blocked"
    assert span["output"] is None
    assert span["parent_span_id"] == root.span_id
    assert span["error"]["type"] == "ToolBlockedError"
    assert span["guard"]["decision"] == "denied"
    assert span["attributes"]["tracelyth.guard.restricted"] is True

    (incident,) = server.incidents
    assert incident == {
        "incident_id": blocked.incident_id,
        "trace_id": root.trace_id,
        "span_id": span["span_id"],
        "policy_id": None,
        "policy_snapshot": {
            "name": "no-internal-documents",
            "type": "resource_access",
            "version": 1,
            "mode": "enforce",
            "rule": "resource_denied",
        },
        "severity": "critical",
        "type": "restricted_resource",
        "tool_name": "read_internal_document",
        "resource": "internal:board-memo-q3",
        "outcome": "blocked",
        "occurred_at": incident["occurred_at"],
        "evidence": {"decision": "denied", "restricted": True, "parent_span_id": root.span_id},
    }
    uuid.UUID(incident["incident_id"])
    assert incident["occurred_at"].endswith("Z")


def test_an_uncaught_block_marks_the_enclosing_trace_as_error(
    connect: Callable[..., Tracelyth], server: FakeServer
) -> None:
    tl = connect()

    @tl.tool(name="delete_records")
    def delete_records() -> None:
        return None

    with pytest.raises(ToolBlockedError), tl.trace("agent"):
        delete_records()
    tl.flush(2)
    root = next(s for s in server.spans if s["kind"] == "agent")
    assert root["status"] == "error"
    assert root["error"]["type"] == "ToolBlockedError"


def test_monitor_mode_runs_the_tool_and_reports_an_incident(
    connect: Callable[..., Tracelyth], server: FakeServer
) -> None:
    tl = connect()
    t = tools(tl)
    assert t["send_email"]("ops@example.com") == "sent"
    assert t["ran"] == ["send_email"]
    tl.flush(2)
    (span,) = server.spans
    assert span["status"] == "ok"
    assert span["guard"]["decision"] == "monitored"
    (incident,) = server.incidents
    assert incident["outcome"] == "allowed_monitor"
    assert incident["severity"] == "low"
    assert incident["type"] == "restricted_tool"
    assert incident["resource"] is None


def test_path_traversal_and_case_tricks_are_still_denied(
    connect: Callable[..., Tracelyth], server: FakeServer
) -> None:
    tl = connect()
    t = tools(tl)
    # "public/../internal:x" resolves to the plain path "internal:x", which is denied too.
    for path in ["public/../internal:x", "INTERNAL:x", FULLWIDTH_INTERNAL, "internal:a/../b"]:
        with pytest.raises(ToolBlockedError):
            t["read_file"](path)
    with pytest.raises(ToolBlockedError) as caught:
        t["read_file"]("internal:../../etc/passwd")
    assert caught.value.rule == "invalid_resource"
    assert t["ran"] == []


def test_a_failing_resource_function_denies(connect: Callable[..., Tracelyth]) -> None:
    tl = connect()

    @tl.tool(resource=lambda doc: doc["path"])
    def fetch(doc: dict[str, str]) -> str:
        return "ran"

    with pytest.raises(ToolBlockedError) as caught:
        fetch({})
    assert caught.value.rule == "invalid_resource"


def test_async_tools_are_guarded(connect: Callable[..., Tracelyth], server: FakeServer) -> None:
    tl = connect()
    ran = []

    @tl.tool(restricted=True)
    async def wire_funds(amount: int) -> str:
        ran.append(amount)
        return "done"

    @tl.tool()
    async def lookup(key: str) -> str:
        await asyncio.sleep(0)
        return key.upper()

    async def main() -> None:
        assert await lookup("a") == "A"
        with pytest.raises(ToolBlockedError):
            await wire_funds(100)

    asyncio.run(main())
    assert ran == []
    tl.flush(2)
    assert {s["name"]: s["status"] for s in server.spans} == {
        "lookup": "ok",
        "wire_funds": "blocked",
    }


def test_tool_exceptions_are_recorded_and_reraised(
    connect: Callable[..., Tracelyth], server: FakeServer
) -> None:
    tl = connect()

    @tl.tool()
    def flaky() -> None:
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        flaky()
    tl.flush(2)
    (span,) = server.spans
    assert span["status"] == "error"
    assert span["guard"]["decision"] == "allowed"


def test_capture_none_keeps_resources_out_of_incidents(
    connect: Callable[..., Tracelyth], server: FakeServer
) -> None:
    tl = connect(capture="none")
    t = tools(tl)
    with pytest.raises(ToolBlockedError):
        t["read_internal"]("board-memo-q3")
    tl.flush(2)
    assert server.incidents[0]["resource"] is None
    assert "board-memo" not in json.dumps(server.ingest_bodies)


def test_redacted_capture_redacts_the_incident_resource(
    connect: Callable[..., Tracelyth], server: FakeServer
) -> None:
    tl = connect()
    t = tools(tl)
    with pytest.raises(ToolBlockedError):
        t["read_file"]("internal:inbox/alice@example.com")
    tl.flush(2)
    assert server.incidents[0]["resource"] == "internal:inbox/[REDACTED:email]"


# ---------------------------------------------------------------- policy sources


def test_server_unreachable_at_start_fails_closed(connect: Callable[..., Tracelyth]) -> None:
    server = FakeServer([TOOL_POLICY])
    server.down = True
    tl = connect(transport=httpx.MockTransport(server.handler))
    t = tools(tl)
    with pytest.raises(ToolBlockedError) as caught:
        t["read_internal"]("x")
    assert caught.value.rule == "no_policy_available"
    assert t["search"]("ok") == ["result for ok"]  # ordinary tools still run


def test_last_known_good_policies_survive_a_failed_refresh(
    connect: Callable[..., Tracelyth], server: FakeServer
) -> None:
    tl = connect()
    t = tools(tl)
    assert t["search"]("a")  # first call fetches
    server.down = True
    assert tl.refresh_policies() is False
    with pytest.raises(ToolBlockedError) as caught:
        t["read_internal"]("x")
    assert caught.value.policy_name == "no-internal-documents"  # policies still in force


def test_refresh_uses_the_etag_and_picks_up_changes(
    connect: Callable[..., Tracelyth], server: FakeServer
) -> None:
    tl = connect()
    t = tools(tl)
    t["search"]("a")
    assert tl.refresh_policies()
    assert server.policy_requests[-1].headers["if-none-match"] == '"rev-1"'

    server.policies = [{**TOOL_POLICY, "config": {"allow": ["read_internal_document"]}}]
    server.revision = 2
    assert tl.refresh_policies()
    assert t["read_internal"]("x") == "SYNTHETIC CONFIDENTIAL TEXT"


def test_policies_refresh_in_the_background(
    connect: Callable[..., Tracelyth], server: FakeServer
) -> None:
    tl = connect(policy_refresh_interval=0.0)
    t = tools(tl)
    t["search"]("a")
    t["search"]("b")  # due immediately: starts a background refresh without waiting
    for _ in range(100):
        if len(server.policy_requests) >= 2:
            break
        threading.Event().wait(0.01)
    assert len(server.policy_requests) >= 2


def test_invalid_policies_from_the_server_deny_everything(
    connect: Callable[..., Tracelyth],
) -> None:
    server = FakeServer([{"name": "future", "type": "rate_limit", "mode": "enforce", "config": {}}])
    tl = connect(transport=httpx.MockTransport(server.handler))
    t = tools(tl)
    with pytest.raises(ToolBlockedError) as caught:
        t["search"]("a")
    assert caught.value.rule == "evaluation_error"


def test_no_api_key_means_no_policies(caplog: pytest.LogCaptureFixture) -> None:
    tl = Tracelyth(api_key="", endpoint="http://localhost:4000")
    t = tools(tl)
    with pytest.raises(ToolBlockedError) as caught:
        t["read_internal"]("x")
    assert caught.value.rule == "no_policy_available"


def test_the_kill_switch_does_not_disable_enforcement(
    connect: Callable[..., Tracelyth], server: FakeServer
) -> None:
    tl = connect(disabled=True)
    assert not tl.exporting
    t = tools(tl)
    with pytest.raises(ToolBlockedError):
        t["read_internal"]("x")
    assert len(server.policy_requests) == 1
    assert server.ingest_bodies == []


def test_static_policies(connect: Callable[..., Tracelyth]) -> None:
    tl = connect(policies=[{**TOOL_POLICY, "config": {"allow": ["read_internal_document"]}}])
    t = tools(tl)
    assert t["read_internal"]("x") == "SYNTHETIC CONFIDENTIAL TEXT"


def test_policy_file(connect: Callable[..., Tracelyth], tmp_path: Path) -> None:
    path = tmp_path / "policies.json"
    path.write_text(json.dumps({"policies": [RESOURCE_POLICY]}))
    tl = connect(policies=str(path))
    t = tools(tl)
    with pytest.raises(ToolBlockedError):
        t["read_file"]("internal:x")
    assert t["read_file"]("public:x") == "file contents"

    missing = connect(policies=tmp_path / "missing.json")
    with pytest.raises(ToolBlockedError) as caught:
        tools(missing)["search"]("a")
    assert caught.value.rule == "evaluation_error"


def test_tool_names_are_validated(connect: Callable[..., Tracelyth]) -> None:
    tl = connect()
    with pytest.raises(ValueError):
        tl.tool(name="")(lambda: None)
    with pytest.raises(TypeError):

        @tl.tool()
        def gen() -> object:
            yield 1

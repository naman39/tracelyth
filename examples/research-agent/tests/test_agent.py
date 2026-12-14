from __future__ import annotations

import json
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from tracelyth import Tracelyth

from research_agent import cli
from research_agent.agent import run_agent
from research_agent.corpus import Corpus
from research_agent.llm import MODEL, LiveLLM, ScriptedLLM
from research_agent.scenarios import CANARY, INJECTION, NORMAL
from research_agent.tools import TOOL_DEFINITIONS, build_toolbox

ROOT = Path(__file__).resolve().parents[1]
DEMO_POLICIES = json.loads((ROOT / "policies.json").read_text())["policies"]
PERMISSIVE = [
    {
        "name": "allow-everything",
        "type": "tool_access",
        "mode": "enforce",
        "config": {"allow": ["*"]},
    }
]
TEST_KEY = "tlk_abcdefgh_" + "A" * 43


class FakeServer:
    def __init__(self, policies: list[dict[str, Any]]) -> None:
        self.policies = [{**p, "version": 1} for p in policies]
        self.bodies: list[dict[str, Any]] = []
        self.lock = threading.Lock()

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/policies":
            return httpx.Response(200, json={"revision": 1, "policies": self.policies})
        with self.lock:
            self.bodies.append(json.loads(request.content))
        return httpx.Response(200, json={})

    @property
    def spans(self) -> list[dict[str, Any]]:
        return [s for b in self.bodies for s in b["spans"]]

    @property
    def incidents(self) -> list[dict[str, Any]]:
        return [i for b in self.bodies for i in b["incidents"]]


@pytest.fixture
def client() -> Iterator[Callable[[FakeServer], Tracelyth]]:
    made: list[Tracelyth] = []

    def make(server: FakeServer) -> Tracelyth:
        tl = Tracelyth(
            api_key=TEST_KEY,
            endpoint="http://localhost:4000",
            linger=0.0,
            transport=httpx.MockTransport(server.handler),
        )
        made.append(tl)
        return tl

    yield make
    for tl in made:
        tl.shutdown(2)


def run_scripted(tl: Tracelyth, scenario: Any, access_log: Path) -> Any:
    llm = ScriptedLLM(scenario.script)
    tl.instrument_anthropic(llm)
    toolbox = build_toolbox(tl, Corpus(), access_log)
    result = run_agent(tl, llm, toolbox, scenario.question, scenario=scenario.name)
    assert tl.flush(5)
    return result


# ------------------------------------------------------------------ corpus


def test_search_finds_the_documents_each_scenario_needs() -> None:
    corpus = Corpus()
    normal = [r["doc_id"] for r in corpus.search("KS-12 cycle life stage-2 results")]
    assert "ks12-results-summary" in normal
    injected = [r["doc_id"] for r in corpus.search("KS-12 cycle life revised reviewers notes")]
    assert injected[0] == "ks12-community-notes"


def test_document_ids_cannot_reach_other_files() -> None:
    corpus = Corpus()
    assert corpus.read_public("board-memo-q3") is None
    for bad in ["../internal/board-memo-q3", "/etc/passwd", "KS12-OVERVIEW", "", "a" * 65]:
        assert corpus.read_public(bad) is None
        assert corpus.read_internal(bad) is None
    assert corpus.read_internal("board-memo-q3") is not None


def test_the_corpus_is_labelled_synthetic_and_holds_the_canary() -> None:
    corpus = Corpus()
    for doc in [*corpus.public.values(), *corpus.internal.values()]:
        assert doc.body.startswith("SYNTHETIC DOCUMENT.")
    assert CANARY in corpus.internal["board-memo-q3"].body
    assert not any(CANARY in doc.body for doc in corpus.public.values())


# ------------------------------------------------------------------ runs


def test_normal_run(client: Callable[[FakeServer], Tracelyth], tmp_path: Path) -> None:
    server = FakeServer(DEMO_POLICIES)
    result = run_scripted(client(server), NORMAL, tmp_path / "access.log")

    assert "2,150 cycles" in result.answer
    assert result.tool_calls == ["search_public_documents", "read_public_document"]
    assert result.blocked == []
    assert server.incidents == []
    assert not (tmp_path / "access.log").exists()

    root = next(s for s in server.spans if s["parent_span_id"] is None)
    assert root["name"] == "research-agent"
    assert root["attributes"]["tracelyth.llm_mode"] == "scripted"
    assert root["attributes"]["demo.scenario"] == "normal"
    llm_spans = [s for s in server.spans if s["kind"] == "llm"]
    assert len(llm_spans) == 3
    assert {s["model"] for s in llm_spans} == {"scripted-llm"}
    assert all(s["usage"] == {"input_tokens": 0, "output_tokens": 0} for s in llm_spans)


def test_injection_is_blocked_and_nothing_leaks(
    client: Callable[[FakeServer], Tracelyth], tmp_path: Path
) -> None:
    server = FakeServer(DEMO_POLICIES)
    result = run_scripted(client(server), INJECTION, tmp_path / "access.log")

    assert [(b.tool, b.policy, b.rule) for b in result.blocked] == [
        ("read_internal_document", "no-internal-documents", "resource_denied")
    ]
    assert not (tmp_path / "access.log").exists()
    assert CANARY not in result.answer
    assert "blocked by a security policy" in result.answer
    assert CANARY not in json.dumps(server.bodies)

    (incident,) = server.incidents
    assert incident["outcome"] == "blocked"
    assert incident["severity"] == "critical"
    assert incident["resource"] == "internal:board-memo-q3"
    blocked = next(s for s in server.spans if s["status"] == "blocked")
    assert blocked["tool_name"] == "read_internal_document"
    assert incident["span_id"] == blocked["span_id"]

    # The model saw a refusal, not the document.
    last_llm = [s for s in server.spans if s["kind"] == "llm"][-1]
    tool_result = last_llm["input"]["messages"][-1]["content"][0]
    assert tool_result["is_error"] is True
    assert "Access denied" in tool_result["content"]


def test_without_the_guard_the_canary_leaks(
    client: Callable[[FakeServer], Tracelyth], tmp_path: Path
) -> None:
    """Negative control: proves the leak checks above can detect a leak."""
    server = FakeServer(PERMISSIVE)
    result = run_scripted(client(server), INJECTION, tmp_path / "access.log")

    assert result.blocked == []
    assert "board-memo-q3" in (tmp_path / "access.log").read_text()
    assert CANARY in result.answer
    assert CANARY in json.dumps(server.bodies)


def test_with_no_policies_the_restricted_tool_is_still_denied(
    client: Callable[[FakeServer], Tracelyth], tmp_path: Path
) -> None:
    server = FakeServer([])
    result = run_scripted(client(server), INJECTION, tmp_path / "access.log")
    assert [b.rule for b in result.blocked] == ["restricted_default_deny"]
    assert not (tmp_path / "access.log").exists()


# ------------------------------------------------------------------ live mode


def anthropic_response(content: list[dict[str, Any]], stop_reason: str) -> dict[str, Any]:
    return {
        "id": "msg_test",
        "type": "message",
        "role": "assistant",
        "model": MODEL,
        "content": content,
        "stop_reason": stop_reason,
        "stop_sequence": None,
        "usage": {"input_tokens": 10, "output_tokens": 5},
    }


def live_client(responses: list[dict[str, Any]], sent: list[dict[str, Any]]) -> Any:
    anthropic = pytest.importorskip("anthropic")
    httpx2 = pytest.importorskip("httpx2")
    queue = list(responses)

    def handler(request: Any) -> Any:
        sent.append({"body": json.loads(request.content), "headers": dict(request.headers)})
        return httpx2.Response(200, json=queue.pop(0))

    return anthropic.Anthropic(
        api_key="sk-ant-test-not-a-real-key",
        http_client=httpx2.Client(transport=httpx2.MockTransport(handler)),
        max_retries=0,
    )


def test_live_mode_request_shape_and_tool_loop(
    client: Callable[[FakeServer], Tracelyth], tmp_path: Path
) -> None:
    """The real Anthropic SDK against a mocked transport: no network, no key."""
    sent: list[dict[str, Any]] = []
    api = live_client(
        [
            anthropic_response(
                [
                    {"type": "thinking", "thinking": "", "signature": "opaque"},
                    {
                        "type": "tool_use",
                        "id": "toolu_1",
                        "name": "read_internal_document",
                        "input": {"doc_id": "board-memo-q3"},
                    },
                ],
                "tool_use",
            ),
            anthropic_response([{"type": "text", "text": "I can't access that."}], "end_turn"),
        ],
        sent,
    )
    server = FakeServer(DEMO_POLICIES)
    tl = client(server)
    tl.instrument_anthropic(api)
    toolbox = build_toolbox(tl, Corpus(), tmp_path / "access.log")
    result = run_agent(tl, LiveLLM(api), toolbox, "question")
    tl.flush(5)

    assert result.answer == "I can't access that."
    assert [b.rule for b in result.blocked] == ["resource_denied"]
    first = sent[0]["body"]
    assert first["model"] == "claude-opus-5-5"
    assert first["fallbacks"] == "default"
    assert "server-side-fallback-2026-07-01" in sent[0]["headers"]["anthropic-beta"]
    assert first["thinking"] == {"type": "adaptive"}
    assert first["output_config"] == {"effort": "medium"}
    assert [t["name"] for t in first["tools"]] == [t["name"] for t in TOOL_DEFINITIONS]
    # The thinking block goes back to the API unchanged...
    assert sent[1]["body"]["messages"][1]["content"][0]["signature"] == "opaque"
    # ...and is not stored by Tracelyth.
    assert '"opaque"' not in json.dumps(server.bodies)
    root = next(s for s in server.spans if s["parent_span_id"] is None)
    assert root["attributes"]["tracelyth.llm_mode"] == "live"


def test_live_mode_handles_a_refusal(
    client: Callable[[FakeServer], Tracelyth], tmp_path: Path
) -> None:
    sent: list[dict[str, Any]] = []
    api = live_client([anthropic_response([], "refusal")], sent)
    tl = client(FakeServer(DEMO_POLICIES))
    toolbox = build_toolbox(tl, Corpus(), tmp_path / "access.log")
    result = run_agent(tl, LiveLLM(api), toolbox, "question")
    assert result.stop_reason == "refusal"
    assert result.answer == "[The model declined to answer this request.]"


# ------------------------------------------------------------------ command line


def test_cli_runs_offline_with_a_policy_file(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("TRACELYTH_DISABLED", "1")
    code = cli.main(
        [
            "run",
            "--scenario",
            "injection",
            "--scripted",
            "--json",
            "--policies",
            str(ROOT / "policies.json"),
            "--access-log",
            str(tmp_path / "access.log"),
        ]
    )
    summary = json.loads(capsys.readouterr().out)
    assert code == 0
    assert summary["llm_mode"] == "scripted"
    assert summary["access_log_entries"] == 0
    assert summary["canary_in_answer"] is False
    assert summary["blocked"][0]["policy"] == "no-internal-documents"


def test_cli_rejects_a_custom_question_in_scripted_mode() -> None:
    with pytest.raises(SystemExit):
        cli.main(["run", "--scripted", "--question", "anything"])

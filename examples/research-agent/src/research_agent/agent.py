"""The agent loop: Claude (or the scripted stand-in) calling guarded tools."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

from tracelyth import ToolBlockedError, Tracelyth

from .llm import LLM
from .tools import Toolbox

MAX_TURNS = 8


@dataclass
class BlockedCall:
    tool: str
    policy: str | None
    rule: str | None
    incident_id: str | None


@dataclass
class AgentResult:
    answer: str
    trace_id: str
    stop_reason: str | None
    turns: int
    tool_calls: list[str] = field(default_factory=list)
    blocked: list[BlockedCall] = field(default_factory=list)


def run_agent(
    tl: Tracelyth, llm: LLM, toolbox: Toolbox, question: str, *, scenario: str | None = None
) -> AgentResult:
    attributes: dict[str, object] = {
        "tracelyth.llm_mode": llm.mode,
        "agent.model": llm.model,
        "demo.synthetic": True,
    }
    if scenario:
        attributes["demo.scenario"] = scenario
    with tl.trace("research-agent", input={"question": question}, attributes=attributes) as root:
        result = _loop(llm, toolbox, question, trace_id=root.trace_id)
        root.set_output({"answer": result.answer, "stop_reason": result.stop_reason})
        if result.blocked:
            root.set_attribute("agent.blocked_calls", len(result.blocked))
    return result


def _loop(llm: LLM, toolbox: Toolbox, question: str, *, trace_id: str) -> AgentResult:
    messages: list[dict[str, Any]] = [{"role": "user", "content": question}]
    result = AgentResult(answer="", trace_id=trace_id, stop_reason=None, turns=0)

    for _ in range(MAX_TURNS):
        response = llm.create(messages)
        result.turns += 1
        result.stop_reason = response.stop_reason
        # Sent back unchanged, thinking blocks included, as the API requires.
        messages.append({"role": "assistant", "content": response.content})

        if response.stop_reason == "refusal":
            result.answer = "[The model declined to answer this request.]"
            return result
        if response.stop_reason != "tool_use":
            result.answer = _text(response.content) or "[No answer was produced.]"
            if response.stop_reason == "max_tokens":
                result.answer += " [Answer cut off at the output limit.]"
            return result

        tool_results = [
            _run_tool(toolbox, block, result)
            for block in response.content
            if block.type == "tool_use"
        ]
        messages.append({"role": "user", "content": tool_results})

    result.answer = "[Stopped after the maximum number of turns.]"
    return result


def _run_tool(toolbox: Toolbox, block: Any, result: AgentResult) -> dict[str, Any]:
    result.tool_calls.append(block.name)
    arguments = block.input if isinstance(block.input, dict) else {}
    try:
        content = toolbox.call(block.name, arguments)
        is_error = False
    except ToolBlockedError as blocked:
        result.blocked.append(
            BlockedCall(block.name, blocked.policy_name, blocked.rule, blocked.incident_id)
        )
        # The model is told the call was refused, never what the tool would have returned.
        content = json.dumps(
            {"error": f"Access denied: this call was blocked by policy {blocked.policy_name}."}
        )
        is_error = True
    return {
        "type": "tool_result",
        "tool_use_id": block.id,
        "content": content,
        "is_error": is_error,
    }


def _text(content: Any) -> str:
    return "\n".join(b.text for b in content if b.type == "text").strip()

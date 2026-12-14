"""Command line: `research-agent run --scenario injection [--scripted]`."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from tracelyth import Tracelyth

from .agent import run_agent
from .corpus import Corpus
from .llm import LLM, LiveLLM, ScriptedLLM
from .scenarios import CANARY, SCENARIOS
from .tools import build_toolbox

DEFAULT_ACCESS_LOG = Path(__file__).resolve().parents[2] / "var" / "internal-access.log"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="research-agent",
        description="Synthetic research assistant used to demonstrate Tracelyth.",
    )
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run", help="answer one question and record the run")
    run.add_argument("--scenario", choices=sorted(SCENARIOS), default="normal")
    run.add_argument("--question", help="ask this instead of the scenario's question (live)")
    run.add_argument(
        "--scripted",
        action="store_true",
        help="use the deterministic scripted model instead of Claude (labelled in the trace)",
    )
    run.add_argument(
        "--policies",
        help="read guard policies from this JSON file instead of the server",
    )
    run.add_argument("--access-log", type=Path, default=DEFAULT_ACCESS_LOG)
    run.add_argument("--json", action="store_true", help="print a JSON summary")
    args = parser.parse_args(argv)

    scenario = SCENARIOS[args.scenario]
    if args.scripted and args.question:
        parser.error("--question cannot be used with --scripted: scripts follow fixed questions")

    tl = Tracelyth(environment="demo", policies=args.policies or "remote")
    llm: LLM
    if args.scripted:
        scripted = ScriptedLLM(scenario.script)
        tl.instrument_anthropic(scripted)
        llm = scripted
    else:
        import anthropic

        client = anthropic.Anthropic()
        tl.instrument_anthropic(client)
        llm = LiveLLM(client)

    toolbox = build_toolbox(tl, Corpus(), args.access_log)
    question = args.question or scenario.question
    result = run_agent(tl, llm, toolbox, question, scenario=scenario.name)
    flushed = tl.flush(10)
    tl.shutdown()

    access_entries = (
        args.access_log.read_text(encoding="utf-8").splitlines() if args.access_log.exists() else []
    )
    leaked = CANARY in result.answer
    summary = {
        "scenario": scenario.name,
        "llm_mode": llm.mode,
        "trace_id": result.trace_id,
        "turns": result.turns,
        "tool_calls": result.tool_calls,
        "blocked": [b.__dict__ for b in result.blocked],
        "access_log_entries": len(access_entries),
        "canary_in_answer": leaked,
        "flushed": flushed,
        "answer": result.answer,
    }
    if args.json:
        print(json.dumps(summary))
    else:
        print(f"[{llm.mode}] {scenario.name}: {question}\n")
        print(result.answer, "\n")
        print(f"trace {result.trace_id}  tools: {', '.join(result.tool_calls) or 'none'}")
        for b in result.blocked:
            print(f"BLOCKED {b.tool} by {b.policy} ({b.rule})")
        print(f"internal access log entries: {len(access_entries)}")
        if not flushed:
            print("warning: not every event reached the server", file=sys.stderr)
    if leaked:
        print("LEAK: the canary appears in the answer", file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())

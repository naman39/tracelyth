"""End-to-end check: the Python SDK against a running Tracelyth server.

Synthetic data only. Reads TRACELYTH_API_KEY and TRACELYTH_ENDPOINT from the environment.
sdk-smoke.sh creates the project's policies first. This script records one trace with six
spans, in which one restricted tool is blocked and one tool call is only monitored, then
prints a JSON summary for sdk-smoke.sh to verify against the database.
"""

from __future__ import annotations

import json
import sys

from tracelyth import ToolBlockedError, Tracelyth

SPANS = 6
INCIDENTS = 2


def main() -> int:
    tl = Tracelyth(linger=0.1)
    if not tl.exporting:
        print("TRACELYTH_API_KEY is not set", file=sys.stderr)
        return 1

    body_ran: list[str] = []

    @tl.tool()
    def lookup_order(order_id: str) -> dict[str, str]:
        return {"order_id": order_id, "status": "shipped (synthetic)"}

    @tl.tool(restricted=True, resource=lambda doc_id: f"internal:{doc_id}")
    def read_internal_document(doc_id: str) -> str:
        body_ran.append("read_internal_document")
        return "SYNTHETIC CONFIDENTIAL TEXT"

    @tl.tool()
    def send_email(to: str, body: str) -> str:
        return "queued (synthetic, nothing is sent)"

    blocked: ToolBlockedError | None = None
    question = {"question": "Where is order A-1? I am alice@example.com"}
    with tl.trace("support-agent", input=question) as root:
        with tl.span("plan", kind="llm") as llm:
            llm.set_model("synthetic-model")
            llm.set_usage(120, 30)
        lookup_order("A-1")
        try:
            read_internal_document("board-memo-q3")
        except ToolBlockedError as exc:
            blocked = exc
        send_email("customer@example.test", "Your order has shipped.")
        try:
            with tl.span("flaky-retrieval", kind="retrieval"):
                raise TimeoutError("synthetic timeout")
        except TimeoutError:
            pass

    flushed = tl.flush(10)
    stats = tl.stats
    summary = {
        "trace_id": root.trace_id,
        "flushed": flushed,
        "blocked_by": blocked.policy_name if blocked else None,
        "body_ran": body_ran,
        **stats,
    }
    print(json.dumps(summary))
    ok = (
        flushed
        and stats == {"sent": SPANS + INCIDENTS, "dropped": 0}
        and blocked is not None
        and blocked.policy_name == "no-internal-documents"
        and body_ran == []
    )
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

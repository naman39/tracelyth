"""End-to-end check: the Python SDK against a running Tracelyth server.

Synthetic data only. Reads TRACELYTH_API_KEY and TRACELYTH_ENDPOINT from the environment,
records one trace with four spans, and prints a JSON summary for sdk-smoke.sh to verify.
"""

from __future__ import annotations

import json
import sys

from tracelyth import Tracelyth


def main() -> int:
    tl = Tracelyth(linger=0.1)
    if not tl.exporting:
        print("TRACELYTH_API_KEY is not set", file=sys.stderr)
        return 1

    @tl.span("lookup_order", kind="tool")
    def lookup_order(order_id: str) -> dict[str, str]:
        return {"order_id": order_id, "status": "shipped (synthetic)"}

    question = {"question": "Where is order A-1? I am alice@example.com"}
    with tl.trace("support-agent", input=question) as root:
        with tl.span("plan", kind="llm") as llm:
            llm.set_model("synthetic-model")
            llm.set_usage(120, 30)
        lookup_order("A-1")
        try:
            with tl.span("flaky-retrieval", kind="retrieval"):
                raise TimeoutError("synthetic timeout")
        except TimeoutError:
            pass

    flushed = tl.flush(10)
    stats = tl.stats
    print(json.dumps({"trace_id": root.trace_id, "flushed": flushed, **stats}))
    return 0 if flushed and stats == {"sent": 4, "dropped": 0} else 1


if __name__ == "__main__":
    sys.exit(main())

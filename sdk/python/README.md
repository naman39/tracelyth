# Tracelyth Python SDK

Records what an AI agent does (agent runs, model calls, tool calls, retrievals) and sends
it to a Tracelyth server. Python 3.10+. Its only runtime dependency is `httpx`.

It also **guards tools**: policies are checked before a decorated tool runs, and a denied
call raises `ToolBlockedError` without running the tool.

Status: tracing, export and guarded tools are built (Phases 3 and 4).

## Quick start

```python
from tracelyth import Tracelyth

tl = Tracelyth()  # reads TRACELYTH_API_KEY and TRACELYTH_ENDPOINT


@tl.span("lookup_order", kind="tool")
def lookup_order(order_id: str) -> dict[str, str]:
    return {"order_id": order_id, "status": "shipped"}


with tl.trace("support-agent", input={"question": question}) as run:
    with tl.span("plan", kind="llm") as llm:
        llm.set_model("claude-opus-5-5")
        llm.set_usage(input_tokens=120, output_tokens=30)
    lookup_order("A-1")
```

`trace()` and `span()` work as `with` / `async with` blocks and as decorators on sync or
async functions. A decorated function's arguments and return value are recorded, subject
to the capture mode. Pass `capture_args=False` or `capture_result=False` to skip them.

### Anthropic

```python
import anthropic

client = tl.instrument_anthropic(anthropic.Anthropic())  # or AsyncAnthropic()
```

Every `client.messages.create(...)` call becomes an `llm` span. The span records the model,
token usage (prompt tokens include cache reads and writes, which also appear as attributes),
the stop reason, the tool names offered, the request messages and system prompt, and the
response's text and `tool_use` blocks.

`client.beta.messages.create(...)` is instrumented the same way.

Thinking blocks are recorded as `{"type": "thinking"}` with no text or signature, both in
responses and when an agent loop sends them back in a later request: Tracelyth does not
collect model reasoning. Calls made with `stream=True` are marked, but their output and usage
are not recorded.

## Guarded tools

```python
from tracelyth import ToolBlockedError


@tl.tool(restricted=True, resource=lambda doc_id: f"internal:{doc_id}")
def read_internal_document(doc_id: str) -> str:
    return load(doc_id)


try:
    text = read_internal_document("board-memo-q3")
except ToolBlockedError as blocked:
    text = f"Tool unavailable: blocked by policy {blocked.policy_name}"
```

Policies come from the server (`GET /v1/policies`) by default. They can also come from a
JSON file or a list (`Tracelyth(policies=...)`).

Enforcement fails closed:
- with no policies available, restricted tools are denied;
- a malformed policy set denies every guarded call;
- a resource that cannot be normalised is denied.

`TRACELYTH_DISABLED` turns off telemetry, not enforcement.

Policy types, patterns, resource normalisation and the decision order are covered in
[docs/sdk/policies.md](../../docs/sdk/policies.md).

## What is captured

| `capture=`             | Inputs and outputs                                       |
| ---------------------- | -------------------------------------------------------- |
| `"none"`               | nothing                                                  |
| `"metadata"`           | type and size only (for dicts, the key names)            |
| `"redacted"` (default) | content, with common secrets replaced by `[REDACTED:…]`  |
| `"full"`               | content as is                                            |

In `"redacted"` mode the SDK redacts:
- emails;
- bearer tokens and JWTs;
- `sk-…`, `tlk_…`, AWS, GitHub and Slack keys;
- PEM private keys;
- card numbers that pass a Luhn check;
- any value under a key that looks sensitive (`password`, `token`, `api_key`, `cookie`, …).

Add your own patterns with `redact_patterns=[r"EMP-\d{6}"]`.

Pattern matching cannot recognise every secret. For data that must never leave the process,
use `"metadata"` or `"none"`.

Values are bounded before they are queued:
- nesting is limited to 8 levels;
- strings are cut at 8,192 characters;
- containers are cut at 200 items;
- one input or output is limited to about 200 KB;
- a span has at most 64 attributes.

## Failure behaviour

Telemetry fails open. Spans go into a bounded in-memory queue (2,048 events by default). A
background thread sends them in batches to `POST /v1/ingest`.

- **Retries.** Network errors, `429` and `5xx` are retried up to three times with backoff,
  following `Retry-After` up to 30 s. Other `4xx` responses are not retried.
- **Dropped telemetry.** If the queue is full or every retry fails, the telemetry is dropped,
  counted in `tl.stats`, and reported in one warning per cause on the `tracelyth` logger.
  Payloads and keys are never logged.
- **Missing API key.** Export is disabled with a warning. Spans and context still work.
- **Disabling.** `TRACELYTH_DISABLED=true` turns export off.
- **Endpoint.** It must use `https` unless it is `localhost`. `allow_insecure=True` overrides
  this.
- **Shutdown.** `tl.flush()` waits for the queue to drain. `tl.shutdown()` runs automatically
  at interpreter exit.

## Threads

Context variables follow `async` tasks automatically. For threads, wrap the callable so it
keeps the parent span:

```python
pool.submit(tl.wrap_context(work), item)
```

## Development

```bash
uv sync
uv run pytest
uv run ruff check . && uv run ruff format --check . && uv run mypy
```

`scripts/e2e/sdk-smoke.sh` runs the SDK against a real server and database. CI runs it.

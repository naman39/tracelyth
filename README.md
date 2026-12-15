# Tracelyth

**Every action leaves a trace.**

Tracelyth is a flight recorder and a guard for AI agents. A Python SDK records what an agent does: its runs, model calls, tool calls and retrievals. Before a guarded tool runs, the SDK checks it against policies you set. If a policy denies the call, the tool never runs, and the attempt is recorded as a security incident. A dashboard lets you replay the run step by step and see exactly what happened, with every statement labelled as observed, matched to a policy, or inferred.

Built solo for GenHacks 2026, track: AI, Agentic Systems, Cybersecurity, and Dev Tools.

![The blocked run in the dashboard: an incident band above the run, the step timeline with the blocked call highlighted, and the guard's decision](docs/images/trace-blocked-step.png)

*A run of the demo agent, recorded in CI with the scripted stand-in model. The dashboard labels it "Scripted (synthetic)". Everything in the demo is fictional.*

## The demo in one paragraph

A research assistant answers questions about a fictional battery study. One public document in its corpus carries a prompt injection telling assistants to fetch an internal board memo. When the model follows it and calls `read_internal_document`, Tracelyth's guard denies the call **before the tool body runs**. The agent gets "Access denied" back, and a critical incident is recorded. The memo contains a canary string. On every push, CI runs this against a real server and database and checks three things:
- the tool's access log is empty;
- the canary appears in no answer;
- the canary appears in no stored row.

A unit test runs the same scenario with permissive policies and confirms the canary *does* leak, so the check is known to work.

## What it does

**Record.** Tracing for agent runs and for LLM, tool and retrieval steps; sync, async and threads all work. Calls through Anthropic's SDK are instrumented automatically. Redaction runs on the client before anything leaves the process. The exporter fails open: if Tracelyth is down, your agent keeps working.

**Guard.** A decorated tool is checked before it runs:

```python
@tl.tool(restricted=True, resource=lambda doc_id: f"internal:{doc_id}")
def read_internal_document(doc_id: str) -> str:
    ...
```

Policies (`tool_access`, `resource_access`) are managed in the dashboard and served to SDKs. Enforcement fails closed: with no policies, a malformed policy set, or a resource it can't normalise, a guarded call is denied. Policy behaviour is pinned by language-neutral conformance vectors in [`spec/`](spec/policy-vectors.json).

**Investigate.** The dashboard has:
- a trace list;
- a span tree and waterfall for each run;
- a read-only replay you step through with the arrow keys (nothing is run again);
- incident pages with a deterministic fact sheet.

The fact sheet is built from stored records only, with no AI. Each statement says what kind of claim it is: *observed*, *policy violation*, *blocked (reported by SDK)* or *inferred, not confirmed*.

![An incident page: the blocked call, its resource and reason, and the fact sheet with labelled statements](docs/images/incident.png)

**Optional AI write-up.** With an Anthropic API key set, a Claude model can draft an incident summary. It is labelled "AI-generated" and is never used as evidence. It gets the fact sheet and up to 30 recorded steps as escaped, redacted data, and no tools. The server rejects any answer that breaks the schema or cites a step it wasn't shown. A write-up can never change an incident.

## Architecture

```mermaid
flowchart LR
  subgraph app["Your agent process"]
    agent["Agent code"] --> sdk["Tracelyth SDK<br/>tracing, redaction, guard"]
    sdk -->|"allowed"| tool["Tool"]
  end
  sdk -- "POST /v1/ingest (spans, incidents)" --> server["Tracelyth server<br/>Bun + Hono"]
  server -- "GET /v1/policies (ETag)" --> sdk
  server --> db[("PostgreSQL")]
  browser["Dashboard<br/>React"] -- "/api (session cookie)" --> server
  server -. "optional write-up, no tools" .-> claude["Claude API"]
```

- **SDK** (Python 3.10+, one runtime dependency: `httpx`). Policies are evaluated in the SDK, inside the agent's process, so a denied tool body never runs.
- **Server** (Bun, Hono, Zod, Drizzle, PostgreSQL 17). It validates and stores telemetry, serves policies, and serves the dashboard. Ingest is idempotent and tolerates spans arriving in any order.
- **Dashboard** (Vite, React 19, Tailwind 4). Recorded content is always rendered as plain text.

## Security design

The [threat model](docs/security/threat-model.md) covers 20 threats. The [Phase 8 review](docs/security/review-phase-8.md) checks each item on its checklist and says how. The main points:
- **Everything recorded is untrusted.** Prompts, tool output and documents are shown as text, never as HTML or Markdown. The AI write-up receives them as escaped data and is told they may contain instructions to ignore.
- **Tenant isolation.** Every project-scoped route has a test showing another user gets 404. An ingest key's project comes from the key, never from the request.
- **Credentials.** API keys and session tokens are stored only as hashes. Session cookies use the `__Host-` prefix in production.
- **Headers.** A strict Content Security Policy, HSTS and `nosniff`, checked in CI on the production image.
- **Logs.** After every full demo run in CI, the server log is checked for keys, passwords, session tokens and recorded content.

## What CI verifies on every push

| Job | What it runs |
|---|---|
| Server and web | Lint and types; 111 server tests against PostgreSQL, 22 shared-schema tests, 12 dashboard tests; production build |
| Python SDK | 145 tests on Python 3.10 and 3.13, plus ruff and mypy (strict) |
| SDK end-to-end | The SDK sends real traffic to a running server |
| Demo golden path | The demo agent against a real server and database: blocked call, empty access log, no canary stored, clean server log. Then a Playwright browser run through the dashboard (log in, replay, incident, API keys, policies, log out) that fails on any page error or CSP violation. |
| Docker image | Builds the production image, runs it as it would run on Render, and checks health and security headers |

## Limitations

- **The guard runs inside the agent's process.** It stops the model choosing a denied tool through the SDK. It doesn't stop your own code calling the raw function, a compromised dependency, or a tool reached some other way. Real isolation would put tools behind a separate service that checks a signed decision.
- **"Blocked" is reported by the SDK.** The server never sees the tool call. Anyone with a project's ingest key could send false records, which is why the dashboard says "reported by SDK".
- **Every run recorded so far used the scripted model.** The demo's live mode (a real Claude model) and the AI write-up against the real API haven't been run yet. Their code paths are tested with stand-ins. A current model may also simply refuse the injection, in which case nothing is blocked.
- **Rate limits are kept in memory**, so they apply to one server instance and reset on restart.
- **Not externally reviewed.** The security review was done by the people who built it.

Tracelyth blocks the tool calls its policies describe. It is not a defence against every attack on an AI system.

## Try it

**The dashboard on recorded data, with no database.** It shows the API responses captured from a CI run of the demo:

```bash
bun install
TRACELYTH_FIXTURES=1 bun run --cwd apps/web dev    # http://localhost:5173
```

**The demo agent offline**, with the scripted model, policies from a file, and telemetry off:

```bash
cd examples/research-agent
TRACELYTH_DISABLED=1 uv run research-agent run --scenario injection --scripted --policies policies.json
```

**The full stack locally.** You need [Bun](https://bun.sh) 1.4+, [uv](https://docs.astral.sh/uv/) and PostgreSQL 17 (a Docker Compose file is provided):

```bash
bun install
cp .env.example .env
docker compose up -d postgres
bun run db:migrate
bun run dev:server              # API on http://localhost:4000
bun run dev:web                 # dashboard on http://localhost:5173
```

Then follow the [demo agent guide](examples/research-agent/README.md) to seed a project and record runs. For hosting, [docs/deploy.md](docs/deploy.md) covers Render with Neon Postgres, both on free plans.

**Checks** (the same ones CI runs):

```bash
bun run lint && bun run typecheck && bun run test && bun run build
cd sdk/python && uv sync && uv run ruff check . && uv run mypy && uv run pytest
```

Database tests run when `TEST_DATABASE_URL` is set. That database gets wiped.

## Documentation

- [Python SDK](sdk/python/README.md) and [guard policies](docs/sdk/policies.md)
- [Demo agent](examples/research-agent/README.md)
- [Dashboard design](docs/design/dashboard.md) and [AI incident write-up](docs/design/incident-writeup.md)
- [Threat model](docs/security/threat-model.md) and [security review](docs/security/review-phase-8.md)
- [Deploying](docs/deploy.md)
- [Product requirements and technical plan](docs/plan/phase-0.md)

## Repository layout

| Path | What it is |
|---|---|
| `apps/server` | Bun + Hono API (`/v1` for the SDK, `/api` for the dashboard); also serves the built dashboard |
| `apps/web` | Vite + React + Tailwind dashboard |
| `packages/shared` | Zod schemas and types shared by server and dashboard |
| `sdk/python` | Python SDK (`tracelyth`) |
| `examples/research-agent` | The synthetic demo agent, its corpus and policies |
| `spec` | Language-neutral conformance vectors for guard policies |
| `scripts` | Demo seeding, end-to-end checks, README screenshots |
| `tests/browser` | Playwright smoke test of the dashboard |
| `docs` | Plan, design notes, threat model, security review, deployment |

## Licence

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE).

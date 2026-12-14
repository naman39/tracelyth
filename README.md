# Tracelyth

**Every action leaves a trace.**

Tracelyth is a security-first observability platform for AI agents: a flight recorder that captures the observable execution of an agent, enforces explicitly configured security policies on instrumented tools, and supports read-only incident investigation.

Built for GenHacks 2026, track: AI, Agentic Systems, Cybersecurity, and Dev Tools.

## Status

**Phases 1–8 complete** (the demo agent was built before the dashboard, as planned). Working today:

- Accounts: invite-gated sign-up, log-in, log-out, server-side sessions.
- Projects and project API keys (create, list, revoke; keys stored only as hashes).
- `POST /v1/ingest`: authenticated, validated, idempotent and order-tolerant storage of spans and security incidents, with per-trace aggregates.
- [Python SDK](sdk/python/README.md):
  - tracing of agent runs and of LLM, tool and retrieval steps (sync, async and threads);
  - client-side redaction and capture modes;
  - a background exporter that fails open;
  - instrumentation for Anthropic `messages.create` and `beta.messages.create`.
- [Guard policies](docs/sdk/policies.md):
  - `tool_access` and `resource_access` policies, managed through the API and served to SDKs by `GET /v1/policies` with ETags;
  - `@tl.tool` checks them before a tool runs, blocking with `ToolBlockedError` and reporting incidents;
  - enforcement fails closed;
  - behaviour is pinned by [`spec/policy-vectors.json`](spec/policy-vectors.json).
- [Demo agent](examples/research-agent/README.md), all synthetic:
  - a Claude research assistant over a fictional corpus that contains one prompt-injected document;
  - a scripted mode, labelled in every trace, for CI and as a fallback;
  - a golden-path test in CI that proves the injected request is blocked and the canary is stored nowhere.

- Dashboard ([design notes](docs/design/dashboard.md)):
  - sign-up and log-in, projects, API keys (shown once) and policies (enable, disable, block or flag, add as JSON);
  - a trace list with filters, and a trace page with a span tree and waterfall, an inspector, and a read-only replay (step with the arrow keys);
  - an incident list, and an incident page with a deterministic fact sheet in which each statement is labelled as observed, policy violation, blocked (reported by SDK) or inferred;
  - recorded content is always shown as plain text, and scripted runs are labelled as synthetic.

- [AI incident write-up](docs/design/incident-writeup.md), optional and labelled "AI-generated":
  - a Claude model reads the fact sheet and up to 30 recorded steps, sent as escaped, redacted data, with no tools;
  - the server rejects any answer that breaks the schema or cites a step it wasn't shown, and a write-up can never change an incident;
  - it is off unless `ANTHROPIC_API_KEY` is set. It has been tested with a scripted stand-in model, not yet against the real API.

- Testing and review:
  - a browser test drives the built dashboard in CI (log in, investigate, keys, policies, log out);
  - the golden path also checks that the server log holds no keys, passwords, session tokens or recorded content;
  - a [security review](docs/security/review-phase-8.md) against the threat model's checklist.
- Deployment: [Render (Docker) with Neon Postgres](docs/deploy.md), both on free plans, described in [`render.yaml`](render.yaml). A public instance is not up yet; deploying needs your accounts.

- [Phase 0: product requirements and technical plan](docs/plan/phase-0.md)
- [Threat model](docs/security/threat-model.md) and [Phase 8 security review](docs/security/review-phase-8.md)
- [Deploying](docs/deploy.md)

## Repository layout

| Path | What it is |
|---|---|
| `apps/server` | Bun + Hono API (`/v1` for the SDK, `/api` for the dashboard). Also serves the built dashboard. Drizzle schema and migrations live in `src/db` and `drizzle/`. |
| `apps/web` | Vite + React + Tailwind dashboard. `TRACELYTH_FIXTURES=1 bun run dev` runs it on recorded demo data, without a database |
| `packages/shared` | Zod schemas and types shared by server and web |
| `sdk/python` | Python SDK (`tracelyth`) |
| `examples/research-agent` | Synthetic demo agent, corpus and policies |
| `scripts/demo` | `seed.sh`: creates the demo project, API key and policies on a server |
| `scripts/e2e` | End-to-end checks against a real server and database (run in CI): SDK smoke test and demo golden path |
| `tests/browser` | Playwright smoke test of the dashboard, run by the golden path in CI |
| `spec` | Language-neutral conformance vectors for guard policies |
| `docs` | Plan, threat model, later API and SDK docs |

## Local development

Requirements: [Bun](https://bun.sh) 1.4+, [uv](https://docs.astral.sh/uv/), and PostgreSQL 17 (Docker Compose file provided, or any local install).

```bash
bun install
cp .env.example .env
docker compose up -d postgres   # or point DATABASE_URL / TEST_DATABASE_URL at your own Postgres
bun run db:migrate
bun run dev:server              # API on http://localhost:4000
bun run dev:web                 # dashboard on http://localhost:5173 (proxies the API)
```

Checks (the same ones CI runs):

```bash
bun run lint
bun run typecheck
bun run test                    # database tests run when TEST_DATABASE_URL is set; it gets wiped
bun run build
cd sdk/python && uv sync && uv run ruff check . && uv run mypy && uv run pytest
```

After changing `apps/server/src/db/schema.ts`, run `bun run db:generate` and commit the new migration. CI fails if the schema and migrations disagree.

## Licence

[Apache License 2.0](LICENSE), for the server, dashboard, SDK and demo. See [NOTICE](NOTICE).

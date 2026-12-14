# Tracelyth

**Every action leaves a trace.**

Tracelyth is a security-first observability platform for AI agents: a flight recorder that captures the observable execution of an agent, enforces explicitly configured security policies on instrumented tools, and supports read-only incident investigation.

Built for GenHacks 2026, track: AI, Agentic Systems, Cybersecurity, and Dev Tools.

## Status

**Phase 1 (foundation) complete.** The project skeleton, database schema, CI and Docker image exist. No product features work yet: tracing, the SDK, policy enforcement and the dashboard are built in Phases 2–7.

- [Phase 0: product requirements and technical plan](docs/plan/phase-0.md)
- [Threat model](docs/security/threat-model.md)

## Repository layout

| Path | What it is |
|---|---|
| `apps/server` | Bun + Hono API (`/v1` for the SDK, `/api` for the dashboard). Also serves the built dashboard. Drizzle schema and migrations live in `src/db` and `drizzle/`. |
| `apps/web` | Vite + React + Tailwind dashboard |
| `packages/shared` | Zod schemas and types shared by server and web |
| `sdk/python` | Python SDK (`tracelyth`) |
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

Not yet chosen (decision D7 in the plan). Until a licence is added, no rights are granted to use this code.

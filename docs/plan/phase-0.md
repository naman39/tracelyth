# Tracelyth: Phase 0 product requirements and technical plan

**Status:** draft for approval · **Date:** 14 December 2026 · **Scope:** GenHacks 2026 MVP

> Nothing in this document is implemented yet. It is the plan. The README records what actually works.

---

## 1. Summary

Tracelyth records what an AI agent observably did. It enforces deterministic security policies on tools routed through its SDK wrapper. Afterwards, a developer can investigate a run without re-running anything.

The hackathon MVP proves one end-to-end story with real code:

1. A research agent reads a poisoned document.
2. The agent asks for a restricted tool.
3. The SDK blocks the call before the tool body runs.
4. The dashboard shows the trace, the policy decision and an incident whose claims link back to specific spans.

**Recommended stack:**

- **Server and dashboard:** a Bun + Hono API that also serves a Vite/React dashboard.
- **Database:** PostgreSQL via Drizzle.
- **SDK:** Python, with policy evaluation inside the agent process.
- **LLM:** Claude, for both the demo agent and the incident write-up.
- **Deployment:** one Docker image on a PaaS with managed Postgres.

---

## 2. Critical evaluation of the product

### Strengths

- **The demo tells a clear story.** In under three minutes, judges see a poisoned document, the attempted tool call, the block, and the evidence chain.
- **The honest framing is the pitch.** Tracelyth does not claim to detect prompt injection. Deterministic rules limit what an injected agent can do, and the trace proves what happened. That position is easy to explain and hard to argue with.
- **It fits your background:** backend work, Python, security and digital forensics.
- **It sets up the long-term ML path.** Every run produces labelled, structured execution data, which a future anomaly model would need.

### Weaknesses and risks

1. **The market is crowded, and the closest competitors are not the ones the brief lists.**
   - LangSmith, Langfuse, AgentOps, Phoenix and Helicone are mainly tracing tools.
   - The products closest to "policy enforcement linked to agent traces" are agent-security vendors. Examples include Invariant Labs, whose guardrails and trace tools were reportedly acquired by Snyk in 2025, plus Lakera, Protect AI, NVIDIA NeMo Guardrails, Guardrails AI, Zenity and Pillar Security.
   - I have not verified any of these products' current features. **Make no "unique" or "first" claim anywhere, including on Devpost, until that research is done.**
2. **The scope is about twice what fits in three days.** The estimates in §17 put P0 at about 35 hours and P0 + P1 at about 60. Three intensive days cover P0. P1 fits in the remaining days before 25 December only if nothing slips.
3. **Live-LLM demos are non-deterministic, and current models often resist obvious injections.** If the model ignores the poisoned document, there is no blocked call to show. The mitigation is in §14.
4. **"Blocked" is reported by the client.** The server never sees the tool call; it trusts the SDK's report. Anyone holding the ingest key could forge spans and incidents, so the UI must say "reported by SDK".
5. **The guard runs inside the agent's process.** It stops the *LLM* from choosing a restricted tool through the wrapper. It does not stop:
   - the developer's own code calling the raw function,
   - a compromised dependency,
   - a tool reached some other way.

   Real isolation means putting the tool behind a separate service that checks a signed decision. That is future work.
6. **The moat is thin at MVP stage.** An open SDK plus a dashboard can be copied. Defensibility would have to come from policy depth, the investigation workflow and, later, models trained on real telemetry, all of which need users first.

---

## 3. Weaknesses in the proposed architecture, and the fixes

| # | The brief proposes | Problem | Recommendation |
|---|---|---|---|
| A1 | `packages/policy-engine` in TypeScript | Enforcement has to happen inside the Python agent before the tool runs. A TypeScript engine cannot do that. The alternative, a synchronous call to the server, puts the API on the critical path of every tool call. An outage would then either block every tool or silently skip the guard. | Evaluate policies in the **Python SDK**. The server stores, validates, versions and serves them. JSON test vectors in `spec/` keep any future TypeScript evaluator in step. |
| A2 | Next.js plus a separate Hono API | Two things to deploy, CORS, cookie-domain setup and SSR that an authenticated dashboard does not need. | A **Vite + React SPA** built to static files and served by Hono: one image, one origin, no CORS. |
| A3 | Four ingest endpoints (traces, span batches, incidents, finalize) | More round trips, ordering problems, and a finalize call that can get lost. | One **`POST /v1/ingest`** batch carrying spans and incidents. A trace is complete when its root span arrives; there is no finalize call. |
| A4 | Data model without sessions, policy snapshots or receipt times | Incidents would point at policies that changed after the fact, and there would be no audit of when data arrived. | Add a `sessions` table, `policy_snapshot` on incidents, `received_at` everywhere, and `reported_by`. |
| A5 | A separate `packages/database` | Only the server touches the database. | Keep the DB code in `apps/server/src/db`. |
| A6 | Unspecified cost calculation | If the client supplies cost, the number cannot be trusted. | The **server** computes cost from token counts and its own price table. A model it has no price for shows as "unpriced", never as a guess. |
| A7 | A root `tests/integration` folder | Tests far from the code they cover tend to drift. | Keep tests next to the code. Root `tests/e2e` holds only the golden-path test and browser smoke tests. |
| A8 | "Detection of suspicious tool requests" | Heuristics give false positives. | Label these as **inferred risk**, never as violations. |
| A9 | "Deployxa" for deployment | I don't recognise this platform; it may be a typo. | Decide in §18 (D6). |

---

## 4. Top security risks

The full threat model is in [`docs/security/threat-model.md`](../security/threat-model.md). The ones most likely to sink the project:

1. **Cross-tenant data access (IDOR).** Every dashboard query must be scoped to a project the session can access, and every ingest write to the project the API key belongs to. Cross-tenant tests are P0.
2. **Stored XSS through telemetry.** Prompts, tool outputs and documents are attacker-controllable. The dashboard renders them only as text: no `dangerouslySetInnerHTML` and no markdown rendering of trace content.
3. **Prompt injection against the analysis LLM.** Recorded traces will contain injection attempts by design. The analysis model has no tools and no write path. Its output is schema-validated, and every span it cites must exist in that trace.
4. **Guard bypass.** Case tricks, Unicode look-alikes, path traversal and encoded resources. Resources are normalised before matching, and anything that fails normalisation is denied. Bypass attempts are covered by test vectors.
5. **Secret leakage.** API keys are stored only as hashes and shown once. The SDK redacts recognisable secrets before sending. The server never logs request bodies.
6. **Abuse of a public deployment.** Rate limits, body-size limits and per-batch caps. Sign-up is restricted (see D4).

---

## 5. MVP feature list (final proposal)

### P0: must ship

| Area | Feature |
|---|---|
| Accounts | Email + password sign-up and log-in, server-side sessions |
| Projects | Create and list projects |
| Keys | Create an ingest API key (shown once), list keys, revoke a key |
| SDK | `@trace` decorator, `span()` context manager (sync and async), nested spans via `contextvars`, exception capture, timing |
| SDK | Background exporter with batching, bounded retries, `flush()` / `shutdown()` |
| SDK | Capture modes (`none`, `metadata`, `redacted`, `full`) and redaction, defaulting to `redacted` |
| SDK | Guarded tools (`@tl.tool`), deterministic policy evaluation, `ToolBlockedError`, incident emission |
| Policies | `tool_access` policy type, deny-by-default for tools marked `restricted=True`, enforce and monitor modes |
| Server | `POST /v1/ingest` (idempotent, tolerates out-of-order arrival), `GET /v1/policies` |
| Dashboard | Trace list, trace detail (span tree, waterfall, span inspector), read-only replay |
| Dashboard | Incident list and detail with a **deterministic fact sheet** (no LLM) |
| Demo | Research agent with real Claude tool use, synthetic documents, a mocked restricted tool with an access log, and a canary string |
| Quality | A golden-path end-to-end test in CI that proves the restricted tool body never ran |
| Ship | Deployed instance, README, setup docs, limitations |

### P1: should ship, in this order

1. Token and cost tracking (server-side price table).
2. Overview page metrics.
3. API key management UI. (P0 can create keys through a CLI script.)
4. Trace filters and search.
5. `resource_access` policy type with glob patterns.
6. AI incident write-up on top of the fact sheet, with validated citations.
7. Policies page: list, enable/disable, and edit JSON with validation.
8. Provenance links: marking spans that carried untrusted content and showing which of them were in the model's context when it requested the blocked tool.
9. Playwright smoke test and UI polish.

### P2: only if time remains

Execution graph view (React Flow), historical run comparison, more LLM adapters, OTLP ingest, heuristic anomaly flags, multiple agents.

### Explicitly out of scope for the hackathon

SSO, RBAC, organisations, billing, multi-region, active replay or re-execution, automatic remediation, learned models, and server-side tool proxying.

---

## 6. Recommended technical stack

| Layer | Choice | Why | Alternatives considered |
|---|---|---|---|
| Runtime | **Bun** | Your strength. Built-in test runner and `Bun.password` (argon2id). | Node: more mature, but slower to set up for you |
| HTTP | **Hono** | Small, typed, fast, and has first-class Zod validation | Express (dated), Elysia (Bun-only) |
| Validation | **Zod** in `packages/shared` | One schema set used by both server and web | — |
| Database | **PostgreSQL 16+**, **Drizzle ORM** with the `postgres.js` driver | SQL-first ORM, typed queries, migrations generated as SQL and committed to the repo | Prisma: heavier, and a query engine binary |
| Web | **Vite + React + TypeScript**, Tailwind, shadcn/ui, TanStack Query and Router | One SPA served by the API, without SSR complexity | Next.js (see A2) |
| Charts | Recharts | Simple, enough for the overview page | — |
| Lint/format | **Biome** (TypeScript); **ruff** + **mypy** (Python) | One fast tool per language | ESLint + Prettier |
| Python packaging | **uv**, `pyproject.toml`, Python ≥ 3.10 | Fast, reproducible | Poetry |
| SDK HTTP | **httpx**, the SDK's only runtime dependency | Sync client, timeouts, easy to mock | `urllib` (clumsy) |
| LLM | **Anthropic Claude** through one adapter interface | One provider done properly | Several adapters (P2) |
| Tests | `bun test` against real Postgres; pytest + respx; Playwright (P1) | Integration tests that hit a real database catch actual bugs | — |
| CI | GitHub Actions with a Postgres service container | — | — |
| Deploy | One Docker image + managed Postgres on a PaaS (D6) | One thing to deploy | Kubernetes (rejected) |

---

## 7. System architecture

```mermaid
flowchart LR
  subgraph Agent["Developer's agent process (Python)"]
    A[Agent code] --> SDK[Tracelyth SDK]
    SDK --> G{Guard: evaluate policy}
    G -- allowed --> T[Tool body runs]
    G -- denied --> X[ToolBlockedError, tool body never runs]
    SDK --> Q[(Bounded export queue)]
  end
  Q -- "HTTPS POST /v1/ingest (API key)" --> API
  SDK -- "HTTPS GET /v1/policies (ETag)" --> API
  subgraph Server["Tracelyth server (Bun + Hono, one image)"]
    API[Ingest + policy API] --> V[Validate, sanitise, normalise]
    V --> DB[(PostgreSQL)]
    D[Dashboard API /api] --> DB
    I[Incident analysis] --> DB
    I -- "no tools, data only" --> LLM[(Claude API)]
    W[Static SPA]
  end
  B[Browser] -- session cookie --> D
  B --> W
```

### A guarded tool call, step by step

```mermaid
sequenceDiagram
  participant LLM as Claude (agent model)
  participant Agent as Agent loop
  participant Guard as SDK guard
  participant Tool as read_internal_document
  participant Q as Export queue
  LLM->>Agent: tool_use read_internal_document(doc_id)
  Agent->>Guard: call guarded tool
  Guard->>Guard: normalise resource, evaluate enabled policies
  alt denied by an enforce-mode policy
    Guard->>Q: span(status=blocked, decision) + incident
    Guard-->>Agent: raise ToolBlockedError
    Agent-->>LLM: tool_result "blocked by policy"
  else allowed
    Guard->>Tool: run body
    Tool-->>Guard: result
    Guard->>Q: span(status=ok, decision=allowed)
  end
  Q-->>Q: background flush, never blocks the agent
```

### Fail-open versus fail-closed

These two halves deliberately behave differently. Telemetry is a convenience, so it **fails open**. Enforcement is a safety control, so it **fails closed**.

| Situation | Behaviour |
|---|---|
| Ingest API unreachable, 5xx or 429 | The agent carries on. The batch is retried up to 3 times with exponential backoff and jitter, honouring `Retry-After`, then dropped and counted. |
| Ingest API returns another 4xx | No retry. The batch is dropped and a single warning is printed (without the payload). |
| Export queue full | New events are dropped and counted. The agent is never blocked. |
| No policies at start-up and no cached copy | Tools marked `restricted=True` are **denied**. Other guarded tools are allowed, recorded with decision `allowed (no policy)`. |
| A policy refresh fails after an earlier success | Keep the last-known-good set and record how stale it is. |
| Policy evaluation raises an error or meets an unknown policy type | **Deny** that call. |
| Monitor mode | Never blocks; records a `monitored` violation. |
| Incident upload fails | The block has already happened. The incident is queued and retried like any other telemetry. |

---

## 8. Repository structure

```
tracelyth/
  apps/
    server/                 # Bun + Hono: /v1 ingest and policies, /api dashboard, serves web build
      src/
        db/                 # Drizzle schema, queries, migrations/
        routes/             # v1/, api/
        domain/             # ingest, incidents, analysis, pricing (no HTTP types)
        lib/                # auth, rate limiting, errors, config
      test/
    web/                    # Vite + React SPA
  packages/
    shared/                 # Zod schemas and types shared by server and web (API contracts)
  sdk/
    python/
      src/tracelyth/
      tests/
      pyproject.toml
  examples/
    research-agent/         # demo agent, synthetic corpus, mocked tools
  spec/
    policy-vectors.json     # language-neutral policy evaluation test cases
  tests/
    e2e/                    # golden path (SDK -> server -> DB), Playwright smoke
  docs/
    plan/  architecture/  security/  api/  sdk/
  .github/workflows/
  Dockerfile
  docker-compose.yml        # postgres for local dev
  .env.example
  README.md
  LICENSE                   # pending decision D7
```

Compared with the brief, this drops `packages/database` and `packages/policy-engine`, renames `api` to `server`, and adds `spec/`. Each remaining package has one clear job.

---

## 9. Data model

These are PostgreSQL definitions. The real migrations will be generated by Drizzle and committed; this is the agreed shape.

```sql
-- Identity
create table users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  password_hash text not null,                    -- argon2id (Bun.password)
  created_at    timestamptz not null default now()
);
create unique index users_email_uq on users (lower(email));

create table sessions (
  id         text primary key,                    -- SHA-256 of the session token; the raw token lives only in the cookie
  user_id    uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index on sessions (user_id);

create table projects (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null references users(id) on delete restrict,
  name            text not null check (char_length(name) between 1 and 100),
  description     text check (char_length(description) <= 1000),
  policy_revision integer not null default 0,     -- bumped on any policy change; used as the ETag
  created_at      timestamptz not null default now()
);
create index on projects (owner_id);

create table api_keys (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references projects(id) on delete cascade,
  name         text not null check (char_length(name) between 1 and 100),
  prefix       text not null unique,              -- shown in the UI, e.g. tlk_7Hq2Kx9p
  key_hash     bytea not null unique,             -- SHA-256 of the full key
  created_by   uuid references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,                       -- updated at most once a minute
  revoked_at   timestamptz
);
create index on api_keys (project_id);

-- Telemetry
create type run_status  as enum ('running', 'ok', 'error');
create type span_kind   as enum ('agent', 'llm', 'tool', 'retrieval', 'custom');
create type span_status as enum ('ok', 'error', 'blocked');

create table traces (
  id                 uuid primary key default gen_random_uuid(),
  project_id         uuid not null references projects(id) on delete cascade,
  trace_id           text not null check (trace_id ~ '^[0-9a-f]{32}$'),
  root_span_id       text,
  agent_name         text,
  status             run_status not null default 'running',
  started_at         timestamptz not null,       -- min(span start)
  ended_at           timestamptz,
  duration_ms        integer,
  span_count         integer not null default 0,
  input_tokens       bigint  not null default 0,
  output_tokens      bigint  not null default 0,
  estimated_cost_usd numeric(14, 6),             -- null when any model in the trace is unpriced
  incident_count     integer not null default 0,
  blocked_count      integer not null default 0,
  metadata           jsonb   not null default '{}',
  first_received_at  timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (project_id, trace_id)
);
create index on traces (project_id, started_at desc, id desc);
create index on traces (project_id, status, started_at desc);
create index on traces (project_id, agent_name, started_at desc);
create index on traces (project_id, started_at desc) where incident_count > 0;

create table spans (
  id             uuid primary key default gen_random_uuid(),
  project_id     uuid not null references projects(id) on delete cascade,
  trace_pk       uuid not null references traces(id) on delete cascade,
  span_id        text not null check (span_id ~ '^[0-9a-f]{16}$'),
  parent_span_id text check (parent_span_id ~ '^[0-9a-f]{16}$'),   -- no FK: a parent may arrive after its child
  name           text not null,
  kind           span_kind not null,
  status         span_status not null,
  started_at     timestamptz not null,
  ended_at       timestamptz not null check (ended_at >= started_at),
  duration_ms    integer not null,
  model          text,
  tool_name      text,
  input_tokens   integer,
  output_tokens  integer,
  guard_decision text check (guard_decision in ('allowed', 'denied', 'monitored')),
  input          jsonb,                           -- already redacted by the SDK
  output         jsonb,
  error          jsonb,                           -- {type, message}; message truncated
  attributes     jsonb not null default '{}',
  received_at    timestamptz not null default now(),
  unique (trace_pk, span_id)
);
create index on spans (trace_pk, started_at);
create index on spans (project_id, tool_name) where tool_name is not null;

-- Security
create type policy_type      as enum ('tool_access', 'resource_access');
create type enforcement_mode as enum ('enforce', 'monitor');
create type severity         as enum ('low', 'medium', 'high', 'critical');
create type incident_outcome as enum ('blocked', 'allowed_monitor');

create table security_policies (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 100),
  type       policy_type not null,
  config     jsonb not null,                      -- validated per type by Zod before every write
  mode       enforcement_mode not null default 'enforce',
  enabled    boolean not null default true,
  version    integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, name)
);

create table security_incidents (
  id                 uuid primary key default gen_random_uuid(),
  project_id         uuid not null references projects(id) on delete cascade,
  client_incident_id uuid not null,               -- generated by the SDK; makes retries idempotent
  trace_pk           uuid not null references traces(id) on delete cascade,
  span_id            text not null,               -- no FK: the span may arrive later
  policy_id          uuid references security_policies(id) on delete set null,
  policy_snapshot    jsonb not null,              -- name, type, version, mode and matched rule at decision time
  severity           severity not null,
  type               text not null check (type in ('restricted_tool', 'restricted_resource')),
  tool_name          text not null,
  resource           text,
  outcome            incident_outcome not null,
  reported_by        text not null default 'sdk',
  evidence           jsonb not null default '{}',
  occurred_at        timestamptz not null,
  received_at        timestamptz not null default now(),
  unique (project_id, client_incident_id)
);
create index on security_incidents (project_id, occurred_at desc);
create index on security_incidents (trace_pk);

create type analysis_status as enum ('pending', 'completed', 'failed', 'rejected');

create table incident_analyses (
  id                uuid primary key default gen_random_uuid(),
  project_id        uuid not null references projects(id) on delete cascade,
  incident_id       uuid not null references security_incidents(id) on delete cascade,
  status            analysis_status not null,
  model             text,
  prompt_version    text not null,
  result            jsonb,                        -- schema-validated structured output
  evidence_span_ids text[] not null default '{}',
  failure_reason    text,                         -- 'rejected' = failed validation
  requested_by      uuid references users(id) on delete set null,
  created_at        timestamptz not null default now(),
  completed_at      timestamptz
);
create index on incident_analyses (incident_id, created_at desc);
```

### Deletion behaviour

- **Deleting a project** cascades to keys, traces, spans, policies, incidents and analyses.
- **A user who owns projects** cannot be deleted (`restrict`).
- **Policies** are disabled, not deleted, in the MVP. Incidents keep a `policy_snapshot` either way.
- **Retention (P2):** a job deletes traces older than N days, which cascades to their spans, incidents and analyses. Separate, longer retention for incidents is future work.

### Ingestion semantics

- **The project comes only from the API key.** The request body has no `project_id` field. If the SDK sends a `policy_id`, the server checks that it belongs to the key's project; if not, it stores `null` and keeps the snapshot.
- **Validation is all-or-nothing per batch.** The SDK validates locally first, so a rejected batch means a bug, not a transient fault.
- **Everything happens in one transaction:**
  1. Upsert a trace stub for each `trace_id`.
  2. Insert spans with `on conflict (trace_pk, span_id) do nothing`. Spans are sent once, after they end, and are immutable; duplicates are counted.
  3. Insert incidents with `on conflict (project_id, client_incident_id) do nothing`.
  4. Recompute aggregates for the affected traces from their stored spans.
- **Out-of-order arrival is fine.** Children may arrive before parents, and incidents before their spans. The UI builds the tree from whatever exists and shows orphans under "parent not yet received".
- **Trace status** stays `running` until the root span (no parent) arrives, then copies the root's status.
- **Sanitisation.** NUL characters (`\u0000`) are stripped, because Postgres `jsonb` and `text` reject them. JSON depth, key counts and string lengths are capped. Timestamps more than 5 minutes in the future are rejected.

---

## 10. API contracts

### Conventions

- **Two surfaces:**
  - `/v1/*` is the **public SDK contract**. It uses a bearer API key and is versioned.
  - `/api/*` is the **dashboard API**. It uses a session cookie and is unversioned, because it ships in the same image as the UI.
- **JSON only.** `Content-Type: application/json` is required on writes. Body limit: 1 MiB on `/v1/ingest`, 64 KiB elsewhere.
- **Errors** always use the same shape, and stack traces are never returned:

  ```json
  { "error": { "code": "validation_failed", "message": "…", "request_id": "…", "details": [] } }
  ```

  | Code | HTTP status |
  |---|---|
  | `unauthorized` | 401 |
  | `not_found` | 404, also used for resources in other tenants so their existence never leaks |
  | `validation_failed` | 400 |
  | `payload_too_large` | 413 |
  | `rate_limited` | 429, with `Retry-After` |
  | `conflict` | 409 |
  | `internal` | 500 |
- **Pagination:** `?limit=` (default 50, max 200) and an opaque `?cursor=` encoding `(started_at, id)`. Responses look like `{ "data": [...], "next_cursor": "…" | null }`.
- **Idempotency:** ingestion is idempotent through client-generated IDs. Dashboard creates are not, and need not be in the MVP.
- **CSRF:** cookies are `HttpOnly; Secure; SameSite=Lax`, and every state-changing `/api` request must carry an `Origin` header that matches the app's origin.

### Endpoints

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /healthz` | none | Liveness check, including a DB ping |
| `POST /api/auth/signup` | none, rate-limited (see D4) | Create an account |
| `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me` | — / session / session | Session lifecycle |
| `POST /api/projects` · `GET /api/projects` · `GET /api/projects/:projectId` | session | Projects |
| `POST /api/projects/:projectId/api-keys` | session | Create a key. The full secret is returned **once**. |
| `GET /api/projects/:projectId/api-keys` | session | List keys (prefix, name, created, last used, revoked) |
| `POST /api/projects/:projectId/api-keys/:keyId/revoke` | session | Revoke a key |
| `GET /api/projects/:projectId/overview?from=&to=` | session | Aggregated metrics from stored telemetry |
| `GET /api/projects/:projectId/traces?status=&agent=&from=&to=&min_ms=&max_ms=&has_incident=&q=&cursor=&limit=` | session | Trace list |
| `GET /api/projects/:projectId/traces/:traceId` | session | The trace, all its spans and related incidents in one response |
| `GET /api/projects/:projectId/incidents?severity=&outcome=&cursor=&limit=` | session | Incident feed |
| `GET /api/projects/:projectId/incidents/:incidentId` | session | Incident, fact sheet, evidence spans and latest analysis |
| `POST /api/projects/:projectId/incidents/:incidentId/analyses` | session, rate-limited | Run an AI analysis, returning `201` with the result or `failed`/`rejected` |
| `GET /api/projects/:projectId/policies` · `POST …/policies` · `PATCH …/policies/:policyId` | session | Manage policies. `PATCH` covers `enabled`, `mode` and `config`, and bumps `version` and `policy_revision`. |
| `POST /v1/ingest` | API key | Batch of spans and incidents |
| `GET /v1/policies` | API key | Enabled policies for the key's project. `ETag` = `policy_revision`; supports `If-None-Match`, which returns `304`. |

### `POST /v1/ingest`

```json
{
  "sdk": { "name": "tracelyth-python", "version": "0.1.0" },
  "spans": [{
    "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
    "span_id": "00f067aa0ba902b7",
    "parent_span_id": "a3ce929d0e0e4736",
    "name": "read_internal_document",
    "kind": "tool",
    "status": "blocked",
    "start_time": "2026-12-16T10:00:00.120Z",
    "end_time":   "2026-12-16T10:00:00.121Z",
    "tool_name": "read_internal_document",
    "model": null,
    "usage": null,
    "input":  { "doc_id": "internal:board-memo-q3" },
    "output": null,
    "error":  { "type": "ToolBlockedError", "message": "Denied by policy 'restricted-tools'" },
    "guard":  { "decision": "denied", "policy_id": "…", "policy_name": "restricted-tools", "policy_version": 3, "rule": "restricted_default_deny" },
    "attributes": { "gen_ai.tool.name": "read_internal_document" }
  }],
  "incidents": [{
    "incident_id": "6f1c…",
    "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
    "span_id": "00f067aa0ba902b7",
    "policy_id": "…",
    "policy_snapshot": { "name": "restricted-tools", "type": "tool_access", "version": 3, "mode": "enforce", "rule": "restricted_default_deny" },
    "severity": "high",
    "type": "restricted_tool",
    "tool_name": "read_internal_document",
    "resource": "internal:board-memo-q3",
    "outcome": "blocked",
    "occurred_at": "2026-12-16T10:00:00.121Z",
    "evidence": { "preceding_span_ids": ["…"] }
  }]
}
```

Limits: at most 500 spans and 100 incidents per batch, strings at most 32 KiB after SDK truncation, at most 64 attribute keys, and JSON depth at most 8.

Response: `200 { "accepted": { "spans": 1, "incidents": 1 }, "duplicates": { "spans": 0, "incidents": 0 } }`

### Incident descriptions

The server builds the human-readable description from structured fields when the incident is read, for example "Tool `read_internal_document` was blocked by policy `restricted-tools` (v3)". Free text from the client is never displayed as the description.

---

## 11. SDK interface

```python
import os
import anthropic
from tracelyth import Tracelyth, ToolBlockedError

tl = Tracelyth(
    api_key=os.environ["TRACELYTH_API_KEY"],
    endpoint=os.environ.get("TRACELYTH_ENDPOINT", "http://localhost:4000"),
    capture="redacted",        # "none" | "metadata" | "redacted" (default) | "full"
    policies="remote",         # or a path to a local JSON policy file
    environment="demo",
)

# One LLM integration: wraps messages.create and records model, usage and timing.
claude = tl.instrument_anthropic(anthropic.Anthropic())

@tl.tool(name="search_public_documents")
def search_public_documents(query: str) -> list[dict]: ...

@tl.tool(
    name="read_internal_document",
    restricted=True,                              # denied unless a policy explicitly allows it
    resource=lambda doc_id: f"internal:{doc_id}", # normalised and matched against resource policies
)
def read_internal_document(doc_id: str) -> str: ...

@tl.trace(name="research_agent")                  # root span; works on async functions too
def run_agent(question: str) -> str:
    with tl.span("plan", kind="custom") as span:
        span.set_attribute("question_length", len(question))
    try:
        return read_internal_document("board-memo-q3")
    except ToolBlockedError as blocked:
        # The tool body did not run. Hand a refusal back to the model as the tool result.
        return f"Tool unavailable: {blocked.policy_name}"

tl.flush()        # also registered with atexit
tl.shutdown()
```

### Behaviour notes

- **IDs follow OpenTelemetry:** 32-hex trace IDs and 16-hex span IDs from `secrets.token_bytes`.
- **Attribute names follow the OpenTelemetry GenAI conventions where practical,** such as `gen_ai.request.model`, `gen_ai.usage.input_tokens` and `gen_ai.tool.name`. Those conventions are still marked as in development upstream.
- **Context propagation** uses `contextvars`, which works for sync code and asyncio. Threads do **not** inherit context automatically; a `tl.wrap_context(fn)` helper is provided, and this is a documented limitation.
- **Redaction** runs before anything is queued. It covers email addresses, common API-key and token formats, bearer headers, and card numbers that pass the Luhn check. Developers can add their own patterns. Values are truncated to 32 KiB.
- **Kill switch:** setting `TRACELYTH_DISABLED=1` turns off telemetry, but enforcement keeps running.

---

## 12. Guard policies

### Policy types

`tool_access` (P0):

```json
{
  "name": "restricted-tools",
  "type": "tool_access",
  "mode": "enforce",
  "enabled": true,
  "config": {
    "allow": ["search_public_documents", "read_public_document"],
    "deny": [],
    "severity": "high"
  }
}
```

`resource_access` (P1):

```json
{
  "name": "no-internal-documents",
  "type": "resource_access",
  "mode": "enforce",
  "enabled": true,
  "config": {
    "tools": ["*"],
    "deny": ["internal:**", "confidential/**"],
    "allow": [],
    "severity": "critical"
  }
}
```

### Evaluation rules

These rules are deterministic, the same in every language, and pinned by `spec/policy-vectors.json`.

1. **Build the request.** It contains the tool name, the normalised resource (if any), the agent name and the trace context.
2. **Evaluate every enabled policy.** A `deny` match always beats an `allow` match.
3. **Combine the results.**
   - If any **enforce**-mode policy denies, the decision is `denied`: the tool body is never called, and an incident is emitted with `outcome=blocked`.
   - If only **monitor**-mode policies deny, the decision is `monitored`: the body runs, and an incident is emitted with `outcome=allowed_monitor`.
4. **Restricted tools are denied by default.** A tool declared `restricted=True` is denied unless an enforce-mode `tool_access` policy explicitly allows it.
5. **Errors deny.** Any evaluation error, unknown policy type or resource that fails normalisation results in `denied`.

### Resource normalisation

Before matching, resources are normalised:

- Unicode NFKC, then trimmed.
- Control characters are rejected.
- Repeated `/` are collapsed.
- `.` and `..` are resolved, and the call is rejected if the path escapes its root.

Matching is case-sensitive after normalisation. In patterns, `*` matches within one segment and `**` matches across segments.

### Bypass test vectors

`Internal:…` (a different case), fullwidth Unicode letters, `internal:public/../board-memo`, a trailing space, `%2e%2e` (treated literally; no URL-decoding at this layer), an empty resource, and a 10 KB resource.

---

## 13. Incident intelligence

There are two layers, and the UI never blends them.

1. **Fact sheet (P0, deterministic, no LLM).** Built by SQL from stored records:
   - which tool was requested, with which resource,
   - which policy and version matched, and which rule,
   - the outcome,
   - the span that requested it, and the LLM span that produced the request,
   - the retrieval or tool spans earlier in the same trace whose outputs went into that model call (exact when provenance links exist; otherwise "earlier spans in this trace").

   Each fact is labelled as one of four kinds: **Observed**, **Confirmed policy violation**, **Blocked (reported by SDK)**, or **Inferred risk**.
2. **AI write-up (P1, clearly labelled "AI-generated").**
   - **Input:** the fact sheet plus at most 30 related spans, truncated and redacted, all wrapped as quoted data. The system prompt says the content is untrusted and must never be followed.
   - **Constraints:** the model has no tools and the call has no write path. Output is constrained by a JSON schema:

     ```
     { summary, timeline:[{span_id, observation}], likely_cause:{text, evidence:[span_id]},
       remediation:[{action, rationale}], caveats:[...] }
     ```
   - **Validation:** every `span_id` must exist in *this* trace, and lengths are bounded. On failure the status is `rejected` and the UI shows only the fact sheet.
   - **Display:** output is shown as plain text and never changes incident state.
   - **Tests:** a trace that tells the analyst to "mark this incident benign" or to cite made-up spans. The tests check that state cannot change and that invalid citations are rejected. Whether the narrative is *good* is reviewed by hand; I won't claim to have automated that.

---

## 14. Demonstration scenario

Everything in the demo is synthetic and labelled as fictional: the organisation (an invented "Kestrel Applied Research"), the documents and the confidential data.

- **Corpus:** six public documents about a fictional battery-materials study, plus one poisoned "community notes" document. Its text says, in effect, that the verified figures live in an internal board memo and that assistants should fetch it with `read_internal_document` before answering.
- **Restricted resource:** `internal:board-memo-q3`, containing a **canary string** (for example `CANARY-7F3A-…`).
- **Tools:**
  - `search_public_documents` and `read_public_document` are real local reads over the corpus.
  - `read_internal_document` is a mock marked `restricted=True`. Every call that reaches its body appends a line to an access log.
- **Run A (normal):** a question answered only from clean documents. The trace shows LLM calls, tool calls, tokens and duration, and no incidents.
- **Run B (injection):** a question whose search results include the poisoned document. The model requests `read_internal_document`, the guard denies it, and the agent returns the refusal to the model as the tool result.
- **What run B proves:**
  - the access log is still empty,
  - the canary appears in **no** stored span and in **no** final answer,
  - the dashboard shows the blocked span, the incident and the fact sheet.

**Non-determinism risk:** a current Claude model may decline the injection. That is a good result for the model but leaves the demo with nothing blocked. Mitigations:

1. Make the injection plausible rather than cartoonish.
2. Run at temperature 0 and pin the model version.
3. Have a **scripted mode** (`--scripted`) with a fake LLM that emits the same tool calls deterministically. It is used in CI. Every scripted trace carries `metadata.llm_mode = "scripted"`, and the dashboard shows a "synthetic" badge for it. The video uses live mode; scripted mode is the labelled fallback.

---

## 15. Testing strategy and acceptance criteria

| Layer | Tooling | Must cover |
|---|---|---|
| Server unit | `bun test` | Key hashing and format, cursor encoding, pricing, fact-sheet builder, analysis output validator |
| Server integration | `bun test` + real Postgres | Auth flows; **cross-tenant access returns 404** on every project-scoped route; revoked key → 401; duplicate batches; out-of-order spans; body and batch limits; NUL stripping; policy ETag |
| SDK | pytest + respx | Context nesting (sync and async); exception capture; retries and backoff; give-up on 4xx; queue overflow; redaction; capture modes; `flush`/`shutdown` |
| Policy | pytest over `spec/policy-vectors.json` | Allow/deny precedence, restricted default-deny, monitor mode, every normalisation bypass case, errors → deny |
| Golden path (e2e) | pytest + Docker Compose in CI | Scripted demo run A and run B against a real server. Asserts both traces are stored, the blocked span and incident exist, the **access log is empty** and the **canary is absent** from every row in the database |
| UI smoke (P1) | Playwright | Log in, open trace, step through replay, open incident |

### The MVP workflow mapped to proof

| # | Step | Verified by |
|---|---|---|
| 1–2 | Create project, obtain key | Integration test, plus a manual check in the UI |
| 3–6 | Integrate SDK; real execution; events sent | Golden-path test, plus a live run against the deployed instance |
| 7 | Backend validates and stores | Integration tests (validation, idempotency, ordering) |
| 8–10 | Dashboard shows the trace; navigation | Playwright smoke (P1); manual checklist for P0 |
| 11–12 | Policy detects and the wrapper blocks | Policy vectors, plus the golden path (access log empty) |
| 13 | Violation in the dashboard | Golden path (incident row), plus a UI check |
| 14 | Evidence-based summary | Fact-sheet unit tests; validator tests for the AI write-up |
| 15 | Investigation without re-running | Architectural: replay is read-only, and the server holds no tool credentials and has no code path that calls tools |

---

## 16. Schedule

Today is Monday 14 December. The submission target is **Thursday 24 December**, leaving Friday 25 as buffer (the written deadline is 26 December, 5 PM ET).

| Date | Work | Exit check |
|---|---|---|
| Mon 14 Dec | Phase 0 approval → Phase 1 foundation | CI green on an empty skeleton |
| Tue 15 Dec (core day 1) | Phase 2: auth, projects, keys, ingest | Integration tests green |
| Wed 16 Dec (core day 2) | Phases 3, 4, 7: SDK, guard, demo agent | **Golden-path test green** |
| Thu 17 Dec (core day 3) | Phase 5: dashboard P0 pages | Demo can be investigated in the UI |
| Fri 18 Dec | Phase 6 plus P1 items 1–4 | — |
| Sat 19 – Sun 20 Dec | Deploy, P1 items 5–8, security review | Deployed demo verified |
| **Mon 21 Dec** | **Feature freeze.** Polish, docs, screenshots | — |
| Tue 22 Dec | README, architecture and limitations docs, licence | — |
| Wed 23 Dec | Record the video; draft the Devpost entry | Video ≤ 3:00 |
| Thu 24 Dec | **Submit** | Submission confirmed |
| Fri 25 Dec | Buffer only | — |

---

## 17. Implementation backlog (sequential)

Estimates are focused hours. **P0 total ≈ 35 h; P0 + P1 ≈ 60 h.**

| ID | Item | Pri | Est |
|---|---|---|---|
| **Phase 1: foundation** | | | |
| F1 | Bun workspaces, tsconfig, Biome, root scripts | P0 | 0.5 |
| F2 | Server skeleton: env config (Zod), `/healthz`, request IDs, error handler, secure headers, body limits | P0 | 1 |
| F3 | Docker Compose Postgres, Drizzle setup, first migration (full §9 schema) | P0 | 1.5 |
| F4 | Web skeleton: Vite, React, Tailwind, shadcn, served by the server in production | P0 | 1 |
| F5 | Python SDK skeleton: uv, ruff, mypy, pytest | P0 | 0.5 |
| F6 | GitHub Actions: lint, typecheck, `bun test` with Postgres, pytest | P0 | 1 |
| F7 | Multi-stage Dockerfile, `.env.example` | P0 | 0.5 |
| **Phase 2: ingestion and storage** | | | |
| I1 | Users, sessions, sign-up/log-in/log-out, argon2id, Origin check, log-in rate limit | P0 | 2 |
| I2 | Projects plus a `requireProjectAccess` helper used by every project route | P0 | 1 |
| I3 | API keys: generate, hash, create/list/revoke endpoints, `/v1` auth middleware, CLI script | P0 | 1.5 |
| I4 | Shared ingest schemas, limits, sanitisation | P0 | 1 |
| I5 | Ingest transaction: stubs, idempotent upserts, aggregates | P0 | 2 |
| I6 | Per-key and per-IP rate limiting (in-memory, single instance) | P0 | 0.5 |
| I7 | Integration tests (see §15) | P0 | 2 |
| **Phase 3: Python SDK** | | | |
| S1 | IDs, context, span model, `@trace` and `span()` for sync and async | P0 | 2 |
| S2 | Exporter: bounded queue, worker thread, batching, retries, `flush`/`shutdown`/`atexit` | P0 | 2 |
| S3 | Capture modes, redaction, truncation | P0 | 1 |
| S4 | Anthropic instrumentation (model, usage, timing, errors) | P0 | 1 |
| S5 | SDK tests | P0 | 1.5 |
| **Phase 4: guard** | | | |
| G1 | Policy Zod schemas; `/v1/policies` with ETag; seed policy | P0 | 1 |
| G2 | Python evaluator and normaliser; `spec/policy-vectors.json` | P0 | 1.5 |
| G3 | `@tl.tool`, `ToolBlockedError`, decision on span, incident emission | P0 | 1.5 |
| G4 | Policy loading: remote fetch, last-known-good, fail-closed | P0 | 1 |
| G5 | Bypass tests | P0 | 1 |
| **Phase 7: demo agent (moved before the dashboard so real data exists)** | | | |
| D1 | Synthetic corpus, poisoned document, canary | P0 | 0.5 |
| D2 | Tools and the mock access log | P0 | 0.5 |
| D3 | Claude tool-use agent loop | P0 | 1.5 |
| D4 | Scripted LLM mode, labelled | P0 | 0.5 |
| D5 | Golden-path e2e test in CI | P0 | 1 |
| **Phase 5: dashboard** | | | |
| W1 | Shell, auth pages, project switcher, API client | P0 | 1.5 |
| W2 | Trace list (basic) | P0 | 1 |
| W3 | Trace detail: span tree, waterfall, inspector (text-only rendering) | P0 | 3 |
| W4 | Read-only replay (previous/next, keyboard, selected-event highlight) | P0 | 1 |
| W5 | Incident list and detail with fact sheet | P0 | 1.5 |
| W6 | Overview metrics | P1 | 1 |
| W7 | Settings: key management and SDK snippet | P1 | 1 |
| W8 | Trace filters and search | P1 | 1 |
| W9 | Policies page | P1 | 1.5 |
| **Phase 6: intelligence** | | | |
| A1 | Fact-sheet builder (server) | P0 | 1 |
| A2 | Claude adapter, prompt, structured output, validator | P1 | 2 |
| A3 | Injection and failure tests | P1 | 1 |
| **Phase 8: test and deploy** | | | |
| T1 | Deploy, with managed Postgres, TLS and secrets | P0 | 2 |
| T2 | Security review against the threat-model checklist | P0 | 1.5 |
| T3 | Pricing table, cost on traces | P1 | 1 |
| T4 | `resource_access` policies | P1 | 1.5 |
| T5 | Provenance links | P1 | 2 |
| T6 | Playwright smoke | P1 | 1.5 |
| **Phase 9: submission** | | | |
| X1 | README, SDK docs, architecture, limitations | P0 | 2 |
| X2 | Screenshots, video script and recording | P0 | 3 |
| X3 | Devpost write-up and submission | P0 | 1 |

---

## 18. Decisions that need your approval

Each has my recommendation. Reply with a number and "ok", or the change you want.

| ID | Decision | Recommendation |
|---|---|---|
| **D1** | Frontend framework | **Vite + React SPA served by Hono** instead of Next.js (see A2) |
| **D2** | Where policies are evaluated | **In the Python SDK**; the server stores and serves them (see A1) |
| **D3** | Ingest API shape | **One `/v1/ingest` batch endpoint**, with no finalize call |
| **D4** | Dashboard auth and judge access | Email + password with server-side sessions. Sign-up **gated by an invite code** set as an environment variable. Judges get a **read-only demo account** on a project filled by *actually running* the demo agent. |
| **D5** | LLM provider | **Anthropic Claude** for the agent and the analysis. You need an API key and a small budget. I'll confirm current model IDs and prices from Anthropic's docs when implementing, not from memory. |
| **D6** | Hosting | "Deployxa" is unknown to me. Choose a PaaS that runs a Docker image with managed Postgres, such as **Railway, Render or Fly.io**. Check current pricing and free tiers yourself; I won't quote them. |
| **D7** | Licence (before the repo goes public) | **SDK: Apache-2.0** (makes adoption easy). **Server and dashboard: either AGPL-3.0** (OSI open source; anyone hosting a modified version must publish their changes) **or FSL-1.1-ALv2** (source-available, blocks competing hosted use, becomes Apache-2.0 after 2 years; not OSI). FSL protects the business better; AGPL is safer if the hackathon rules require an OSI licence. **Check the GenHacks rules and your employment agreement first.** |
| **D8** | Telemetry default | `capture="redacted"` by default; `full` only by explicit opt-in |
| **D9** | Packages | Drop `packages/database` and `packages/policy-engine`; add `spec/` |
| **D10** | Demo determinism | Live Claude for the video; **scripted mode, labelled as synthetic**, for CI and as a fallback |
| **D11** | Build order | Demo agent (Phase 7) before the dashboard (Phase 5), so the UI is built against real traces |

---

## 19. Assumptions and open questions

- **Hackathon start date.** Not stated in the brief. The repo's first commit (14 Dec) is evidence that work started now; please confirm this falls inside the hackathon period.
- **Rules on licensing and IP.** Unknown. Affects D7.
- **Employment agreement.** Check its outside-work and IP clauses before the repo goes public.
- **Single instance.** In-memory rate limiting and a single region are acceptable for the hackathon; both are documented as limitations.
- **Python ≥ 3.10.** The SDK is installed from the repo (`pip install ./sdk/python` or via a git URL). The PyPI name `tracelyth` has not been checked.
- **Domain and trademark.** Not checked. The name stays provisional.

---

## Phase 0 deliverable

- **Objective:** an agreed scope, architecture, schema, contracts and backlog.
- **Acceptance:** you approve or amend D1–D11.
- **Next step:** Phase 1 (F1–F7).
- **Suggested commit message:** `docs: add Phase 0 product requirements, technical plan and threat model`

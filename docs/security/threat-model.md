# Tracelyth threat model (MVP)

**Status:** draft, Phase 0 · **Date:** 14 December 2026

This document covers the hackathon MVP: the Python SDK, the single server (ingest, policy and dashboard APIs plus the static SPA), PostgreSQL, and the incident-analysis call to an LLM provider. Every mitigation below is **planned**. None is implemented yet, and each will be marked as done only once a test verifies it.

## Assets

| Asset | Why it matters |
|---|---|
| Recorded telemetry (prompts, tool inputs and outputs, documents) | May contain customer data, secrets or confidential documents |
| Ingest API keys | Allow writing telemetry and reading policies for one project |
| Dashboard sessions and password hashes | Give full access to a user's projects |
| Security policies | Decide what an agent may do |
| Incident records and analyses | Used to make security decisions, so their integrity matters |
| LLM provider API key (server) | Costs money if abused |

## Actors

- **Legitimate developer:** owns projects and uses the dashboard and SDK.
- **External attacker:** has no credentials and targets the public deployment.
- **Other tenant:** has a valid account and tries to read or modify someone else's project.
- **Holder of a leaked ingest key:** can write to one project.
- **Injected content:** text inside documents or tool outputs that tries to steer the agent *or* the analysis LLM.
- **Compromised agent process or dependency:** anything already running inside the developer's agent.

## Trust boundaries

```mermaid
flowchart LR
  subgraph TB1["Boundary 1: developer's agent process"]
    Agent --> SDK
  end
  subgraph TB2["Boundary 2: Tracelyth server"]
    Ingest --> DB[(Postgres)]
    Dash[Dashboard API] --> DB
    Analysis --> DB
  end
  SDK -- "untrusted telemetry, authenticated by API key" --> Ingest
  Browser -- "session cookie" --> Dash
  Analysis -- "untrusted trace content as data" --> LLM[(LLM provider)]
  Docs[(Documents, tool outputs)] -- "untrusted content" --> Agent
```

Everything that crosses into the server is untrusted. That includes data from a correctly authenticated SDK, because the agent that produced it may have been manipulated.

## Threats and mitigations

| ID | Threat | Mitigation (MVP) | What remains |
|---|---|---|---|
| T1 | Tenant reads another tenant's traces by changing an ID in the URL | Every `/api/projects/:id/*` route goes through a single project-access check. Queries always filter by `project_id`. Cross-tenant requests return 404. Integration tests cover every route. | A new route could skip the helper. Mitigated by tests and review, not by database row-level security. |
| T2 | Ingest client writes into another project | The project comes **only** from the API key, and the body has no project field. A client-supplied `policy_id` is checked against that project. | — |
| T3 | Leaked ingest key | Keys are 256-bit random, stored only as a SHA-256 hash and shown once. They can be revoked and are rate-limited. Their scope is write telemetry and read policies; **they cannot read traces.** | A holder can forge or flood telemetry for that project until the key is revoked. |
| T4 | Forged "blocked" incidents | The UI labels enforcement outcomes as "reported by SDK". The server records `reported_by` and `received_at`. | The server cannot independently verify enforcement. Documented limitation. |
| T5 | Stored XSS through telemetry | React text rendering only: no `dangerouslySetInnerHTML`, no markdown or HTML rendering of trace content. A strict Content Security Policy. JSON is shown in a viewer that outputs text nodes. | — |
| T6 | SQL injection | Drizzle with parameterised queries only. No string-built SQL. Sort and filter fields come from an allowlist. | — |
| T7 | Malicious payloads (huge, deep, NUL bytes, odd Unicode) | Body limit of 1 MiB. Caps on spans and incidents per batch, string length, key count and depth. NUL stripping. Strict Zod schemas that reject unknown fields. Timestamps sanity-checked. | Storage can still be exhausted within the limits. Rate limits slow this down; quotas come later. |
| T8 | Credential stuffing or brute force on log-in | argon2id hashing. Per-IP and per-account rate limits. A generic error message. | No MFA in the MVP. |
| T9 | Session theft or CSRF | Random session tokens stored as hashes. `HttpOnly; Secure; SameSite=Lax` cookies. `Origin` check on state-changing requests. Fixed expiry. | — |
| T10 | Prompt injection steers the **agent** into a restricted tool | The guard evaluates policy before the tool body runs. Restricted tools are denied by default. Evaluation errors deny. | Only protects tools routed through `@tl.tool`. Does not stop injection that changes the *answer* text. |
| T11 | Guard bypass through crafted resources | NFKC normalisation, control-character rejection, path resolution that rejects escapes, and denial when normalisation fails. Bypass cases live in `spec/policy-vectors.json`. | New encodings may appear. Tools should take opaque IDs, not free-form paths. |
| T12 | Code calls the raw tool function directly, bypassing the guard | Docs show the decorated function as the only exported symbol. | **Not preventable in-process.** Real isolation needs the tool behind a separate service. Documented limitation. |
| T13 | Prompt injection steers the **analysis** LLM | No tools and no write path. Trace content is sent as escaped JSON in one delimited block, after server-side redaction, with a system instruction to treat it as untrusted. JSON-schema output, then a strict server check: exact fields, length bounds, and every cited span must be one the model was shown. Failures are rejected whole. Output is shown as plain text and labelled AI-generated. It cannot change incident state; an integration test checks this. See [incident write-up](../design/incident-writeup.md). | The narrative itself can still be wrong or misleading. The deterministic fact sheet is always shown beside it. |
| T14 | Secrets or PII leak into telemetry | SDK capture modes, `redacted` by default. Redaction of common secret and card patterns. Truncation. | Pattern redaction misses unstructured secrets. Developers can choose `metadata` or `none`. |
| T15 | Secrets in server logs | Request bodies and auth headers are never logged. A structured logger with redacted fields. No stack traces in responses. | — |
| T16 | LLM cost abuse through repeated analysis | 20 write-ups per user per hour, at most 3 running per server, one pending per incident (unique index). Bounded input (30 spans, about 100k characters) and output (`max_tokens` 16,000). Provider key held server-side only. | Limits are in memory, so they reset on restart. |
| T17 | Telemetry outage disables protection | Telemetry fails open; enforcement fails closed and works without the server once policies are cached. See plan §7. | If there is no cache on first start, restricted tools are denied. This is intended. |
| T18 | Replay triggers real actions | Replay is a read-only view of stored rows. The server holds no tool credentials and has no code path that calls tools. | — |
| T19 | Abuse of a public sign-up | Invite-code-gated sign-up (D4), rate limits. | — |
| T20 | Supply-chain compromise | Lockfiles committed. Minimal dependencies; the SDK depends only on `httpx`. Dependabot alerts on. | — |

## Claims we will and will not make

These rules apply to the UI, README, Devpost and the video.

| Say | Do not say |
|---|---|
| "Blocks restricted tool calls that go through the Tracelyth wrapper, before the tool runs" | "Prevents prompt injection" / "Stops all AI attacks" |
| "Records observable execution: inputs, outputs, tool calls, timing, tokens" | "Shows what the model was thinking" / "Captures reasoning" |
| "Blocked (reported by SDK)" | "Verified blocked" (the server cannot verify it) |
| "Inferred risk", for heuristics | "Violation", for anything that is not a matched policy |
| "AI-generated summary, check the cited spans" | AI output presented as fact |
| Comparisons with competitors only after research | "First" / "only" / "unique" |

## Security review checklist (Phase 8)

Reviewed on 14 December 2026: see [review-phase-8.md](review-phase-8.md) for how each item was checked and the open items.

- [x] Cross-tenant tests pass for every project-scoped route
- [x] Revoked and malformed keys are rejected on `/v1/*`
- [x] No `dangerouslySetInnerHTML` or markdown rendering of telemetry (grep plus review)
- [x] CSP, HSTS and `X-Content-Type-Options` headers present in production (checked in CI on the production image)
- [x] Logs inspected after a full demo run: no keys, cookies or bodies (automated in the golden path)
- [x] Golden-path test: restricted tool access log empty, canary absent from the database
- [x] Analysis validator rejects invented span IDs
- [x] `.env` is not tracked; production secrets live only in the platform's secret store

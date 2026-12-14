# Security review, Phase 8 (14 December 2026)

This review checks Tracelyth against the checklist in the [threat model](threat-model.md). Each item says how it was checked and where the check lives, so it can be repeated. Where a check is automated, CI repeats it on every push.

| Checklist item | Result | How it was checked |
|---|---|---|
| Cross-tenant tests pass for every project-scoped route | Pass | Every route under `/api/projects/:projectId` was listed from `apps/server/src/routes/`. Each one has a test where another user gets 404:<br>• project, API keys (list, create, revoke), and a key ID used through another project's path: `projects.integration.test.ts`<br>• policies (list, create, update), and a policy ID used through another project: `policies.integration.test.ts`<br>• overview, traces, trace, incidents, incident: `telemetry.integration.test.ts`<br>• AI write-up start and read: `analysis.integration.test.ts` |
| Revoked and malformed keys are rejected on `/v1/*` | Pass | A revoked key gets 401 on ingest (`projects.integration.test.ts`). Malformed `Authorization` values get 401 before any database lookup (`security.unit.test.ts`), and so does a well-formed unknown key on `/v1/policies` (`policies.integration.test.ts`). Both `/v1` routes sit behind the same `requireApiKey` middleware. |
| No `dangerouslySetInnerHTML` or Markdown rendering of telemetry | Pass | A search of `apps/web/src` for `dangerouslySetInnerHTML`, `innerHTML`, Markdown libraries, `eval(` and `new Function` found none. The only matches were the words "marked" and "markdown" in UI text. Recorded content and AI write-ups render as React text nodes. |
| CSP, HSTS and `X-Content-Type-Options` in production | Pass | `app.test.ts` checks the headers. CI now also runs the production Docker image configured as on Render and checks `Strict-Transport-Security`, `Content-Security-Policy` (`default-src 'self'`, `frame-ancestors 'none'`) and `X-Content-Type-Options: nosniff` on the served dashboard. The session cookie is `__Host-tl_session` in production, which browsers accept only with `Secure` and `Path=/`. |
| Logs inspected after a full demo run: no keys, cookies or bodies | Pass, now automated | `scripts/e2e/demo-golden.sh` finishes by checking the server log, after the demo runs, the dashboard log-in and the browser test. The log must contain none of these:<br>• the full API key, or its secret part;<br>• the demo password;<br>• the session token;<br>• the canary;<br>• text from the recorded prompt or poisoned document.<br>A log under 10 lines fails, since checking it would prove nothing. The access log records method, path, status and duration only: no addresses, headers or bodies. |
| Golden path: restricted tool's access log empty, canary absent from the database | Pass | Already automated in `demo-golden.sh` since Phase 7, and passing in CI. |
| Analysis validator rejects invented span IDs | Pass | Unit tests in `analysis.test.ts`; end to end in `analysis.integration.test.ts`, including a stand-in model that "obeys" an injected instruction. |
| `.env` not tracked; production secrets only in the platform's secret store | Pass | `git ls-files` shows only `.env.example`. `render.yaml` declares every secret with `sync: false`, so none is written in the repository. |

## Further checks

- **Secrets in git history.** All branches' history was searched for Tracelyth keys, `sk-ant-` keys, AWS key IDs, GitHub tokens and private-key headers. Every match is a fake value in a redaction test, such as `AKIAABCDEFGHIJKLMNOP` and a private key whose body is `MIIabc`. No real secret was found.
- **Dependency advisories.**
  - Python SDK and demo agent: `pip-audit` found no known vulnerabilities.
  - JavaScript: `bun audit` reports one moderate advisory, [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99). It affects esbuild 0.24.2 and earlier, which can let a web page read responses from **esbuild's own development server**. The vulnerable copy (0.18.20) comes only through `drizzle-kit`, the dev-time migration generator. Tracelyth never starts esbuild's server, and the production image installs no dev dependencies. **Accepted**; check again when `drizzle-kit` updates.
- **Configuration robustness.** Optional variables left blank, as hosts often pass them, now count as unset instead of stopping the server (`config.test.ts`; CI starts the image with a blank `ANTHROPIC_API_KEY`).
- **Browser test.** `tests/browser/smoke.spec.ts` drives the built dashboard in Chromium:
  - log in, open the blocked run and step through it with the keyboard;
  - open the incident and its fact sheet;
  - create an API key (shown once) and revoke it;
  - switch a policy to flag-only and back;
  - log out.

  It fails on any uncaught error or Content Security Policy violation.

## Found and fixed during this review

- **The production CSP blocked some dashboard fonts.** Vite inlined small font subsets into the CSS as `data:` URLs, and `font-src 'self'` correctly refused them, so those subsets fell back to other fonts. The local preview never showed this because the dev server doesn't send the production policy. The browser test found it. The fix keeps the policy strict and stops Vite inlining fonts (`apps/web/vite.config.ts`). The browser test now fails on any CSP violation.

## Open items

- **Client address behind Render's proxy.** Render's docs don't say how many proxies append to `X-Forwarded-For`. If the last entry is a proxy's address, every visitor shares one per-address bucket for log-in and sign-up. That isn't a bypass, since per-account limits still apply, but it could lock out legitimate users. To be checked after the first deploy ([deploy guide](../deploy.md), step 6).
- **Rate limits are kept in memory.** They are correct for one instance and reset on restart; the free instance restarts after sleeping. Documented in the threat model (T16).
- **Not reviewed by a third party.** This is a self-review by the people who built the system, not a penetration test.

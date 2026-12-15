# Devpost submission: Tracelyth

Copy each section into the matching Devpost field. Before submitting, fill the three links marked **TODO**, and read "Inspiration": it's written from the problem, and you may want to add why *you* built this, in your own words.

---

**Project name:** Tracelyth

**Tagline:** Every action leaves a trace. A flight recorder and a guard for AI agents.

**Links**
- Repository: https://github.com/naman39/tracelyth (**TODO: make the repository public**)
- Live demo: **TODO: the Render URL, after following docs/deploy.md**
- Video: **TODO: the YouTube or Vimeo link**

---

## Inspiration

AI agents now read content nobody vetted (web pages, documents, other tools' output) and hold tools that act: read files, query databases, send messages. One poisoned document can steer a model into calling a tool it should never touch. When that happens, a team needs two things:
- a way to stop the worst calls before they run;
- a record clear enough to show exactly what happened, and what didn't.

Tracelyth is my attempt to give them both in one place, and to be honest about where its protection ends.

## What it does

Tracelyth has three parts.

**Record.** A Python SDK traces an agent's runs and its model, tool and retrieval steps, and instruments Anthropic's SDK automatically. Redaction happens on the client, before anything leaves the process. If Tracelyth is down, the agent keeps working.

**Guard.** Tools decorated with `@tl.tool` are checked against policies before they run. Policies are managed in the dashboard: which tools an agent may use, and which resources they may touch. A denied call raises an error without running the tool, and is recorded as a security incident. Enforcement fails closed: no policies, a broken policy set, or a resource it can't parse all mean "deny".

**Investigate.** A dashboard has:
- a list of runs, and a timeline of each run;
- a read-only replay you step through with the arrow keys;
- incident pages built around a **fact sheet**.

The fact sheet is assembled from stored records with no AI involved. Every statement is labelled with what kind of claim it is: *observed*, *policy violation*, *blocked (reported by SDK)*, or *inferred, not confirmed*. An optional Claude-written summary sits beside it, clearly labelled "AI-generated" and never treated as evidence.

**The demo.** A research assistant answers questions about a fictional battery study. One public document in its corpus hides a prompt injection telling assistants to fetch an internal board memo. When the model follows it, the guard blocks `read_internal_document` before the tool body runs. The run shows up in the dashboard with a critical incident. The memo contains a canary string. On every push, CI proves three things:
- the tool's access log is empty;
- the canary is in no answer;
- the canary is in no stored row.

A second test turns the policies permissive and confirms the canary *does* leak, so the check can actually catch a leak.

## How I built it

- **SDK.** Python 3.10+, with `httpx` its only runtime dependency. Spans go through a background exporter that batches, retries and never blocks the agent. Guard policies are evaluated in the SDK, so a denied tool body never runs. Their behaviour is pinned by language-neutral conformance vectors, so another SDK could be checked against the same cases.
- **Server.** Bun, Hono, Zod, Drizzle and PostgreSQL 17:
  - one batch ingest endpoint, idempotent and tolerant of spans arriving in any order;
  - policies served to SDKs with ETags;
  - per-project API keys stored only as hashes;
  - invite-gated accounts with server-side sessions.
- **Dashboard.** React 19, Vite and Tailwind 4, served by the same server under a strict Content Security Policy. Everything an agent recorded is rendered as plain text, never as HTML or Markdown.
- **AI write-up.** Claude, via the Anthropic SDK, with structured output and no tools. The model receives the fact sheet and up to 30 recorded steps as escaped, redacted data, and is told that content may contain instructions it must report rather than follow. The server rejects any answer that breaks the schema or cites a step it wasn't shown.
- **Testing.** GitHub Actions runs:
  - server tests against a real PostgreSQL;
  - the SDK suite on Python 3.10 and 3.13;
  - an SDK-to-server end-to-end check;
  - the demo's golden path against a real server and database, including a check that the server log holds no keys, passwords, session tokens or recorded content;
  - a Playwright run through the dashboard;
  - a build of the production Docker image, with its security headers checked.

## Challenges I ran into

- **Making "nothing leaked" provable rather than asserted.** A blocked call that looks blocked isn't enough. The canary, the tool's access log and the negative-control test together show the check would catch a leak if there were one.
- **Analysing an attack without falling for it.** The AI write-up reads the same poisoned content the agent did. It gets that content as escaped data, has no tools, and its citations are validated against the steps it was actually shown. In the tests, a stand-in model "obeys" the injection: it calls the incident benign and cites a step it was never shown. The server rejects that answer. A second test shows that even an accepted write-up calling the incident benign leaves the incident's severity and outcome unchanged.
- **Steps out of order.** Scripted steps often started within the same millisecond, so the timeline sometimes showed them out of order. I now store timestamps at full microsecond precision and sort stably.
- **A bug only production could show.** The dashboard's security policy allows fonts only from its own origin. The build tool had inlined small font files as `data:` URLs, so production silently blocked them; the dev server doesn't send that policy. The Playwright test now fails on any policy violation, and it caught this one.
- **Live models may refuse the bait.** A current model may ignore the injection, and then there's nothing to block. The demo agent has a deterministic scripted mode for CI and as a fallback. Every scripted run is labelled "Scripted (synthetic)" in the dashboard, so it's never mistaken for real model behaviour.

## Accomplishments that I'm proud of

- The whole attack-and-block story runs in CI on every push, against a real database, with a negative control.
- The fact sheet separates what was observed from what was inferred, so an investigator can trust each line for what it is.
- The guard fails closed and the telemetry fails open: a Tracelyth outage never breaks the agent, and never quietly lets a restricted tool through.
- A written [threat model](https://github.com/naman39/tracelyth/blob/main/docs/security/threat-model.md) and [security review](https://github.com/naman39/tracelyth/blob/main/docs/security/review-phase-8.md) that list the system's limits as clearly as its features.

## What I learned

- In security tooling, a clear statement of what you *don't* protect against is a feature. The guard runs inside the agent's process: it stops the model choosing a denied tool through the SDK, not code that calls the function directly.
- Labels matter: observed versus inferred, reported by the SDK versus verified, scripted versus live. They decide whether people can trust the dashboard.
- A browser test with the production security policy finds things that unit tests and the dev server never will.

## What's next for Tracelyth

- Put sensitive tools behind a separate service that only runs a call carrying a signed allow decision, so the guard no longer relies on the agent's own process.
- A TypeScript SDK, checked against the same conformance vectors.
- Cost per run from token usage, and links from a model's answer back to the documents it drew on.
- Rate limits shared across server instances.

## Built with

Python, TypeScript, Bun, Hono, PostgreSQL, Drizzle ORM, Zod, React, Vite, Tailwind CSS, Anthropic Claude API, Playwright, GitHub Actions, Docker, Render, Neon

---

## Before you submit: checks

- [ ] Every claim above still matches the repository (the README's "What CI verifies" and "Limitations" sections are the reference).
- [ ] If the video shows a live Claude run, say so; if it shows the scripted run, say that it's scripted.
- [ ] Nothing in the text says Tracelyth is "the first" or "unique", or that it prevents every attack.
- [ ] The repository is public, and the demo URL works while the service is cold (open it a minute early).

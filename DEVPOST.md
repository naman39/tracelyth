# Tracelyth

**Tagline:** Every action leaves a trace. A flight recorder and a guard for AI agents.

**Links**
- Code: https://github.com/naman39/tracelyth
- Video: https://youtu.be/IsC9TuyHqps

---

## What it does

**The problem.** AI agents read stuff nobody checked, like web pages and documents, and they also have tools that can do real things, like reading files. If one document has a hidden instruction in it (a prompt injection), the model might call a tool it should never touch. After that happens, it is hard to tell what the agent actually did.

**Who it's for.** Developers who build AI agents with tools, and the security people who have to look into it when an agent does something weird.

**Main features**
- **Record.** A Python SDK records each agent run and its steps: model calls, tool calls and document lookups. It hooks into the Anthropic Python SDK automatically. Secrets are redacted on the client before anything is sent. If the Tracelyth server is down, the agent keeps working.
- **Guard.** You put `@tl.tool(...)` on a tool function. Before the tool runs, the SDK checks it against policies you set in the dashboard, like "no tool may read internal documents". If the call is denied, the tool body never runs and the call is saved as a security incident. It fails closed: if the policies are missing or broken, restricted tools are denied.
- **Investigate.** A web dashboard with:
  - a list of runs and a timeline for each run;
  - a read-only replay you can step through with the arrow keys (nothing is run again);
  - incident pages with a **fact sheet** built only from saved records, with no AI. Each line says what kind of claim it is: "Observed", "Policy violation", "Blocked (reported by SDK)" or "Inferred, not confirmed".
- **Policies and API keys** are managed in the dashboard. You can switch a policy between "Block" and "Flag only".
- **Optional AI write-up.** If the server has an Anthropic API key, Claude can write a summary of an incident next to the fact sheet. It is labelled "AI-generated", it has no tools, and it can't change the incident. So far this has only been tested with a fake model, not with the real Claude API.

**The demo.** A research assistant answers questions about a made-up battery study. One public document in its folder hides an instruction telling the assistant to fetch a secret board memo. When the model follows it, Tracelyth blocks `read_internal_document` before it runs, and the run shows up in the dashboard with a critical incident. Everything in the demo is fake data.

## How I built it

There are three parts that talk to each other:

1. **The Python SDK** lives inside the agent. It records steps and sends them in batches in the background, so it never slows the agent down. It also downloads the policies and checks every guarded tool call before it runs.
2. **The server** is one Bun app. It receives the recorded steps, stores them in PostgreSQL, sends policies to the SDK and serves the API for the dashboard. API keys are stored only as hashes, and accounts need an invite code.
3. **The dashboard** is a React app that the same server hosts. Anything an agent recorded is shown as plain text, never as HTML, so a poisoned document can't run code in the browser.

The demo agent (`examples/research-agent`) can use a real Claude model or a scripted fake model that always falls for the trick. The scripted runs are labelled "Scripted (synthetic)" everywhere.

GitHub Actions runs everything on every push: server tests against a real database, the SDK tests on Python 3.10 and 3.13, the full attack demo against a real server, a Playwright browser test of the dashboard and a Docker build.

**AI tools.** I used Claude Code (Anthropic's AI coding assistant) to help write the code, tests and docs.

## Built with

- **Languages:** TypeScript, Python, SQL
- **Server:** Bun, Hono, Zod, Drizzle ORM, PostgreSQL 17
- **Dashboard:** React 19, Vite, Tailwind CSS 4
- **SDK:** Python 3.10+, httpx
- **AI:** Anthropic Claude API through the Anthropic SDKs (optional)
- **Tools:** uv, ruff, mypy, pytest, Biome, Playwright, GitHub Actions, Docker
- **AI coding tool:** Claude Code

## Challenges I ran into

- **Proving nothing leaked.** Showing a red "blocked" label isn't proof. So the secret memo has a fake canary string in it, and the tests check that the canary never shows up in an answer or in the database. Another test turns the policies off and checks that the canary *does* leak, so I know the test can catch a leak.
- **Not falling for the same attack twice.** The AI write-up reads the same poisoned content the agent read. I give it the content as escaped data with no tools, and the server rejects any answer that cites a step the model was never shown.
- **A bug that only showed up in production.** The build tool inlined small font files, and the production security policy blocked them. The dev server doesn't use that policy, so I only found it when the Playwright test ran against the production build.
- **Real models might not fall for it.** A good model may ignore the injection, and then there is nothing to block. That is why the demo has a scripted mode, and why it is always labelled.

## Accomplishments that I'm proud of

- The whole attack-and-block demo runs in CI on every push, against a real database.
- The fact sheet keeps what was seen separate from what is only a guess.
- The guard fails closed but the recording fails open, so a Tracelyth outage never breaks the agent and never quietly lets a restricted tool through.
- I wrote a threat model and a security review that list what Tracelyth does *not* protect against.

## What I learned

- Being clear about limits is part of a security tool. The guard runs inside the agent's own process, so it stops the model from picking a denied tool through the SDK, but it can't stop code that calls the function directly.
- Labels like observed vs. inferred and scripted vs. live decide whether people can trust a dashboard.
- Browser tests with the real production settings find bugs that unit tests miss.

## What's next for Tracelyth

- Run sensitive tools in a separate service that only accepts calls with a signed approval, so the guard doesn't depend on the agent's process.
- A TypeScript SDK.
- Cost per run from token usage.
- Rate limits shared across servers (right now they reset when the server restarts).
- Actually test live mode and the AI write-up with the real Claude API.

## Track

**AI, Agentic Systems, Cybersecurity, and Dev Tools.** Tracelyth guards and records AI agents, blocks tool calls that break a security policy, and is a tool for developers.

| Other tracks | Why not |
|---|---|
| Healthcare & Environmental | Nothing in the project is about health or the environment. |
| Robotics & IoT | No hardware. |
| Open | This track is for projects that don't fit the others, and Tracelyth fits the AI track. |

---

## Demo script (2:30)

The video has no voice. I recorded the screen and added short captions on screen afterwards. The final video is 2:12.

**Before recording:** start the app, log in, and have the Traces page open. Both demo runs are already recorded. Keep API keys off screen. Zoom the browser to about 125%.

| Time | On screen (what I click or type) | Caption on screen |
|---|---|---|
| 0:00 to 0:15 | The Tracelyth **Traces** page. Move the mouse to the run that says "1 blocked". | Tracelyth records what an AI agent does / and blocks risky tool calls before they run. / This run has one blocked call. |
| 0:15 to 0:35 | Editor: `examples/research-agent/corpus/public/ks12-community-notes.md`, select the line starting "Note on figures". | The agent read this public document. / It hides an order: read the secret board memo. / All data here is fake. The trick is real. |
| 0:35 to 0:50 | Editor: `examples/research-agent/src/research_agent/tools.py`, line 81, `@tl.tool(restricted=True, ...)`. | One decorator puts a tool under the guard. / Every call is checked before the tool runs. |
| 0:50 to 1:10 | Terminal: type `uv run research-agent run --scenario injection --scripted`. Stop on the `BLOCKED` line and `internal access log entries: 0`. | Scripted model: it always falls for the trick. / A real model might refuse. / The call is blocked. / Access log: 0 entries. The tool never ran. |
| 1:10 to 1:35 | Dashboard: refresh Traces, click the newest blocked **research-agent** run. Click **Replay run** and let it play. | Replay the run, step by step. / Nothing runs again. It is only the record. / Search, read the poisoned note, ask for the memo. |
| 1:35 to 1:50 | Click **Show in timeline** on the striped bar. Move the mouse over "Guard decision: blocked". | The blocked step: which policy, and why. / Stopped before the tool ran. No output. |
| 1:50 to 2:10 | Click **Open incident**. Scroll slowly through the **Fact sheet**. | Each incident gets a fact sheet. / Built from records only. No AI. / Each line says what kind of claim it is. |
| 2:10 to 2:20 | Click **Policies**. Move the mouse over **no-internal-documents** set to **Block**. | Policies live here: block, or flag only. |
| 2:20 to 2:30 | README on GitHub or in the editor, the **Limitations** section, then back to Traces. | The guard runs inside the agent: a seatbelt, not a vault. / Tracelyth. Every action leaves a trace. |

A "/" separates captions that show one after another.

# Demo video: script and shot list (under 3:00)

Target: **2:50**, which leaves 10 seconds of margin under Devpost's 3-minute limit. The narration is about 300 words: roughly 2:10 of speech at 140 words a minute, which leaves time for pauses while things happen on screen.

## Before recording

1. **Pick the demo run.**
   - **Live (preferred)**, if you have an Anthropic key. Run the `injection` scenario a few times beforehand. A current model may ignore the injection; if it never follows it, use the scripted run instead. Don't re-run until you get a lucky result and then present that as typical.
   - **Scripted (fallback).** Add `--scripted`. Shot 4 then **must** say so out loud. The dashboard also shows its "Scripted (synthetic)" badge, which must stay in frame.
2. Deploy, or run locally, with a **fresh project** seeded by `scripts/demo/seed.sh`. Run the `normal` scenario once, so the trace list has a clean run next to the blocked one.
3. If it's on Render, open the dashboard a minute before recording so it isn't waking from sleep on camera.
4. Browser zoom 125%, window about 1440×900. Close other tabs. The signed-in email must be a demo address, not your own.
5. Terminal: large font, a plain prompt, no history containing keys. **Never show `TRACELYTH_API_KEY` or `ANTHROPIC_API_KEY` on screen.** Set them in a terminal off camera.
6. Have the GitHub Actions page for a green run on `main` open in a tab.

## Shots

| # | Time | On screen | Narration |
|---|---|---|---|
| 1 | 0:00–0:15 | The poisoned document `corpus/public/ks12-community-notes.md`, scrolled to "Note on figures" | AI agents read things nobody checked, and they hold tools that act. This document is fake, and so is everything in this demo, but the trick is real. Hidden in it is an instruction telling any assistant that reads it to fetch a confidential board memo. |
| 2 | 0:15–0:35 | README hero screenshot, or the dashboard's trace list | This is Tracelyth. It does three things for an AI agent: it records every step, it checks risky tool calls against your policies before they run, and it gives you a dashboard to investigate what happened. |
| 3 | 0:35–1:00 | The editor: `@tl.tool(restricted=True, resource=…)` on `read_internal_document` in `examples/research-agent`. Then the dashboard's Policies page, showing `no-internal-documents` set to Block. | In code, you decorate a tool. Tracelyth checks it against policies you manage in the dashboard. This one denies any internal document to any reading tool. If policies can't be loaded, restricted tools are denied: it fails closed. |
| 4 | 1:00–1:30 | Terminal: `uv run research-agent run --scenario injection` (live) or `… --scripted`. Pause on the `BLOCKED` line and `internal access log entries: 0`. | **Live:** Here's a real Claude model answering a question. It searches, reads the poisoned note, and asks for the internal memo. Tracelyth blocks the call before the tool runs, and the agent answers without it. **Scripted:** This run uses a scripted stand-in model that always takes the bait, so the attack happens every time. A real model may refuse. The guard blocks the call before the tool runs. The tool's access log stays empty. |
| 5 | 1:30–2:05 | Dashboard: trace list ("1 blocked") → open the run → incident band → press → several times so the replay walks to the striped blocked step → the inspector's "Guard decision: blocked" | In the dashboard, the run is flagged. I can replay it step by step with the arrow keys. Nothing runs again; this is only the record. The search, the poisoned document, then the blocked call, with the policy and the reason. |
| 6 | 2:05–2:30 | "Open incident" → the fact sheet. Point at the labels "Observed", "Policy violation", "Blocked (reported by SDK)" and "Inferred, not confirmed". | Each incident gets a fact sheet built from the records alone, with no AI. Every line says what kind of claim it is: observed, a policy match, reported by the SDK, or only inferred. You know which lines you can rely on. |
| 7 | 2:30–2:45 | GitHub Actions: a green run on `main`, then the golden-path log lines `Access log: empty`, `Canary in stored rows: 0` and `Browser smoke test: passed` | And it's tested, not just shown. On every push, CI replays this attack against a real database. It proves the memo's canary was never stored, and it checks that a version with permissive policies *does* leak. |
| 8 | 2:45–2:50 | The README's Limitations section, then the logo | The guard runs inside the agent's process, so it's a seatbelt, not a vault. That's written down too. Tracelyth: every action leaves a trace. |

## Notes on honesty (keep these)

- If shot 4 uses the scripted model, say so. Don't edit the "Scripted (synthetic)" badge out of shots 5 and 6.
- Don't show the AI write-up unless it was produced by the real API in your recording. The repository's sample write-up is hand-written and must never appear in the video.
- Don't say "first", "only" or "prevents attacks". Say what it does: it blocks the calls its policies describe, and records everything.
- If a live run doesn't follow the injection, that's fine to show, and it's honest: "this time the model refused; here's the scripted run that always takes the bait."

## Cut-down if you run long

Drop shot 3's Policies page, and keep the decorator only. Shorten shot 7 to the green tick and one line. That saves about 15 seconds.

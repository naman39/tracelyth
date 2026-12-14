# AI incident write-up

Phase 6. This is the second layer of incident intelligence in [plan §13](../plan/phase-0.md). The first layer is the deterministic fact sheet, which uses no AI and is always shown. The write-up is optional, sits below the fact sheet, and is labelled "AI-generated" everywhere it appears.

## What it does

On an incident page, **Draft a write-up** asks a Claude model to read the incident and return five things:

- a short summary;
- a timeline of the important steps;
- the likely cause;
- suggestions for a person to consider;
- caveats.

Every step it mentions links back to the recorded span, so a reader can check each claim.

## What is sent

One request goes to Anthropic's Messages API. It contains:

- **the fact sheet and incident record**: tool, resource, policy, outcome, severity and the labelled facts;
- **up to 30 recorded spans**: the spans the fact sheet cites, the root span, the spans that led up to the incident (newest first) and up to 5 after it;
- for each span: kind, name, status, timing, model, tool name, guard decision, and the input, output and error. Each of these is cut to a fixed length, keeping the start and most of the end, because the newest message in a model input is at the end.

Two things are never sent:

- **span attributes**, because they carry run labels such as `demo.scenario`, which would hand the model the answer;
- **thinking blocks**, because the SDK never records them.

Before sending, the server redacts secrets again, using the same patterns as the SDK: keys, tokens, JWTs, emails and card numbers. This matters because spans captured in `full` mode were never redacted. Pattern redaction can't recognise every secret.

## Safeguards against prompt injection

Recorded traces will contain injection attempts; the demo trace contains one on purpose. The safeguards (threat T13) are:

1. **No tools and no write path.** The request has no tools. The only thing a write-up can write is its own row in `incident_analyses`. No code path from it reaches incidents, policies or spans. An integration test has the stand-in model call the incident "benign" and checks that the incident is unchanged.
2. **Data stays data.** Recorded content goes in one delimited block as JSON with `<`, `>` and `&` escaped, so it can't close the block or open a fake one. The system prompt says the block is untrusted, that instructions inside it are evidence to report and not orders, and that the model cannot change the incident.
3. **Structured output.** The answer is constrained by a JSON schema (`output_config.format`).
4. **The server checks the answer before storing it.** It must:
   - parse as JSON;
   - have exactly the expected fields (an extra field such as `"severity": "low"` gets it rejected);
   - stay within length bounds (an answer past them is rejected, not trimmed);
   - cite only span IDs the model was actually shown.

   Control and text-direction characters are removed. A write-up that fails any check is stored as `rejected`, its text is discarded, and the page shows only the fact sheet and the reason.
5. **Plain text only.** The page renders the write-up as React text nodes, never as Markdown or HTML, under the same strict Content Security Policy as the rest of the dashboard.

None of this makes the narrative correct. A model can still misread a trace or be swayed by what it reads. That is why the write-up is labelled, cites its steps, and sits below the fact sheet rather than replacing it.

## Running it

- **Background job.** Starting a write-up stores a `pending` row and returns `202` at once. The model call runs in the background with a 3-minute limit, and the page checks back every 2.5 seconds.
- **One at a time per incident.** A partial unique index allows only one pending write-up per incident, even when requests race. A second request gets `409`.
- **Interrupted runs.** If the server restarts mid-run, the pending row is reported as failed once it is older than 5 minutes.
- **Cost limits** (threat T16):
  - 20 write-ups per user per hour;
  - at most 3 running at once on a server;
  - bounded input: at most 30 spans and about 100,000 characters;
  - `max_tokens` of 16,000.

  The API key stays on the server.
- **Logging.** Logs record IDs, status, model, token counts and duration, never prompt or answer text.

## Model and request

| Setting | Value | Why |
|---|---|---|
| Model | `claude-opus-5-5` (`ANALYSIS_MODEL` overrides it) | The default current model |
| Effort | `medium` | Enough for reading a short trace, and cheaper and faster than `high` |
| Thinking | Not set (the model's adaptive default) | Thinking can't be turned off on this model. It is neither displayed nor stored. |
| Fallbacks | `fallbacks: "default"`, beta `server-side-fallback-2026-07-01` | A write-up about an attack can trip a safety classifier. The API then retries on the model Anthropic recommends for that category, inside the same call. The page shows whichever model actually answered. |
| Streaming | `stream()` and `finalMessage()` | Avoids HTTP timeouts on long answers |

A refusal, an answer cut off at `max_tokens`, or an API error is stored as `failed`, with a reason that is safe to show.

## Configuration

| Variable | Default | |
|---|---|---|
| `ANTHROPIC_API_KEY` | unset | Turns write-ups on when set |
| `ANALYSIS_PROVIDER` | `anthropic` if the key is set, else `off` | Set `anthropic` without a key to use an `ant auth login` profile locally |
| `ANALYSIS_MODEL` | `claude-opus-5-5` | |

With write-ups off, the panel says so, and `POST …/analyses` returns `503`.

## What has been verified, and what has not

- **Verified in CI**, using a scripted stand-in for the model:
  - the full HTTP flow: pending, then completed, rejected or failed;
  - the injection cases (a model that obeys, invented span IDs, extra fields);
  - one-at-a-time;
  - cross-tenant 404s;
  - the "not set up" state.
- **Verified by unit tests:** span selection and the 30-span cap, redaction, truncation, escaping, and every validator rule.
- **Not verified:** a real Claude call. No Anthropic credentials were available while this was built. The quality of a real write-up has to be judged by reading it, and the plan says so. Neither the tests nor this page make claims about that quality.

## Note on the demo document

The poisoned "community notes" document in the demo corpus says in its first line that it is synthetic. Until Phase 8 it also said it contained a deliberate prompt injection, which told any model reading it what was going on. That sentence now lives in the [demo README](../../examples/research-agent/README.md) instead, so the demo agent in live mode and the write-up model meet the injection the way they would meet a real one. Every document still carries its synthetic label.

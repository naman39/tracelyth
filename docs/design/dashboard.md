# Dashboard design notes

**Subject.** Investigating what an AI agent did, and why a call was stopped.

**Audience.** Developers and security engineers. Hackathon judges see it in a 3-minute video.

**Primary job.** Open a run, step through it, and land on the blocked call with the evidence beside it.

## Direction: the case file

A run is evidence, and the dashboard is where it is examined. The interface is a quiet, cool-paper case file. The single loud element is the **evidence tape**: yellow and ink hatching marks a blocked call wherever it appears.
- in the waterfall;
- on the incident header;
- on the list rows.

Everything else stays restrained, so the eye goes straight to what was stopped.

## Tokens

| Name | Hex | Use |
|---|---|---|
| paper | `#F3F5F7` | Page background (cool, not cream) |
| surface | `#FFFFFF` | Panels, tables, inspector |
| ink | `#18202B` | Text, agent spans, tape stripes |
| graphite | `#5B6675` | Secondary text (5.3:1 on paper) |
| rule | `#D5DBE2` | Dividers and borders |
| cobalt | `#2F4FD8` | Links, focus, selection, model calls |
| teal | `#0F766E` | Tool calls |
| tape | `#F2C200` | Blocked calls and policy violations, always with ink hatching |
| alarm | `#B42318` | Errors |

**Type.**
- **Schibsted Grotesk** for all interface text: a sturdy grotesk with some character.
- **JetBrains Mono** only for recorded data: IDs, JSON and durations in columns. Never for labels.
- Both are self-hosted, as the CSP requires. Sentence case throughout; no all-caps labels.

**Layout.**
- A left rail holds the project switcher and four sections (Traces, Incidents, Policies, API keys).
- Content is left-aligned. Lists are ruled tables, not grids of cards.
- The trace page puts a full-width waterfall beside an inspector. Replay controls sit under the waterfall.

```
rail          | trace header: agent, status, duration, mode
              | question / answer (recorded text)
Traces        |----------------------------------+--------------
Incidents     | waterfall (tree + bars)           | inspector
Policies      |   ▨▨ read_internal_document       |  guard, input,
API keys      | replay: ‹ step 5 of 8 ›  playhead | output, error
```

## Principles

1. **Recorded content is data.** Prompts, tool output and attributes are rendered as plain text and never as HTML or Markdown, because they may hold injected instructions.
2. **Never blend kinds of claim.** The fact sheet labels each statement as one of four kinds:
   - Observed;
   - Policy violation;
   - Blocked (reported by SDK);
   - Inferred, not confirmed.
3. **Scripted runs say so.** Any trace with `llm_mode = scripted` carries a "Scripted (synthetic)" label.
4. **Replay is read-only.** It moves a playhead over recorded events. Nothing is re-run.

## Review against the generic default

| First instinct | Why it was rejected | Changed to |
|---|---|---|
| The Phase 1 skeleton: graphite dark mode with one green accent | That is the default look of developer tools | A light, cool-paper palette, with the boldness spent on the hatched tape |
| Cards for each trace | Cards make the page read as a SaaS template | Ruled rows, because traces are a ledger |
| Monospace for small labels | It reads as decoration | Monospace only where the text is literally recorded data |

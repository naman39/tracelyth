# Dashboard fixtures (synthetic)

Real responses from the dashboard API, saved by `scripts/e2e/demo-golden.sh` (with `FIXTURE_DIR` set) during a CI run of the synthetic demo agent in scripted mode. CI uploads them as the `dashboard-fixtures` artifact.

`TRACELYTH_FIXTURES=1 bun run dev` serves them in place of the API, so the dashboard can be worked on without a database. Fixture mode is read-only and is only part of the dev server, never a build.

The data is fictional: there are no API key secrets and no canary string in these files.

`analysis.sample.json` is the one file not recorded from the API: hand-written sample text that `TRACELYTH_FIXTURES=writeup` shows in the AI write-up panel, to check its layout. Every line of it says it is a sample, and its model name is "sample text, not a model". It must never be presented as model output.

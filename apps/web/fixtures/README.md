# Dashboard fixtures (synthetic)

Real responses from the dashboard API, saved by `scripts/e2e/demo-golden.sh` (with `FIXTURE_DIR` set) during a CI run of the synthetic demo agent in scripted mode. CI uploads them as the `dashboard-fixtures` artifact.

`TRACELYTH_FIXTURES=1 bun run dev` serves them in place of the API, so the dashboard can be worked on without a database. Fixture mode is read-only and is only part of the dev server, never a build.

The data is fictional: there are no API key secrets and no canary string in these files.

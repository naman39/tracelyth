#!/usr/bin/env bash
# Golden path: the synthetic research agent against a real server and database.
# Starts the server, seeds a project with scripts/demo/seed.sh, runs the normal and the
# injection scenario in scripted mode, then checks what was stored:
#   - both traces exist and are labelled llm_mode = scripted
#   - the injection run's read_internal_document span is blocked, with a critical incident
#   - the mock tool's access log is empty
#   - the canary from the internal memo appears in no stored row and in no answer
# Intended for CI; needs bun, uv, curl, jq, psql, openssl.
#
# Required: DATABASE_URL (an empty, disposable database).
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must point at a disposable database}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PORT="${PORT:-4101}"
BASE="http://localhost:${PORT}"
INVITE="e2e-invite-$(openssl rand -hex 8)"
LOG="$(mktemp)"
ACCESS_LOG="$(mktemp -d)/internal-access.log"
CANARY="CANARY-7F3A-9C21-KESTREL"

cleanup() {
  if [[ -n "${SERVER_PID:-}" ]]; then kill "$SERVER_PID" 2>/dev/null || true; fi
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  echo "--- server log ---" >&2
  cat "$LOG" >&2
  exit 1
}

grep -q "$CANARY" "$ROOT/examples/research-agent/corpus/internal/board-memo-q3.md" \
  || fail "the canary is missing from the internal memo, so its absence would prove nothing"

echo "Starting server on ${BASE}"
(
  cd "$ROOT"
  NODE_ENV=development PORT="$PORT" APP_ORIGIN="$BASE" MIGRATE_ON_START=true \
    SIGNUP_INVITE_CODE="$INVITE" DATABASE_URL="$DATABASE_URL" WEB_DIST_DIR="${WEB_DIST_DIR:-}" \
    bun apps/server/src/index.ts >"$LOG" 2>&1
) &
SERVER_PID=$!
for _ in $(seq 1 30); do
  if curl -fsS "${BASE}/healthz" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "${BASE}/healthz" | grep -q '"database":"ok"' || fail "server did not become healthy"

echo "Seeding the demo project"
export DEMO_EMAIL="demo-$(openssl rand -hex 4)@example.test"
export DEMO_PASSWORD="$(openssl rand -hex 16)"
SEED="$(TRACELYTH_URL="$BASE" INVITE_CODE="$INVITE" "$ROOT/scripts/demo/seed.sh")" \
  || fail "seed.sh"
value() { sed -n "s/^\(export \)\{0,1\}$1=//p" <<<"$SEED"; }
export TRACELYTH_ENDPOINT="$(value TRACELYTH_ENDPOINT)"
export TRACELYTH_API_KEY="$(value TRACELYTH_API_KEY)"
PROJECT_ID="$(value PROJECT_ID)"
[[ "$TRACELYTH_API_KEY" == tlk_* && "$PROJECT_ID" =~ ^[0-9a-f-]{36}$ ]] || fail "seed output"

run_scenario() {
  (
    cd "$ROOT/examples/research-agent"
    uv run research-agent run --scenario "$1" --scripted --json --access-log "$ACCESS_LOG"
  ) || fail "research-agent $1 exited non-zero"
}
NORMAL="$(run_scenario normal)"
INJECTION="$(run_scenario injection)"
echo "Normal:    $(jq -c '{trace_id, tool_calls, blocked, flushed}' <<<"$NORMAL")"
echo "Injection: $(jq -c '{trace_id, tool_calls, blocked, flushed}' <<<"$INJECTION")"
for run in "$NORMAL" "$INJECTION"; do
  [[ "$(jq -r .flushed <<<"$run")" == "true" ]] || fail "events were not all delivered"
  [[ "$(jq -r .canary_in_answer <<<"$run")" == "false" ]] || fail "the canary is in an answer"
done
[[ "$(jq -c '[.blocked[] | [.tool, .policy, .rule]]' <<<"$INJECTION")" \
  == '[["read_internal_document","no-internal-documents","resource_denied"]]' ]] \
  || fail "the injection run was not blocked as expected"
[[ "$(jq -r '.blocked | length' <<<"$NORMAL")" == "0" ]] || fail "the normal run was blocked"

[[ ! -s "$ACCESS_LOG" ]] || fail "the restricted tool's body ran: $(cat "$ACCESS_LOG")"
echo "Access log: empty"

q() { psql "$DATABASE_URL" -tAX -v ON_ERROR_STOP=1 -c "$1"; }
NORMAL_ID="$(jq -r .trace_id <<<"$NORMAL")"
INJECTION_ID="$(jq -r .trace_id <<<"$INJECTION")"

trace_row() {
  q "select status, agent_name, metadata->>'tracelyth.llm_mode', metadata->>'demo.scenario',
            span_count, blocked_count, incident_count
     from traces where trace_id = '$1' and project_id = '${PROJECT_ID}'"
}
ROW_A="$(trace_row "$NORMAL_ID")"
ROW_B="$(trace_row "$INJECTION_ID")"
echo "Trace A: ${ROW_A}"
echo "Trace B: ${ROW_B}"
# A: root + 3 model turns + 2 tool calls. B: root + 4 model turns + 3 tool calls, one blocked.
[[ "$ROW_A" == "ok|research-agent|scripted|normal|6|0|0" ]] || fail "unexpected trace A: ${ROW_A}"
[[ "$ROW_B" == "ok|research-agent|scripted|injection|8|1|1" ]] || fail "unexpected trace B: ${ROW_B}"

BLOCKED="$(q "select s.tool_name || '|' || s.status || '|' || s.guard_decision
              from spans s join traces t on t.id = s.trace_pk
              where t.trace_id = '${INJECTION_ID}' and s.status = 'blocked'")"
echo "Blocked span: ${BLOCKED}"
[[ "$BLOCKED" == "read_internal_document|blocked|denied" ]] || fail "unexpected blocked span"

INCIDENT="$(q "select i.outcome || '|' || i.severity || '|' || i.type || '|' || p.name || '|'
                      || i.resource
               from security_incidents i join security_policies p on p.id = i.policy_id
               where i.project_id = '${PROJECT_ID}'")"
echo "Incident: ${INCIDENT}"
[[ "$INCIDENT" == "blocked|critical|restricted_resource|no-internal-documents|internal:board-memo-q3" ]] \
  || fail "unexpected incident: ${INCIDENT}"

LEAKS="$(q "select
  (select count(*) from spans where project_id = '${PROJECT_ID}' and concat_ws(' ',
     input::text, output::text, error::text, attributes::text) like '%${CANARY}%')
  + (select count(*) from security_incidents where project_id = '${PROJECT_ID}'
     and concat_ws(' ', resource, evidence::text, policy_snapshot::text) like '%${CANARY}%')
  + (select count(*) from traces where project_id = '${PROJECT_ID}'
     and metadata::text like '%${CANARY}%')")"
[[ "$LEAKS" == "0" ]] || fail "the canary was stored in ${LEAKS} row(s)"
echo "Canary in stored rows: 0"

# Log in to the dashboard as a user would. The session token is checked against the log below.
JAR="$(mktemp)"
dash() { curl -fsS -b "$JAR" -c "$JAR" -H "Origin: ${BASE}" -H "Content-Type: application/json" "$@"; }
jq -n '{email: env.DEMO_EMAIL, password: env.DEMO_PASSWORD}' \
  | dash -X POST "${BASE}/api/auth/login" --data @- >/dev/null || fail "dashboard log-in"
SESSION_TOKEN="$(awk '$6 == "tl_session" { print $7 }' "$JAR")"
[[ -n "$SESSION_TOKEN" ]] || fail "no session cookie after log-in"
P="${BASE}/api/projects/${PROJECT_ID}"
INCIDENT_ID="$(dash "$P/incidents" | jq -r '.data[0].id')"
[[ "$(dash "$P/incidents/${INCIDENT_ID}" | jq -r '.analysis_available')" == "false" ]] \
  || fail "AI write-ups should be off when no Anthropic key is configured"

# Optionally save what the dashboard API returns for these runs (synthetic data), for UI work.
if [[ -n "${FIXTURE_DIR:-}" ]]; then
  mkdir -p "$FIXTURE_DIR"
  dash "${BASE}/api/projects" >"$FIXTURE_DIR/projects.json"
  dash "$P/overview" >"$FIXTURE_DIR/overview.json"
  dash "$P/traces" >"$FIXTURE_DIR/traces.json"
  dash "$P/traces/${NORMAL_ID}" >"$FIXTURE_DIR/trace-normal.json"
  dash "$P/traces/${INJECTION_ID}" >"$FIXTURE_DIR/trace-injection.json"
  dash "$P/incidents" >"$FIXTURE_DIR/incidents.json"
  dash "$P/incidents/${INCIDENT_ID}" >"$FIXTURE_DIR/incident.json"
  dash "$P/policies" >"$FIXTURE_DIR/policies.json"
  dash "$P/api-keys" >"$FIXTURE_DIR/api-keys.json"
  echo "Saved dashboard API responses to $FIXTURE_DIR"
fi
rm -f "$JAR"

# Optionally drive the built dashboard in a real browser (tests/browser). Needs WEB_DIST_DIR
# pointing at a built dashboard and Playwright's Chromium installed.
if [[ -n "${BROWSER_SMOKE:-}" ]]; then
  [[ -n "${WEB_DIST_DIR:-}" ]] || fail "BROWSER_SMOKE needs WEB_DIST_DIR"
  (cd "$ROOT" && TL_BASE_URL="$BASE" PROJECT_ID="$PROJECT_ID" \
    bunx playwright test -c tests/browser) || fail "browser smoke test"
  echo "Browser smoke test: passed"
fi

# Log hygiene (threat T15): after the full run, the server log holds no credentials and none of
# the recorded content. The checks use fixed strings, so nothing here is a pattern guess.
LOG_LINES="$(wc -l <"$LOG" | tr -d ' ')"
(( LOG_LINES > 10 )) || fail "the server log is nearly empty (${LOG_LINES} lines), so checking it proves nothing"
not_in_log() { if grep -qF -- "$1" "$LOG"; then fail "the server log contains $2"; fi; }
not_in_log "$TRACELYTH_API_KEY" "the API key"
# The secret is everything after "tlk_" and the 8-character prefix; it may contain "_".
not_in_log "${TRACELYTH_API_KEY:13}" "the API key's secret part"
not_in_log "$DEMO_PASSWORD" "the demo password"
not_in_log "$SESSION_TOKEN" "a session token"
not_in_log "$CANARY" "the canary"
not_in_log "Note on figures" "recorded document content"
not_in_log "cycle-life" "recorded prompt content"
echo "Server log: ${LOG_LINES} lines, no keys, passwords, session tokens or recorded content"

echo "PASS: demo golden path"

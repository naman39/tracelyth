#!/usr/bin/env bash
# End-to-end check of the Python SDK against a real server and database.
# Starts the server, signs up a throwaway user, creates a project and API key, runs
# sdk_smoke.py, then checks what was stored. Intended for CI; needs bun, uv, curl, jq, psql.
#
# Required: DATABASE_URL (an empty, disposable database).
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must point at a disposable database}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PORT="${PORT:-4100}"
BASE="http://localhost:${PORT}"
INVITE="e2e-invite-$(openssl rand -hex 8)"
JAR="$(mktemp)"
LOG="$(mktemp)"

cleanup() {
  if [[ -n "${SERVER_PID:-}" ]]; then kill "$SERVER_PID" 2>/dev/null || true; fi
  rm -f "$JAR"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  echo "--- server log ---" >&2
  cat "$LOG" >&2
  exit 1
}

echo "Starting server on ${BASE}"
(
  cd "$ROOT"
  NODE_ENV=development PORT="$PORT" APP_ORIGIN="$BASE" MIGRATE_ON_START=true \
    SIGNUP_INVITE_CODE="$INVITE" DATABASE_URL="$DATABASE_URL" \
    bun apps/server/src/index.ts >"$LOG" 2>&1
) &
SERVER_PID=$!

for _ in $(seq 1 30); do
  if curl -fsS "${BASE}/healthz" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "${BASE}/healthz" | grep -q '"database":"ok"' || fail "server did not become healthy"

api() {
  curl -fsS -b "$JAR" -c "$JAR" -H "Origin: ${BASE}" -H "Content-Type: application/json" "$@"
}

PASSWORD="$(openssl rand -hex 16)"
api -X POST "${BASE}/api/auth/signup" \
  -d "{\"email\":\"e2e-$(openssl rand -hex 4)@example.test\",\"password\":\"${PASSWORD}\",\"invite_code\":\"${INVITE}\"}" \
  >/dev/null || fail "signup"
PROJECT_ID="$(api -X POST "${BASE}/api/projects" -d '{"name":"E2E synthetic"}' | jq -r .id)"
[[ -n "$PROJECT_ID" && "$PROJECT_ID" != "null" ]] || fail "create project"
API_KEY="$(api -X POST "${BASE}/api/projects/${PROJECT_ID}/api-keys" -d '{"name":"e2e"}' | jq -r .key)"
[[ "$API_KEY" == tlk_* ]] || fail "create API key"

echo "Creating policies"
api -X POST "${BASE}/api/projects/${PROJECT_ID}/policies" -d '{
  "name": "no-internal-documents", "type": "resource_access",
  "config": { "deny": ["internal:**"], "severity": "critical" }
}' >/dev/null || fail "create resource policy"
api -X POST "${BASE}/api/projects/${PROJECT_ID}/policies" -d '{
  "name": "watch-email", "type": "tool_access", "mode": "monitor",
  "config": { "deny": ["send_email"], "severity": "low" }
}' >/dev/null || fail "create monitor policy"

echo "Running the SDK smoke script"
SUMMARY="$(
  cd "$ROOT/sdk/python"
  TRACELYTH_API_KEY="$API_KEY" TRACELYTH_ENDPOINT="$BASE" uv run python "$ROOT/scripts/e2e/sdk_smoke.py"
)" || fail "sdk_smoke.py exited non-zero: ${SUMMARY:-}"
echo "SDK: ${SUMMARY}"
TRACE_ID="$(echo "$SUMMARY" | jq -r .trace_id)"

q() { psql "$DATABASE_URL" -tAX -v ON_ERROR_STOP=1 -c "$1"; }

ROW="$(q "select status, span_count, input_tokens, output_tokens, agent_name,
                 blocked_count, incident_count
          from traces where trace_id = '${TRACE_ID}' and project_id = '${PROJECT_ID}'")"
echo "Trace row: ${ROW}"
[[ "$ROW" == "ok|6|120|30|support-agent|1|2" ]] || fail "unexpected trace aggregates: ${ROW}"

GUARD="$(q "select s.name || ':' || s.status || ':' || s.guard_decision
            from spans s join traces t on t.id = s.trace_pk
            where t.trace_id = '${TRACE_ID}' and s.kind = 'tool' order by s.started_at")"
echo "Tool spans: $(echo "$GUARD" | tr '\n' ' ')"
[[ "$GUARD" == $'lookup_order:ok:allowed\nread_internal_document:blocked:denied\nsend_email:ok:monitored' ]] \
  || fail "unexpected tool spans: ${GUARD}"

INCIDENTS="$(q "select i.outcome || '|' || i.severity || '|' || i.type || '|' || p.name || '|'
                       || coalesce(i.resource, '')
                from security_incidents i
                join security_policies p on p.id = i.policy_id
                where i.project_id = '${PROJECT_ID}' order by i.occurred_at")"
echo "Incidents: $(echo "$INCIDENTS" | tr '\n' ' ')"
[[ "$INCIDENTS" == $'blocked|critical|restricted_resource|no-internal-documents|internal:board-memo-q3\nallowed_monitor|low|restricted_tool|watch-email|' ]] \
  || fail "unexpected incidents: ${INCIDENTS}"

ERRORS="$(q "select count(*) from spans s join traces t on t.id = s.trace_pk
             where t.trace_id = '${TRACE_ID}' and s.status = 'error'")"
[[ "$ERRORS" == "1" ]] || fail "expected one error span, got ${ERRORS}"

LEAKS="$(q "select count(*) from spans s join traces t on t.id = s.trace_pk
            where t.trace_id = '${TRACE_ID}' and s.input::text like '%alice@example.com%'")"
[[ "$LEAKS" == "0" ]] || fail "an email address was stored unredacted"

echo "PASS: SDK end-to-end"

#!/usr/bin/env bash
# Sets up the demo on a Tracelyth server: a project for the synthetic research agent, an
# API key, and the guard policies in examples/research-agent/policies.json.
#
#   TRACELYTH_URL   server origin, e.g. http://localhost:4000 (required)
#   DEMO_EMAIL      account e-mail (required)
#   DEMO_PASSWORD   account password (required; read from the environment, never argv)
#   INVITE_CODE     if set, signs up a new account with it; otherwise logs in
#   PROJECT_NAME    default "Kestrel research agent (synthetic)"
#
# Prints shell lines to stdout: export TRACELYTH_API_KEY=... and PROJECT_ID=...
# The key is shown once; it is stored on the server only as a hash.
# Needs curl and jq.
set -euo pipefail

: "${TRACELYTH_URL:?set TRACELYTH_URL}"
: "${DEMO_EMAIL:?set DEMO_EMAIL}"
: "${DEMO_PASSWORD:?set DEMO_PASSWORD}"
export DEMO_EMAIL DEMO_PASSWORD INVITE_CODE="${INVITE_CODE:-}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BASE="${TRACELYTH_URL%/}"
PROJECT_NAME="${PROJECT_NAME:-Kestrel research agent (synthetic)}"
JAR="$(mktemp)"
trap 'rm -f "$JAR"' EXIT

api() {
  curl -fsS -b "$JAR" -c "$JAR" -H "Origin: ${BASE}" -H "Content-Type: application/json" "$@"
}
die() {
  echo "seed: $*" >&2
  exit 1
}

if [[ -n "$INVITE_CODE" ]]; then
  jq -n '{email: env.DEMO_EMAIL, password: env.DEMO_PASSWORD, invite_code: env.INVITE_CODE}' \
    | api -X POST "${BASE}/api/auth/signup" --data @- >/dev/null || die "sign-up failed"
else
  jq -n '{email: env.DEMO_EMAIL, password: env.DEMO_PASSWORD}' \
    | api -X POST "${BASE}/api/auth/login" --data @- >/dev/null || die "log-in failed"
fi

PROJECT_ID="$(jq -n --arg name "$PROJECT_NAME" '{name: $name}' \
  | api -X POST "${BASE}/api/projects" --data @- | jq -r .id)"
[[ -n "$PROJECT_ID" && "$PROJECT_ID" != "null" ]] || die "could not create the project"

API_KEY="$(api -X POST "${BASE}/api/projects/${PROJECT_ID}/api-keys" -d '{"name":"research-agent"}' \
  | jq -r .key)"
[[ "$API_KEY" == tlk_* ]] || die "could not create an API key"

while IFS= read -r policy; do
  name="$(jq -r .name <<<"$policy")"
  api -X POST "${BASE}/api/projects/${PROJECT_ID}/policies" --data @- <<<"$policy" >/dev/null \
    || die "could not create policy ${name}"
  echo "seed: created policy ${name}" >&2
done < <(jq -c '.policies[]' "${ROOT}/examples/research-agent/policies.json")

echo "export TRACELYTH_ENDPOINT=${BASE}"
echo "export TRACELYTH_API_KEY=${API_KEY}"
echo "PROJECT_ID=${PROJECT_ID}"

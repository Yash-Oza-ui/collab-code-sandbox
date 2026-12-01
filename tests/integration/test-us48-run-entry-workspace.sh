#!/usr/bin/env bash
# Integration test for US-48 / Issue #212: Run a selection of modules or the whole workspace (FR25.3).
#
# Over real HTTP + WebSocket against sync-service (and execution-service when available), verifies:
#   - No entry file set -> 422 NO_ENTRY_FILE.
#   - Selected modules snapshot returns entry file + selected modules only (unselected excluded).
#   - "module_ids": "all" returns entry file + every approved module.
#   - Unknown module id in selection -> 404 MODULE_NOT_FOUND.
#   - Never-saved module in selection -> 422 MODULE_NOT_SAVED naming the module.
#   - Direct endpoint verification against execution-service when running.
#
# Uses Node.js WebSocket client (client/tests/integration/us48-run-entry-workspace.mjs).
set -euo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$dir/lib.sh"

if ! service_present "sync-service"; then
  skip "sync-service" "(no Dockerfile)"
  exit 0
fi

SYNC_SERVICE_URL="${SYNC_SERVICE_URL:-$(service_url sync-service)}"
export SYNC_SERVICE_URL

# Skip cleanly if sync-service is offline (same convention as other tests).
health_code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$SYNC_SERVICE_URL/actuator/health" 2>/dev/null || echo "000")"
if [ "$health_code" != "200" ]; then
  skip "sync-service" "(service not running at $SYNC_SERVICE_URL; start with tests/integration/up.sh)"
  exit 0
fi

# Locate Node.js on Linux, Git Bash, or Windows.
if command -v node >/dev/null 2>&1; then
  NODE=node
elif command -v node.exe >/dev/null 2>&1; then
  NODE=node.exe
elif [ -x "/c/Program Files/nodejs/node.exe" ]; then
  NODE="/c/Program Files/nodejs/node.exe"
else
  fail "sync-service" "Node.js is not available to run the US-48 integration client."
  exit 1
fi

ROOT="$(cd "$dir/../.." && pwd)"
cd "$ROOT"

# INTERNAL_API_TOKEN for the lookup: the shell wins, then .env at the repo root.
if [ -z "${INTERNAL_API_TOKEN:-}" ] && [ -f "$ROOT/.env" ]; then
  INTERNAL_API_TOKEN="$(sed -n 's/^INTERNAL_API_TOKEN=//p' "$ROOT/.env" | tail -n 1 | tr -d '\r"'"'"'')"
fi
export INTERNAL_API_TOKEN="${INTERNAL_API_TOKEN:-test-only-integration-token-fixture}"

# Real run checks with live sync-service rooms only when the stack runs the real lookup.
if [ "${EXECUTION_SPRING_PROFILES-stub-permissions}" != "stub-permissions" ]; then
  export US48_CHECK_RUN=1
  export EXECUTION_API_URL="${EXECUTION_API_URL:-$(service_url execution-service)}"
fi

if "$NODE" client/tests/integration/us48-run-entry-workspace.mjs; then
  pass "sync-service" "US-48: snapshot target entry / selected & all / NO_ENTRY_FILE / MODULE_NOT_FOUND / MODULE_NOT_SAVED"
else
  fail "sync-service" "US-48 run through entry file integration checks failed"
  exit 1
fi

# Direct endpoint verification against execution-service if running:
if service_present "execution-service"; then
  exec_url="$(service_url execution-service)"
  if curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$exec_url/actuator/health" 2>/dev/null | grep -q "200"; then
    endpoint="$exec_url/v1/runs"

    # 1. Open mode entry + all modules -> 200 with visibility: private and 2 saved_versions
    resp_entry="$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$endpoint" \
      -H "Content-Type: application/json" \
      -d '{
        "request_id": "00000000-0000-4000-8000-000000000048",
        "room_id": "room-open-01",
        "session_id": "7c1e4a52-3b0d-4f6a-9a2e-8d5f1b6c3e90",
        "language": "python",
        "source": {
          "kind": "saved",
          "target": "entry",
          "module_ids": "all"
        }
      }')"

    status_entry="$(echo "$resp_entry" | grep "HTTP_STATUS" | cut -d':' -f2)"
    body_entry="$(echo "$resp_entry" | grep -v "HTTP_STATUS")"

    if [ "$status_entry" = "200" ] && echo "$body_entry" | grep -q '"visibility":"private"' && echo "$body_entry" | grep -q '"saved_versions"'; then
      pass "execution-service" "US-48: target=entry module_ids=all returns 200 with private visibility and saved_versions"
    else
      fail "execution-service" "US-48: expected 200 for target=entry, got $status_entry ($body_entry)"
      exit 1
    fi

    # 2. Empty module_ids array -> 422 INVALID_REQUEST
    resp_empty="$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$endpoint" \
      -H "Content-Type: application/json" \
      -d '{
        "request_id": "00000000-0000-4000-8000-000000000148",
        "room_id": "room-open-01",
        "session_id": "7c1e4a52-3b0d-4f6a-9a2e-8d5f1b6c3e90",
        "language": "python",
        "source": {
          "kind": "saved",
          "target": "entry",
          "module_ids": []
        }
      }')"

    status_empty="$(echo "$resp_empty" | grep "HTTP_STATUS" | cut -d':' -f2)"
    if [ "$status_empty" = "422" ]; then
      pass "execution-service" "US-48: empty module_ids rejected with 422 INVALID_REQUEST"
    else
      fail "execution-service" "US-48: expected 422 for empty module_ids, got $status_empty"
      exit 1
    fi
  else
    skip "execution-service" "(service not running at $exec_url)"
  fi
fi

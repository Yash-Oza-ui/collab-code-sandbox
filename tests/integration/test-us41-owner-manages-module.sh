#!/usr/bin/env bash
# Integration test for US-41 / Issue #209: Rename, delete, or transfer a module (FR21.4, FR21.3, V2.6, V2.25).
#
# Over real HTTP + WebSocket against sync-service, verifies:
#   - Only module owner can rename, delete, or transfer (Host/non-owner gets 403 NOT_MODULE_OWNER).
#   - Rename enforces DR4 rules and NAME_TAKEN (409), preserves module_id, and pushes module-updated.
#   - Transfer refuses unknown member (404 MEMBER_NOT_FOUND) and Observer (422), maintains single owner, and pushes module-updated.
#   - Delete returns 204, broadcasts module-updated deleted=true, clears entry file, and closes/refuses doc sockets (4405).
#   - Pair mode refuses all three calls with 422 INVALID_REQUEST.
set -euo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$dir/lib.sh"

if ! service_present "sync-service"; then
  skip "sync-service" "(no Dockerfile)"
  exit 0
fi

SYNC_SERVICE_URL="${SYNC_SERVICE_URL:-$(service_url sync-service)}"
export SYNC_SERVICE_URL

health_code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$SYNC_SERVICE_URL/actuator/health" 2>/dev/null || echo "000")"
if [ "$health_code" != "200" ]; then
  skip "sync-service" "(service not running at $SYNC_SERVICE_URL; start with tests/integration/up.sh)"
  exit 0
fi

if command -v node >/dev/null 2>&1; then
  NODE=node
elif command -v node.exe >/dev/null 2>&1; then
  NODE=node.exe
elif [ -x "/c/Program Files/nodejs/node.exe" ]; then
  NODE="/c/Program Files/nodejs/node.exe"
else
  fail "sync-service" "Node.js is not available to run the US-41 module management integration test."
  exit 1
fi

ROOT="$(cd "$dir/../.." && pwd)"
cd "$ROOT"

if "$NODE" client/tests/integration/us41-owner-manages-module.mjs; then
  pass "sync-service" "US-41: module rename, transfer, delete, NOT_MODULE_OWNER, entry clear, and Pair mode checks"
else
  fail "sync-service" "US-41 module management integration test failed"
  exit 1
fi

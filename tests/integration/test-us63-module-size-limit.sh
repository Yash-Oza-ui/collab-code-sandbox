#!/usr/bin/env bash
# US-63 (NFR15): the module size limit is enforced at the save (US-45) on the real sync-service.
set -euo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$dir/lib.sh"

if ! service_present "sync-service"; then
  skip "sync-service" "(no Dockerfile)"
  exit 0
fi

SYNC_SERVICE_URL="${SYNC_SERVICE_URL:-$(service_url sync-service)}"
export SYNC_SERVICE_URL
health_code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$SYNC_SERVICE_URL/actuator/health" 2>/dev/null || true)"
if [ "$health_code" != "200" ]; then
  skip "sync-service" "(service not running at $SYNC_SERVICE_URL)"
  exit 0
fi

if command -v node >/dev/null 2>&1; then
  NODE=node
elif command -v node.exe >/dev/null 2>&1; then
  NODE=node.exe
elif [ -x "/c/Program Files/nodejs/node.exe" ]; then
  NODE="/c/Program Files/nodejs/node.exe"
else
  fail "sync-service" "Node.js is required for the US-63 module size limit integration test"
  exit 1
fi

ROOT="$(cd "$dir/../.." && pwd)"
cd "$ROOT"
if "$NODE" client/tests/integration/us63-module-size-limit.mjs; then
  pass "sync-service" "US-63 module size limit: at limit saved / one byte over refused / UTF-8 bytes / old version kept"
else
  fail "sync-service" "US-63 module size limit integration failed"
  exit 1
fi

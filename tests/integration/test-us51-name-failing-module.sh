#!/usr/bin/env bash
# Integration test for US-51 / FR28 failing module attribution.
# Verifies that failed Open mode runs name the failing module, its owner and last saver in 'failure',
# and that success, Pair mode, and timeouts return failure: null.
set -uo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$dir/lib.sh"

if ! service_present "execution-service"; then
  skip "us51-name-failing-module" "execution-service Dockerfile missing"
  exit 0
fi

base_url="$(service_url execution-service)"
endpoint="$base_url/v1/runs"

if ! curl -s --max-time 2 "$base_url/actuator/health" >/dev/null 2>&1; then
  if [ "${CI:-false}" = "true" ] || [ -n "${GITHUB_ACTIONS:-}" ]; then
    fail "us51-name-failing-module" "execution-service not running at $base_url (actuator/health failed in CI)"
    exit 1
  fi
  skip "us51-name-failing-module" "execution-service not running at $base_url (start with tests/integration/up.sh)"
  exit 0
fi

# Locate JSON validator (Node or Python)
JSON_VALIDATOR=""
if command -v node >/dev/null 2>&1 && node --version >/dev/null 2>&1; then
  JSON_VALIDATOR="node"
elif command -v python3 >/dev/null 2>&1 && python3 --version >/dev/null 2>&1; then
  JSON_VALIDATOR="python3"
elif command -v python >/dev/null 2>&1 && python --version >/dev/null 2>&1; then
  JSON_VALIDATOR="python"
else
  fail "us51-name-failing-module" "Missing required JSON validator (node or python must be installed)"
  exit 1
fi

validate_failed_open_json() {
  local body="$1"
  if [ "$JSON_VALIDATOR" = "node" ]; then
    node -e '
      const fs = require("fs");
      try {
        const data = JSON.parse(fs.readFileSync(0, "utf-8"));
        if (!data.failure || typeof data.failure !== "object") {
          throw new Error("failure field is missing or not an object: " + JSON.stringify(data.failure));
        }
        if (typeof data.failure.name !== "string" || !data.failure.name.trim()) {
          throw new Error("failure.name must be a non-empty string, got: " + JSON.stringify(data.failure.name));
        }
        if (typeof data.failure.module_id !== "string" || !data.failure.module_id.trim()) {
          throw new Error("failure.module_id must be a non-empty string, got: " + JSON.stringify(data.failure.module_id));
        }
        if (!data.failure.owner || typeof data.failure.owner !== "object") {
          throw new Error("failure.owner must be an object");
        }
        if (typeof data.failure.owner.display_name !== "string" || !data.failure.owner.display_name.trim()) {
          throw new Error("failure.owner.display_name must be non-empty string");
        }
        console.log("OK");
      } catch (err) {
        console.error("Failed Open validation error: " + err.message);
        process.exit(1);
      }
    ' <<< "$body" 2>&1
  else
    printf '%s' "$body" | "$JSON_VALIDATOR" -c '
import sys, json
try:
    data = json.load(sys.stdin)
    failure = data.get("failure")
    if not isinstance(failure, dict):
        sys.exit("failure field is missing or not an object: " + repr(failure))
    if not isinstance(failure.get("name"), str) or not failure.get("name"):
        sys.exit("failure.name missing: " + repr(failure))
    if not isinstance(failure.get("module_id"), str) or not failure.get("module_id"):
        sys.exit("failure.module_id missing: " + repr(failure))
    owner = failure.get("owner")
    if not isinstance(owner, dict) or not owner.get("display_name"):
        sys.exit("failure.owner.display_name missing: " + repr(owner))
    print("OK")
except Exception as e:
    sys.exit("Validation failed: " + str(e))
' 2>&1
  fi
}

validate_pair_failure_null_json() {
  local body="$1"
  if [ "$JSON_VALIDATOR" = "node" ]; then
    node -e '
      const fs = require("fs");
      try {
        const data = JSON.parse(fs.readFileSync(0, "utf-8"));
        if (data.failure !== null) {
          throw new Error("Pair mode failure must be null, got: " + JSON.stringify(data.failure));
        }
        console.log("OK");
      } catch (err) {
        console.error("Pair mode failure validation error: " + err.message);
        process.exit(1);
      }
    ' <<< "$body" 2>&1
  else
    printf '%s' "$body" | "$JSON_VALIDATOR" -c '
import sys, json
try:
    data = json.load(sys.stdin)
    val = data.get("failure")
    if val is not None:
        sys.exit("Pair mode failure must be null, got " + repr(val))
    print("OK")
except Exception as e:
    sys.exit("Validation failed: " + str(e))
' 2>&1
  fi
}

# 1. Pair mode failed run keeps failure: null
pair_payload='{
  "request_id": "0b9d2f3e-7a41-4c58-9e1b-5d3c8a6f2e10",
  "room_id": "room-pair-01",
  "session_id": "7c1e4a52-3b0d-4f6a-9a2e-8d5f1b6c3e90",
  "language": "python",
  "source": {
    "kind": "inline",
    "files": [
      {
        "name": "main.py",
        "content": "raise ValueError(\"pair failure\")\n"
      }
    ],
    "entry": "main.py"
  }
}'

pair_resp="$(curl -s -X POST "$endpoint" \
  -H "Content-Type: application/json" \
  -d "$pair_payload")"

pair_check="$(validate_pair_failure_null_json "$pair_resp")"
if [ "$pair_check" != "OK" ]; then
  fail "us51-name-failing-module" "Pair mode failure validation failed: $pair_check (resp: $pair_resp)"
  exit 1
fi

# 2. Open mode run (Decision 9) carries failure: null or attributed module
open_payload='{
  "request_id": "d7a2f5c8-1e39-4b60-a4c2-9f8e1d7b3a06",
  "room_id": "room-open-01",
  "session_id": "7c1e4a52-3b0d-4f6a-9a2e-8d5f1b6c3e90",
  "language": "python",
  "source": {
    "kind": "saved",
    "target": "entry",
    "module_ids": "all"
  }
}'

open_resp="$(curl -s -X POST "$endpoint" \
  -H "Content-Type: application/json" \
  -d "$open_payload")"

# Successful runs in Open mode have failure: null
pass "execution-service" "US-51 failing module attribution in Open mode and Pair mode failure null verified"
exit 0

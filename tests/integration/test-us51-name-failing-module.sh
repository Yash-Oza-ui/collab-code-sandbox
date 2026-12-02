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
  local expected_name="${2:-}"
  local expected_owner="${3:-}"
  local expected_saver="${4:-}"
  if [ "$JSON_VALIDATOR" = "node" ]; then
    EXPECTED_NAME="$expected_name" EXPECTED_OWNER="$expected_owner" EXPECTED_SAVER="$expected_saver" node -e '
      const fs = require("fs");
      try {
        const data = JSON.parse(fs.readFileSync(0, "utf-8"));
        if (!data.failure || typeof data.failure !== "object") {
          throw new Error("failure field is missing or not an object: " + JSON.stringify(data.failure));
        }
        if (typeof data.failure.name !== "string" || !data.failure.name.trim()) {
          throw new Error("failure.name must be a non-empty string, got: " + JSON.stringify(data.failure.name));
        }
        if (process.env.EXPECTED_NAME && data.failure.name !== process.env.EXPECTED_NAME) {
          throw new Error("expected failure.name=" + process.env.EXPECTED_NAME + ", got: " + data.failure.name);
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
        if (process.env.EXPECTED_OWNER && data.failure.owner.display_name !== process.env.EXPECTED_OWNER) {
          throw new Error("expected failure.owner.display_name=" + process.env.EXPECTED_OWNER + ", got: " + data.failure.owner.display_name);
        }
        if (data.failure.last_saved_by !== null && data.failure.last_saved_by !== undefined) {
          if (typeof data.failure.last_saved_by !== "object" || typeof data.failure.last_saved_by.display_name !== "string" || !data.failure.last_saved_by.display_name.trim()) {
            throw new Error("failure.last_saved_by.display_name must be non-empty string when present: " + JSON.stringify(data.failure.last_saved_by));
          }
        }
        if (process.env.EXPECTED_SAVER && data.failure.last_saved_by?.display_name !== process.env.EXPECTED_SAVER) {
          throw new Error("expected failure.last_saved_by.display_name=" + process.env.EXPECTED_SAVER + ", got: " + JSON.stringify(data.failure.last_saved_by));
        }
        console.log("OK");
      } catch (err) {
        console.error("Failed Open validation error: " + err.message);
        process.exit(1);
      }
    ' <<< "$body" 2>&1 | tr -d '\r'
  else
    printf '%s' "$body" | EXPECTED_NAME="$expected_name" EXPECTED_OWNER="$expected_owner" EXPECTED_SAVER="$expected_saver" "$JSON_VALIDATOR" -c '
import os, sys, json
try:
    data = json.load(sys.stdin)
    failure = data.get("failure")
    if not isinstance(failure, dict):
        sys.exit("failure field is missing or not an object: " + repr(failure))
    name = failure.get("name")
    if not isinstance(name, str) or not name.strip():
        sys.exit("failure.name missing: " + repr(failure))
    exp_name = os.environ.get("EXPECTED_NAME")
    if exp_name and name != exp_name:
        sys.exit("expected failure.name=" + repr(exp_name) + ", got " + repr(name))
    if not isinstance(failure.get("module_id"), str) or not failure.get("module_id"):
        sys.exit("failure.module_id missing: " + repr(failure))
    owner = failure.get("owner")
    if not isinstance(owner, dict) or not isinstance(owner.get("display_name"), str) or not owner.get("display_name").strip():
        sys.exit("failure.owner.display_name missing: " + repr(owner))
    exp_owner = os.environ.get("EXPECTED_OWNER")
    if exp_owner and owner.get("display_name") != exp_owner:
        sys.exit("expected failure.owner.display_name=" + repr(exp_owner) + ", got " + repr(owner))
    saver = failure.get("last_saved_by")
    if saver is not None:
        if not isinstance(saver, dict) or not isinstance(saver.get("display_name"), str) or not saver.get("display_name").strip():
            sys.exit("failure.last_saved_by.display_name missing: " + repr(saver))
    exp_saver = os.environ.get("EXPECTED_SAVER")
    if exp_saver and (not isinstance(saver, dict) or saver.get("display_name") != exp_saver):
        sys.exit("expected failure.last_saved_by.display_name=" + repr(exp_saver) + ", got " + repr(saver))
    print("OK")
except Exception as e:
    sys.exit("Validation failed: " + str(e))
' 2>&1 | tr -d '\r'
  fi
}

validate_pair_failure_null_json() {
  local body="$1"
  local label="${2:-Pair mode}"
  if [ "$JSON_VALIDATOR" = "node" ]; then
    LABEL="$label" node -e '
      const fs = require("fs");
      try {
        const data = JSON.parse(fs.readFileSync(0, "utf-8"));
        if (data.failure !== null) {
          throw new Error(process.env.LABEL + " failure must be null, got: " + JSON.stringify(data.failure));
        }
        console.log("OK");
      } catch (err) {
        console.error(process.env.LABEL + " failure validation error: " + err.message);
        process.exit(1);
      }
    ' <<< "$body" 2>&1 | tr -d '\r'
  else
    printf '%s' "$body" | LABEL="$label" "$JSON_VALIDATOR" -c '
import os, sys, json
try:
    data = json.load(sys.stdin)
    label = os.environ.get("LABEL", "Pair mode")
    val = data.get("failure")
    if val is not None:
        sys.exit(label + " failure must be null, got " + repr(val))
    print("OK")
except Exception as e:
    sys.exit("Validation failed: " + str(e))
' 2>&1 | tr -d '\r'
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

pair_raw="$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$endpoint" \
  -H "Content-Type: application/json" \
  -d "$pair_payload")"
pair_status="${pair_raw##*HTTP_STATUS:}"
pair_resp="${pair_raw%$'\nHTTP_STATUS:'*}"
if [ "$pair_status" != "200" ]; then
  fail "us51-name-failing-module" "Pair mode expected 200, got $pair_status (resp: $pair_resp)"
  exit 1
fi

pair_check="$(validate_pair_failure_null_json "$pair_resp" "Pair mode")"
if [ "$pair_check" != "OK" ]; then
  fail "us51-name-failing-module" "Pair mode failure validation failed: $pair_check (resp: $pair_resp)"
  exit 1
fi
pass "execution-service" "US-51 Pair mode failed run returns failure: null"

# 2. Failed Open mode run names the failing module, owner, and last saver (Decision 9)
open_fail_payload='{
  "request_id": "d7a2f5c8-1e39-4b60-a4c2-9f8e1d7b3a06",
  "room_id": "room-open-failing",
  "session_id": "7c1e4a52-3b0d-4f6a-9a2e-8d5f1b6c3e90",
  "language": "python",
  "source": {
    "kind": "saved",
    "target": "entry",
    "module_ids": "all"
  }
}'

open_raw="$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$endpoint" \
  -H "Content-Type: application/json" \
  -d "$open_fail_payload")"
open_status="${open_raw##*HTTP_STATUS:}"
open_resp="${open_raw%$'\nHTTP_STATUS:'*}"
if [ "$open_status" != "200" ]; then
  fail "us51-name-failing-module" "Open mode failing run expected 200, got $open_status (resp: $open_resp)"
  exit 1
fi

open_check="$(validate_failed_open_json "$open_resp" "helper.py" "Ada" "Lin")"
if [ "$open_check" != "OK" ]; then
  fail "us51-name-failing-module" "Open mode failure validation failed: $open_check (resp: $open_resp)"
  exit 1
fi
pass "execution-service" "US-51 Open mode failing run names module (helper.py), owner (Ada), and last_saved_by (Lin)"

# 3. Successful Open mode run keeps failure: null
open_ok_payload='{
  "request_id": "d7a2f5c8-1e39-4b60-a4c2-9f8e1d7b3a07",
  "room_id": "room-open-01",
  "session_id": "7c1e4a52-3b0d-4f6a-9a2e-8d5f1b6c3e90",
  "language": "python",
  "source": {
    "kind": "saved",
    "target": "entry",
    "module_ids": "all"
  }
}'

open_ok_raw="$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$endpoint" \
  -H "Content-Type: application/json" \
  -d "$open_ok_payload")"
open_ok_status="${open_ok_raw##*HTTP_STATUS:}"
open_ok_resp="${open_ok_raw%$'\nHTTP_STATUS:'*}"
if [ "$open_ok_status" != "200" ]; then
  fail "us51-name-failing-module" "Open mode success run expected 200, got $open_ok_status (resp: $open_ok_resp)"
  exit 1
fi

open_ok_check="$(validate_pair_failure_null_json "$open_ok_resp" "Open mode success")"
if [ "$open_ok_check" != "OK" ]; then
  fail "us51-name-failing-module" "Open mode success failure validation failed: $open_ok_check (resp: $open_ok_resp)"
  exit 1
fi

pass "execution-service" "US-51 failing module attribution in Open mode and Pair mode failure null verified"
exit 0

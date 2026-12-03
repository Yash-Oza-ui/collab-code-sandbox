#!/usr/bin/env bash
# Integration test for US-51 / FR28 failing module attribution.
# Verifies that:
#   - Pair mode failed runs keep failure: null
#   - Failed Open mode runs name the failing module, owner, and last_saved_by (both all-modules and unselected module paths)
#   - Successful Open mode runs keep failure: null
#   - Live sync-service GET /internal/rooms/{roomId}/modules returns actual last_saved_by when saved and null when never saved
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

PYTHON_BIN=""
if command -v python3 >/dev/null 2>&1 && python3 --version >/dev/null 2>&1; then
  PYTHON_BIN="python3"
elif command -v python >/dev/null 2>&1 && python --version >/dev/null 2>&1; then
  PYTHON_BIN="python"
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

# 2. Failed Open mode run (module_ids: "all") names failing module, owner, and last saver (Decision 9)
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
pass "execution-service" "US-51 Open mode failing run (all) names module (helper.py), owner (Ada), and last_saved_by (Lin)"

# 3. Failed Open mode run where failing module (helper.py) is NOT selected in the run
# Selecting only main.py triggers ModuleNotFoundError: No module named 'helper' -> resolved via WorkspaceModuleLookup
open_unselected_payload='{
  "request_id": "d7a2f5c8-1e39-4b60-a4c2-9f8e1d7b3a08",
  "room_id": "room-open-01",
  "session_id": "7c1e4a52-3b0d-4f6a-9a2e-8d5f1b6c3e90",
  "language": "python",
  "source": {
    "kind": "saved",
    "target": "entry",
    "module_ids": ["mod_9Qx7mBvA2nR0"]
  }
}'

open_unselected_raw="$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$endpoint" \
  -H "Content-Type: application/json" \
  -d "$open_unselected_payload")"
open_unselected_status="${open_unselected_raw##*HTTP_STATUS:}"
open_unselected_resp="${open_unselected_raw%$'\nHTTP_STATUS:'*}"
if [ "$open_unselected_status" != "200" ]; then
  fail "us51-name-failing-module" "Open mode unselected failing run expected 200, got $open_unselected_status (resp: $open_unselected_resp)"
  exit 1
fi

open_unselected_check="$(validate_failed_open_json "$open_unselected_resp" "helper.py" "Ada" "Lin")"
if [ "$open_unselected_check" != "OK" ]; then
  fail "us51-name-failing-module" "Open mode unselected failing module validation failed: $open_unselected_check (resp: $open_unselected_resp)"
  exit 1
fi
pass "execution-service" "US-51 Open mode unselected failing module names helper.py, owner (Ada), and last_saved_by (Lin)"

# 4. Successful Open mode run keeps failure: null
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
pass "execution-service" "US-51 Open mode successful run returns failure: null"

# 5. Live sync-service verification: GET /internal/rooms/{roomId}/modules returns actual last_saved_by (and null when never saved)
if service_present "sync-service" && [ -n "$PYTHON_BIN" ]; then
  SYNC_URL="${SYNC_SERVICE_URL:-$(service_url sync-service)}"
  sync_health="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$SYNC_URL/actuator/health" 2>/dev/null || echo "000")"
  if [ "$sync_health" = "200" ]; then
    ROOT="$(cd "$dir/../.." && pwd)"
    if [ -z "${INTERNAL_API_TOKEN:-}" ] && [ -f "$ROOT/.env" ]; then
      INTERNAL_API_TOKEN="$(sed -n 's/^INTERNAL_API_TOKEN=//p' "$ROOT/.env" | tail -n 1 | tr -d '\r"'"'"'')"
    fi
    INTERNAL_API_TOKEN="${INTERNAL_API_TOKEN:-test-only-integration-token-fixture}"

    live_check="$("$PYTHON_BIN" - "$SYNC_URL" "$INTERNAL_API_TOKEN" "$endpoint" "${EXECUTION_SPRING_PROFILES-stub-permissions}" <<'PYEOF' 2>&1
import base64, json, os, socket, struct, sys, urllib.error, urllib.parse, urllib.request, uuid

sync_url, internal_token, run_endpoint, exec_profiles = sys.argv[1:5]
parsed = urllib.parse.urlparse(sync_url)
host = parsed.hostname or "127.0.0.1"
port = parsed.port or 8081

def http(method, url, body=None, headers=None):
    hdrs = {"Content-Type": "application/json"}
    if headers:
        hdrs.update(headers)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8"))

def _read_exact(sock, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise EOFError("WebSocket closed")
        buf.extend(chunk)
    return bytes(buf)

def ws_join(room_id, session_id, name, owner_token=None):
    sock = socket.create_connection((host, port), timeout=5)
    key = base64.b64encode(os.urandom(16)).decode("ascii")
    path = f"/ws/rooms/{room_id}?session_id={session_id}"
    req = (
        f"GET {path} HTTP/1.1\r\n"
        f"Host: {host}:{port}\r\n"
        f"Origin: http://localhost:3000\r\n"
        f"Upgrade: websocket\r\n"
        f"Connection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\n"
        f"Sec-WebSocket-Version: 13\r\n\r\n"
    ).encode("ascii")
    sock.sendall(req)
    resp = b""
    while b"\r\n\r\n" not in resp:
        chunk = sock.recv(4096)
        if not chunk:
            raise EOFError("WS handshake failed")
        resp += chunk
    if b"101 " not in resp.split(b"\r\n", 1)[0]:
        raise RuntimeError(f"Expected 101, got {resp!r}")
    msg = {"type": "join", "display_name": name}
    if owner_token:
        msg["owner_token"] = owner_token
    payload = json.dumps(msg).encode("utf-8")
    mask = os.urandom(4)
    hdr = bytearray([0x81])
    if len(payload) < 126:
        hdr.append(0x80 | len(payload))
    else:
        hdr.append(0x80 | 126)
        hdr.extend(struct.pack("!H", len(payload)))
    hdr.extend(mask)
    sock.sendall(bytes(hdr) + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))
    extra = resp.split(b"\r\n\r\n", 1)[1]
    def read_bytes(n):
        nonlocal extra
        while len(extra) < n:
            extra += _read_exact(sock, n - len(extra))
        out, extra = extra[:n], extra[n:]
        return out
    while True:
        b1, b2 = read_bytes(2)
        plen = b2 & 0x7F
        if plen == 126:
            plen = struct.unpack("!H", read_bytes(2))[0]
        elif plen == 127:
            plen = struct.unpack("!Q", read_bytes(8))[0]
        frame_bytes = read_bytes(plen)
        if (b1 & 0x0F) == 0x1:
            frame = json.loads(frame_bytes.decode("utf-8"))
            if frame.get("type") == "joined":
                return sock, frame["member_id"]

st, room = http("POST", f"{sync_url}/v1/rooms", {"mode": "open", "language": "python"})
assert st == 201, (st, room)
room_id = room["room_id"]
owner_token = room["owner_token"]
ada_sess = str(uuid.uuid4())
lin_sess = str(uuid.uuid4())

ws_ada, ada_id = ws_join(room_id, ada_sess, "Ada", owner_token)
ws_lin, lin_id = ws_join(room_id, lin_sess, "Lin")
try:
    st, main_m = http("POST", f"{sync_url}/v1/rooms/{room_id}/modules", {"name": "main.py"}, {"X-Session-Id": ada_sess, "X-Owner-Token": owner_token})
    assert st in (200, 201, 202), (st, main_m)
    main_id = main_m["module_id"]

    st, helper_m = http("POST", f"{sync_url}/v1/rooms/{room_id}/modules", {"name": "helper.py"}, {"X-Session-Id": ada_sess, "X-Owner-Token": owner_token})
    assert st in (200, 201, 202), (st, helper_m)
    helper_id = helper_m["module_id"]

    st, unsaved_m = http("POST", f"{sync_url}/v1/rooms/{room_id}/modules", {"name": "unsaved.py"}, {"X-Session-Id": ada_sess, "X-Owner-Token": owner_token})
    assert st in (200, 201, 202), (st, unsaved_m)
    unsaved_id = unsaved_m["module_id"]

    st, _ = http("PATCH", f"{sync_url}/v1/rooms/{room_id}/modules/{main_id}", {"is_entry": True}, {"X-Session-Id": ada_sess, "X-Owner-Token": owner_token})
    assert st == 200
    st, _ = http("POST", f"{sync_url}/v1/rooms/{room_id}/modules/{helper_id}/writers", {"member_id": lin_id}, {"X-Session-Id": ada_sess, "X-Owner-Token": owner_token})
    assert st == 200
    st, _ = http("POST", f"{sync_url}/v1/rooms/{room_id}/modules/{main_id}/save", {"text": "from helper import add\nprint(add(2, 3))\n"}, {"X-Session-Id": ada_sess})
    assert st == 200
    st, _ = http("POST", f"{sync_url}/v1/rooms/{room_id}/modules/{helper_id}/save", {"text": "def add(a, b):\n    return a + b\n"}, {"X-Session-Id": lin_sess})
    assert st == 200

    st, mod_lookup = http("GET", f"{sync_url}/internal/rooms/{room_id}/modules", headers={"X-Internal-Token": internal_token})
    assert st == 200, (st, mod_lookup)
    by_id = {m["module_id"]: m for m in mod_lookup.get("modules", [])}
    h = by_id[helper_id]
    assert h["owner"]["display_name"] == "Ada", h
    assert isinstance(h["last_saved_by"], dict), h
    assert h["last_saved_by"]["member_id"] == lin_id, h
    assert h["last_saved_by"]["display_name"] == "Lin", h
    u = by_id[unsaved_id]
    assert u["last_saved_by"] is None, u

    if "stub-permissions" not in exec_profiles:
        st, run_res = http("POST", run_endpoint, {
            "request_id": str(uuid.uuid4()),
            "room_id": room_id,
            "session_id": ada_sess,
            "language": "python",
            "source": {"kind": "saved", "target": "entry", "module_ids": [main_id]},
        })
        assert st == 200, (st, run_res)
        f = run_res.get("failure")
        assert isinstance(f, dict), run_res
        assert f["name"] == "helper.py", f
        assert f["owner"]["display_name"] == "Ada", f
        assert f["last_saved_by"]["display_name"] == "Lin", f
    print("OK")
finally:
    ws_lin.close()
    ws_ada.close()
PYEOF
    )"
    if [ "$(printf '%s' "$live_check" | tr -d '\r')" != "OK" ]; then
      fail "us51-name-failing-module" "Live sync-service internal modules last_saved_by check failed: $live_check"
      exit 1
    fi
    pass "sync-service" "US-51 internal modules lookup returns actual last_saved_by (Lin) and null for never-saved module"
  fi
fi

pass "execution-service" "US-51 failing module attribution in Open mode (selected & unselected) and Pair mode verified"
exit 0

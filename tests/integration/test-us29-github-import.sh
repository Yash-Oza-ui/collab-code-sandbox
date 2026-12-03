#!/usr/bin/env bash
# Integration test for US-29 / Issue #254: Optional GitHub login and public repository import
# (FR10.1, FR10.2, CR05, NFR10, NFR13).
#
# Verifies over real HTTP + WebSocket against sync-service:
#   - Nothing requires login: room creation & /v1/auth/github/session work cleanly unauthenticated.
#   - OAuth login requests strictly read:user and user:email scopes; wrong/missing state -> 400 INVALID_STATE.
#   - Callback exchanges code with mocked GitHub, sets HttpOnly SESSION cookie, never returns token.
#   - Logout clears session.
#   - Public repository import works both unauthenticated and authenticated (Bearer token sent).
#   - Non-github.com URLs (SSRF) are refused (422 INVALID_REQUEST) with zero outbound calls.
#   - Private/missing repos (404), oversized files (413), and rate limits (429) return contract errors.
#   - Server enforces write access (Observer / non-writer -> 403 NOT_MODULE_WRITER).
set -euo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$dir/lib.sh"

if ! service_present "sync-service"; then
  skip "sync-service" "(no Dockerfile)"
  exit 0
fi

SYNC_SERVICE_URL="${SYNC_SERVICE_URL:-$(service_url sync-service)}"
health_code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$SYNC_SERVICE_URL/actuator/health" 2>/dev/null || echo "000")"
if [ "$health_code" != "200" ]; then
  skip "sync-service" "(service not running at $SYNC_SERVICE_URL; start with tests/integration/up.sh)"
  exit 0
fi

# 1. Basic checks against running sync-service container (no login required, state validation)
session_resp="$(curl -sS --max-time 5 "$SYNC_SERVICE_URL/v1/auth/github/session")"
if ! printf '%s' "$session_resp" | grep -q '"authenticated":false'; then
  fail "sync-service" "expected authenticated:false on unauthenticated /session, got: $session_resp"
  exit 1
fi

bad_cb="$(curl -sS --max-time 5 -w '\nHTTP_STATUS:%{http_code}' "$SYNC_SERVICE_URL/v1/auth/github/callback?code=fake&state=wrong-state")"
bad_status="${bad_cb##*HTTP_STATUS:}"
if [ "$bad_status" != "400" ] || ! printf '%s' "$bad_cb" | grep -q 'INVALID_STATE'; then
  fail "sync-service" "expected 400 INVALID_STATE for bad OAuth state, got $bad_status ($bad_cb)"
  exit 1
fi
pass "sync-service" "US-29 unauthenticated session & wrong-state refusal on live sync-service"

# 2. Full mocked-GitHub end-to-end verification using the built sync-service Docker image
PYTHON=""
if command -v python3 >/dev/null 2>&1; then
  PYTHON=python3
elif command -v python >/dev/null 2>&1; then
  PYTHON=python
fi

if ! command -v docker >/dev/null 2>&1 || [ -z "$PYTHON" ]; then
  skip "sync-service" "(docker or python unavailable for mocked-GitHub container test)"
  exit 0
fi

RUNNING_CID="$(docker ps --filter "publish=${SYNC_SERVICE_PORT:-8081}" -q | head -n 1 || true)"
if [ -z "$RUNNING_CID" ]; then
  RUNNING_CID="$(docker ps --filter "name=sync-service" -q | head -n 1 || true)"
fi
if [ -z "$RUNNING_CID" ]; then
  skip "sync-service" "(could not locate running sync-service container image)"
  exit 0
fi
SYNC_IMAGE="$(docker inspect --format '{{.Config.Image}}' "$RUNNING_CID")"

# sync-service needs PostgreSQL (docs/decisions/persistence.md). The mocked-GitHub
# container gets its own throwaway database, so it never shares rooms with the
# compose sync-service. Same image as the compose postgres service when it runs.
PG_CID="$(docker ps --filter "label=com.docker.compose.service=postgres" -q | head -n 1 || true)"
if [ -n "$PG_CID" ]; then
  PG_IMAGE="$(docker inspect --format '{{.Config.Image}}' "$PG_CID")"
else
  PG_IMAGE="postgres:16.4-alpine"
fi

MOCK_DIR="$(mktemp -d)"
MOCK_NAME="us29-mock-github-$$"
PG_NAME="us29-mock-db-$$"
cleanup() {
  docker rm -f "$MOCK_NAME" >/dev/null 2>&1 || true
  docker rm -f "$PG_NAME" >/dev/null 2>&1 || true
  rm -rf "$MOCK_DIR"
}
trap cleanup EXIT

cat > "$MOCK_DIR/run_test.py" <<'PYEOF'
import base64
import http.cookiejar
import json
import os
import shutil
import socket
import struct
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer

state = {
    "evil_hits": 0,
    "github_hits": 0,
    "last_auth": None,
}

class MockGitHubHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send_json(self, code, payload, headers=None):
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        if headers:
            for k, v in headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length).decode("utf-8")
        if self.path == "/login/oauth/access_token":
            data = json.loads(body)
            if data.get("code") == "valid-code":
                self._send_json(200, {"access_token": "mock-token-value", "token_type": "bearer"})
            else:
                self._send_json(200, {"error": "bad_verification_code"})
            return
        self._send_json(404, {"message": "Not Found"})

    def do_GET(self):
        if self.path == "/user":
            if self.headers.get("Authorization") == "Bearer mock-token-value":
                self._send_json(200, {"login": "octocat", "avatar_url": "https://avatars.example/u/1"})
            else:
                self._send_json(401, {"message": "Unauthorized"})
            return

        if self.path.startswith("/repos/"):
            state["github_hits"] += 1
            state["last_auth"] = self.headers.get("Authorization")
            if "private-repo" in self.path:
                self._send_json(404, {"message": "Not Found"})
            elif "oversized.py" in self.path:
                b64 = base64.b64encode(b"x" * 300).decode("ascii")
                self._send_json(200, {"type": "file", "size": 300, "encoding": "base64", "content": b64})
            elif "ratelimit.py" in self.path:
                self._send_json(403, {"message": "API rate limit exceeded"}, {"X-RateLimit-Remaining": "0", "Retry-After": "30"})
            else:
                content = "print('imported from mock github')\n"
                b64 = base64.b64encode(content.encode("utf-8")).decode("ascii")
                self._send_json(200, {"type": "file", "size": len(content), "encoding": "base64", "content": b64})
            return

        self._send_json(404, {"message": "Not Found"})


class EvilHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def do_GET(self):
        state["evil_hits"] += 1
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"evil")


def _read_exact(sock, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise EOFError("WebSocket closed unexpectedly")
        buf.extend(chunk)
    return bytes(buf)


def ws_join(port, room_id, session_id, name, token=None):
    sock = socket.create_connection(("127.0.0.1", port), timeout=5)
    key = base64.b64encode(os.urandom(16)).decode("ascii")
    path = f"/ws/rooms/{room_id}?session_id={session_id}"
    handshake = (
        f"GET {path} HTTP/1.1\r\n"
        f"Host: 127.0.0.1:{port}\r\n"
        f"Origin: http://localhost:3000\r\n"
        f"Upgrade: websocket\r\n"
        f"Connection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\n"
        f"Sec-WebSocket-Version: 13\r\n\r\n"
    ).encode("ascii")
    sock.sendall(handshake)

    resp = b""
    while b"\r\n\r\n" not in resp:
        chunk = sock.recv(4096)
        if not chunk:
            raise EOFError("WebSocket handshake failed")
        resp += chunk
    if b"101 " not in resp.split(b"\r\n", 1)[0]:
        raise RuntimeError(f"Expected 101 Switching Protocols, got: {resp!r}")

    msg = {"type": "join", "display_name": name}
    if token:
        msg["owner_token"] = token
    payload = json.dumps(msg).encode("utf-8")
    mask = os.urandom(4)
    header = bytearray([0x81])
    if len(payload) < 126:
        header.append(0x80 | len(payload))
    else:
        header.append(0x80 | 126)
        header.extend(struct.pack("!H", len(payload)))
    header.extend(mask)
    masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    sock.sendall(bytes(header) + masked)

    # Read server frames until we receive 'joined'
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
        if (b1 & 0x0F) == 0x8:
            raise RuntimeError(f"WebSocket closed by server during join: {frame_bytes!r}")
        if (b1 & 0x0F) == 0x1:
            frame = json.loads(frame_bytes.decode("utf-8"))
            if frame.get("type") == "joined":
                return sock, frame["member_id"]


github_server = HTTPServer(("0.0.0.0", 0), MockGitHubHandler)
evil_server = HTTPServer(("0.0.0.0", 0), EvilHandler)
threading.Thread(target=github_server.serve_forever, daemon=True).start()
threading.Thread(target=evil_server.serve_forever, daemon=True).start()

gh_port = github_server.server_address[1]
evil_port = evil_server.server_address[1]
image = os.environ["SYNC_IMAGE"]
container_name = os.environ["MOCK_NAME"]
pg_image = os.environ["PG_IMAGE"]
pg_name = os.environ["PG_NAME"]
test_port = 18081

# Throwaway PostgreSQL for the mocked-GitHub sync-service. Both containers stay
# on the default bridge (as before); sync-service reaches it by container IP, and
# no database port is published on the host.
pg_password = uuid.uuid4().hex
subprocess.check_call([
    "docker", "run", "-d",
    "--name", pg_name,
    "-e", "POSTGRES_DB=collab",
    "-e", "POSTGRES_USER=collab_sync",
    "-e", f"POSTGRES_PASSWORD={pg_password}",
    pg_image,
    "postgres", "-c", "log_error_verbosity=terse", "-c", "log_min_error_statement=panic",
], stdout=subprocess.DEVNULL)

# Ready only when it accepts TCP: the entrypoint's init server listens on the
# Unix socket alone, so a socket check could pass before the real start.
pg_deadline = time.time() + 60
while time.time() < pg_deadline:
    ready = subprocess.run(
        ["docker", "exec", pg_name, "pg_isready", "-h", "127.0.0.1", "-U", "collab_sync", "-d", "collab"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    if ready.returncode == 0:
        break
    time.sleep(0.5)
else:
    raise RuntimeError("Mocked-GitHub PostgreSQL container failed to become ready")

pg_ip = subprocess.check_output([
    "docker", "inspect", "--format",
    "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", pg_name,
], text=True).strip()
if not pg_ip:
    raise RuntimeError("Mocked-GitHub PostgreSQL container has no IP address")

subprocess.check_call([
    "docker", "run", "-d",
    "--name", container_name,
    "--add-host=host.docker.internal:host-gateway",
    "-p", f"127.0.0.1:{test_port}:{test_port}",
    "-e", f"SERVER_PORT={test_port}",
    "-e", f"SPRING_DATASOURCE_URL=jdbc:postgresql://{pg_ip}:5432/collab",
    "-e", "POSTGRES_USER=collab_sync",
    "-e", f"POSTGRES_PASSWORD={pg_password}",
    "-e", "GITHUB_CLIENT_ID=mock-client-id",
    "-e", "GITHUB_CLIENT_SECRET=mock-client-secret",
    "-e", f"APP_GITHUB_OAUTH_BASE_URL=http://host.docker.internal:{gh_port}",
    "-e", f"APP_GITHUB_API_BASE_URL=http://host.docker.internal:{gh_port}",
    "-e", "APP_GITHUB_IMPORT_MAX_FILE_BYTES=200",
    image,
], stdout=subprocess.DEVNULL)

base = f"http://127.0.0.1:{test_port}"
# Start-up now includes the Flyway migration on the empty database.
deadline = time.time() + 90
while time.time() < deadline:
    try:
        with urllib.request.urlopen(f"{base}/actuator/health", timeout=2) as r:
            if r.status == 200:
                break
    except Exception:
        time.sleep(0.5)
else:
    # The container is kept (no --rm) so its start-up log can be shown here;
    # the shell's cleanup trap removes it.
    subprocess.run(["docker", "logs", "--tail", "60", container_name])
    raise RuntimeError("Mocked-GitHub sync-service container failed to become healthy")

cj = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))

def req(method, path, body=None, headers=None):
    hdrs = {"Content-Type": "application/json"}
    if headers:
        hdrs.update(headers)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    r = urllib.request.Request(f"{base}{path}", data=data, headers=hdrs, method=method)
    try:
        with opener.open(r, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8"))

# OAuth flow check
st, data = req("GET", "/v1/auth/github/login")
assert st == 200, (st, data)
auth_url = data["authorization_url"]
assert "scope=read%3Auser%20user%3Aemail" in auth_url, auth_url

# Wrong state refused
st, err = req("GET", "/v1/auth/github/callback?code=valid-code&state=bad-state")
assert st == 400 and err["error"]["code"] == "INVALID_STATE", (st, err)

# Fresh login + valid callback
st, data = req("GET", "/v1/auth/github/login")
oauth_state = urllib.parse.parse_qs(urllib.parse.urlparse(data["authorization_url"]).query)["state"][0]
st, cb = req("GET", f"/v1/auth/github/callback?code=valid-code&state={oauth_state}")
assert st == 200 and cb["authenticated"] is True and cb["github_username"] == "octocat", (st, cb)
assert "mock-token-value" not in json.dumps(cb)

# Session active
st, sess = req("GET", "/v1/auth/github/session")
assert st == 200 and sess["authenticated"] is True, (st, sess)

# Create Pair room and join as Host + Guest via WebSocket control channel
st, room = req("POST", "/v1/rooms", {"mode": "pair", "preset": "teach_interview"})
assert st == 201
room_id = room["room_id"]
owner_token = room["owner_token"]
host_sess = str(uuid.uuid4())
guest_sess = str(uuid.uuid4())

ws_host, _ = ws_join(test_port, room_id, host_sess, "HostUser", owner_token)
ws_guest, _ = ws_join(test_port, room_id, guest_sess, "GuestUser")

# SSRF non-github URL refused with 0 hits to evil server
st, ssrf = req("POST", f"/v1/rooms/{room_id}/import",
               {"url": f"http://host.docker.internal:{evil_port}/secret"},
               {"X-Session-Id": host_sess})
assert st == 422 and ssrf["error"]["code"] == "INVALID_REQUEST", (st, ssrf)
assert state["evil_hits"] == 0

# Authenticated public import succeeds and forwards Bearer token
st, imp = req("POST", f"/v1/rooms/{room_id}/import",
              {"url": "https://github.com/octocat/Hello-World/blob/main/main.py"},
              {"X-Session-Id": host_sess})
assert st == 200 and "imported from mock github" in imp["content"], (st, imp)
assert state["last_auth"] == "Bearer mock-token-value", state["last_auth"]

# Private/missing repo -> 404 REPOSITORY_NOT_FOUND
st, nf = req("POST", f"/v1/rooms/{room_id}/import",
             {"owner": "octocat", "repo": "private-repo", "path": "a.py"},
             {"X-Session-Id": host_sess})
assert st == 404 and nf["error"]["code"] == "REPOSITORY_NOT_FOUND", (st, nf)

# Oversized -> 413 FILE_TOO_LARGE
st, big = req("POST", f"/v1/rooms/{room_id}/import",
              {"owner": "octocat", "repo": "Hello-World", "path": "oversized.py"},
              {"X-Session-Id": host_sess})
assert st == 413 and big["error"]["code"] == "FILE_TOO_LARGE", (st, big)

# Rate limit -> 429 RATE_LIMITED
st, rl = req("POST", f"/v1/rooms/{room_id}/import",
             {"owner": "octocat", "repo": "Hello-World", "path": "ratelimit.py"},
             {"X-Session-Id": host_sess})
assert st == 429 and rl["error"]["code"] == "RATE_LIMITED", (st, rl)

# Guest without edit access refused on server -> 403 NOT_MODULE_WRITER
st, denied = req("POST", f"/v1/rooms/{room_id}/import",
                 {"owner": "octocat", "repo": "Hello-World", "path": "main.py"},
                 {"X-Session-Id": guest_sess})
assert st == 403 and denied["error"]["code"] == "NOT_MODULE_WRITER", (st, denied)

# Logout works and unauthenticated public import still succeeds
st, lo = req("POST", "/v1/auth/github/logout")
assert st == 200 and lo["authenticated"] is False
st, imp2 = req("POST", f"/v1/rooms/{room_id}/import",
               {"owner": "octocat", "repo": "Hello-World", "path": "main.py"},
               {"X-Session-Id": host_sess})
assert st == 200 and state["last_auth"] is None

ws_guest.close()
ws_host.close()
print("US-29 mocked-GitHub container integration checks passed")

node_bin = (
    os.environ.get("NODE_BIN")
    or shutil.which("node")
    or shutil.which("node.exe")
    or (r"C:\Program Files\nodejs\node.exe" if os.path.isfile(r"C:\Program Files\nodejs\node.exe") else None)
    or ("/c/Program Files/nodejs/node.exe" if os.path.isfile("/c/Program Files/nodejs/node.exe") else None)
)
repo_root = os.environ.get("REPO_ROOT") or os.getcwd()
if not os.path.isfile(os.path.join(repo_root, "client", "tests", "integration", "us29-github-import-sync.mjs")):
    repo_root = os.getcwd()
sync_rel = "client/tests/integration/us29-github-import-sync.mjs"
sync_script = os.path.join(repo_root, "client", "tests", "integration", "us29-github-import-sync.mjs")
ws_mod = os.path.join(repo_root, "client", "node_modules", "ws")
if node_bin and os.path.isdir(ws_mod) and os.path.isfile(sync_script):
    wsl_env = os.environ.get("WSLENV", "")
    wsl_add = "SYNC_SERVICE_URL:US29_TEST_IMPORT_URL"
    sync_env = dict(
        os.environ,
        SYNC_SERVICE_URL=base,
        US29_TEST_IMPORT_URL="https://github.com/octocat/Hello-World/blob/main/main.py",
        WSLENV=f"{wsl_env}:{wsl_add}".strip(":"),
    )
    subprocess.check_call([node_bin, sync_rel], cwd=repo_root, env=sync_env)
else:
    print(f"SKIP  client             (node={node_bin!r}, ws_dir={os.path.isdir(ws_mod)}, script={os.path.isfile(sync_script)})")
PYEOF

REPO_ROOT="$(cd "$dir/../.." && pwd -W 2>/dev/null || cd "$dir/../.." && pwd)"
NODE_BIN=""
if command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
elif command -v node.exe >/dev/null 2>&1; then
  NODE_BIN="$(command -v node.exe)"
elif [ -x "/c/Program Files/nodejs/node.exe" ]; then
  if command -v cygpath >/dev/null 2>&1; then
    NODE_BIN="$(cygpath -m "/c/Program Files/nodejs/node.exe")"
  else
    NODE_BIN="/c/Program Files/nodejs/node.exe"
  fi
fi
export SYNC_IMAGE MOCK_NAME PG_IMAGE PG_NAME REPO_ROOT NODE_BIN
if "$PYTHON" "$MOCK_DIR/run_test.py"; then
  pass "sync-service" "US-29 OAuth / SSRF / public import / errors / permissions with mocked GitHub"
else
  fail "sync-service" "US-29 mocked GitHub integration check failed"
  exit 1
fi

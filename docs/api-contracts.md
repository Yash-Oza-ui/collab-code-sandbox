# Service Contracts (T-06)

**Version:** v2 (Implemented on `main`; v0/v1 history preserved below)
**Issue:** T-06 · #9 (v0/v1), T-17 · #61 (v2), and Sprint 3–5 story extensions (V2.17–V2.24, US-29, US-56, US-59)
**Branch:** `feature/T-06-service-contracts`
**Author:** Yash Oza (Category D, PR1: sections 1 to 6)
**PR2:** Femina Rathod (section 7, error shapes and examples) · **Next:** v1 (section 8, owner token)
**Related:** `docs/ai-ml-contract.md` (T-07, execution-service to ai-ml-service)

This document fixes the endpoint paths, ports and field names the four services and the client share, so every category builds against the same shapes. v0 covers what the scaffolds and T-11 need first. Field names are meant to hold from here on. Until v1 is published, a field may still be renamed if every consumer is told in #dev and the change is logged under "Changes". **After v1, never rename a field without telling every consumer and logging it under "Changes".**

| Section | Status in v0 |
|---|---|
| 1. Services, ports, health | Decided |
| 2. Conventions | Decided |
| 3. Client and sync-service | Decided |
| 4. Client and execution-service (run request and result) | Decided |
| 5. Delivering a run result to the whole room (FR4.5) | Decided |
| 6. Ordering rule (NFR9) | Decided |
| 7. Error shapes | Decided (PR2, Femina) |
| 8. Owner token (FR9.5, T-10) | Reserved for v1, after T-05 |
| 9. Open items | Listed |

---

## 1. Services, ports and health

Ports and health paths are adopted from the T-08 integration stack (`docker-compose.yml`, `.env.example`). They were provisional there and are **final from this document on**.

| Service | Folder | Port | Health path | Reached by |
|---|---|---|---|---|
| client | `client/` | 3000 | `/` | the browser |
| sync-service | `sync-service/` | 8081 | `/actuator/health` | browser (WebSocket), execution-service (internal endpoint, section 5) |
| execution-service | `execution-service/` | 8082 | `/actuator/health` | browser (run request), ai-ml-service is called by it |
| ai-ml-service | `ai-ml-service/` | 8000 | `/health` | execution-service only (see T-07) |

- Inside the Docker Compose network, services reach each other by service name (for example `http://sync-service:8081`). From the browser and from local runs, use `localhost`.
- The two Spring Boot services must include Spring Boot Actuator, so `/actuator/health` returns HTTP 200 and the T-08 smoke test can check them.
- The browser talks to sync-service and execution-service **directly**. There is no gateway.
- If the client uses Vite, its dev server defaults to port 5173. T-01 must set `server.port` and `preview.port` to 3000 in the Vite config, ideally with `strictPort: true` so it fails instead of silently picking another port. Otherwise CORS (`CLIENT_ORIGIN`) and the T-08 smoke test, which checks `/` on port 3000, break.

### Shared settings (environment variables)

No secrets are committed (NFR10). Real values live in each person's local, git-ignored `.env`; the names and safe defaults go in `.env.example`.

| Variable | Used by | Default | Purpose |
|---|---|---|---|
| `CLIENT_ORIGIN` | sync-service, execution-service | `http://localhost:3000` | Browser origin allowed by CORS (execution-service) and by the WebSocket origin check (sync-service). |
| `SYNC_SERVICE_INTERNAL_URL` | execution-service | `http://sync-service:8081` | Where execution-service sends results to broadcast (section 5). |
| `INTERNAL_API_TOKEN` | sync-service, execution-service | none (set locally) | Shared secret on the internal endpoint (section 5). Never committed. |

### Client settings (browser build)

| Variable | Default | Purpose |
|---|---|---|
| `VITE_SYNC_WS_URL` | `ws://localhost:8081/ws/rooms` | Base of the sync WebSocket URL. The client appends `/{room_id}?session_id=...` (section 3.1). |
| `VITE_EXECUTION_API_URL` | `http://localhost:8082` | Base URL of execution-service. The client calls `POST {value}/v1/runs` (section 4.1). |

These names assume Vite, where only `VITE_`-prefixed variables reach the browser. If T-01 uses another build tool, the meaning stays the same and this table is updated. Everything in a client build is visible to anyone who opens the site, so **never put `INTERNAL_API_TOKEN`, an API key or any other secret in a client variable.**

---

## 2. Conventions

- All JSON field names are `snake_case`, matching `docs/ai-ml-contract.md` (T-07).
- `request_id`: a UUID v4 generated **by the client** for each run. It is echoed unchanged in the run result, in the broadcast message, and (by execution-service) in the call to ai-ml-service, so one id follows a run end to end.
- `room_id`: see section 3.2. `session_id`: see section 3.3.
- `language`: exactly one of `cpp`, `python`, `c`, `java`, `javascript` (DR1). These are the same identifiers T-07 uses.
- Time is in milliseconds (`*_ms`), memory in megabytes (`*_mb`), both JSON numbers.
- HTTP request bodies and responses are `application/json`, UTF-8. A run request body is limited to 1 MiB.
- execution-service sends CORS headers allowing `CLIENT_ORIGIN`. sync-service rejects a WebSocket handshake whose `Origin` is not `CLIENT_ORIGIN`.
- The limits quoted in this document (5 s wall time, 128 MB, 1 MB output and so on) come from NFR4 and are **configuration**, not part of the contract (DR3). Clients must not hard-code them.

---

## 3. Client and sync-service

sync-service is a WebSocket relay (T-02). It never reads or changes Yjs data.

### 3.1 Connection URL

```
ws://localhost:8081/ws/rooms/{room_id}?session_id={session_id}
```

- The room id is a **path segment**. The session id is a **query parameter**, because browsers cannot set custom headers on a WebSocket.
- The owner token (v1, section 8) will **not** be sent in the URL, so it never lands in logs.
- This shape works with the `y-websocket` client. It opens `serverUrl + '/' + roomName + '?' + params`, so `new WebsocketProvider('ws://localhost:8081/ws/rooms', room_id, ydoc, { params: { session_id } })` produces exactly this URL. Checked against the y-websocket 3.1.0 source and a test relay. Het and Niranjan confirm it in the real client during review.

### 3.2 Room id

- The room id is an opaque string of 1 to 64 characters from `A-Z a-z 0-9 _ -`.
- The shareable join link (US-01) contains exactly this value, in the page route below.
- **Page route:** the link opens the client at `/room/{room_id}`, for example `http://localhost:3000/room/room-demo-01`. T-01 reads the room id from this path and US-01 builds the link. Changing the route needs a T-06 update first.
- In v0 the relay creates a room the first time someone connects to it. No REST call is needed to create a room. If T-05 or T-10 needs server-created rooms, that changes in v1.
- A malformed room id closes the connection with code `4400` (section 3.6).

### 3.3 Session id (stable per browser)

- The **client** generates the session id once (a UUID v4, for example `crypto.randomUUID()`), stores it in the browser (`localStorage`, key `collab_session_id`), and **reuses it on every connection and every reconnect**. The server never generates or replaces it.
- The client sends the same value as `session_id` in the WebSocket URL and in every run request.
- The relay keeps the session id with each connection (T-02). Several tabs of one browser share one session id and may all be connected.
- This is what FR9.6 (Sprint 2) uses to block a removed user. Known limit: a user who clears browser storage gets a new session id. FR9.6 already accepts this and adds "regenerate the link" for the owner.
- `crypto.randomUUID()` exists only in secure contexts (HTTPS or localhost). If the page is opened over plain HTTP on a LAN address, the client falls back to a UUID v4 built from `crypto.getRandomValues`. Either way the value must be a valid UUID v4.
- The session id is **not** the owner token. Ownership (FR9.5) is a separate token, see section 8.

### 3.4 Frames

| Frame type | Direction | Content |
|---|---|---|
| **Binary** | both | Yjs sync and awareness messages in the `y-websocket` framing. The relay only looks at the first byte (section 3.5, rule 1). |
| **Text** | server to client | JSON control messages (section 3.5). |

Display name and colour (FR14, FR3) travel inside the Yjs awareness state. The relay never reads them.

The client sends no text frames in v0. A run goes over HTTP (section 4).

### 3.5 Relay rules

1. A binary frame from one connection is forwarded **unchanged** to every **other** connection in the same room. It is not echoed back to the sender, with one exception: an **awareness frame (first byte `1`) is also sent back to the sender.** The `y-websocket` client closes the connection and reconnects when it receives no message for 30 seconds, and a lone user would otherwise receive none. Tested with y-websocket 3.1.0: without the echo a lone client reconnected after about 30 seconds; with it, it stayed connected.
2. The relay stores nothing: no document, no history.
3. The largest accepted binary frame is **1 MiB**; a larger one closes the connection with code `1009`. Spring's default buffer for WebSocket messages is much smaller (about 8 KB as far as I know), so T-02 must raise it.
4. Text frames from the server may be up to **4 MiB** (a run result carries stdout and stderr).
5. WebSocket ping and pong frames are answered normally. Reconnect with exponential backoff is the client's job (FR11.1).
6. After connecting, the client sends one binary frame containing the single byte `3` (query awareness). The relay forwards it like any other frame, and every peer answers with its full awareness state. Without it, a person who joins late sees existing cursors only after about 16 seconds; with it, after about 100 milliseconds (tested with y-websocket 3.1.0). This supports FR3 (Sprint 2).

### 3.6 Server to client text messages

Every text message is a JSON object with a `type`.

#### `run-result`

Sent to **every** connection in the room when a run finishes (section 5). It carries the run result defined in section 4.2, plus `type`.

```json
{
  "type": "run-result",
  "request_id": "0b9d2f3e-7a41-4c58-9e1b-5d3c8a6f2e10",
  "room_id": "room-demo-01",
  "language": "cpp",
  "stdout": "hello\n",
  "stderr": "",
  "exit_code": 0,
  "execution_time_ms": 312,
  "peak_memory_mb": 4.1,
  "timed_out": false,
  "oom_killed": false,
  "failure_kind": null,
  "output_truncated": false,
  "message": null
}
```

The client that pressed Run receives this message too. A client shows a run only once per `request_id`: it may also receive the same result from its own HTTP response (section 4.2), and whichever arrives first is shown.

#### Reserved for Sprint 3

`anomaly-warning` (FR8.2) and `ai-explanation` (FR13.2) are reserved type names for the separate follow-up messages that arrive **after** the run result (NFR9). Their fields are defined in Sprint 3 from the T-07 responses.

#### Close codes

| Code | Meaning |
|---|---|
| `4400` | Malformed room id, or `session_id` missing or not a UUID. |
| `4403` | Reserved: the session was removed from this room (FR9.6, Sprint 2). |
| `1009` | Binary frame larger than 1 MiB. |

### 3.7 Example

```
ws://localhost:8081/ws/rooms/room-demo-01?session_id=7c1e4a52-3b0d-4f6a-9a2e-8d5f1b6c3e90
```

---

## 4. Client and execution-service

### 4.1 Run request

```
POST http://localhost:8082/v1/runs
Content-Type: application/json
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `request_id` | string (UUID v4) | Yes | Generated by the client. |
| `room_id` | string | Yes | The room the result is delivered to. |
| `session_id` | string (UUID v4) | Yes | The same stable id as in section 3.3. It lets Sprint 2 enforce read-only guests (FR9.4) without renaming anything. |
| `language` | string | Yes | One of the five ids in section 2 (DR1). |
| `code` | string | Yes | Source code to run (FR4.1). |
| `stdin` | string | No | Defaults to `""` (FR4.1). |

```json
{
  "request_id": "0b9d2f3e-7a41-4c58-9e1b-5d3c8a6f2e10",
  "room_id": "room-demo-01",
  "session_id": "7c1e4a52-3b0d-4f6a-9a2e-8d5f1b6c3e90",
  "language": "cpp",
  "code": "#include <iostream>\nint main() {\n    std::cout << \"hello\" << std::endl;\n    return 0;\n}",
  "stdin": ""
}
```

### 4.2 Run result

The call returns **HTTP 200 with the run result** once the run has finished. This includes failed runs: a compile error, a non-zero exit, a timeout and an out-of-memory kill are all **results, not errors**, because FR4.2 requires stdout and stderr to be shown for failed runs, and FR4.5 requires every participant to see them. Real errors (queue full, unsupported language, invalid request) are section 7.

The client should allow at least 30 seconds for this call, because the call waits in the queue (FR16) and for the compile stage (NFR4.5) and run stage (NFR4.1).

| Field | Type | Notes |
|---|---|---|
| `request_id` | string | Echoed from the request. |
| `room_id` | string | Echoed from the request. |
| `language` | string | Echoed from the request. |
| `stdout` | string | Always present, may be `""` (FR4.2). |
| `stderr` | string | Always present, may be `""` (FR4.2). |
| `exit_code` | integer | Exit code of the process (FR4.4). |
| `execution_time_ms` | number | Wall-clock time measured by execution-service (FR4.3, FR6). |
| `peak_memory_mb` | number | Peak memory in megabytes (FR4.3, FR6). |
| `timed_out` | boolean | `true` if killed by the wall-time limit (NFR4.1). |
| `oom_killed` | boolean | `true` if killed by the memory limit (NFR4.2). |
| `failure_kind` | `"compile_error"` \| `"non_zero_exit"` \| `"timeout"` \| `null` | `null` when the run succeeded. Same values as T-07. |
| `output_truncated` | boolean | `true` if stdout or stderr was cut at the output cap (NFR4.4). |
| `message` | string \| `null` | A short sentence the UI shows beside the output, for example `"Time limit exceeded"` or `"Memory limit exceeded"` (NFR4.2). `null` when there is nothing to say. |

The field names for time, memory, exit code, `timed_out`, `oom_killed` and `failure_kind` are the same as in `docs/ai-ml-contract.md`, so execution-service passes them through to ai-ml-service without translating.

**Success** (also the example in section 3.6):

```json
{
  "request_id": "0b9d2f3e-7a41-4c58-9e1b-5d3c8a6f2e10",
  "room_id": "room-demo-01",
  "language": "cpp",
  "stdout": "hello\n",
  "stderr": "",
  "exit_code": 0,
  "execution_time_ms": 312,
  "peak_memory_mb": 4.1,
  "timed_out": false,
  "oom_killed": false,
  "failure_kind": null,
  "output_truncated": false,
  "message": null
}
```

**Compile error**:

```json
{
  "request_id": "5e8a1c47-92d3-4b6f-a0c1-3f7d2b9e4a18",
  "room_id": "room-demo-01",
  "language": "cpp",
  "stdout": "",
  "stderr": "main.cpp:3:5: error: 'x' was not declared in this scope\n",
  "exit_code": 1,
  "execution_time_ms": 0,
  "peak_memory_mb": 61.2,
  "timed_out": false,
  "oom_killed": false,
  "failure_kind": "compile_error",
  "output_truncated": false,
  "message": null
}
```

**Timeout**:

```json
{
  "request_id": "a3c9e7d1-4f28-4a65-b1d0-6e2f8c5b9a37",
  "room_id": "room-demo-01",
  "language": "python",
  "stdout": "",
  "stderr": "",
  "exit_code": 137,
  "execution_time_ms": 5000,
  "peak_memory_mb": 9.8,
  "timed_out": true,
  "oom_killed": false,
  "failure_kind": "timeout",
  "output_truncated": false,
  "message": "Time limit exceeded"
}
```

**Out of memory**: `oom_killed` is `true`, `exit_code` is the kill code (for example `137`), `failure_kind` is `"non_zero_exit"` and `message` is `"Memory limit exceeded"`.

---

## 5. Delivering a run result to everyone in the room (FR4.5)

### Decision

**execution-service delivers the result to the room through sync-service.** When a run finishes, execution-service sends the run result to sync-service's internal endpoint, and sync-service forwards it as a `run-result` text frame (section 3.6) to every connection in that room. The caller also gets the same result in its HTTP response (section 4.2).

```mermaid
sequenceDiagram
    participant C as Client (presses Run)
    participant E as execution-service
    participant S as sync-service
    participant O as Other clients in the room
    C->>E: POST /v1/runs (room_id, session_id, code, ...)
    E->>E: Queue, run in Docker, capture result
    E->>S: POST /internal/rooms/{room_id}/messages (run-result)
    S-->>C: run-result (WebSocket text frame)
    S-->>O: run-result (WebSocket text frame)
    E-->>C: 200 run result
    E->>E: After delivery: call ai-ml-service (section 6)
```

### Why this one

- A client cannot fake a result, because only execution-service can call the internal endpoint.
- Everyone gets the result even if the person who pressed Run closes the tab or loses connection.
- The result reaches everyone over the connection they already have, so no second live connection is needed.
- It matches `docs/ai-ml-contract.md` section 6, which already assumes execution-service sends the result through sync-service.
- Rejected: **the pressing client rebroadcasts the result** (it can be faked and is lost if that tab closes), and **every client listens to execution-service directly** (it needs a second live connection and room tracking in execution-service).

### Internal endpoint (execution-service to sync-service only)

```
POST {SYNC_SERVICE_INTERNAL_URL}/internal/rooms/{room_id}/messages
X-Internal-Token: <INTERNAL_API_TOKEN>
Content-Type: application/json
```

- The body is the exact text frame to broadcast (for example the `run-result` object, including `"type"`). sync-service checks that `type` is a non-empty string and the body is at most 4 MiB, and forwards it **to every connection in the room, including the caller's**.
- The browser can reach port 8081 too, so this endpoint is protected by the shared secret. A missing or wrong `X-Internal-Token` returns `401` and broadcasts nothing. The secret is read from the environment and is never committed (NFR10).

Response `200`:

```json
{
  "room_id": "room-demo-01",
  "delivered": 3
}
```

`delivered` is the number of connections the message was sent to. A room with no connections returns `200` with `"delivered": 0`; that is not an error. A malformed body returns `400` and a bad token returns `401`, both with the T-07 error envelope (details in section 7).

---

## 6. Ordering rule (NFR9)

The ai-ml-service is never in the critical path of a run result. This repeats `docs/ai-ml-contract.md` section 6 so both contracts say the same thing:

1. execution-service runs the code and captures the result.
2. It sends the result to the room (section 5), then returns the HTTP response.
3. **Only after that** it calls ai-ml-service (`POST /v1/anomaly`, and `/v1/review` or `/v1/explain` when the user asked and has consented).
4. Anything ai-ml-service returns reaches the room as a **separate** follow-up message (`anomaly-warning`, `ai-explanation`, section 3.6), never inside the run result.

If ai-ml-service is slow, down or returns an error, the run result is not affected.

---

## 7. Error shapes

Errors use the same envelope as `docs/ai-ml-contract.md` section 5, so a client handles errors from every service the same way.

```json
{
  "request_id": "<uuid from the request, or null>",
  "error": {
    "code": "SOME_CODE",
    "message": "Human-readable text",
    "retry_after_seconds": null
  }
}
```

| Field | Type | Notes |
|---|---|---|
| `request_id` | string \| `null` | Echoed from the request body. `null` when the body could not be parsed or had no `request_id`. |
| `error.code` | string | Machine-readable, `UPPER_SNAKE_CASE`. Clients decide what to do from `code`, never from `message`. |
| `error.message` | string | One short sentence the UI can show as-is. |
| `error.retry_after_seconds` | integer \| `null` | Only set for `QUEUE_FULL`. `null` for every other code. |

**What is not an error:** a compile error, a non-zero exit, a timeout and an out-of-memory kill are **run results** (HTTP 200, section 4.2), never an error envelope. An error means the run did not happen.

### 7.1 Errors from `POST /v1/runs` (client to execution-service)

| `error.code` | HTTP | `error.message` | When | What the client does |
|---|---|---|---|---|
| `QUEUE_FULL` | **503** | `Execution service is busy, try again in a few seconds.` | The execution queue is at its maximum length (FR16). | Show the message. Re-enable Run after `retry_after_seconds`. Do not retry automatically in a loop. |
| `UNSUPPORTED_LANGUAGE` | **422** | `Language '<value>' is not supported. Use one of: cpp, python, c, java, javascript.` | `language` is not one of the five ids in section 2 (DR1). | Show the message. Fix the request; do not retry unchanged. |
| `INVALID_REQUEST` | **422** | `Field '<name>' is missing or invalid.` | A required field is missing or has the wrong type, or `request_id` / `session_id` is not a UUID, or `room_id` breaks the rules in section 3.2. `<name>` is the first bad field. | Fix the request; do not retry unchanged. |
| `REQUEST_TOO_LARGE` | **413** | `Run request is larger than 1 MiB.` | The request body is over the 1 MiB limit in section 2. | Show the message. Do not retry unchanged. |

- `QUEUE_FULL` also sends the standard `Retry-After` HTTP header with the same number of seconds as `retry_after_seconds`. The number comes from configuration (DR3); clients must read it from the response, not hard-code it.
- `422` matches the status T-07 uses for an invalid request, so both contracts treat a bad payload the same way.
- `REQUEST_TOO_LARGE` may be raised by the web framework before the body is read. execution-service must still return this envelope (with `request_id: null`), not the framework's default error page.

**`QUEUE_FULL`** (FR16)

```http
HTTP/1.1 503 Service Unavailable
Retry-After: 5
Content-Type: application/json
```

```json
{
  "request_id": "0b9d2f3e-7a41-4c58-9e1b-5d3c8a6f2e10",
  "error": {
    "code": "QUEUE_FULL",
    "message": "Execution service is busy, try again in a few seconds.",
    "retry_after_seconds": 5
  }
}
```

**`UNSUPPORTED_LANGUAGE`** (DR1)

```json
{
  "request_id": "0b9d2f3e-7a41-4c58-9e1b-5d3c8a6f2e10",
  "error": {
    "code": "UNSUPPORTED_LANGUAGE",
    "message": "Language 'rust' is not supported. Use one of: cpp, python, c, java, javascript.",
    "retry_after_seconds": null
  }
}
```

**`INVALID_REQUEST`**

```json
{
  "request_id": "0b9d2f3e-7a41-4c58-9e1b-5d3c8a6f2e10",
  "error": {
    "code": "INVALID_REQUEST",
    "message": "Field 'code' is missing or invalid.",
    "retry_after_seconds": null
  }
}
```

**`REQUEST_TOO_LARGE`**

```json
{
  "request_id": null,
  "error": {
    "code": "REQUEST_TOO_LARGE",
    "message": "Run request is larger than 1 MiB.",
    "retry_after_seconds": null
  }
}
```

### 7.2 Errors from the internal endpoint (execution-service to sync-service)

These come from `POST /internal/rooms/{room_id}/messages` (section 5). Only execution-service calls this endpoint, so these errors are logged by execution-service, never shown to a user. In every case **nothing is broadcast**.

| `error.code` | HTTP | `error.message` | When |
|---|---|---|---|
| `INVALID_MESSAGE` | **400** | `Message body is not valid: <reason>.` | The body is not JSON, `type` is missing or empty, the body is over 4 MiB, or `room_id` breaks the rules in section 3.2. |
| `UNAUTHORIZED` | **401** | `Missing or invalid internal token.` | `X-Internal-Token` is missing or does not match `INTERNAL_API_TOKEN`. |

- `request_id` is taken from the body when it has one (a `run-result` always does), otherwise `null`.
- The `401` message never says whether the token was missing or wrong, and the token is never logged.

**`INVALID_MESSAGE`**

```json
{
  "request_id": "0b9d2f3e-7a41-4c58-9e1b-5d3c8a6f2e10",
  "error": {
    "code": "INVALID_MESSAGE",
    "message": "Message body is not valid: field 'type' is missing.",
    "retry_after_seconds": null
  }
}
```

**`UNAUTHORIZED`**

```json
{
  "request_id": null,
  "error": {
    "code": "UNAUTHORIZED",
    "message": "Missing or invalid internal token.",
    "retry_after_seconds": null
  }
}
```

### 7.3 Summary for implementers

| HTTP | Code | Endpoint | Retry? |
|---|---|---|---|
| 200 | (run result, not an error) | `POST /v1/runs` | — |
| 400 | `INVALID_MESSAGE` | internal | No, fix the body |
| 401 | `UNAUTHORIZED` | internal | No, fix the token |
| 413 | `REQUEST_TOO_LARGE` | `POST /v1/runs` | No |
| 422 | `INVALID_REQUEST` | `POST /v1/runs` | No |
| 422 | `UNSUPPORTED_LANGUAGE` | `POST /v1/runs` | No |
| 503 | `QUEUE_FULL` | `POST /v1/runs` | Yes, after `retry_after_seconds` |

---

## 8. Owner token (v1)

### v1 completion proposal — requires category review before merge

T-05 places room/owner state in sync-service. No existing v0 field is renamed.
A random valid link may still open a new empty, unowned room (instant join).
Only the following REST creation operation issues ownership; visiting an unknown
link never claims ownership. Empty-room documents are not persisted in Sprint 1.

`POST http://localhost:8081/v1/rooms` accepts an empty JSON object `{}` and
returns HTTP 201 with `{"room_id":"<server-generated id>","owner_token":"<random secret>"}`.
The server generates a fresh room id; callers cannot select or take over an id.

`GET http://localhost:8081/v1/rooms/{room_id}/owner` requires
`X-Owner-Token: <owner_token>`. Correct token: HTTP 200,
`{"room_id":"<id>","is_owner":true}`. Wrong/missing token or unknown room:
HTTP 403 with common error envelope, `request_id:null`, code `NOT_OWNER`,
message `Missing or invalid owner token.`, retry_after_seconds null.

Client configuration adds `VITE_PLATFORM_API_URL=http://localhost:8081`.
Store tokens in localStorage keyed by room id; never include them in URLs,
shared links, awareness or logs. They identify browser possession, not a human
identity. Anyone stealing a bearer token can impersonate its owner. Clear site
data loses ownership; server restart loses in-memory ownership (Sprint 1 only).
Store only SHA-256 hashes server-side and compare in constant time.

The forwarding path continues to keep no Yjs document/history. Platform state
is separate from connected-session membership and survives a browser refresh.

### Remaining v1 clarifications

Output cap applies to combined captured stdout/stderr bytes. UTF-8 truncation
must discard incomplete trailing code points. For future T-07 anomaly calls,
stdout_bytes/stderr_bytes mean bytes retained by the capture, not bytes attempted
before truncation. This is a proposed resolution of the T-13/Jay open item and
requires Jay's confirmation; it does not edit the original T-13 document.
Sprint 1 is Python-only execution; valid other DR1 languages return HTTP 422
UNSUPPORTED_LANGUAGE with a clear 'not available yet' message. A run did not
occur, so this is an error envelope rather than a fabricated run result.
OOM uses `failure_kind: "non_zero_exit"`, never the undocumented value `"oom"`.
Python wall time excludes queueing; container startup can affect deadline timing.
A missing sampled memory reading is 0 (unknown), not proof of zero memory use;
accurate peak-memory measurement is Sprint 2 validation work.
T-15 and T-16 remain internal prototypes, with no execution-to-AI calls in
Sprint 1. Section 6 describes the later ordering rule when wiring is introduced.

Execution-to-relay delivery failure returns HTTP 503, common envelope code
RESULT_DELIVERY_FAILED, with message 'Run finished but room delivery failed.'
The run must not be re-executed automatically. Result delivery is one attempt;
reliable replay/persistence is later work. Never silently report room delivery
success when the relay is unavailable.

---

## 9. Open items

| # | Item | Owner | Needed by |
|---|---|---|---|
| 1 | ~~Error shapes (section 7)~~ Done in PR2 | Femina | v0 PR2 |
| 2 | Owner-token section (section 8) | Yash, after T-05 | v1 |
| 3 | An empty room keeps no document, because the relay stores nothing (section 3.5). A person who joins after everyone has left gets a blank document unless a client still has a local copy (`y-indexeddb`, FR11.2). Decide whether v1 needs server-side state. | T-02 owners and Category A | v1 review |
| 4 | Room creation: who creates a room and when (section 3.2). | T-05 and T-10 | v1 |
| 5 | Whether `execution_time_ms` includes the compile stage (for example the `0` in the compile error example). The field name does not change either way. | Jay (B) | v1 |
| 6 | Whether the 1 MB output cap (NFR4.4) applies per stream or combined. It affects the 4 MiB text frame limit in section 3.5. | Jay (B) | v1 |
| 7 | Read-only guest enforcement on Run (FR9.4, Sprint 2) uses `session_id`, which the run request already carries. | Sprint 2 | Sprint 2 |
| 8 | Fields of `anomaly-warning` and `ai-explanation` (section 3.6). | Category C | Sprint 3 |
| 9 | Confirm the page route `/room/{room_id}` (section 3.2) and the client variable names (section 1) in the real client. | Het, Chandan, Niranjan | v1 review |

---

## 10. Review confirmations (needed before v1)

Each person confirms their own section in a PR comment: "I can implement my part from this document alone."

- [x] **Het (A):** section 3 (connection, frames, session id, route), the client variables in section 1, and the client side of sections 4 and 5.
- [x] **Chandan (A, US-01):** the page route in section 3.2.
- [x] **Jay (B):** section 4 (run request and result) and the execution side of section 5.
- [x] **Prince (C):** sections 2 and 6, and that the result fields match `docs/ai-ml-contract.md`.
- [x] **Yash and Femina (D):** sections 1, 5, 7 and 8.

---

# Version 2 (T-17 · #61)

Version 2 continues T-06 (#9) and writes down the 15 decisions of Backlog v2 section 6.1. It is authored across two PRs that share this file: **decisions 1 to 7** (rooms, join, roles, sockets, modules) on `docs/T-17-contracts-v2-rooms`, and **decisions 8 to 15** (run spec, results, visibility, permission errors, legacy types, carried items) on `docs/T-17-contracts-v2-runs-errors`. Whichever merges first, the other rebases onto it.

**The merged v0/v1 text above is not edited.** Each decision below states which v0/v1 rule it replaces. Where v2 and the text above disagree, v2 wins for Sprint 2 work.

**Status legend.** *Decided* — the requirements or an accepted decision record force the behaviour. *Proposed* — a design choice that each category confirms in the PR (the T-06 rule). **All field and code names are Proposed until this version is merged and confirmed.** Every JSON example is made-up data; never real user code.

| # | Topic | Status | PR |
|---|---|---|---|
| 1 | Room creation | Decided | rooms |
| 2 | Who generates the room id | Decided | rooms |
| 3 | Unknown room | Decided | rooms |
| 4 | Join and unique names | Proposed | rooms |
| 5 | Roles | Proposed | rooms |
| 6 | Sockets | Proposed | rooms |
| 7 | Module addressing | Proposed | rooms |
| 8 | Run specification | Proposed | runs-errors |
| 9 | Run result | Proposed | runs-errors |
| 10 | Result visibility | Decided (behaviour), Proposed (fields) | runs-errors |
| 11 | Permission lookup | Proposed | runs-errors |
| 12 | Permission errors | Decided (behaviour), Proposed (code names) | runs-errors |
| 13 | Legacy message types | Decided (removal), Proposed (new name) | runs-errors |
| 14 | Error codes of the internal endpoint | Proposed | runs-errors |
| 15 | Items carried from T-06 | Proposed | runs-errors |

## V2.1 Room creation (decisions 1, 2) — Decided

A room is created **only** by `POST /v1/rooms` on sync-service. Replaces the v0 rule (section 3.2) that the relay creates a room on first connect, and supersedes the v1 proposal body in section 8.

```
POST http://localhost:8081/v1/rooms
Content-Type: application/json
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `mode` | `"pair"` \| `"open"` | Yes | Fixed at creation, immutable (FR17). |
| `preset` | `"teach_interview"` \| `"debug_together"` | Pair only | Omitted in Open mode. |
| `language` | one of the five (section 2) | Open only | The workspace language. Omitted in Pair mode. |

The server generates the `room_id`: at least **128 bits** from a secure random generator, written in **base64url without `=` padding** (so it uses only `A-Za-z0-9_-` and stays inside the §3.2 charset), within the existing 1 to 64 character rule. 128 bits is **22 base64url characters**, so a valid id is at least 22 characters long. The client cannot choose or take over an id (NFR16, US-62).

If `preset` is sent in Open mode, or `language` in Pair mode, or a field required for the chosen mode is missing, the server rejects the request with `INVALID_REQUEST` (HTTP 422); the error is the one in V2.12 (`INVALID_REQUEST`, or `UNSUPPORTED_LANGUAGE` for a language outside the five). The owner-check endpoint `GET /v1/rooms/{room_id}/owner` from section 8 is **retained** (needed by T-10); only its answer for an unknown room changes (`404 ROOM_NOT_FOUND`, V2.12).

Request (Open mode):

```json
{ "mode": "open", "language": "python" }
```

Response `201 Created`:

```json
{
  "room_id": "k3Yc1t9Qx7mBvA2nR0sLpQ",
  "owner_token": "PLACEHOLDER_NOT_A_REAL_TOKEN",
  "mode": "open",
  "preset": null,
  "language": "python"
}
```

Request (Pair mode):

```json
{ "mode": "pair", "preset": "teach_interview" }
```

Response `201 Created`:

```json
{
  "room_id": "Zq8-Lw2Ef6Th0Yx4Rn7JbA",
  "owner_token": "PLACEHOLDER_NOT_A_REAL_TOKEN",
  "mode": "pair",
  "preset": "teach_interview",
  "language": null
}
```

> **Example files.** The v2 shapes above are saved as parsable JSON under `docs/examples/`: [`v2-create-room-open-request.json`](examples/v2-create-room-open-request.json), [`v2-create-room-open-response.json`](examples/v2-create-room-open-response.json), [`v2-create-room-pair-request.json`](examples/v2-create-room-pair-request.json), [`v2-create-room-pair-response.json`](examples/v2-create-room-pair-response.json), and (for later sections) `v2-join.json`, `v2-joined.json`, `v2-roster.json`, `v2-module.json`, `v2-module-updated.json`. The old `create-room-request.json` (`{}`) and `create-room-response.json` are the **v1** shapes — do not copy them for v2.

## V2.2 Unknown room (decision 3) — Decided

Connecting to a `room_id` that does not exist closes the socket with close code **`4404`**. The v0 rule that the relay creates a room on first connect is withdrawn. A room exists only after `POST /v1/rooms`. This also withdraws the section 8 sentence "A random valid link may still open a new empty, unowned room (instant join)": there are no unowned rooms, and an unknown link never creates one.

## V2.3 Join and unique names (decision 4) — Proposed

Replaces the v0 rule (section 3.4) that the client sends no text frames. After connecting to the control socket (V2.5), the client sends **one** text message `join`:

```json
{
  "type": "join",
  "display_name": "Ada",
  "owner_token": "PLACEHOLDER_NOT_A_REAL_TOKEN"
}
```

`owner_token` is sent **only** by the Host, and never in the URL (T-10). A missing or invalid `owner_token` is **not an error**: the session simply joins without the Host role (its role comes from the room rules). The token is validated by the T-10 owner check and is never echoed or logged. The server answers `joined`:

```json
{
  "type": "joined",
  "member_id": "m_7a3c9f",
  "role": "host",
  "mode": "pair",
  "preset": "teach_interview",
  "permissions": { "can_edit": true, "can_run": true }
}
```

- **Public `member_id`, private `session_id`.** The server assigns a **`member_id`** on join: a public, per-room id used in `roster`, module data and REST targets (V2.4, V2.6). The client's own **`session_id`** (v0 §3.3) stays **private to its browser** — it is the credential in the socket URL and in the `X-Session-Id` header (V2.6), and is **never** placed in `roster`, module data or any broadcast, so one member can never learn another's `session_id` and impersonate them. `joined` is sent only to that one connection. A session keeps the **same `member_id` until it is removed from the room**: while it is a member, a refresh, a reconnect or a second tab gets the same id back, so module ownership and write access follow the person. When the Host **removes** that member (V2.18) the `member_id` is **retired** — kept only so the Host can name that person to re-admit, and **never reissued**; a re-admitted person rejoins with a **new** `member_id`.
- **`permissions.can_edit` applies to Pair mode's single shared file.** In Open mode `can_edit` is **omitted** from `joined` and `roster`: edit rights are per module (FR22.2, Requirements v2 §7.4), so the client takes write access from module state (V2.6). `can_run` applies in both modes.
- **Reconnect is not `NAME_TAKEN`.** A session rejoining with the **same `session_id`** and the same `display_name` (a refresh or a second tab) is accepted — FR42 identifies a person by session id. `NAME_TAKEN` is only for a **different** session claiming a name already in use.

Otherwise the server sends `join-refused` with a `reason` of `NAME_TAKEN` (FR42), `ROOM_FULL` (US-63), `USER_BLOCKED` (US-28) or `APPROVAL_PENDING`:

```json
{ "type": "join-refused", "reason": "NAME_TAKEN", "message": "That display name is already in use in this room." }
```

A removed user (US-28) is refused the same way, with `reason` `USER_BLOCKED`:

```json
{ "type": "join-refused", "reason": "USER_BLOCKED", "message": "The Host has removed you from this room." }
```

- **Socket after `join-refused`.** The server **closes** the control socket immediately after a `join-refused`, **except** for `APPROVAL_PENDING`: there the socket stays open until the server sends `join-approved` (then the normal `joined`) or `join-declined` (after which it closes).
- **`USER_BLOCKED` vs close code `4403`.** A removed user (US-28) opening a **new** connection is refused at join with `USER_BLOCKED`; a removed user who is **already connected** has the socket closed with code **`4403`** (reserved in v0 §3.6).
- **After `APPROVAL_PENDING`** the server later sends either `join-approved` (followed by the normal `joined`) or `join-declined`:

```json
{ "type": "join-approved" }
```
```json
{ "type": "join-declined", "message": "The Host declined your request to join." }
```

## V2.4 Roles (decision 5) — Proposed

Three roles: `host`, `participant`, `observer`. The server sends a `roster` message; the client takes labels and roles from it, **not** from awareness (awareness can be forged). `roster` is sent **after every join, leave, or role/permission change**, so the client always has the current list.

```json
{
  "type": "roster",
  "members": [
    { "member_id": "m_7a3c9f", "display_name": "Ada", "role": "host", "permissions": { "can_edit": true, "can_run": true } },
    { "member_id": "m_4b19d2", "display_name": "Lin", "role": "observer", "permissions": { "can_edit": false, "can_run": false } }
  ]
}
```

Members are identified by the public `member_id`, **never** by `session_id` (V2.3). The example is a **Pair** room; in Open mode `can_edit` is **omitted** (write access comes from module state, V2.6).

V2.20 (US-60) adds to this message: `permissions.run_denied_reason` on every member (`null` when the member may run) and a top-level `host_only_run` boolean. `permissions.can_run` is the effective answer, the same one the permission lookup (V2.11) gives.

## V2.5 Sockets (decision 6) — Proposed

Two sockets replace the single v0 socket (section 3.1), keeping all v0 relay rules (awareness echo, query-awareness frame, 1 MiB limit — section 3.5) on the document socket.

| Socket | URL | Carries |
|---|---|---|
| Control | `ws://localhost:8081/ws/rooms/{room_id}?session_id=...` | text messages only (`join`, `joined`, `join-refused`, `join-approved`, `join-declined`, `roster`, `run-result`, `analysis-result`, `edit-rejected`, `module-updated`, `host-granted`) |
| Document | `ws://localhost:8081/ws/rooms/{room_id}/docs/{doc_id}?session_id=...` | Yjs binary frames only |

Pair mode has one document, `main`. Open mode has one document per module, and its `doc_id` **is** the `module_id`. A session must `join` on the control socket **before** opening a document socket; a document socket opened without a prior join is closed with **`4406`** (not joined).

New close codes: **`4410`** (room closed, FR31.2), **`4405`** (unknown `doc_id`/`module_id` on the document socket — `4404` means the room, not the document, is unknown) and **`4406`** (document socket opened before `join`). These join `4404` (room not found) and the v0 codes (`4400`, `4403`, `1009`).

## V2.6 Module addressing (decision 7) — Proposed

`module_id` is a server-generated opaque id (at least 16 URL-safe characters), never reused, surviving rename and transfer. `name` is the file name with the language extension, unique in the workspace, changeable by the owner (Open mode only).

### Module object

The shape returned by the module endpoints and carried by `module-updated`:

```json
{
  "module_id": "mod_9Qx7mBvA2nR0",
  "name": "solver.py",
  "owner_member_id": "m_7a3c9f",
  "writers": ["m_4b19d2"],
  "runnable": true,
  "is_entry": false,
  "version": 4,
  "pending": false,
  "dirty": false,
  "saved_by": {
    "member_id": "m_4b19d2",
    "display_name": "Ada"
  },
  "saved_at": "2026-11-24T01:20:00Z"
}
```

Before the first save, a module has `version: 0`, `saved_by: null`, `saved_at: null`, `dirty: false`.

`owner_member_id` and `writers` are **public `member_id`s** (V2.3), never `session_id`s. `writers` is the list of members granted write access besides the owner. `pending` is `true` while a create request awaits Host approval. While it is pending, `owner_member_id` is the requester; the approval confirms it or sets another member (FR21.2).

### Module operations (REST on sync-service)

All paths are under `/v1/rooms/{room_id}/modules`. "Who" is who may call it. Each successful call also pushes a `module-updated` to the room (see below). Error codes (`NOT_MODULE_OWNER`, `NOT_OWNER`, `MODULE_NOT_FOUND`, `NAME_TAKEN`, …) are defined in V2.12 (decision 12).

**Caller identity.** Every module operation below identifies the caller by the header `X-Session-Id: <session_id>`: the caller's private session id (v0 §3.3), sent in a header, never in the URL or a body. The server maps it to the caller's `member_id` and role, and checks ownership/role from there. Host-only actions (set entry file, approve, and grant/revoke write when done by the Host) additionally require `X-Owner-Token: <owner_token>`, validated by the T-10 owner check. A call with a missing or unknown `X-Session-Id`, or a Host-only action without a valid owner token, is refused (V2.12: `INVALID_REQUEST` for a missing or malformed `X-Session-Id`, `SESSION_NOT_FOUND` for a session that has not joined this room, `NOT_OWNER` for a Host-only action without a valid owner token). Pair mode rooms refuse module write access calls with `422 INVALID_REQUEST` (`PAIR_MODE_NO_MODULES`). Calling grant or revoke write access by a member who is neither the module owner nor the Host is refused with `403 NOT_MODULE_OWNER`. The module owner always keeps write access; attempts to revoke write access from the owner are refused with `422 INVALID_REQUEST` (`OWNER_CANNOT_LOSE_WRITE_ACCESS`). Observers cannot request modules (`422 INVALID_REQUEST`) and cannot own modules (`422 INVALID_REQUEST`). When approving, the specified owner must be in the room (`404 MEMBER_NOT_FOUND`). When declining, the pending module is removed and `module-updated` with `deleted: true` is pushed. The Host may query pending requests via `GET /v1/rooms/{room_id}/modules?pending=true`. When a member leaves or is removed (`removeMember`, US-28), their pending module requests are cleaned up and `module-updated` with `deleted: true` is pushed. The owner token is never put in the URL or logged. Room creation (V2.1) needs no caller identity, and the owner check keeps its v1 header, `X-Owner-Token` (section 8).

**CORS.** These endpoints send CORS headers allowing `CLIENT_ORIGIN` (section 1), the methods `GET`, `POST`, `PATCH`, `DELETE` and `OPTIONS` (a browser sends a preflight for `PATCH` and `DELETE`), and the request headers `Content-Type`, `X-Session-Id` and `X-Owner-Token`, matching how execution-service already allows the browser origin (section 2).

| Operation | Method & path | Who | Request body | Success |
|---|---|---|---|---|
| List | `GET /v1/rooms/{room_id}/modules` | any member | — | `200` array of module objects |
| Request (create) | `POST /v1/rooms/{room_id}/modules` | any participant | `{ "name": "solver.py" }` | `202` module object, `pending: true` — awaits Host approval (FR21.1) |
| Approve | `POST /v1/rooms/{room_id}/modules/{module_id}/approve` | **Host** | `{}`, or `{ "owner_member_id": "m_4b19d2" }` to choose another owner; the default is the requester (FR21.2) | `200` module object, `pending: false`, owner set |
| Decline | `POST /v1/rooms/{room_id}/modules/{module_id}/decline` | **Host** | — | `200` `{ "module_id": "…", "status": "declined" }` |
| Rename | `PATCH /v1/rooms/{room_id}/modules/{module_id}` | **owner** (FR21.4) | `{ "name": "solver2.py" }` | `200` module object |
| Set runnable | `PATCH /v1/rooms/{room_id}/modules/{module_id}` | **owner** | `{ "runnable": true }` | `200` module object |
| Set entry file | `PATCH /v1/rooms/{room_id}/modules/{module_id}` | **Host** (FR20.3) | `{ "is_entry": true }` | `200` module object |
| Delete | `DELETE /v1/rooms/{room_id}/modules/{module_id}` | **owner** (FR21.4) | — | `204` |
| Transfer owner | `POST /v1/rooms/{room_id}/modules/{module_id}/transfer` | **owner** (FR21.4) | `{ "to_member_id": "m_4b19d2" }` | `200` module object |
| Grant write | `POST /v1/rooms/{room_id}/modules/{module_id}/writers` | **owner or Host** (FR22.1) | `{ "member_id": "m_4b19d2" }` | `200` module object |
| Revoke write | `DELETE /v1/rooms/{room_id}/modules/{module_id}/writers/{member_id}` | **owner or Host** (FR22.1) | — | `200` module object |
| Save version | `POST /v1/rooms/{room_id}/modules/{module_id}/save` | owner or writer | `{ "text": "…" }` (see V2.24) | `200` module object with `version`, `saved_by`, `saved_at`, `dirty: false` (see V2.24) |

A `PATCH` carries **exactly one** of `name`, `runnable` or `is_entry`; the caller allowed depends on the field (owner for `name` and `runnable`, Host for `is_entry`, as the rows show). Sending zero or more than one of these fields is `INVALID_REQUEST`. Module **targets** (`owner_member_id`, `to_member_id`, `member_id`, the `writers` path segment) are always public `member_id`s, never `session_id`s.

Example — grant write access (owner or Host):

```
POST http://localhost:8081/v1/rooms/{room_id}/modules/mod_9Qx7mBvA2nR0/writers
Content-Type: application/json
X-Session-Id: <caller-session-id>

{ "member_id": "m_4b19d2" }
```

### `module-updated` push

Every module change is pushed to the room as a `module-updated` control message carrying the module object plus a `deleted` flag:

```json
{
  "type": "module-updated",
  "module_id": "mod_9Qx7mBvA2nR0",
  "name": "solver.py",
  "owner_member_id": "m_7a3c9f",
  "writers": ["m_4b19d2"],
  "runnable": true,
  "is_entry": false,
  "version": 4,
  "pending": false,
  "dirty": false,
  "saved_by": {
    "member_id": "m_4b19d2",
    "display_name": "Ada"
  },
  "saved_at": "2026-11-24T01:20:00Z",
  "deleted": false
}
```

When a module is deleted, `deleted` is `true` and only `module_id` is guaranteed to be present. The `writers` list lets the client render per-module write access (FR24.2) and the full module list (FR22).

## V2.7 Review confirmations for decisions 1–7

Each person confirms their own section in a PR comment: "I can implement my part from Version 2 (decisions 1–7) alone."

- [x] **Het (A):** V2.3 join, V2.4 roster, V2.5 sockets (client side).
- [x] **Yash and Femina (D):** V2.1–V2.2 room creation, V2.5–V2.6 sockets and modules (server).

Decisions 8–15 are in V2.8 to V2.15, and their confirmations (Jay, Prince, and Het and Yash and Femina for their parts) are in V2.16. When the full Version 2 is merged and confirmed, close T-06 (#9) with a comment listing the items carried forward (V2.15).

Decisions 8 to 15 follow Backlog v2 section 6.1 with the five differences below. Each one is repeated where it applies and is **Proposed**, like the names around it.

| # | Difference from Backlog v2 §6.1 | Why |
|---|---|---|
| 1 | `runner` in a run result carries `member_id` and `display_name`, not `session_id` (decision 9). | A result is shown to the room. `session_id` is a private credential (V2.3) and must not appear in anything that is broadcast. |
| 2 | The permission lookup (decision 11) also returns `member_id`, `display_name`, `mode` and `language`. | execution-service needs them to fill `runner`, to check the `source` kind against the room mode and to check the workspace language, without a second call. |
| 3 | Four error codes and one `reason` are added: `RUN_NOT_FOUND`, `SESSION_NOT_FOUND`, `MEMBER_NOT_FOUND`, `ROOM_SERVICE_UNAVAILABLE` and `not_in_room`. | Decision 12 has no code for an unknown or expired run (share), a session or member that is not in the room, or a lookup that cannot be answered. |
| 4 | The internal snapshot read has a shape (V2.8). | Decision 8 says execution-service reads the saved versions in one call. T-19 stubs that call, so the stub needs a shape. |
| 5 | The owner check answers an unknown room with `404 ROOM_NOT_FOUND`, not `403 NOT_OWNER` (V2.12). | Every other REST call on an unknown room answers `ROOM_NOT_FOUND`. A room that does not exist is not a case of "wrong owner". |

## V2.8 Run specification (decision 8) — Proposed

Replaces the v0 run request (section 4.1), where the code travels in one string field, `code` (`RunRequest.code` in `main`, PR #48). `POST /v1/runs` keeps its path, port and CORS rules (sections 1, 2 and 4.1).

| Field | Type | Required | Notes |
|---|---|---|---|
| `request_id` | string (UUID v4) | Yes | Unchanged (section 2). |
| `room_id` | string | Yes | Unchanged. |
| `session_id` | string (UUID v4) | Yes | Unchanged (v0 §3.3). It is the caller's private credential: execution-service uses it only to ask who the caller is (V2.11) and never puts it in a result or a broadcast (V2.3). |
| `language` | string | Yes | One of the five ids (section 2). In Open mode it must equal the workspace language (FR20.1). |
| `stdin` | string | No | Defaults to `""`. Unchanged. |
| `source` | object | Yes | Exactly one source object (below). |

**`code` is no longer part of the request.** Until T-19 lands, execution-service still accepts a Pair mode body that has `code` and no `source`; a body with both is `INVALID_REQUEST`. From T-19 on, any body that has `code` is rejected as `INVALID_REQUEST` (HTTP 422).

### The three `source` shapes

| Room | Run | `source` |
|---|---|---|
| Pair | the shared file | `{"kind":"inline","files":[{"name":"main.py","content":"..."}],"entry":"main.py"}` |
| Open | one runnable module | `{"kind":"saved","target":"module","module_id":"..."}` |
| Open | through the entry file | `{"kind":"saved","target":"entry","module_ids":["..."]}` or `"module_ids":"all"` |

Rules:

1. `inline` is valid only in a Pair room and `saved` only in an Open room. The room's mode comes from the permission lookup (V2.11). A mismatch is `INVALID_REQUEST` and names `source.kind`. A `language` that differs from the workspace language in an Open room is `INVALID_REQUEST` too.
2. `inline`: `files` holds exactly one file in Pair mode (FR18). `name` is a plain file name with the language extension (DR4): no `/`, no `\`, no `..`. `entry` must be the `name` of one of the files. The names in the request are the names used inside the run; the T-14 convention `solution.py` is replaced by them.
3. `saved` with `target: "module"`: the module must exist (`MODULE_NOT_FOUND`) and be marked runnable (`MODULE_NOT_RUNNABLE`; FR20.2, FR25.2). The run contains only that module.
4. `saved` with `target: "entry"`: the Host must have set an entry file (`NO_ENTRY_FILE`; FR25.3). The run contains the entry file and the listed modules. `module_ids` is either the string `"all"` (every module in the workspace) or a non-empty array of distinct module ids, and each id must exist (`MODULE_NOT_FOUND`). The entry file is part of the run even if it is not listed. If the entry file needs a module that is not listed, the run fails in the normal way and `failure` names that module (FR25.3, FR28). That is a run result, not an error.
5. In Open mode the client sends no code. execution-service reads the saved versions of all modules in one run **in one call**, so they form one consistent snapshot, and `saved_versions` in the result lists exactly that snapshot (V2.9). The snapshot is read when the request is accepted, before it joins the queue, so the run uses what was saved when Run was pressed (FR25.1).
6. Any other `kind` or `target`, a missing field, or more than one `source` is `INVALID_REQUEST`.

Pair mode, inline source:

```json
{
  "request_id": "0b9d2f3e-7a41-4c58-9e1b-5d3c8a6f2e10",
  "room_id": "Zq8-Lw2Ef6Th0Yx4Rn7JbA",
  "session_id": "7c1e4a52-3b0d-4f6a-9a2e-8d5f1b6c3e90",
  "language": "python",
  "stdin": "",
  "source": {
    "kind": "inline",
    "files": [
      {
        "name": "main.py",
        "content": "print(\"hello\")\n"
      }
    ],
    "entry": "main.py"
  }
}
```

Open mode, one runnable module:

```json
{
  "request_id": "c41e7b09-5d62-4a83-8f17-2b9a6e0d3c54",
  "room_id": "k3Yc1t9Qx7mBvA2nR0sLpQ",
  "session_id": "2f8d6b14-9c03-4e7a-b5d1-6a0e3c9f7d28",
  "language": "python",
  "stdin": "",
  "source": {
    "kind": "saved",
    "target": "module",
    "module_id": "mod_9Qx7mBvA2nR0"
  }
}
```

Open mode, through the entry file (`"module_ids": "all"` runs every module):

```json
{
  "request_id": "d7a2f5c8-1e39-4b60-a4c2-9f8e1d7b3a06",
  "room_id": "k3Yc1t9Qx7mBvA2nR0sLpQ",
  "session_id": "2f8d6b14-9c03-4e7a-b5d1-6a0e3c9f7d28",
  "language": "python",
  "stdin": "",
  "source": {
    "kind": "saved",
    "target": "entry",
    "module_ids": [
      "mod_9Qx7mBvA2nR0",
      "mod_5Lm8Np2Qr4St"
    ]
  }
}
```

### Snapshot read (execution-service to sync-service)

Not one of the 15 decisions' shapes; written here so the one-call rule has a shape to stub (difference 4). The T-19 reader interface is a stub until sync-service has saved modules (US-39, US-45), and US-47 may refine this before it is built.

```
POST {SYNC_SERVICE_INTERNAL_URL}/internal/rooms/{room_id}/snapshot
X-Internal-Token: <INTERNAL_API_TOKEN>
Content-Type: application/json
```

The body carries the `saved` source object of the run request. sync-service resolves `target` and `module_ids` against the room and returns every module of the run in one response.

```json
{
  "source": {
    "kind": "saved",
    "target": "entry",
    "module_ids": [
      "mod_9Qx7mBvA2nR0",
      "mod_5Lm8Np2Qr4St"
    ]
  }
}
```

Response `200`. `entry` is the file the run starts from (for `target: "module"` it is that module). `owner` and `saved_by` are there so execution-service can fill `saved_versions` and `failure` without another call.

```json
{
  "room_id": "k3Yc1t9Qx7mBvA2nR0sLpQ",
  "entry": "main.py",
  "modules": [
    {
      "module_id": "mod_9Qx7mBvA2nR0",
      "name": "main.py",
      "content": "from helper import add\nprint(add(2, \"3\"))\n",
      "version": 4,
      "owner": {
        "member_id": "m_7a3c9f",
        "display_name": "Ada"
      },
      "saved_by": {
        "member_id": "m_7a3c9f",
        "display_name": "Ada"
      },
      "saved_at": "2026-11-01T10:12:04.118Z"
    },
    {
      "module_id": "mod_5Lm8Np2Qr4St",
      "name": "helper.py",
      "content": "def add(a, b):\n    return a + b\n",
      "version": 2,
      "owner": {
        "member_id": "m_7a3c9f",
        "display_name": "Ada"
      },
      "saved_by": {
        "member_id": "m_4b19d2",
        "display_name": "Lin"
      },
      "saved_at": "2026-11-01T10:14:51.733Z"
    }
  ]
}
```

Errors (the envelope of section 7, `request_id` `null`): `401 UNAUTHORIZED`, `404 ROOM_NOT_FOUND`, `404 MODULE_NOT_FOUND`, `422 MODULE_NOT_RUNNABLE`, `422 MODULE_NOT_SAVED`, `422 NO_ENTRY_FILE`. execution-service returns the same code and HTTP status to the client, with the run's `request_id`. If sync-service cannot be reached, the run is not started and the client gets `503 ROOM_SERVICE_UNAVAILABLE` (V2.11). A module that has never been saved is refused with `422 MODULE_NOT_SAVED` (US-47, FR25.1, FR25.2), telling the person to save first.

## V2.9 Run result (decision 9) — Proposed

Extends the run result of section 4.2. Every v0 field stays as it is; the fields below are added. The `run-result` text message (section 3.6) is the same object plus `"type": "run-result"`.

| Field | Type | Notes |
|---|---|---|
| `runner` | object | `member_id` (V2.3) and `display_name` of the person who pressed Run (FR26). Backlog v2 listed `session_id` here; see difference 1. |
| `ran_at` | string | When the run started, as ISO 8601 UTC with milliseconds and `Z` (FR26). |
| `visibility` | `"room"` \| `"private"` | Who may see the result (V2.10). |
| `saved_versions` | array | Open mode: one entry per module in the snapshot, each with `module_id`, `name`, `version`, `saved_by` (`member_id`, `display_name`) and `saved_at` (ISO 8601 UTC) (FR26). `[]` in Pair mode, so clients never test for `null`. |
| `failure` | object \| `null` | Open mode, when the run failed and the failure points to one module: `module_id`, `name`, `owner` and `last_saved_by` (each `member_id` and `display_name`) (FR28). `null` for a successful run, in Pair mode, and when the failure cannot be pinned to one module (for example a timeout). |
| `compile_time_ms` | number \| `null` | Time of the compile stage. `null` when the language has no compile stage. |

Closed by this decision:

- `execution_time_ms` is the **run stage only**. The compile stage is in `compile_time_ms`, so the `0` in the v0 compile-error example stays correct (T-06 open item 5).
- The output cap (NFR4.4) applies to **stdout and stderr combined** (T-06 open item 6). The cap value comes from configuration (DR3). If the serialized result would still be larger than the 4 MiB text-frame limit (section 3.5, rule 4), which is possible only when the output is mostly characters that JSON writes as six bytes, execution-service cuts the output further until it fits and sets `output_truncated`.
- An out-of-memory kill is `failure_kind: "non_zero_exit"` with `oom_killed: true`. The value `"oom"` is never used.

Pair mode, success (`visibility` is `room`):

```json
{
  "request_id": "0b9d2f3e-7a41-4c58-9e1b-5d3c8a6f2e10",
  "room_id": "Zq8-Lw2Ef6Th0Yx4Rn7JbA",
  "language": "python",
  "stdout": "hello\n",
  "stderr": "",
  "exit_code": 0,
  "execution_time_ms": 38,
  "peak_memory_mb": 7.9,
  "timed_out": false,
  "oom_killed": false,
  "failure_kind": null,
  "output_truncated": false,
  "message": null,
  "compile_time_ms": null,
  "runner": {
    "member_id": "m_7a3c9f",
    "display_name": "Ada"
  },
  "ran_at": "2026-11-01T10:20:05.087Z",
  "visibility": "room",
  "saved_versions": [],
  "failure": null
}
```

Open mode, failed run (`visibility` is `private`, `failure` names `helper.py`, whose owner is Ada and whose last saver is Lin):

```json
{
  "request_id": "d7a2f5c8-1e39-4b60-a4c2-9f8e1d7b3a06",
  "room_id": "k3Yc1t9Qx7mBvA2nR0sLpQ",
  "language": "python",
  "stdout": "",
  "stderr": "Traceback (most recent call last):\n  File \"main.py\", line 2, in <module>\n    print(add(2, \"3\"))\n  File \"helper.py\", line 2, in add\n    return a + b\nTypeError: unsupported operand type(s) for +: 'int' and 'str'\n",
  "exit_code": 1,
  "execution_time_ms": 41,
  "peak_memory_mb": 8.4,
  "timed_out": false,
  "oom_killed": false,
  "failure_kind": "non_zero_exit",
  "output_truncated": false,
  "message": null,
  "compile_time_ms": null,
  "runner": {
    "member_id": "m_4b19d2",
    "display_name": "Lin"
  },
  "ran_at": "2026-11-01T10:15:30.412Z",
  "visibility": "private",
  "saved_versions": [
    {
      "module_id": "mod_9Qx7mBvA2nR0",
      "name": "main.py",
      "version": 4,
      "saved_by": {
        "member_id": "m_7a3c9f",
        "display_name": "Ada"
      },
      "saved_at": "2026-11-01T10:12:04.118Z"
    },
    {
      "module_id": "mod_5Lm8Np2Qr4St",
      "name": "helper.py",
      "version": 2,
      "saved_by": {
        "member_id": "m_4b19d2",
        "display_name": "Lin"
      },
      "saved_at": "2026-11-01T10:14:51.733Z"
    }
  ],
  "failure": {
    "module_id": "mod_5Lm8Np2Qr4St",
    "name": "helper.py",
    "owner": {
      "member_id": "m_7a3c9f",
      "display_name": "Ada"
    },
    "last_saved_by": {
      "member_id": "m_4b19d2",
      "display_name": "Lin"
    }
  }
}
```

A client shows a run once per `request_id` (section 3.6). When the same `request_id` arrives again with `visibility: "room"` (after a share, V2.10), the client updates the label instead of adding a second copy.

## V2.10 Result visibility and sharing (decision 10) — Decided (behaviour), Proposed (fields)

| Room | `visibility` | Who receives the result |
|---|---|---|
| Pair | `room` | Every connection in the room (FR4.5). Observers receive it. |
| Open | `private` | Only the runner's connections, that is every tab with the runner's session id (FR27). |

The caller also gets the result in the HTTP response, as in v0 (section 4.2). In Open mode an Observer receives only results that were shared (FR9.4). Analysis messages have the same audience as the run result they belong to (NFR9, CR08, V2.13).

### `audience` on the internal endpoint

`POST /internal/rooms/{room_id}/messages` (section 5) gains an optional top-level field `audience`. Without it the message goes to the whole room, as in v0.

| `audience` | Delivered to |
|---|---|
| `{"kind":"room"}` (default) | Every connection in the room. |
| `{"kind":"sessions","session_ids":["..."]}` | Every connection whose session id is in the list. |

sync-service removes `audience` from the frame before it forwards it, so no client ever sees it, and the 4 MiB limit applies to the forwarded frame. No client-facing message uses a top-level field called `audience`. A missing room is `404 ROOM_NOT_FOUND`; a malformed `audience` is `400 INVALID_MESSAGE` (V2.14). If no connection matches, the answer is `200` with `"delivered": 0`, which is not an error. The response body is unchanged.

```json
{
  "audience": {
    "kind": "sessions",
    "session_ids": [
      "2f8d6b14-9c03-4e7a-b5d1-6a0e3c9f7d28"
    ]
  },
  "type": "analysis-result",
  "request_id": "d7a2f5c8-1e39-4b60-a4c2-9f8e1d7b3a06",
  "room_id": "k3Yc1t9Qx7mBvA2nR0sLpQ"
}
```

```json
{
  "audience": {
    "kind": "room"
  },
  "type": "analysis-result",
  "request_id": "d7a2f5c8-1e39-4b60-a4c2-9f8e1d7b3a06",
  "room_id": "k3Yc1t9Qx7mBvA2nR0sLpQ"
}
```

### Share to room

```
POST http://localhost:8082/v1/runs/{request_id}/share
Content-Type: application/json
```

Allowed to the runner only (FR27). The body carries the caller's `session_id`, as the run request does. This endpoint is on execution-service under `/v1/`, so the CORS rules of section 2 already cover it.

```json
{
  "session_id": "2f8d6b14-9c03-4e7a-b5d1-6a0e3c9f7d28"
}
```

Response `200`:

```json
{
  "request_id": "d7a2f5c8-1e39-4b60-a4c2-9f8e1d7b3a06",
  "visibility": "room"
}
```

- execution-service compares the `session_id` with the session that ran it. A different session, or a session that is no longer in the room, gets `403 NOT_RUNNER`. A `request_id` it does not know, or no longer holds, gets `404 RUN_NOT_FOUND`.
- If the result is already `room` (e.g. In Pair mode where every result has `visibility: "room"` by default under FR4.5, or a run that was already shared), the answer is `200` with `{"request_id": "<request_id>", "visibility": "room"}` and nothing is sent again. Sharing twice is harmless: the second call changes nothing and does not send the result twice.
- Otherwise `visibility` becomes `room`, and execution-service sends to the whole room, in this order, the `run-result` (with `visibility: "room"`) and every `analysis-result` already produced for that run (NFR9). Nobody else has to approve (FR27). Sharing does not run the code again.
- Analysis messages produced after the share go to the room, because they follow the run's current audience (CR08).
- execution-service keeps each run's result and analysis messages while the run record exists (FR29, FR32; retention is FR15, still Provisional) so that a share can be sent.

## V2.11 Permission lookup (decision 11) — Proposed

On every run request, analysis request and share request (a removed person must not be able to share, FR9.6), execution-service asks sync-service who the caller is and what the caller may do. execution-service keeps no permission state, and it never caches an answer, because a cached answer could keep a revoked right alive (FR41.4).

```
GET {SYNC_SERVICE_INTERNAL_URL}/internal/rooms/{room_id}/sessions/{session_id}
X-Internal-Token: <INTERNAL_API_TOKEN>
```

Response `200`:

| Field | Type | Notes |
|---|---|---|
| `member_id`, `display_name` | string | Fill `runner` (V2.9) and the other `member_id`s in a result. See difference 2. |
| `role` | `"host"` \| `"participant"` \| `"observer"` | V2.4. |
| `mode` | `"pair"` \| `"open"` | Needed to check the `source` kind (V2.8). |
| `language` | string \| `null` | The workspace language in Open mode; `null` in Pair mode. |
| `can_run` | boolean | `false` for an Observer, for a person the Host has taken Run from (FR41.2) and for everyone but the Host while Host-only running is on (FR41.3). |
| `run_denied_reason` | `"observer"` \| `"run_revoked"` \| `"host_only"` \| `null` | `null` when `can_run` is `true`. Becomes `error.reason` of `RUN_NOT_ALLOWED` (V2.12). |
| `ai_enabled` | boolean | The room's AI switch (FR35.1). Steps that send code to an external AI service run only when it is `true` (FR35.3). |

```json
{
  "member_id": "m_4b19d2",
  "display_name": "Lin",
  "role": "participant",
  "mode": "open",
  "language": "python",
  "can_run": true,
  "run_denied_reason": null,
  "ai_enabled": false
}
```

An Observer in a Pair room:

```json
{
  "member_id": "m_4b19d2",
  "display_name": "Lin",
  "role": "observer",
  "mode": "pair",
  "language": null,
  "can_run": false,
  "run_denied_reason": "observer",
  "ai_enabled": false
}
```

Errors (the envelope of section 7, `request_id` `null`): `401 UNAUTHORIZED` for a missing or wrong token, `404 ROOM_NOT_FOUND`, `404 SESSION_NOT_FOUND` when that session has not joined this room or was removed from it (FR9.6).

If the lookup cannot be answered (sync-service unreachable, a timeout or a 5xx), execution-service **refuses the run** and answers `503 ROOM_SERVICE_UNAVAILABLE`, with `request_id` echoed, message `Room service is unavailable, so the run was not started. Try again.` and `retry_after_seconds` `null`. It does not run the code without a permission answer and does not retry on its own.

## V2.12 Permission errors and codes (decision 12) — Decided (behaviour), Proposed (code names)

All use the error envelope of section 7. For module calls on sync-service, `request_id` is `null`, because those calls carry none.

### Codes added in version 2

| `error.code` | HTTP | Raised by | When |
|---|---|---|---|
| `RUN_NOT_ALLOWED` | 403 | execution-service | The caller may not run (FR41.4). `error.reason` says why (below). |
| `NOT_OWNER` | 403 | sync-service | An action only the Host may do, without a valid owner token. Same envelope as the owner check (section 8). |
| `NOT_MODULE_OWNER` | 403 | sync-service | The caller is not the module's owner (rename, delete, transfer, set runnable; FR21.4), or neither its owner nor the Host (grant or revoke write access; FR22.1). |
| `NOT_MODULE_WRITER` | 403 | sync-service | The caller is neither the module's owner nor in its `writers` list when saving (FR24.1, US-45). |
| `NOT_RUNNER` | 403 | execution-service | Share by a session that did not run it (V2.10). |
| `MODULE_NOT_FOUND` | 404 | sync-service, execution-service | The module id does not exist in this room. |
| `ROOM_NOT_FOUND` | 404 | sync-service, execution-service | The room does not exist. Also the answer of the owner check for an unknown room; this replaces the v1 rule (section 8) that treated an unknown room like a wrong token (difference 5). |
| `MODULE_NOT_RUNNABLE` | 422 | execution-service | `target: "module"` on a module that is not marked runnable (FR20.2, FR25.2). |
| `MODULE_NOT_SAVED` | 422 | sync-service, execution-service | `target: "module"` or entry on a module that has never been saved (FR24.1, FR25.1). The refusal tells the person to save first. |
| `NO_ENTRY_FILE` | 422 | execution-service | `target: "entry"` while no entry file is set (FR25.3). |
| `NAME_TAKEN` | 409 | sync-service | A module name that is already used in the workspace (V2.6, DR4). Not the display-name case of `join-refused` (V2.3), which is a socket message and not an HTTP error. |
| `LIMIT_REACHED` | 409 | sync-service | A limit on the number of modules or the size of a module (NFR15). The message names the limit and the value comes from configuration (DR3). The limit on people is `join-refused` with `ROOM_FULL`. |
| `RUN_NOT_FOUND` | 404 | execution-service | Share of a run that is unknown or no longer held (V2.10). Added, difference 3. |
| `SESSION_NOT_FOUND` | 404 | sync-service | The session has not joined this room or was removed. Used by the lookup (V2.11) and by module calls (V2.6). Added, difference 3. |
| `MEMBER_NOT_FOUND` | 404 | sync-service | The `member_id` in the path is not a member of this room (V2.17), or — for re-admit (V2.18) — not in the room's block list. Added, difference 3. |
| `ROOM_SERVICE_UNAVAILABLE` | 503 | execution-service | Lookup or snapshot read could not be answered (V2.8, V2.11). Added, difference 3. |

### `error.reason`

The envelope gets one optional field, `error.reason`. It is present only on `RUN_NOT_ALLOWED` and left out everywhere else, so no existing response changes.

| `reason` | Meaning | `error.message` |
|---|---|---|
| `observer` | The caller is an Observer (FR9.4, FR41.1). | `Observers cannot run code.` |
| `run_revoked` | The Host has taken Run from this person (FR41.2). | `The Host has turned off running for you.` |
| `host_only` | Host-only running is on (FR41.3). | `Only the Host can run code in this room right now.` |
| `not_in_room` | The session has not joined the room or was removed. Added, difference 3. | `You are not in this room.` |

```json
{
  "request_id": "0b9d2f3e-7a41-4c58-9e1b-5d3c8a6f2e10",
  "error": {
    "code": "RUN_NOT_ALLOWED",
    "message": "Observers cannot run code.",
    "reason": "observer",
    "retry_after_seconds": null
  }
}
```

```json
{
  "request_id": "c41e7b09-5d62-4a83-8f17-2b9a6e0d3c54",
  "error": {
    "code": "MODULE_NOT_RUNNABLE",
    "message": "Module 'main.py' is not marked runnable.",
    "retry_after_seconds": null
  }
}
```

```json
{
  "request_id": "c41e7b09-5d62-4a83-8f17-2b9a6e0d3c54",
  "error": {
    "code": "MODULE_NOT_SAVED",
    "message": "Module 'solver.py' has never been saved. Save it first.",
    "retry_after_seconds": null
  }
}
```

### Order of checks on `POST /v1/runs`

The first failing check decides the answer.

1. The body: size (`REQUEST_TOO_LARGE`), JSON and fields (`INVALID_REQUEST`), language (`UNSUPPORTED_LANGUAGE`).
2. The permission lookup (V2.11): `ROOM_NOT_FOUND`, `RUN_NOT_ALLOWED`, `ROOM_SERVICE_UNAVAILABLE`.
3. The source against the room (V2.8): `INVALID_REQUEST` for a mismatched kind or language, then the snapshot read: `MODULE_NOT_FOUND`, `MODULE_NOT_RUNNABLE`, `NO_ENTRY_FILE`, `ROOM_SERVICE_UNAVAILABLE`.
4. The queue (FR16): `QUEUE_FULL`.
5. The run. From here on every outcome is a run result (section 4.2) or one of the infrastructure errors of section 8.

### A refused edit is never an HTTP error

The relay drops the frame and sends the control message `edit-rejected` (control socket, V2.5) to the session that sent it. The frame is not forwarded.

| `reason` | When |
|---|---|
| `no_edit_access` | Pair mode: the sender has no edit access (FR18, FR19.1). |
| `not_module_writer` | Open mode: the sender is not the module's owner or a writer (FR22.2). |
| `observer` | Either mode: the sender is an Observer (FR9.4). |

```json
{
  "type": "edit-rejected",
  "doc_id": "main",
  "reason": "no_edit_access"
}
```

```json
{
  "type": "edit-rejected",
  "doc_id": "mod_9Qx7mBvA2nR0",
  "reason": "not_module_writer"
}
```

The relay decides from the **first two bytes** of a binary frame and never parses its content (CR13, NFR13). It uses a cached lookup of the connection's write access for that document, updated whenever a role or permission changes.

| First two bytes | Meaning | Forwarded |
|---|---|---|
| `0 0` | Sync step 1 (a request for state) | Always. |
| `1 …` | Awareness (cursor, name) | Always. Awareness can be forged, which is why roles come from `roster` (V2.4). |
| `3` (one byte) and any other first byte | Query awareness (v0 §3.5, rule 6) and other non-document frames | Always, as in v0. |
| `0 1`, `0 2` | Sync step 2 and update, which carry changes | Only from a connection with write access to that document. Otherwise dropped, and `edit-rejected` is sent. |

### Close codes

| Code | Meaning | Defined in |
|---|---|---|
| `4400` | Malformed room id, or `session_id` missing or not a UUID | v0 §3.6 |
| `4403` | A removed session that is already connected | v0 §3.6, V2.3 |
| `4404` | Room not found | V2.2 |
| `4405` | Unknown `doc_id` or `module_id` | V2.5 |
| `4406` | Document socket opened before `join` | V2.5 |
| `4410` | Room closed (FR31.2, FR32) | V2.5 |
| `4411` | Room link regenerated — reconnect with the new link (US-28) | V2.18 |
| `1009` | Binary frame larger than 1 MiB | v0 §3.6 |
| `1011` | A new member could not be stored at `join` (database unavailable); reconnect as usual | Persistence section |

### All HTTP error codes in one place

| Code | HTTP | Service | Defined in |
|---|---|---|---|
| `QUEUE_FULL` | 503 | execution-service | §7.1 |
| `PERSISTENCE_UNAVAILABLE` | 503 | sync-service | Persistence section |
| `UNSUPPORTED_LANGUAGE` | 422 | execution-service, sync-service (room creation) | §7.1, V2.1 |
| `INVALID_REQUEST` | 422 | both | §7.1, V2.1, V2.6, V2.8 |
| `REQUEST_TOO_LARGE` | 413 | execution-service | §7.1 |
| `RUNNER_UNAVAILABLE` | 503 | execution-service | v1 addition at the end of this file |
| `RESULT_DELIVERY_FAILED` | 503 | execution-service | §8 |
| `RUN_NOT_ALLOWED` | 403 | execution-service | V2.12 |
| `NOT_RUNNER` | 403 | execution-service | V2.10 |
| `RUN_NOT_FOUND` | 404 | execution-service | V2.10 |
| `ROOM_SERVICE_UNAVAILABLE` | 503 | execution-service | V2.11 |
| `MODULE_NOT_RUNNABLE` | 422 | execution-service | V2.8 |
| `MODULE_NOT_SAVED` | 422 | sync-service, execution-service | V2.8, V2.12 |
| `NO_ENTRY_FILE` | 422 | execution-service | V2.8 |
| `MODULE_NOT_FOUND` | 404 | both | V2.6, V2.8 |
| `ROOM_NOT_FOUND` | 404 | both | V2.12 |
| `NOT_OWNER` | 403 | sync-service | §8, V2.6 |
| `NOT_MODULE_OWNER` | 403 | sync-service | V2.6 |
| `NOT_MODULE_WRITER` | 403 | sync-service | V2.24 |
| `NAME_TAKEN` | 409 | sync-service | V2.6 |
| `LIMIT_REACHED` | 409 | sync-service | V2.6 |
| `SESSION_NOT_FOUND` | 404 | sync-service | V2.6, V2.11 |
| `MEMBER_NOT_FOUND` | 404 | sync-service | V2.17, V2.18 |
| `INVALID_MESSAGE` | 400 | sync-service, internal | §7.2, V2.14 |
| `UNAUTHORIZED` | 401 | sync-service, internal | §7.2, V2.11 |

## V2.13 Legacy message types (decision 13) — Decided (removal), Proposed (new name)

`anomaly-warning` and `ai-explanation` are **removed**. The requirements behind them, FR8 and FR13, were removed in Requirements v2 (section 7.5). This replaces the "Reserved for Sprint 3" paragraph in section 3.6, step 4 of section 6 and open item 8 in section 9. One generic message replaces both, and `run-result` stays:

```json
{
  "type": "analysis-result",
  "request_id": "d7a2f5c8-1e39-4b60-a4c2-9f8e1d7b3a06",
  "room_id": "k3Yc1t9Qx7mBvA2nR0sLpQ"
}
```

- `request_id` is the id of the run the analysis belongs to. `room_id` echoes the room.
- T-17 fixes only the name and the rules here. The other fields are defined in T-18, from `docs/ai-ml-contract.md`, and agreed with its owners (Prince, Chandan, Digvijay).
- It has the same audience as the run result it belongs to (NFR9, CR08, V2.10): the room for a `room` run, the runner's connections for a `private` run, and the room after a share.
- It arrives after the run result as a separate message, never inside it (NFR9; section 6 is unchanged).

## V2.14 Error codes of the internal endpoint (decision 14) — Proposed

Section 7.2 already names the target codes: `INVALID_MESSAGE` (400) and `UNAUTHORIZED` (401). `sync-service` in `main` (`InternalMessageController`) still answers with other names, so the contract is the target and `main` is what changes, in T-20:

| Today in `main` | HTTP | Becomes |
|---|---|---|
| `INVALID_BODY` (no `type`, or `type` not a non-empty string) | 400 | `INVALID_MESSAGE`, message `Message body is not valid: field 'type' is missing.` |
| `INVALID_JSON` | 400 | `INVALID_MESSAGE`, message `Message body is not valid: not JSON.` |
| `PAYLOAD_TOO_LARGE` | 400 | `INVALID_MESSAGE`, message `Message body is not valid: larger than 4 MiB.` |
| `UNAUTHORIZED`, message `Missing or invalid X-Internal-Token` | 401 | Same code, message `Missing or invalid internal token.` (section 7.2) |
| `request_id` always `null` | | Taken from the body when it has one, otherwise `null` (section 7.2) |

A malformed `audience` (V2.10) is also `INVALID_MESSAGE`. The new internal calls of version 2, the lookup (V2.11) and the snapshot read (V2.8), use the same `401 UNAUTHORIZED` and the same envelope.

## V2.15 Items carried from T-06 (decision 15) — Proposed

| # | T-06 open item (section 9) | Outcome |
|---|---|---|
| 1 | Error shapes (section 7) | Done in PR2 (Femina). Extended by V2.12: new codes and the optional `error.reason`. |
| 2 | Owner-token section (section 8) | Written as the v1 proposal and kept by V2.1. Only the answer for an unknown room changes (V2.12). |
| 3 | An empty room keeps no document | Unchanged. Revisited with the storage decision for FR15 (retention, Provisional) and CR11. Not decided in version 2. |
| 4 | Room creation | Closed by decisions 1 to 3 (V2.1, V2.2). |
| 5 | Does `execution_time_ms` include the compile stage | Closed by decision 9: no, it is the run stage only; `compile_time_ms` is separate (V2.9). |
| 6 | Is the output cap per stream or combined | Closed by decision 9: combined (V2.9). |
| 7 | Read-only guest enforcement on Run | Closed by decisions 11 and 12 (`RUN_NOT_ALLOWED` with `reason: observer`). |
| 8 | Fields of `anomaly-warning` and `ai-explanation` | Closed by decision 13: both removed, one `analysis-result`, fields in T-18. |
| 9 | Page route `/room/{room_id}` and client variable names | Open until confirmed in the real client during review. Checked against `main`: the route pattern in `client/src/roomId.ts` and the two variables in `client/src/config.ts` match sections 1 and 3.2. Het, Chandan and Niranjan still confirm. |

**Not decided in version 2.** These are listed so that nobody assumes they are covered:

- Host controls other than modules, the Observer role (V2.17), remove / re-admit / regenerate link (V2.18), Run control (V2.20) and Pair edit access (V2.21) have no message or endpoint yet: join approval (FR9.3), the AI switch (FR35.1), transferring the Host role (FR31.1), export (FR33) and deleting a room (FR32). They need a contract entry before the stories that build them.
- What a run does with a module that has never been saved (FR24.1, FR25.1): closed by US-47 — refused with 422 MODULE_NOT_SAVED, telling the person to save first.
- A joiner syncs from a connected writer: a read-only peer's sync step 2 is dropped (V2.12). If no writer is connected, a late joiner receives nothing. To be checked when the relay is built.
- More than one file in a Pair mode `inline` source. Version 2 allows exactly one (FR18).

## V2.16 Review confirmations for decisions 8–15

Each person confirms their own section in a PR comment: "I can implement my part from Version 2 (decisions 8–15) alone."

- [x] **Het (A):** what the client sends (V2.8), the result fields and the share button (V2.9, V2.10), the error and `edit-rejected` handling (V2.12), `analysis-result` (V2.13).
- [x] **Jay (B):** V2.8 to V2.12, execution-service side (request, result, share, lookup, snapshot, codes).
- [x] **Prince (C):** V2.13, and that the result fields still pass through to ai-ml-service as in `docs/ai-ml-contract.md`.
- [x] **Yash and Femina (D):** `audience` (V2.10), lookup and snapshot, sync-service side (V2.11, V2.12), close codes, V2.14 and the role change (V2.17).
- [x] **Het (A):** also the Host control and the `roster` update in V2.17.

When V2.7 and this list are ticked: tick the v1 confirmations in section 10, close T-06 (#9) with a comment listing the items carried forward (V2.15), and announce it in Slack #dev.


## V2.17 Member role change (US-27) — Proposed

Added so that US-27 has a contract to build on. It covers the one Host control that US-27 needs, making a guest an Observer (FR9.4) and back. The other Host controls stay undecided (V2.15).

```
PATCH http://localhost:8081/v1/rooms/{room_id}/members/{member_id}
Content-Type: application/json
X-Session-Id: <caller-session-id>
X-Owner-Token: <owner-token>
```

A Host-only action, so it follows the caller-identity rule of V2.6: the caller's `X-Session-Id`, plus a valid `X-Owner-Token`. Without a valid owner token the answer is `403 NOT_OWNER`, which is what US-27 asks for.

| Field | Type | Required | Notes |
|---|---|---|---|
| `role` | `"participant"` \| `"observer"` | Yes | The new role. `"host"` is not accepted here (transferring the Host role, FR31.1, is not decided). |

```json
{
  "role": "observer"
}
```

Response `200`: the member as it appears in `roster` (V2.4).

```json
{
  "member_id": "m_4b19d2",
  "display_name": "Lin",
  "role": "observer",
  "permissions": {
    "can_edit": false,
    "can_run": false
  }
}
```

Rules:

1. The Host cannot change their own role, and `role` can only be `participant` or `observer`. Anything else is `INVALID_REQUEST` (422).
2. Setting the role a member already has is `200` and changes nothing.
3. The change takes effect at once for every connection of that member. The next edit frame is dropped and answered with `edit-rejected` and reason `observer` (V2.12). The next run is refused with `RUN_NOT_ALLOWED` and reason `observer`, through the lookup of V2.11, which now returns `role: "observer"` and `can_run: false`.
4. The server sends a new `roster` to the whole room (V2.4). The member's `permissions` become `can_edit: false` and `can_run: false` in an Observer. Going back to `participant` gives the permissions the room's preset gives a participant (FR19.2); giving or taking edit access is a separate control (V2.15).
5. An Observer still receives live edits, cursors and shared results (FR9.4, FR23). Nothing about reading changes.
6. Errors (V2.12): `404 ROOM_NOT_FOUND`, `404 SESSION_NOT_FOUND` (the caller has not joined), `404 MEMBER_NOT_FOUND` (the target), `403 NOT_OWNER`, `422 INVALID_REQUEST`.

---

## V2.18 Remove, re-admit and regenerate link (US-28) — Proposed

Added so that US-28 has the three Host controls to build on. The join refusal (`USER_BLOCKED`) and the close code `4403` for a removed user are already defined in V2.3; this section adds the Host actions that drive them. The block list is **per room, keyed by the private `session_id`** (never shown in `roster` or any broadcast, V2.3) and is deleted with the room (US-56). Per CR04, automatic reconnection (FR11) never gets around the block.

All three are Host-only actions and follow the caller-identity rule of V2.6: the caller's `X-Session-Id` plus a valid `X-Owner-Token`. Without a valid owner token the answer is `403 NOT_OWNER`. The Host **removes and re-admits by `member_id`**; the private `session_id` is never put in a URL, body, log or broadcast.

### Remove a member

```
POST http://localhost:8081/v1/rooms/{room_id}/members/{member_id}/remove
X-Session-Id: <caller-session-id>
X-Owner-Token: <owner-token>
```

The server, in **one atomic step** (the order matters — the block is in place before the sockets close):
1. **records the block first** — adds the member's `session_id` to the room's block list, together with the `member_id` the member had, their `display_name` and the removal time, so the person is addressable for re-admit and for the list below, and any reconnect from this instant is refused;
2. closes that member's control and document sockets with close code `4403` (V2.3, V2.5);
3. drops them from the roster and sends a new `roster` to the room (V2.4).

The block is recorded **before** the sockets are closed and remains in place throughout, so an FR11 auto-reconnect that races the close cannot slip through the gap and get back in (CR04).

A later connection from the same `session_id` — a reconnect (FR11), a refresh, a new tab, or a different display name — is refused at `join` with `join-refused` reason `USER_BLOCKED` (V2.3). The block is on the session, not the name, so renaming does not bypass it.

Response `200` (`docs/examples/v2-member-remove-response.json`):

```json
{ "member_id": "m_4b19d2", "status": "removed" }
```

Rules:

1. The Host cannot remove themselves and cannot remove another Host — either is `422 INVALID_REQUEST`.
2. An unknown `member_id` is `404 MEMBER_NOT_FOUND`.
3. The block holds until the Host re-admits that member (below) or regenerates the link.
4. **Ownership and access cleanup on removal (US-42, FR21.5).** As part of the same atomic removal step, every module owned by the removed member is reassigned to the current Host by setting `owner_member_id` to the Host's `member_id`. The Host keeps ownership until an explicit transfer (US-41); ownership never returns automatically to the removed member. The removed member's `member_id` is removed from the `writers` list of every module, and their pending module requests are deleted. Send `module-updated` for every changed module (`docs/examples/v2-module-updated-owner-transfer.json`). Pair mode has no modules, so nothing changes there.
5. **One step.** Steps 1–3 above and the cleanup in rule 4 run as a single step under the server's module lock. A module request that races the removal — a Host approval (US-40), an ownership transfer (US-41), a write-access grant or revoke (US-43), or a module list — runs either completely before it or completely after it, so no request or run can see the member gone from the room while still owning or writing a module, or a module with zero or two owners (FR21.3).
6. **Leaving is not removal.** FR21.5 names removal only. A member who leaves on their own, closes the tab, or is disconnected keeps their modules and write access, so they find them again when they come back; only a Host removal moves ownership.

### List removed members

```
GET http://localhost:8081/v1/rooms/{room_id}/members/blocked
X-Session-Id: <caller-session-id>
X-Owner-Token: <owner-token>
```

A Host-only read (the caller-identity rule of V2.6: `X-Session-Id` plus a valid `X-Owner-Token`; without it, `403 NOT_OWNER`). It lists the members the Host has removed and not yet re-admitted, so the Host client can offer "re-admit" from the participant list even after a refresh, without keeping the names in memory. The private `session_id` is **never** returned.

Response `200` (`docs/examples/v2-members-blocked-response.json`):

```json
{
  "blocked": [
    { "member_id": "m_4b19d2", "display_name": "Lin", "removed_at": "2026-11-18T06:12:40.512Z" }
  ]
}
```

- `removed_at` is when the member was removed (RFC 3339 UTC, as elsewhere in this contract).
- The array is empty (`{ "blocked": [] }`) when no one is blocked, and is cleared when the link is regenerated (below).
- Errors (V2.12): `404 ROOM_NOT_FOUND`, `404 SESSION_NOT_FOUND` (the caller has not joined), `403 NOT_OWNER`.

### Re-admit a member

```
POST http://localhost:8081/v1/rooms/{room_id}/members/{member_id}/readmit
X-Session-Id: <caller-session-id>
X-Owner-Token: <owner-token>
```

`member_id` is the id the member had when they were removed; the block list keeps it addressable. The server removes **only that one session** from the block list. The person can then open the same link again and `join`. Because their old `member_id` was **retired** when they were removed (V2.3), they come back as a new `participant` with a **fresh `member_id`** — re-admit is the one case where the same session returns under a new id. Re-admit opens no socket by itself — the person reconnects.

Response `200` (`docs/examples/v2-member-readmit-response.json`):

```json
{ "member_id": "m_4b19d2", "status": "readmitted" }
```

Rules:

1. `member_id` must be one currently in the block list; otherwise `404 MEMBER_NOT_FOUND`.
2. Other blocked sessions stay blocked.

### Regenerate the room link

```
POST http://localhost:8081/v1/rooms/{room_id}/regenerate-link
X-Session-Id: <caller-session-id>
X-Owner-Token: <owner-token>
```

Burns the current link. The server:

1. generates a **new `room_id`** under the NFR16 rules (V2.1: at least 128 bits from a secure random generator, base64url, 22 characters) and moves the room's state to it — **`member_id`s, module ownership and `writers` (V2.6), and document contents are all preserved**; only the room id changes, so a session that reconnects on the new link gets the **same `member_id` back** (V2.3);
2. closes every socket on the old id with close code **`4411`** (link regenerated), so each client knows to reconnect with the new link;
3. the old id stops resolving on **every** interface and is **never reissued**: a socket connect is closed `4404` (V2.2); a module or member REST call, the owner check `GET /v1/rooms/{old}/owner` (§8) and the execution-service permission lookup (V2.11) all answer `404 ROOM_NOT_FOUND`; the old id creates nothing;
4. **clears the block list** — a new link is a fresh start.

Response `200` (`docs/examples/v2-regenerate-link-response.json`):

```json
{ "room_id": "T4vAWVm_BI_DgmSxSGmr8w", "status": "regenerated" }
```

Rules:

1. The Host keeps the same `owner_token`; only the room id — the link secret — changes. The owner token is never in the link (T-10, §8).
2. Members on the old id are closed with `4411` and rejoin with the new link, which the Host shares out of band — the `4411` close carries **no** new link. Only the old link is burned; the room, its modules, ownership and each member's `member_id` carry over.
3. Because the old link no longer opens the room, a leaked link is neutralised — this is the owner's answer to a link that got out (FR9.6).

### Client reconnect (FR11.1)

Reconnect with backoff is the client's job (§3.6). The client must **not** auto-reconnect on these signals, because a retry on the old id can never succeed:

| Signal | Meaning | Client |
|---|---|---|
| `join-refused` reason `USER_BLOCKED` | The Host removed this session (V2.3). | Stop; show the message `The Host has removed you from this room.` and do not retry. |
| close `4403` | A removed session that was already connected (V2.3). | Stop; the session is now blocked, so do not retry. |
| close `4404` | The room id no longer resolves (V2.2). | Stop retrying the old id. |
| close `4411` | The link was regenerated (above). | Stop retrying the old id; reconnect **only** with the new link, which the Host shares out of band (the close carries no link). |

Re-admit (above) lets a previously removed person back: they reconnect by opening the link again, not by an automatic retry of the blocked socket.

Errors for all three (V2.12): `404 ROOM_NOT_FOUND`, `404 SESSION_NOT_FOUND` (the caller has not joined), `404 MEMBER_NOT_FOUND` (the remove / re-admit target), `403 NOT_OWNER`, `422 INVALID_REQUEST`.

---

## V2.19 Transfer the Host role (US-54) — Proposed

Added so that US-54 has a contract to build on: the Host hands the Host role to another participant (FR31.1). The role change of V2.17 refuses `"host"` for exactly this reason; this is the dedicated transfer. A room has **exactly one Host at all times**.

Host-only, so it follows the caller-identity rule of V2.6: the current Host's `X-Session-Id` plus a valid `X-Owner-Token`. Without a valid owner token the answer is `403 NOT_OWNER`. The `member_id` in the path is the participant who becomes the new Host.

```
POST http://localhost:8081/v1/rooms/{room_id}/members/{member_id}/make-host
X-Session-Id: <caller-session-id>
X-Owner-Token: <owner-token>
```

On success the server, atomically:

1. makes `member_id` the Host and the previous Host a `participant` — exactly one Host before and after;
2. issues a **new owner token** to the new Host and replaces the room's stored hash, so the **previous owner token stops granting Host rights at once** (T-10, `OwnerTokens`);
3. sends the new owner token **only to the new Host**, over their control socket, in a `host-granted` message — never in this HTTP response, never in `roster`, never logged (the same confidentiality as room creation, V2.1, V2.3);
4. sends a new `roster` to the whole room (V2.4): the new Host shows `role: "host"`, the previous Host `role: "participant"`.

Response `200` to the caller — a confirmation only, with no token (`docs/examples/v2-make-host-response.json`):

```json
{ "host_member_id": "m_7c22a1", "status": "transferred" }
```

`host-granted` — control socket, to the new Host only (`docs/examples/v2-host-granted-message.json`):

```json
{ "type": "host-granted", "member_id": "m_7c22a1", "owner_token": "<new-owner-token>" }
```

Rules:

1. Only the current Host (owner token) can transfer; anyone else is `403 NOT_OWNER`.
2. `member_id` must be a current **participant**. An unknown or already-removed member is `404 MEMBER_NOT_FOUND` (US-28); transferring to oneself, or to an Observer, is `422 INVALID_REQUEST` — make an Observer a participant first (V2.17).
3. FR9.5 still holds: the new Host keeps the role across a refresh or reconnect (they hold the new token); the previous Host, after a refresh, reconnects as a participant (the old token no longer matches).
4. The previous Host's client learns it is no longer Host from the new `roster` (its `role` is now `participant`); the Host controls follow the role.
5. "Host leaves without transferring" is a separate event (US-55, Sprint 4); this section covers only the deliberate transfer, and the Host-left handling is kept in one place for US-55.

Errors (V2.12): `404 ROOM_NOT_FOUND`, `404 SESSION_NOT_FOUND` (the caller has not joined), `404 MEMBER_NOT_FOUND` (the target), `403 NOT_OWNER`, `422 INVALID_REQUEST`.

## V2.20 Control who can run (US-60) — Proposed

Added so that US-60 has a contract to build on (FR41.1 to FR41.4). The Observer case is V2.17; this is the general run-permission control: take Run away from a named participant and give it back, and switch the room to Host-only running and back. Both controls are Host-only, so each follows the caller-identity rule of V2.6: the Host's `X-Session-Id` plus a valid `X-Owner-Token`. Without a valid owner token the answer is `403 NOT_OWNER`. The check itself is on the server: execution-service asks the lookup of V2.11 on every run request and never caches the answer (FR41.4), so a change is effective for the member's next run at once.

### Who may run

A member may run unless one of these applies. When more than one applies, the `reason` is the first in this list, because it is the one that lasts longest:

| `run_denied_reason` | When | Message (`RUN_NOT_ALLOWED`, V2.12) |
|---|---|---|
| `observer` | The member is an Observer (FR9.4, FR41.1). | `Observers cannot run code.` |
| `run_revoked` | The Host has taken Run away from this participant (FR41.2). | `The Host has turned off running for you.` |
| `host_only` | Host-only running is on and the member is not the Host (FR41.3). | `Only the Host can run code in this room right now.` |

The Host can always run. The three reasons and their messages are the ones of V2.12; this section adds no code and no reason.

### Take Run away from a participant, or give it back (FR41.2)

```
PATCH http://localhost:8081/v1/rooms/{room_id}/members/{member_id}/run-permission
Content-Type: application/json
X-Session-Id: <caller-session-id>
X-Owner-Token: <owner-token>
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `can_run` | boolean | Yes | `false` takes Run away, `true` gives it back. Must be a JSON boolean: `"false"` or `null` is `INVALID_REQUEST`. |

```json
{
  "can_run": false
}
```

Response `200`: the member as it appears in `roster` (V2.4), the same shape as V2.17 (`docs/examples/v2-run-permission-response.json`).

```json
{
  "member_id": "m_4b19d2",
  "display_name": "Lin",
  "role": "participant",
  "permissions": {
    "can_edit": true,
    "can_run": false,
    "run_denied_reason": "run_revoked"
  }
}
```

Rules:

1. Only the Host can call it (`403 NOT_OWNER` otherwise, with the same order of checks as V2.17: `INVALID_REQUEST` for a bad `X-Session-Id`, `ROOM_NOT_FOUND`, `SESSION_NOT_FOUND`, then `NOT_OWNER`).
2. The target must be a current **participant**. An unknown `member_id` is `404 MEMBER_NOT_FOUND`. The Host (Run cannot be taken from the Host) and an Observer (an Observer cannot run whatever the Host sets; make the member a participant first, V2.17) are `422 INVALID_REQUEST`.
3. Setting the value a member already has is `200` and changes nothing (no new `roster`).
4. The change takes effect at once for every connection of that member, because the lookup is read on every run: the next run is refused with `RUN_NOT_ALLOWED` and reason `run_revoked` (V2.12), and giving Run back allows the next run.
5. On a change the server sends a new `roster` to the whole room (V2.4). The member's `permissions.can_run` becomes `false` and `run_denied_reason` `run_revoked`; the client's Run button follows `can_run`.
6. A role change (V2.17) and a Host transfer (V2.19) start from the role's default permissions, so they clear a Run restriction. Removing and re-admitting a member (V2.18) gives a new member, who can run. Regenerating the link (V2.18) keeps the restrictions and the Host-only setting with the room.
7. Errors (V2.12): `404 ROOM_NOT_FOUND`, `404 SESSION_NOT_FOUND` (the caller has not joined), `404 MEMBER_NOT_FOUND`, `403 NOT_OWNER`, `422 INVALID_REQUEST`.

### Switch Host-only running on or off (FR41.3)

```
PATCH http://localhost:8081/v1/rooms/{room_id}/run-policy
Content-Type: application/json
X-Session-Id: <caller-session-id>
X-Owner-Token: <owner-token>
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `host_only_run` | boolean | Yes | `true` switches Host-only running on, `false` off. Must be a JSON boolean. |

```json
{
  "host_only_run": true
}
```

Response `200` (`docs/examples/v2-run-policy-response.json`):

```json
{
  "host_only_run": true
}
```

Rules:

1. Only the Host can call it, with the same order of checks and the same `NOT_OWNER` as above.
2. While it is on, only the Host can run: every other member's run is refused with `RUN_NOT_ALLOWED` and reason `host_only` (an Observer keeps the reason `observer`, and a participant whose Run the Host took away keeps `run_revoked`). Turning it off allows everyone else again, except those with `observer` or `run_revoked`.
3. It is off when a room is created and is not changed by a role change, a Host transfer or regenerating the link. After a Host transfer (V2.19) the new Host can run and the previous Host, now a participant, is refused.
4. On a change the server sends a new `roster` to the whole room: every member's `permissions` are recomputed and the top-level `host_only_run` carries the setting, so the Host client can show the switch and the others can show why Run is off. Setting the value the room already has is `200` and sends nothing.
5. Errors (V2.12): `404 ROOM_NOT_FOUND`, `404 SESSION_NOT_FOUND`, `403 NOT_OWNER`, `422 INVALID_REQUEST`.

### What a client shows

- The Run button follows `permissions.can_run` of the member's own entry in `joined` and `roster`; the reason is shown in plain words from `run_denied_reason`.
- A run that is refused anyway (for example the roster has not arrived yet) comes back as `403 RUN_NOT_ALLOWED` with `error.reason` (V2.12); the client shows the text of that reason, not only the HTTP status.
- Hiding the button is never the enforcement: the server decides on every run (FR41.4, NFR13).

### Audit (US-58)

The audit log (FR34, US-58, Sprint 5) is not built here. The two state changes above are made in one place in sync-service (`RoomService.setMemberRunAllowed` and `RoomService.setHostOnlyRun`), so US-58 records them from there.

---

## V2.21 Give and take back edit access in Pair mode (US-36) — Proposed

Added so that US-36 (and US-37, US-38) has a contract to build on (FR19.1). In a Pair mode room, the Host can give edit access to one or several participants and take it back at any time. Several participants can hold edit access concurrently, and their changes merge (US-02). Enforcement on binary frames is already active from US-35 (`can_edit` flag on the server, `edit-rejected` with reason `no_edit_access`); this section defines the Host's control endpoint and roster update.

```
PATCH http://localhost:8081/v1/rooms/{room_id}/members/{member_id}/edit-access
Content-Type: application/json
X-Session-Id: <caller-session-id>
X-Owner-Token: <owner-token>
```

A Host-only action following the caller-identity rule of V2.6: the Host's `X-Session-Id` plus a valid `X-Owner-Token`. Without a valid owner token the answer is `403 NOT_OWNER`.

| Field | Type | Required | Notes |
|---|---|---|---|
| `can_edit` | boolean | Yes | `true` grants edit access; `false` withdraws edit access. Must be a JSON boolean: `"false"` or `null` is `INVALID_REQUEST`. |

```json
{
  "can_edit": true
}
```

Response `200`: the member as it appears in `roster` (V2.4, V2.17; `docs/examples/v2-edit-access-response.json`):

```json
{
  "member_id": "m_4b19d2",
  "display_name": "Lin",
  "role": "participant",
  "permissions": {
    "can_edit": true,
    "can_run": true,
    "run_denied_reason": null
  }
}
```

Rules:

1. Only the Host can call it (`403 NOT_OWNER` otherwise, with the same order of checks as V2.17 / V2.20: `INVALID_REQUEST` for a bad `X-Session-Id`, `ROOM_NOT_FOUND`, `SESSION_NOT_FOUND`, then `NOT_OWNER`).
2. **Pair mode only.** Edit access controls apply only in Pair mode. An Open mode room refuses the call with `422 INVALID_REQUEST` (`"Edit access controls apply only in Pair mode; Open mode uses per-module write access."`; write access there is per module, US-43).
3. The target must be a current **participant**.
   - An unknown `member_id` is `404 MEMBER_NOT_FOUND`.
   - The Host cannot withdraw or change the Host's own access (`422 INVALID_REQUEST`: `"The Host's edit access cannot be changed."`; the Host always keeps edit access).
   - An Observer cannot have edit access (`422 INVALID_REQUEST`: `"Observers cannot have edit access; make them a participant first."`; the Observer's role wins, FR9.4, until made a participant, US-27).
4. Setting the value a member already has is `200` and changes nothing (no new `roster`).
5. The change takes effect at once for the person concerned on every one of their connections:
   - After a withdrawal, their next edit change frame is dropped with `edit-rejected` (reason `no_edit_access`, V2.12).
   - After a grant, their next change goes through.
   - No reload is needed: their editor switches dynamically between read-only and editable.
6. Several participants can have edit access at once, and their edits merge concurrently (US-02).
7. On a change, the server broadcasts an updated `roster` to the whole room (V2.4), so all clients reflect the current edit permissions.
8. Role changes (V2.17) reset permissions to the room's preset default. Host transfer (V2.19) grants the new Host edit access and resets the previous Host to participant default.
9. Errors (V2.12): `404 ROOM_NOT_FOUND`, `404 SESSION_NOT_FOUND` (the caller has not joined), `404 MEMBER_NOT_FOUND`, `403 NOT_OWNER`, `422 INVALID_REQUEST`.

### Audit (US-58)

Edit access changes are made in one place in sync-service (`RoomService.setEditAccess`), so the audit log of US-58 (FR34, Sprint 5) records change events from there.

---

---

## V2.22 Request edit access in Pair mode (US-38) - Proposed

Added so that US-38 has a contract to build on (FR19.3). In a Pair mode room, a participant without edit access can ask the Host for edit access over the control socket. The Host sees the pending request and approves or declines it using the owner token (T-10). Approval reuses the exact same `RoomService.setEditAccess` path as V2.21.

### 1. Participant requests edit access (Control WebSocket, V2.5)

Client -> Server (`docs/examples/v2-edit-request-ws.json`):

```json
{
  "type": "request-edit-access"
}
```

Rules:

1. **Pair mode only.** In Open mode, refused with `error` (`code: "INVALID_REQUEST"`, `"Edit-access requests apply only in Pair mode; Open mode uses module requests."`).
2. **Participant without `can_edit` only.**
   - Host or a participant who already has `can_edit: true` is refused with `INVALID_REQUEST` (`"You already have edit access."`).
   - An **Observer** cannot request edit access (`INVALID_REQUEST`: `"Observers cannot request edit access; ask the Host to make you a participant first."`).
3. **One pending request per member.** If the member already has a pending request, asking again is a no-op (no duplicate request is created or pushed to the Host).
4. **Server -> Host notification** (`docs/examples/v2-edit-request-host-ws.json`), pushed to all joined control sockets of the Host (identifies the requester by public `member_id` and `display_name`, never `session_id`):

```json
{
  "type": "edit-access-requested",
  "member_id": "m_4b19d2",
  "display_name": "Lin",
  "requested_at": "2026-11-20T18:00:00Z"
}
```

### 2. Host approves or declines (REST, Host-only)

```text
GET  http://localhost:8081/v1/rooms/{room_id}/edit-requests
POST http://localhost:8081/v1/rooms/{room_id}/edit-requests/{member_id}/approve
POST http://localhost:8081/v1/rooms/{room_id}/edit-requests/{member_id}/decline
X-Session-Id: <caller-session-id>
X-Owner-Token: <owner-token>
```

Response `200` (updated member on `approve`, or `{ "member_id": "m_4b19d2", "status": "declined" }` on `decline`).

Rules:

1. Only the Host can call either endpoint (`403 NOT_OWNER` otherwise; same check order as V2.17 / V2.21).
2. **Pair mode only** (`422 INVALID_REQUEST` in Open mode).
3. If no pending request exists for `member_id` (or `member_id` is unknown), returns `404 MEMBER_NOT_FOUND`.
4. On **approve**: revalidates that the target is still a current **participant** without edit access. If they are no longer an eligible participant (for example, they were changed to `observer` via V2.17 or became `host` via V2.19), clears the stale pending request and refuses with `422 INVALID_REQUEST` (`"Observers cannot have edit access; make them a participant first."` / `"The Host's edit access cannot be changed."`). Otherwise, calls `RoomService.setEditAccess(roomId, memberId, true)` (V2.21), clears the pending request, broadcasts the updated `roster` to the room (V2.4), and sends `edit-access-responded` (`approved: true`) to the requester's control sockets.
5. On **decline**: clears the pending request without changing `can_edit`, and sends `edit-access-responded` (`approved: false`) to the requester's control sockets (`docs/examples/v2-edit-request-responded-ws.json`):

```json
{
  "type": "edit-access-responded",
  "member_id": "m_4b19d2",
  "approved": false,
  "message": "The Host declined your edit access request."
}
```

6. **Automatic clearing:** A pending request is cleared (and Host sockets receive `{ "type": "edit-access-request-cleared", "member_id": "...", "reason": "granted" | "role_changed" | "removed" | "left" }`) if the requester gets `can_edit` via V2.21, has their role changed (V2.17) or becomes Host (V2.19), is removed (V2.18), or disconnects from all control sockets.
7. Errors (V2.12): `404 ROOM_NOT_FOUND`, `404 SESSION_NOT_FOUND`, `404 MEMBER_NOT_FOUND`, `403 NOT_OWNER`, `422 INVALID_REQUEST`.

## V2.23 Audit log of role and permission changes (US-58) — Proposed

**Traceability:** FR34 · US-58 · EPIC 5 · Sprint 5 (new in v2)

A room-scoped audit log records every successful change of:
1. Member role (US-27, V2.17: Participant to Observer and back).
2. Host role transfer (US-54, V2.19: handing the Host role to a participant).
3. Edit access in Pair mode (US-36, V2.21: giving or taking back edit access, including US-38 edit request approval).
4. Module write access in Open mode (US-43: granting or revoking write access to a module).
5. Run permission per member (US-60, V2.20: taking Run away from a participant or giving it back).
6. Host-only running policy (US-60, V2.20: switching the room to Host-only running and back).

### 1. Retrieve the audit log (REST, all joined room members)

```text
GET http://localhost:8081/v1/rooms/{room_id}/audit-log
X-Session-Id: <caller-session-id>
```

Response `200 OK` (`docs/examples/v2-audit-log-response.json`):

```json
{
  "room_id": "Zq8-Lw2Ef6Th0Yx4Rn7JbA",
  "entries": [
    {
      "id": "aud_1732274400000_2",
      "timestamp": "2026-11-22T11:35:00Z",
      "action": "edit_access",
      "actor": "Host",
      "actor_display_name": "Host",
      "actor_member_id": "m_4b19d2",
      "target": "Alice",
      "target_display_name": "Alice",
      "target_member_id": "m_7f3a19",
      "property": "can_edit",
      "old_value": false,
      "new_value": true,
      "details": null
    },
    {
      "id": "aud_1732274400000_1",
      "timestamp": "2026-11-22T11:30:00Z",
      "action": "role_change",
      "actor": "Host",
      "actor_display_name": "Host",
      "actor_member_id": "m_4b19d2",
      "target": "Bob",
      "target_display_name": "Bob",
      "target_member_id": "m_9c84e1",
      "property": "role",
      "old_value": "participant",
      "new_value": "observer",
      "details": null
    }
  ]
}
```

Rules:
1. Anyone joined in the room can open the log (Host, Participant, Observer). The caller identity (`X-Session-Id`) must belong to an active member in the room (`404 SESSION_NOT_FOUND` otherwise).
2. The entries are returned sorted newest first, so late joiners immediately see past room events.
3. Errors (V2.12): `404 ROOM_NOT_FOUND`, `404 SESSION_NOT_FOUND`, `422 INVALID_REQUEST` (missing or invalid `X-Session-Id` format).

### 2. Live push notification over Control WebSocket

Whenever any of the 6 permission/role changes succeeds, the server broadcasts an `audit-entry` message to all joined control sessions in the room (`docs/examples/v2-audit-log-entry-ws.json`):

```json
{
  "type": "audit-entry",
  "entry": {
    "id": "aud_1732274400000_1",
    "timestamp": "2026-11-22T11:30:00Z",
    "action": "role_change",
    "actor": "Host",
    "actor_display_name": "Host",
    "actor_member_id": "m_4b19d2",
    "target": "Bob",
    "target_display_name": "Bob",
    "target_member_id": "m_9c84e1",
    "property": "role",
    "old_value": "participant",
    "new_value": "observer",
    "details": null
  }
}
```

### 3. Server-authoritative invariants & privacy

1. **Server-written only:** Audit entries are created exclusively by the server when a mutation succeeds. No endpoint exists for clients to create, edit or delete entries (`POST`/`PUT`/`PATCH`/`DELETE` on `/v1/rooms/{room_id}/audit-log` yield `405 Method Not Allowed`).
2. **Refused requests add no entry:** If an operation is refused (e.g. `403 NOT_OWNER` or `422 INVALID_REQUEST`), no audit entry is created.
3. **Privacy & sanitization (NFR8.2, V2.3):** Entries reference members by display name and public `member_id`. Private `session_id` is never recorded. Neither user code nor editor text is ever included.
4. **Bounded capacity (DR3):** The in-memory audit log has a maximum size configured via `app.audit-log.max-entries` (`APP_AUDIT_LOG_MAX_ENTRIES`, default `100`). When capacity is exceeded, the oldest entries are dropped.
5. **Lifecycle (FR32, US-56):** The log is in-memory room state held in `sync-service` (`Room.java`). It is carried over if the room link is regenerated (US-28) and purged when the room ends or is deleted (`Room.clearSensitiveState()`).
6. **Scope:** Module ownership changes (US-40, US-41, US-42) are not recorded in this story.

## V2.24 Save a module manually (US-45) — Proposed

**Traceability:** FR24.1, FR24.2 · US-45 · EPIC 7 · Sprint 5 (new in v2)

In Open mode, a module's owner or a member in `writers` (US-43) manually saves the module's current editor text as a new immutable version on `sync-service`. Nothing is autosaved (no timer, disconnect, or run-start save). Runs (US-47, US-48) read saved versions only.

### 1. Save endpoint

```text
POST http://localhost:8081/v1/rooms/{room_id}/modules/{module_id}/save
Content-Type: application/json
X-Session-Id: <caller-session-id>
```

Request body (`docs/examples/v2-module-save-request.json`):

```json
{
  "text": "def solve(x):\n    return x * 2\n"
}
```

Response `200 OK` (`docs/examples/v2-module-save-response.json`) — also pushed to all joined control sessions as `module-updated` (`deleted: false`):

```json
{
  "module_id": "mod_9Qx7mBvA2nR0",
  "name": "solver.py",
  "owner_member_id": "m_7a3c9f",
  "writers": ["m_4b19d2"],
  "runnable": true,
  "is_entry": false,
  "version": 5,
  "pending": false,
  "dirty": false,
  "saved_by": {
    "member_id": "m_4b19d2",
    "display_name": "Ada"
  },
  "saved_at": "2026-11-24T01:20:00Z"
}
```

### 2. Rules, dirty flag, and errors

1. **Permission:** Only `owner_member_id` or a member in `writers` (on a non-pending module) may save. Anyone else — including the Host without write access and an Observer — is refused with `403 NOT_MODULE_WRITER`.
2. **Refusals:** Missing or malformed `X-Session-Id` returns `422 INVALID_REQUEST`; an unknown `X-Session-Id` returns `404 SESSION_NOT_FOUND` (V2.6, V2.11). Unknown `module_id` returns `404 MODULE_NOT_FOUND`; Pair mode, pending module, or missing/non-string `text` returns `422 INVALID_REQUEST`; oversized `text` (UTF-8 byte length checked against `app.room.limits.max-module-size-bytes`) returns `409 LIMIT_REACHED` (US-63, V2.12). The size is checked only after the permission check. The message names the limit in bytes (`docs/examples/v2-error-limit-reached-module-size.json`); `0` turns the check off. A refused save stores nothing: the previous saved version, `version`, `saved_by`, `saved_at` and `dirty` stay unchanged, and no `module-updated` is sent.
3. **Monotonic versions:** Each save increments `version` (`1, 2, 3, …`, never reused), stores the exact `text`, and records `saved_by` (`{ member_id, display_name }`) and `saved_at` (RFC 3339 UTC). Saving twice in a row with no edits is harmless and creates a new version.
4. **Dirty indicator (`dirty`):** Starts `false`. Everyone who can see the module list sees the dot. When `sync-service` forwards an accepted update frame (first two bytes `0 2`) for the module's document (CR13 — without parsing CRDT content, and excluding `0 1` sync step 2), it sets `dirty: true` and broadcasts `module-updated` if `dirty` changed from `false` to `true`. Saving clears `dirty` to `false` and broadcasts `module-updated`. Because the relay does not inspect CRDT text, undoing back to the saved text may keep `dirty: true` until the next save; also, an edit that arrives after the client read the text but before the save is processed is cleared by the save, so the dot can disappear while the live text is newer than the saved one.
5. **Privacy & lifecycle:** Saved text is never logged (NFR8.2) and is deleted with the room (`Room.clearSensitiveState()`, FR32 / US-56).

## US-56: Internal room-ended notification (Proposed — awaiting execution-service and AI-ML owners)

**Traceability:** FR32, US-56, T-18 Decision 9; internal service-to-service only. This proposal does **not** add a public Host delete/close endpoint. The existing US-55 automatic Host-departure closure is the trigger once that branch is merged. Bhavya Vekariya (execution-service) and Prince Gadara (ai-ml-service) must confirm this new contract before implementation is merged.

### 1. sync-service → execution-service

```http
POST /internal/rooms/{room_id}/ended HTTP/1.1
Host: execution-service:8082
X-Internal-Token: <INTERNAL_API_TOKEN>
Content-Type: application/json

{"room_id":"Zq8-Lw2Ef6Th0Yx4Rn7JbA","reason":"closed"}
```

`reason` is one of `closed` or `deleted` and is **metadata only**. Neither code, document text, owner tokens nor session identifiers are transmitted. The room id in the path must match the room id in the body; a mismatch or malformed id returns `422 INVALID_REQUEST`. A missing/invalid token returns `401 UNAUTHORIZED` before processing. Response on success, including repeated notifications and rooms never seen by execution-service:

```http
HTTP/1.1 200 OK
Content-Type: application/json

{"room_id":"Zq8-Lw2Ef6Th0Yx4Rn7JbA","status":"cleared"}
```

An acknowledged response means that execution-service received an HTTP 200 from ai-ml-service's existing `DELETE /v1/rooms/{room_id}/state` (T-18 §16.5.2). If forwarding fails, return `503 ROOM_STATE_CLEANUP_UNAVAILABLE`; sync-service will retry using bounded backoff. Repeated deliveries are idempotent. No user text or request body is logged; permitted log metadata is room id, attempt number and HTTP status.

### 2. execution-service → ai-ml-service (existing contract, not a new endpoint)

```http
DELETE /v1/rooms/Zq8-Lw2Ef6Th0Yx4Rn7JbA/state HTTP/1.1
Host: ai-ml-service:8000
X-Internal-Token: <INTERNAL_API_TOKEN>
```

Success returns `200 OK` and `{"room_id":"Zq8-Lw2Ef6Th0Yx4Rn7JbA","status":"cleared"}` even if the room has no state. This forwards the existing T-18 cleanup semantics; coordinate the internal-token enforcement with the ai-ml-service owner before merging.

### 3. Ordering, failure and connection semantics

1. sync-service **first** ends local access and purges all room-scoped state (run records, modules and saved versions, block list, members, pending requests, tokens, awareness/session registries). Local purge never waits for a remote response and happens even on permanent remote failure.
2. The single room-ending entry point is shared by Host timeout and any existing internal deletion call. For already-ended rooms, it is idempotent and must not create duplicate live state.
3. WebSocket clients of an ended room receive close code **4410**; future connects to a closed tombstone also receive **4410** (US-55). Unknown room IDs continue to receive **4404**. Closed tombstones contain no owner/member/block/code state and expire only under a separately reviewed policy.
4. Remote notification is performed with timeouts and a **bounded retry** (proposed 3 attempts total with backoff). Retrying must never recreate local room state or delay its deletion. Exhausted retries are reported with metadata only; durability across process restarts is a separate deployment decision.
5. Per-room US-75 usage counters contain no code/user text; retention is left unchanged pending FR32 clarification. No new public delete API is introduced by this proposal.

**Validation before acceptance:** integration creates an Open-mode room with a module/saved version, a run record, a blocked user and ai-ml measurements; triggering Host timeout must leave no live state in the three services. Repeating the cleanup must be harmless and the `4410` response must remain stable. Failure-injection proves local deletion succeeds even if either remote service is unavailable.

---

## Changes

| Version | Date | Change |
|---|---|---|
| US-56 contract | 21 Nov 2026 | Implemented on `main` (`RoomCleanupCoordinator`, `RoomEndedNotifier`, `RoomEndedController`). Open note: `ai-ml-service` `DELETE /v1/rooms/{room_id}/state` receives `X-Internal-Token` from `execution-service` but does not yet reject unauthenticated direct callers (`docs/decisions/us56-room-cleanup.md`). |
| v0 (revised) | Oct 2026 | After review by the T-01 owner: client port note and client variable names (section 1), page route `/room/{room_id}` (3.2), secure-context note for the session id (3.3), awareness-frame echo and query-awareness frame (3.5, found by testing y-websocket 3.1.0), and clearer wording of the field-name rule. |
| v0 | Oct 2026 | First draft: ports and health (adopted from T-08), conventions, sync connection and session id, run request and result, FR4.5 delivery, ordering rule. Error shapes and owner token reserved. |
| v0 (PR2) | Oct 2026 | Section 7 added (Femina): error envelope from T-07, codes `QUEUE_FULL` (503), `UNSUPPORTED_LANGUAGE` (422), `INVALID_REQUEST` (422), `REQUEST_TOO_LARGE` (413) for `POST /v1/runs`, and `INVALID_MESSAGE` (400), `UNAUTHORIZED` (401) for the internal endpoint, each with a JSON example. No existing field renamed. |
| v1 proposal | 12 Oct 2026 | Owner creation/check, platform URL, combined captured output and unavailable-language semantics. Await category confirmations; this package does not record approvals. |
| v2 (decisions 1–7) | 31 Oct 2026 | Version 2 scaffold + decisions 1–7 added (T-17, #61, `docs/T-17-contracts-v2-rooms`): room creation (`POST /v1/rooms`), server-generated room id, `4404`/`4410` close codes, join/roster and roles, control + document sockets, module addressing and `module-updated`. No v0/v1 field renamed in place. Names Proposed until confirmed. Decisions 8–15 follow in the companion PR. |
| v2 (1–7, review) | 1 Nov 2026 | Review fixes (#79): 22-char room id + base64url-without-padding note; `joined`/`roster` `can_edit` clarified as Pair-only (per-module in Open, FR22.2); full module REST operations table, module object, and `writers`/`deleted` on `module-updated`; join-flow details (reconnect ≠ `NAME_TAKEN`, invalid owner_token, `APPROVAL_PENDING` → `join-approved`/`join-declined`, `session_id` echo, `USER_BLOCKED` vs `4403`); document socket join-first + close code `4405`; §8 unowned-room sentence withdrawn; `GET /v1/rooms/{id}/owner` retained; v2 example files added under `docs/examples/`. |
| v2 (1–7, review 2) | 1 Nov 2026 | Second review pass (#79): public **`member_id`** added for `roster`, module `owner_member_id`/`writers` and all REST targets, with `session_id` kept **private to the browser** (closes the impersonation hole); module permissions corrected to Requirements v2 — rename/delete/transfer **owner only** (FR21.4), grant/revoke write **owner or Host** (FR22.1), set entry file **Host only** (FR20.3), `approve` sets the owner (FR21.2), create is always a pending request (FR21.1); REST **caller identity** via `X-Session-Id` (+ `X-Owner-Token` for Host) and **CORS** for `CLIENT_ORIGIN`; `PATCH` single-field rule; socket closed after `join-refused` (except `APPROVAL_PENDING`); full control-socket message list; `4406` not-joined close code; `can_edit` omitted in Open mode. |
| v2 (decisions 8–15) | 1 Nov 2026 | Decisions 8–15 added (T-17, #61, `docs/T-17-contracts-v2-runs-errors`): run `source` object and snapshot read (V2.8), run result fields (V2.9), visibility, `audience` and share (V2.10), permission lookup (V2.11), permission errors, `edit-rejected` and every error and close code in one table (V2.12), `analysis-result` replacing `anomaly-warning` and `ai-explanation` (V2.13), internal endpoint codes (V2.14), carried T-06 items (V2.15). Differences from Backlog v2 §6.1 are listed before V2.8. Corrections in decisions 1–7: example tokens match the example files; caller identity limited to module operations; `pending` added to the `module-updated` example; stable `member_id` stated; owner optional on approve; `analysis-result` added to the control-socket list; owner check answers an unknown room with 404. No v0/v1 text edited. |
| v2 (member role) | 1 Nov 2026 | V2.17 added: `PATCH /v1/rooms/{room_id}/members/{member_id}` makes a guest an Observer and back (US-27), new code `MEMBER_NOT_FOUND`. CORS methods added to V2.6. Observer role removed from the undecided list in V2.15. |
| v2 (remove / re-admit) | 17 Nov 2026 | V2.18 added (US-28): `POST /v1/rooms/{room_id}/members/{member_id}/remove` and `/readmit`, and `POST /v1/rooms/{room_id}/regenerate-link`. Session-keyed block list; re-admit by the removed member's `member_id`; regenerate moves the room to a new NFR16 id, clears the block list and closes old sockets with new code `4411`. |
| v2 (remove / re-admit, review) | 18 Nov 2026 | Review fixes (#144): `member_id` retired on removal, a re-admit returns a new id while an ordinary reconnect keeps it (V2.3, V2.18); modules a removed member owned deferred to US-42; new `GET /v1/rooms/{room_id}/members/blocked` lists removed members; the block is recorded atomically before the sockets close (CR04); client no-reconnect rule for `USER_BLOCKED`/`4403`/`4404`/`4411` with a `USER_BLOCKED` example; regenerate preserves `member_id`s, module ownership/writers and documents, and the old id answers `404` on every interface and is never reissued; stale "removing a user" item dropped from V2.15 and `MEMBER_NOT_FOUND` widened for the block list (V2.12); 22-char regenerate example id. |
| v2 (host transfer) | 17 Nov 2026 | V2.19 added (US-54): `POST /v1/rooms/{room_id}/members/{member_id}/make-host` transfers the Host role (FR31.1). The server issues a new owner token to the new Host (old token invalidated), delivered over their control socket as a new `host-granted` message; exactly one Host at all times. (Numbered V2.19 to follow US-28's V2.18; merge that contract first.) |
| v2 (run permission) | 19 Nov 2026 | V2.20 added (US-60): `PATCH /v1/rooms/{room_id}/members/{member_id}/run-permission` takes Run away from a participant and gives it back (FR41.2), and `PATCH /v1/rooms/{room_id}/run-policy` switches Host-only running (FR41.3), both Host-only (`NOT_OWNER` otherwise). The reasons `observer`, `run_revoked`, `host_only` are those of V2.12 and the lookup (V2.11) is unchanged in shape. `roster` and `joined` gain `permissions.run_denied_reason`, and `roster` gains `host_only_run` (V2.4). Restricting Run removed from the undecided list in V2.15. |
| v2 (edit access) | Nov 2026 | V2.21 added (US-36): `PATCH /v1/rooms/{room_id}/members/{member_id}/edit-access` gives or takes back edit access in Pair mode (FR19.1). Edit access controls apply only in Pair mode (Open mode refuses with `422 INVALID_REQUEST`). Host access cannot be changed (`422`) and Observers cannot have edit access (`422`). Broadcasts updated roster on change. |
| v2 (edit request) | 20 Nov 2026 | V2.22 added (US-38): control-socket `request-edit-access` / `edit-access-requested` / `edit-access-responded` / `edit-access-request-cleared` and Host-only `POST /v1/rooms/{room_id}/edit-requests/{member_id}/approve` and `/decline` in Pair mode (FR19.3). Reuses `RoomService.setEditAccess` (V2.21). Edit requests removed from V2.15 undecided list. |
| v2 (audit log) | 22 Nov 2026 | V2.23 added (US-58): `GET /v1/rooms/{room_id}/audit-log` and control-socket `audit-entry` push for role, edit access, module write access, and run permission changes (FR34). Bounded in-memory store; deleted with room; server-written only. Audit log removed from V2.15 undecided list. |
| v2 (module owner on removal) | 23 Nov 2026 | V2.18 rules 4–6 (US-42, FR21.5): Host removal moves the removed member's modules to the current Host, revokes their write access and deletes their pending requests in the same single step as the removal; a racing approval, transfer, grant or list sees either all or none of it. Leaving or disconnecting keeps ownership. Example `v2-module-updated-owner-transfer.json`. Module reassignment removed from the V2.15 undecided list. |
| v2 (save module) | 24 Nov 2026 | V2.24 added (US-45): `POST /v1/rooms/{room_id}/modules/{module_id}/save` body `{ "text" }`, `saved_by` / `saved_at` / `dirty` fields on module objects and `module-updated`, and `NOT_MODULE_WRITER` in V2.12 (FR24.1, FR24.2). |
| v2 (saved module run) | 24 Nov 2026 | Added MODULE_NOT_SAVED (422) for never-saved modules (US-47, FR25.1, FR25.2). |
| v2 (module size limit) | 25 Nov 2026 | V2.24 rule 2 (US-63, NFR15): the size refusal `409 LIMIT_REACHED` is checked after permission, names the limit in bytes, and leaves the previous saved version, `version`, `saved_by`, `saved_at` and `dirty` unchanged with no `module-updated`. Example `v2-error-limit-reached-module-size.json`. The US-42 row above, lost in a later edit, is restored. |
| v2 (persistence) | 3 Dec 2026 | Persistence section added (Femina Rathod, `docs/decisions/persistence.md`): new code `503 PERSISTENCE_UNAVAILABLE` and close code `1011` at `join` when sync-service cannot store a change. Room state now survives a sync-service restart. Audit `id` values become `aud_<number>` (still opaque) and a run record's `ran_at` read back after a restart is in normalised UTC form. No field added, removed or renamed. |

### Runner infrastructure error (v1 proposal addition)

When Docker/image infrastructure is unavailable, POST /v1/runs returns HTTP 503
with common envelope code RUNNER_UNAVAILABLE, request_id null, message
'Sandbox runner is unavailable. Check Docker and the runtime image.', and
retry_after_seconds null. This must not be confused with failed user code,
which remains an HTTP 200 run result. Do not retry automatically.


## US-59 — Host AI switch contract (FR35, T-17 decision 11)

**Status: Implemented on `main` (`AiSwitchController`, `RunController`, `RoomPage.tsx`); formal contract sign-off by Digvijay (contract) and Femina (sync-service) preserved below.**
The same room-owned `ai_enabled` boolean is used throughout. No separate client or analysis flag source exists.

`PATCH /v1/rooms/{room_id}/ai-switch` requires `X-Session-Id` (joined UUID v4)
and `X-Owner-Token` (current Host's token); only the Host may update it.
A non-Host receives HTTP 403 `NOT_OWNER`. Malformed input receives 422 `INVALID_REQUEST`.

Request:

```json
{"ai_enabled": false}
```

Response (200):

```json
{"ai_enabled": false}
```

The server includes `"ai_enabled": false` in the `joined` message and in each
`roster` message. After a successful toggle, the server sends this message
to every joined room control socket (including the Host):

```json
{"type": "room-state", "ai_enabled": false}
```

`GET /internal/rooms/{room_id}/sessions/{session_id}` continues to return
`ai_enabled`, read afresh for **every new analysis request**. In Teach/Interview
rooms it starts `false`; in Debug Together and Open rooms it starts `true`.
Switching does not change Run or editing permissions. On room deletion the flag
is cleared with the room, and regeneration preserves its current value.

## V2.25 Module management: rename, delete and transfer (US-41, FR21.4) — Proposed

**Traceability:** FR21.4, FR21.3, US-41, V2.6 (decision 7).  
**Reviewers:** Yash Oza (US-40 / `sync-service` ownership) and Het Kapadiya (client).

This section confirms the exact request/response payloads, error conditions, and ownership rules for the three V2.6 module-management endpoints.

### 1. Rename a module

```http
PATCH /v1/rooms/{room_id}/modules/{module_id} HTTP/1.1
Host: sync-service:8081
Content-Type: application/json
X-Session-Id: <caller-session-id>
```

Request body (`docs/examples/v2-module-rename-request.json`):

```json
{
  "name": "solver2.py"
}
```

Response `200 OK` (`docs/examples/v2-module-rename-response.json`) — also pushed to all joined control sockets as `module-updated` (`deleted: false`):

- **Caller:** Module owner (`owner_member_id`) only. Anyone else — including the Host — is refused with `403 NOT_MODULE_OWNER`.
- **Validation:** Pending modules cannot be renamed (`422 INVALID_REQUEST`). The new `name` must satisfy the DR4 naming rules for the room's language (`422 INVALID_REQUEST` if blank, missing extension, wrong extension, or contains path/traversal characters) and must be unique in the workspace (`409 NAME_TAKEN` if already taken by another module).
- **Preserved state:** `module_id`, `owner_member_id`, `writers`, `runnable`, `is_entry`, `version`, `dirty`, `saved_by`, and `saved_at` all stay intact.

### 2. Delete a module

```http
DELETE /v1/rooms/{room_id}/modules/{module_id} HTTP/1.1
Host: sync-service:8081
X-Session-Id: <caller-session-id>
```

Response: `204 No Content` (empty body).

Broadcast pushed to all joined control sockets (`docs/examples/v2-module-deleted-ws.json`):

```json
{
  "type": "module-updated",
  "module_id": "mod_9Qx7mBvA2nR0",
  "deleted": true
}
```

- **Caller:** Module owner (`owner_member_id`) only. Anyone else — including the Host — is refused with `403 NOT_MODULE_OWNER`.
- **Cleanup & Lifecycle:** Removes the module record, its saved versions, and its `writers` list. The deleted `module_id` is never reused. Subsequent document socket connections or runs targeting the deleted `module_id` are refused (`4405` on WebSocket / `404 MODULE_NOT_FOUND` on REST). Any run already in progress has already read its snapshot and is unaffected (T-17 decision 8).
- **Entry file:** If the deleted module had `is_entry: true`, the workspace has no entry file afterwards (subsequent entry-file runs fail with `NO_ENTRY_FILE` per US-48, and the Host sees the control to set a new one).

### 3. Transfer module ownership

```http
POST /v1/rooms/{room_id}/modules/{module_id}/transfer HTTP/1.1
Host: sync-service:8081
Content-Type: application/json
X-Session-Id: <caller-session-id>
```

Request body (`docs/examples/v2-module-transfer-request.json`):

```json
{
  "to_member_id": "m_4b19d2"
}
```

Response `200 OK` (`docs/examples/v2-module-transfer-response.json`) — also pushed to all joined control sockets as `module-updated` (`deleted: false`):

- **Caller:** Module owner (`owner_member_id`) only. Anyone else — including the Host — is refused with `403 NOT_MODULE_OWNER`.
- **Target validation:** Pending modules cannot be transferred (`422 INVALID_REQUEST`). `to_member_id` must identify a current member of the room (`404 MEMBER_NOT_FOUND` if missing/removed) and must not be an Observer (`422 INVALID_REQUEST`, since Observers cannot edit or own modules per FR9.4).
- **Single-owner invariant & write access:** Uses the single ownership-change function (`ModuleRecord.transferOwnership` under `ModuleService` synchronization) so the module has **exactly one owner** at every moment (FR21.3). The previous owner keeps no special write access after transfer (they are not added to `writers` automatically, and can only edit if explicitly granted write access by the new owner or Host). If `to_member_id` was previously in `writers`, they are removed from `writers` upon becoming owner.

### 4. Common refusals

- **Pair mode:** Refuses rename, delete, and transfer with `422 INVALID_REQUEST` (`PAIR_MODE_NO_MODULES`).
- **Missing/unknown caller or module:** Missing/blank `X-Session-Id` -> `422 INVALID_REQUEST`; unknown `X-Session-Id` -> `404 SESSION_NOT_FOUND`; unknown `module_id` -> `404 MODULE_NOT_FOUND`.


## V2.26 Optional GitHub Login and Public Repository Import (US-29) — Proposed

**Traceability:** FR10.1, FR10.2, FR9.5 (optional) · CR05, NFR10, NFR13, NFR8.2, NFR3.1 · US-29 · EPIC 6 · Sprint 6
**Reviewers:** Yash Oza (Category D, contract confirmation), Jay Limbasiya (sync-service review), Niranjan Panchal (client contract review).

This section defines the contract for optional GitHub login and public repository import.

### 1. Architectural principles & security invariants

1. **Strictly optional (FR10.1, FR14):** Nothing requires login. An unauthenticated visitor has access to every feature; nothing is blocked, degraded, or delayed.
2. **Minimal OAuth scopes (FR10.1):** Requests exclusively `read:user` and `user:email`. No repository, organization, or write scopes are ever requested.
3. **Public repositories only (FR10.2):** Only public repositories hosted on `github.com` may be imported. Private repositories are out of scope.
4. **Platform location outside sandbox (CR05, NFR3.1):** Login and import endpoints execute exclusively inside `sync-service` in a dedicated platform package (`com.collabcode.sync.platform.github`), outside the execution sandbox. They never run in `execution-service` or within Docker containers.
5. **SSRF protection (CR05):** The server accepts repository coordinates (`owner`, `repo`, `path`, optional `ref`) or a `github.com` URL. The server strictly validates the hostname is `github.com` (or `raw.githubusercontent.com`), parses the coordinates, and constructs its own HTTP request to `https://api.github.com/repos/{owner}/{repo}/contents/{path}`. It never fetches arbitrary URLs provided by clients.
6. **Credential & token hygiene (NFR8.2, NFR10):**
   - OAuth client ID and client secret are read exclusively from environment variables (`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`). They are never committed.
   - User access tokens obtained via OAuth are stored in server-side session state in memory only.
   - User tokens are **never** returned to the browser, **never** logged, and **never** retained longer than the user's active session (cleared on logout or 24-hour expiration).
   - No repository name, file contents, token, or GitHub username is written to logs or the browser console.
7. **Safe import data-flow (NFR13, FR41.4):**
   - Imported code is delivered to the client as text data only.
   - The server does not store imported code and does not execute it.
   - The client applies the imported code through the standard editing channel (`applyChanges` / Yjs transaction) so server-side write permission is verified (Pair mode: edit access; Open mode: write permission on the target module).
   - An Observer never sees or executes Import controls.
   - Imported code never triggers an automatic run.

---

### 2. OAuth Authentication Endpoints

#### 2.1 Initiate GitHub login

```http
GET /v1/auth/github/login HTTP/1.1
Host: sync-service:8081
```

Initiates the GitHub OAuth web authorization flow. Generates a cryptographically random `state` parameter associated with the caller's session (expires in 10 minutes) for CSRF protection.

Response: `200 OK` (or `302 Found` redirect to GitHub authorization endpoint):

```json
{
  "authorization_url": "https://github.com/login/oauth/authorize?client_id=Iv1.example&scope=read%3Auser%20user%3Aemail&state=c3f1a8e29d4b0671"
}
```

#### 2.2 GitHub OAuth callback

```http
GET /v1/auth/github/callback?code=7a6b5c4d3e2f1a0b&state=c3f1a8e29d4b0671 HTTP/1.1
Host: sync-service:8081
```

Exchanges the temporary authorization `code` with GitHub for an access token, fetches the user's public profile (`login`, `avatar_url`), verifies the `state` matches the anti-CSRF token, and creates an authenticated server session.

Response: `200 OK` (with `Set-Cookie: SESSION=...; HttpOnly; SameSite=Lax; Path=/`):

```json
{
  "authenticated": true,
  "github_username": "octocat",
  "avatar_url": "https://avatars.githubusercontent.com/u/583231"
}
```

- If `state` is missing or does not match the active session: `400 INVALID_STATE`.
- If `code` is invalid or exchange fails: `401 AUTHENTICATION_FAILED`.

#### 2.3 Query session status

```http
GET /v1/auth/github/session HTTP/1.1
Host: sync-service:8081
Cookie: SESSION=<session-cookie>
```

Returns the caller's current authentication status (`docs/examples/v2-github-session-response.json`).

Response `200 OK` (when authenticated):

```json
{
  "authenticated": true,
  "github_username": "octocat",
  "avatar_url": "https://avatars.githubusercontent.com/u/583231"
}
```

Response `200 OK` (when unauthenticated):

```json
{
  "authenticated": false,
  "github_username": null,
  "avatar_url": null
}
```

#### 2.4 Logout

```http
POST /v1/auth/github/logout HTTP/1.1
Host: sync-service:8081
Cookie: SESSION=<session-cookie>
```

Clears the session, invalidates the stored GitHub user token, and clears the session cookie.

Response: `200 OK`:

```json
{
  "authenticated": false,
  "github_username": null,
  "avatar_url": null
}
```

---

### 3. Public Repository Import Endpoint

```http
POST /v1/rooms/{room_id}/import HTTP/1.1
Host: sync-service:8081
Content-Type: application/json
X-Session-Id: <caller-session-id>
Cookie: SESSION=<optional-session-cookie>
```

Imports the raw text of a file from a public GitHub repository.

#### Request payload (`docs/examples/v2-github-import-request.json`)

Supports either a full `url` or explicit coordinates (`owner`, `repo`, `path`, optional `ref`):

```json
{
  "url": "https://github.com/octocat/Hello-World/blob/main/src/main.py",
  "module_id": "mod_9Qx7mBvA2nR0"
}
```

Alternatively:

```json
{
  "owner": "octocat",
  "repo": "Hello-World",
  "path": "src/main.py",
  "ref": "main",
  "module_id": "mod_9Qx7mBvA2nR0"
}
```

- In Pair mode, `module_id` is omitted.
- In Open mode, `module_id` identifies the module to receive the imported content (defaults to the caller's currently active module).

#### Response `200 OK` (`docs/examples/v2-github-import-response.json`)

```json
{
  "owner": "octocat",
  "repo": "Hello-World",
  "path": "src/main.py",
  "ref": "main",
  "byte_size": 105,
  "content": "import sys\n\ndef main():\n    print(\"Hello, world!\")\n\nif __name__ == \"__main__\":\n    main()\n"
}
```

---

### 4. Import Error Responses and Refusals

All errors conform to the standard error shape (section 7):

| HTTP | Code | Reason | Example |
|---|---|---|---|
| **400** | `INVALID_STATE` | State mismatch or expired OAuth session | — |
| **403** | `NOT_MODULE_WRITER` | Caller lacks write access to the target module or room (or is an Observer) | — |
| **404** | `REPOSITORY_NOT_FOUND` | Public repository or path does not exist (or repository is private) | `docs/examples/v2-github-import-error-not-found.json` |
| **413** | `FILE_TOO_LARGE` | File exceeds `APP_GITHUB_IMPORT_MAX_FILE_BYTES` (default 1 MiB) | `docs/examples/v2-github-import-error-size.json` |
| **422** | `INVALID_REQUEST` | Malformed URL, missing fields, or non-github host (SSRF prevention) | — |
| **429** | `RATE_LIMITED` | GitHub API rate limit reached (or room import rate limit exceeded) | `docs/examples/v2-github-import-error-rate-limit.json` |
| **504** | `GATEWAY_TIMEOUT` | GitHub API request timed out (`APP_GITHUB_IMPORT_TIMEOUT_MS`) | — |

#### Example: `REPOSITORY_NOT_FOUND` (`docs/examples/v2-github-import-error-not-found.json`)

```json
{
  "request_id": null,
  "error": {
    "code": "REPOSITORY_NOT_FOUND",
    "message": "Repository or file not found on GitHub. Note: private repositories are not supported.",
    "retry_after_seconds": null
  }
}
```

#### Example: `FILE_TOO_LARGE` (`docs/examples/v2-github-import-error-size.json`)

```json
{
  "request_id": null,
  "error": {
    "code": "FILE_TOO_LARGE",
    "message": "File size (1500000 bytes) exceeds the maximum allowed import size (1048576 bytes).",
    "retry_after_seconds": null
  }
}
```

#### Example: `RATE_LIMITED` (`docs/examples/v2-github-import-error-rate-limit.json`)

```json
{
  "request_id": null,
  "error": {
    "code": "RATE_LIMITED",
    "message": "GitHub API rate limit exceeded. Please sign in with GitHub for higher rate limits or try again later.",
    "retry_after_seconds": 60
  }
}
```

---

### 5. Client Integration & UX Workflow

1. **Sign in / Sign out control:** Displayed in the top navigation bar. When signed in, displays the GitHub username with a dropdown/button to sign out. When signed out, shows "Sign in with GitHub".
2. **Import button:** Displayed in the toolbar for users with edit permissions. Hidden completely for Observers.
3. **Import modal dialog:**
   - Prompts for GitHub file URL or Repository/File path.
   - If the current editor or active module contains non-whitespace text, shows a confirmation prompt: *"Importing will replace the contents of this file. Do you want to continue?"*.
4. **Applying content:** Upon successful HTTP 200 response, the client replaces the editor content via standard document edits (relayed across the room via Yjs).
5. **Errors:** Displays a brief error alert with the server's error message; the editor content remains completely untouched.
6. **Execution:** Code is never automatically executed upon import.


## Proposed: US-53 server-authenticated line author envelope (FR30)

**Status: Proposed — Femina Rathod and Jay Limbasiya must agree before merge.**

Only when relaying a canonical Open-room Yjs incremental update (binary
prefix 0,2), sync-service sends this server-generated text frame immediately
before the existing binary update on the SAME document socket:

```json
{"type":"doc-update-author","member_id":"server-issued-member-id","updated_at":"2026-12-03T00:00:00Z"}
```

Each text+binary pair is serialized per recipient socket. The relay takes the
member_id from the authenticated room session, never from awareness, and does
not parse, persist or log document code. Yjs sync-step-2/history is not
attributed to its retransmitting peer. Clients consume the attribution for
one binary frame only. Unverified, old, or mixed-author text is displayed
as "Author unknown". This is UI-only metadata; no changes are written to
shared Yjs documents. Pair rooms preserve their original binary protocol.

The optional `updated_at` field is the server UTC relay time for a live update.
Local edits use the browser clock. The hover reports the latest known insertion
time of surviving characters; deletion-only changes are not tracked as edits.
Unknown historical timestamps stay unknown.


## Persistence: sync-service state survives a restart — Proposed

**Traceability:** FR9.5, FR9.6, FR21.3, FR24.1, FR25.1, FR29, FR32, FR34, FR38.2, CR04 · `docs/decisions/persistence.md`

sync-service stores rooms, members, the block list, modules with their latest
saved version, run records, saved test cases and the audit log in PostgreSQL,
and reads them back when it starts. Every request and message keeps its shape;
only the following is new.

1. **`503 PERSISTENCE_UNAVAILABLE`.** If sync-service cannot store a change (the
   database is down), the request that would change room state is refused with
   the common envelope of section 7, and **nothing is changed**:

   ```json
   {
     "request_id": null,
     "error": {
       "code": "PERSISTENCE_UNAVAILABLE",
       "message": "The change could not be saved, so it was not applied. Try again.",
       "retry_after_seconds": null
     }
   }
   ```

   It applies to every sync-service REST call that changes room state (room
   creation, member and module operations, save, saved tests), and to the
   internal run-record purge `DELETE /internal/rooms/{room_id}/runs`. Reads, live
   editing and the relay are not affected. The client shows the message; it
   does not retry in a loop.
2. **Close code `1011` at `join`.** If a new member cannot be stored, the control
   socket is closed with `1011` (server error) instead of `joined`. A reconnect
   (the same `session_id`) is not affected, because nothing new is stored. The
   client treats `1011` as a normal, retryable disconnect.
3. **What does not need the database to answer.** Delivering a run result
   (`POST /internal/rooms/{room_id}/messages`) never fails because of the
   database, because the run has already happened: the run record is kept in
   memory if it cannot be stored. An
   audit entry that cannot be stored is kept in memory only; the change it
   records still stands.
4. **After a restart.** Open rooms, members (by `member_id`), roles, permissions,
   the block list, modules, owners, writers, saved versions, run records, saved
   tests and the audit log are back; a member's existing `session_id` and the
   Host's owner token keep working. Closed rooms still answer `4410`. Not kept:
   live Yjs documents (unchanged, US-53 section), pending Pair edit requests, the
   `dirty` flag (it reappears on the next edit), GitHub sessions. Every restored
   room gets a Host-leaves deadline of `max(APP_ROOM_LIMITS_HOST_LEAVES_TIMEOUT_MS,
   APP_ROOM_RESTART_GRACE_MS)` (FR31.2).
5. **Opaque value changes.** Audit entry `id` values become `aud_<number>` (V2.23
   already treats them as opaque). A run record's `ran_at` read back after a
   restart is in normalised UTC form (for example `2026-12-03T10:15:30.000Z`
   comes back as `2026-12-03T10:15:30Z`); it is the same instant.

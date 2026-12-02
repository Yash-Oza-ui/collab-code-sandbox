# Collab Code Sandbox — Live Demo Script (T-26)

End-to-end demonstration guide covering **Pair mode**, **Open mode**, and all five **AI/ML tasks** against the live four-service stack (`client`, `sync-service`, `execution-service`, `ai-ml-service`).

> **Important:** `execution-service` defaults to `stub-permissions` in `docker-compose.yml` for legacy shell smoke tests. For the real live demo (Host controls, AI switch, and Open-mode saved snapshots), start the stack with `EXECUTION_SPRING_PROFILES=` (empty) so `HttpPermissionLookupService` and `HttpSavedVersionReader` are active.

---

## 0. Prerequisites & Stack Startup

### Required Software
- **Docker Engine / Docker Desktop** with `docker compose` (running daemon).
- **Node.js** (`>=20.19.0` or `>=22.12.0`) and **npm** v10+ (for `client/`).
- **bash** and **curl** (on Windows, use **Git Bash**).
- Two browser windows/profiles (e.g., normal Chrome window for **Alice / Host**, Incognito or Edge window for **Bob / Participant**).

### 1. Build the 5 Sandbox Runtime Images (DR1)
From the repository root:

```bash
docker build -t collab-sandbox-cpp:0.1.0        execution-service/runtime-images/cpp
docker build -t collab-sandbox-python:0.2.0     execution-service/runtime-images/python
docker build -t collab-sandbox-c:0.1.0          execution-service/runtime-images/c
docker build -t collab-sandbox-java:0.1.0       execution-service/runtime-images/java
docker build -t collab-sandbox-javascript:0.1.0 execution-service/runtime-images/javascript
```

Optional verification of all 5 runtime images (non-root UID 1001, `--network none`, ASan/UBSan):
```bash
bash execution-service/runtime-images/tests/verify.sh
# Windows PowerShell:
# powershell -ExecutionPolicy Bypass -File execution-service/runtime-images/tests/verify.ps1
```

### 2. Configure `.env`
Copy `.env.example` to `.env` at the repository root (`.env` is git-ignored; never commit secrets):

```bash
cp .env.example .env
```

Set at minimum in `.env`:
```dotenv
# Required for inter-service calls (sync-service <-> execution-service <-> ai-ml-service)
INTERNAL_API_TOKEN=demo-internal-secret-change-me

# Optional: enables live external LLM responses in AI/ML Tasks 1, 2, 3, and 4.
# Leave unset to demonstrate deterministic fallbacks (PROVIDER_ERROR) without paid API spend.
# LLM_API_KEY=your_gemini_or_openai_key
# LLM_MODEL=gemini-1.5-flash

# Optional (US-29): GitHub OAuth & public repo import
# GITHUB_CLIENT_ID=
# GITHUB_CLIENT_SECRET=
```

### 3. Start Backend Services (`sync-service`, `execution-service`, `ai-ml-service`)
`client/` has no `Dockerfile` and runs locally via Vite, while `up.sh` builds and starts the three backend containers:

```bash
EXECUTION_SPRING_PROFILES= bash tests/integration/up.sh
bash tests/integration/smoke.sh
```

Expected smoke output:
```text
SKIP  client             (client/ has no Dockerfile yet)
PASS  sync-service       http://localhost:8081/actuator/health -> 200
PASS  execution-service  http://localhost:8082/actuator/health -> 200
PASS  ai-ml-service      http://localhost:8000/health -> 200
```

### 4. Start the Frontend (`client/`)
In a separate terminal from the repository root:

```bash
npm --prefix client ci
npm --prefix client run dev
```

Open **http://localhost:3000** (use `localhost`, not `127.0.0.1`, to match `CLIENT_ORIGIN=http://localhost:3000`).

---

## Scenario 1 — Pair Mode (Single Shared File, Presets, Host Controls & Shared Output)

Demonstrates **FR1–FR6**, **FR9**, **FR14**, **FR17–FR19**, **FR31**, **FR34**, **FR41**, **FR42**, and **US-01–US-60**.

### 1A. `teach_interview` Preset & Live Edit Permission Control
1. **Create Room (Browser A — Alice / Host):**
   - Open `http://localhost:3000`.
   - Select **Pair** (`One file, written together`).
   - Under **Who types first?**, select **Teach or interview** (`teach_interview` preset; note the UI helper text: *"Only you can edit until you share. AI help is off."*).
   - Click **Create room**. Copy the generated `/room/<room_id>` link and click **Open room** (or paste into the address bar).
   - Enter display name `Alice` and join.
   - **Expected:** Header shows Alice as `host`. Alice can type in Monaco.
2. **Join as Participant (Browser B — Bob):**
   - Open the copied `/room/<room_id>` link in an Incognito/second browser window.
   - Enter display name `Bob` and join.
   - **Expected:** Both browsers show `Alice` and `Bob` in the People drawer with distinct presence colors and live cursor positions. Bob's editor is read-only under `teach_interview` (and any forced edit frame is dropped by `sync-service` with `edit-rejected`).
3. **Request & Grant Edit Access (US-36, US-38):**
   - In **Browser B (Bob)**, click **Request edit access**.
   - In **Browser A (Alice)**, see the incoming edit-request banner and click **Approve**.
   - **Expected:** Bob's editor becomes editable immediately; Alice and Bob type simultaneously (`AAAA` / `BBBB`) and edits merge cleanly via Yjs CRDT without overwriting.
   - In **Browser A (Alice)**, toggle Bob's edit access back **off** (`toggle-edit-access`) to show revoking write access live.

### 1B. `debug_together` Preset, Run Controls & Host Governance
1. **Create a second Pair room with `debug_together`:**
   - Return to `http://localhost:3000`, select **Pair** -> **Debug together** (*"Everyone can edit. AI help is on."*), create room, and have **Alice (Host)** and **Bob (Participant)** join.
2. **Run Code with Shared Output (US-08, US-10, US-50):**
   - Select **Python**, enter:
     ```python
     name = input().strip()
     print(f"Hello, {name}!")
     ```
   - Click the **Input** tab, enter `CollabCode`, and click **Run**.
   - **Expected:** Both **Alice** and **Bob** immediately receive the shared output (`Hello, CollabCode!`), exit code `0`, `Run by Alice at <time>`, execution time (`ms`), and peak memory (`MB`).
3. **Run Permission & Host-Only Run Policy (US-60):**
   - In **Alice's** People drawer, click **Revoke run** (`run-off`) for Bob (or toggle **Only Host can run**).
   - **Expected:** Bob's **Run** button disables with the denial reason (`run_revoked` / `host_only`), enforced on `execution-service` (`403 RUN_NOT_ALLOWED`). Re-enable Bob's run permission.
4. **Observer Role (US-27):**
   - In **Alice's** People drawer, switch Bob to **Observer**.
   - **Expected:** Bob can view code, cursors, and shared run output, but cannot edit or run. Switch Bob back to **Participant**.
5. **Audit Log & Export ZIP (US-57, US-58):**
   - Open the **Audit Log** drawer to show server-recorded role, edit-access, and run-permission changes.
   - Click **Export ZIP** to download `room-export.zip` containing the room code.
6. **Remove / Re-admit & Host Transfer (US-28, US-54):**
   - **Remove** Bob from the room -> Bob's socket closes (`4403` / `USER_BLOCKED`) and Bob cannot rejoin while blocked.
   - Open **Removed members** -> click **Re-admit** for Bob, then have Bob rejoin.
   - (Optional) Click **Make Host** on Bob -> Bob receives `host-granted` and the Host controls panel moves to Browser B; Alice becomes a regular Participant.

---

## Scenario 2 — Open Mode (Modular Workspace, Ownership, Saved Runs & Private-to-Shared Output)

Demonstrates **FR20–FR28**, **US-39–US-51**, **US-63**, and **T-17 V2.8–V2.10**.

1. **Create Open-Mode Room (Browser A — Alice / Host):**
   - Open `http://localhost:3000`, select **Open** (`Many files, each with an owner`), choose **Python** as the workspace language, and click **Create room**.
   - Join as `Alice` in Browser A and `Bob` in Browser B using the share link.
2. **Module Request & Approval (US-39, US-40):**
   - In **Browser A (Alice)**, create/approve `main.py` (owned by Alice).
   - In **Browser B (Bob)**, request a new module `helper.py` -> **Alice** sees the pending request and clicks **Approve** (making Bob the owner of `helper.py`).
3. **Per-Module Ownership, Live Read-Only View & Save (US-43, US-44, US-45):**
   - In **Browser B (Bob)**, select `helper.py` and write:
     ```python
     def square(x: int) -> int:
         return x * x
     ```
   - Point out the **unsaved changes dot** on `helper.py`. Alice can switch to `helper.py` and watch Bob type live in read-only mode, but cannot edit it unless Bob or Alice grants write access.
   - Bob clicks **Save** on `helper.py` -> dot clears and saved version increments (`v1`).
   - In **Browser A (Alice)**, select `main.py`, write:
     ```python
     from helper import square

     n = int(input())
     print(square(n))
     ```
     and click **Save** (`v1`).
4. **Runnable Flag & Entry File Designation (US-46):**
   - Alice marks `main.py` as the **Entry file** (`Set as entry`). Both browsers show `Entry file: main.py`.
   - Bob can toggle `helper.py` between `runnable` and `non-runnable` (as module owner) and both browsers update live.
5. **Saved-Version Execution & Private vs. Shared Results (US-47, US-48, US-49):**
   - Type an unsaved syntax error `# broken` into `main.py` **without saving** (to demonstrate **E2 / FR25.1**: runs execute the last saved snapshot, never half-typed live buffers).
   - Enter `7` in **Input** and click **Run** (entry-file run across saved `main.py v1` + `helper.py v1`).
   - **Expected in Browser A (Alice):** Displays `49`, `saved version: main.py v1, helper.py v1`, and badge **Private**.
   - **Expected in Browser B (Bob):** Bob does **not** see Alice's private run output yet.
   - In **Browser A**, click **Share to room** (`POST /v1/runs/{requestId}/share`).
   - **Expected:** Output badge changes to **Shared to room** and immediately appears in **Browser B (Bob)**.
6. **Module Attribution on Failure (US-51):**
   - In **Browser B**, edit `helper.py` to raise `ValueError("bad helper input")`, **Save** (`v2`), and run from Alice's browser.
   - **Expected:** Traceback names `helper.py` and the response `failure` metadata pins the failure to `helper.py` (owner: Bob).

---

## Scenario 3 — AI/ML Analyses (Tasks 1–5)

> **How analyses are triggered in the current build:**
> `RoomPage` / `RunOutputPanel` subscribes to WebSocket `analysis-result` messages (and renders `Analysis:` / `AI Analysis:` notices plus the `Minimised failing input` + **Save as Test Case** card). Because `RunPanel` sends standard `POST /v1/runs` without `task`, trigger Scenario 3 via `POST http://localhost:8082/v1/analyses` (async -> WebSocket push into the open room) or directly against `ai-ml-service` (`http://localhost:8000`) to inspect the full JSON payload.

Before running the curl commands below, export the active room ID and Alice's browser `session_id` (from DevTools `localStorage.getItem('collab_session_id')`, or generate a UUID v4 for direct `ai-ml-service` calls):

```bash
export ROOM_ID="<your-pair-room-id>"
export SESSION_ID="<alice-collab-session-id-uuid>"
export OWNER_TOKEN="<alice-collab-owner-token>"
```

### Task 1: Complexity Analysis (Rules-First US-67 & Verified Fix US-65/US-66)
1. **Rules-First ($0 AI cost, US-67):** Submit code with a nested loop to `http://localhost:8000/v1/analyses/complexity`:
   ```bash
   curl -s -X POST http://localhost:8000/v1/analyses/complexity \
     -H "Content-Type: application/json" \
     -d '{
       "request_id": "11111111-1111-4111-8111-111111111101",
       "room_id": "'"$ROOM_ID"'",
       "analysis_id": "22222222-2222-4222-8222-222222222201",
       "request_type": "complexity",
       "language": "python",
       "consent": true,
       "ai_enabled": true,
       "rules_first": true,
       "inputs": ["100", "200", "400"],
       "repeats": 3,
       "code": "n = int(input())\ns = 0\nfor i in range(n):\n    for j in range(n):\n        s += 1\nprint(s)\n"
     }'
   ```
   - **Expected:** `POST /internal/runs` runs 9 sandbox measurements (`100`, `200`, `400` x 3 repeats), fits log-log regression (`estimated_complexity: "O(n^2)"`, `growth_rate` near `2.0`, high `r2_score`), detects `slow_patterns` (`nested_loops` on line 4), and skips the paid LLM (`ai_step.status: "skipped"`, `error_code: null`).

2. **Verified Optimization Fix (US-66):** Re-run with a candidate fix (`suggested_patch` using `print(n * n)`) and `"rules_first": false`:
   ```bash
   curl -s -X POST http://localhost:8000/v1/analyses/complexity \
     -H "Content-Type: application/json" \
     -d '{
       "request_id": "11111111-1111-4111-8111-111111111102",
       "room_id": "'"$ROOM_ID"'",
       "analysis_id": "22222222-2222-4222-8222-222222222202",
       "request_type": "complexity",
       "language": "python",
       "consent": true,
       "ai_enabled": true,
       "rules_first": false,
       "inputs": ["100", "200", "400"],
       "repeats": 3,
       "code": "n = int(input())\ns = 0\nfor i in range(n):\n    for j in range(n):\n        s += 1\nprint(s)\n",
       "suggested_patch": "n = int(input())\nprint(n * n)\n"
     }'
   ```
   - **Expected:** Sandbox executes both original and patch across `[100, 200, 400]`, checks output equivalence, and marks `ai_step.verified: true` with `verified_speedup_pct > 5.0` and measured `original_runtime_ms` vs `patch_runtime_ms`.

### Task 2: Slowdown Detection & Changed-Line Highlighting (US-68, US-69)
1. **Build 3-run baseline (`is_slowdown: false`):** Send 3 fast runs (`execution_time_ms: 20.0`) with identical `input_hash`:
   ```bash
   for i in 1 2 3; do
     curl -s -X POST http://localhost:8000/v1/analyses/slowdown \
       -H "Content-Type: application/json" \
       -d '{
         "request_id": "11111111-1111-4111-8111-11111111120'"$i"'",
         "room_id": "'"$ROOM_ID"'",
         "analysis_id": "22222222-2222-4222-8222-22222222220'"$i"'",
         "request_type": "slowdown",
         "language": "python",
         "consent": true,
         "ai_enabled": true,
         "input_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
         "current_run": {
           "execution_time_ms": 20.0,
           "peak_memory_mb": 10.0,
           "code": "import time\nprint(\"ok\")\n"
         }
       }'
     echo
   done
   ```
2. **Trigger 8x+ Slowdown Regression with Modified Line:**
   ```bash
   curl -s -X POST http://localhost:8000/v1/analyses/slowdown \
     -H "Content-Type: application/json" \
     -d '{
       "request_id": "11111111-1111-4111-8111-111111111204",
       "room_id": "'"$ROOM_ID"'",
       "analysis_id": "22222222-2222-4222-8222-222222222204",
       "request_type": "slowdown",
       "language": "python",
       "consent": true,
       "ai_enabled": true,
       "input_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
       "current_run": {
         "execution_time_ms": 400.0,
         "peak_memory_mb": 10.5,
         "code": "import time\ntime.sleep(0.38)\nprint(\"ok\")\n"
       }
     }'
   ```
   - **Expected:** `is_slowdown: true`, `slowdown_factor: 20.0`, `comparison_available: true`, `changed_lines: [{"line": 2, "module_id": null}]` (no raw code stored/returned — per-line SHA-256 hashes only).

### Task 3: Failing-Input Search, Minimization & Save as Test Case (US-70, US-71, US-72)
Trigger through `execution-service` (`POST /v1/analyses`) so the WebSocket `analysis-result` arrives directly in **Alice's open room** (`RunOutputPanel`):

```bash
curl -i -X POST http://localhost:8082/v1/analyses \
  -H "Content-Type: application/json" \
  -H "X-Session-Id: $SESSION_ID" \
  -d '{
    "request_id": "11111111-1111-4111-8111-111111111301",
    "room_id": "'"$ROOM_ID"'",
    "task": "failing_input",
    "language": "python",
    "consent": true,
    "code": "nums = [int(x) for x in input().split()]\nif any(x < 0 for x in nums):\n    raise ValueError(\"negative input\")\nprint(sum(nums))\n"
  }'
```
- **Expected:**
  1. HTTP `202 Accepted` returns immediately with `analysis_id`.
  2. `ai-ml-service` runs candidate inputs inside a single Docker container (`POST /internal/runs`, `purpose: "test_batch"`), finds the negative-input crash (`10 -5 20`), and minimizes it (e.g. `10 -5 20` -> `-5`).
  3. **In Browser A (RunOutputPanel):** The **Minimised failing input** card appears with original vs minimized character counts, `failure_type: "crash"`, and the **Save as Test Case** button.
  4. Click **Save as Test Case** -> button updates to `Saved as test case`. Verify persisted test cases via:
     ```bash
     curl -s -H "X-Session-Id: $SESSION_ID" "http://localhost:8081/v1/rooms/$ROOM_ID/saved-tests"
     ```

### Task 4: C/C++ Sanitizer Crash Explanation (US-73, US-74)
1. **Run C++ ASan crash explanation:**
   ```bash
   curl -s -X POST http://localhost:8000/v1/analyses/crash-explanation \
     -H "Content-Type: application/json" \
     -d '{
       "request_id": "11111111-1111-4111-8111-111111111401",
       "room_id": "'"$ROOM_ID"'",
       "analysis_id": "22222222-2222-4222-8222-222222222401",
       "request_type": "crash_explanation",
       "language": "cpp",
       "consent": true,
       "ai_enabled": true,
       "sanitizer_output": "==12==ERROR: AddressSanitizer: heap-buffer-overflow on address 0x60200000001c at pc 0x000000401234 bp 0x7ffd1234 sp 0x7ffd1220\nREAD of size 4 at 0x60200000001c thread T0\n    #0 0x401233 in main /sandbox/code/main.cpp:5\n",
       "code_snippet": "#include <vector>\nint main() {\n    std::vector<int> v = {1, 2, 3};\n    int idx = 5;\n    return v[idx];\n}\n"
     }'
   ```
   - **Expected:** Deterministic parser extracts `error_type: "heap-buffer-overflow"`, `line_number: 5`, `summary: "Detected heap-buffer-overflow at line 5."`. With `LLM_API_KEY` set, `ai_step.status` is `"ok"` with a `<= 3`-sentence explanation and `suggested_fix`.
2. **DR5 Language Gate Check (Python -> HTTP 422):**
   ```bash
   curl -i -X POST http://localhost:8000/v1/analyses/crash-explanation \
     -H "Content-Type: application/json" \
     -d '{"request_id":"11111111-1111-4111-8111-111111111402","room_id":"'"$ROOM_ID"'","analysis_id":"22222222-2222-4222-8222-222222222402","request_type":"crash_explanation","language":"python","consent":true,"ai_enabled":true,"sanitizer_output":"err","code_snippet":"print(1)"}'
   ```
   - **Expected:** `HTTP 422` with `error.code: "UNSUPPORTED_LANGUAGE"`.

### Task 5: Consent Gate, Host AI Switch, Fallback & Usage Counters (US-17, US-21, US-22, US-24, US-59, US-75, US-78)
1. **User Consent Off (`CONSENT_MISSING`):**
   Send `POST http://localhost:8082/v1/analyses` with `"task": "crash_explanation"`, `"language": "cpp"`, `"consent": false`, `"code": "..."`, `"stdin": "==12==ERROR: AddressSanitizer: heap-buffer-overflow...\n    #0 0x401 in main /sandbox/code/main.cpp:5"`.
   - **Expected in Browser A:** Displays fallback notice `"AI analysis is unavailable because AI consent is turned off."` while deterministic crash info stays intact; 0 LLM calls made.
2. **Host AI Switch Off (`AI_DISABLED`, US-59):**
   - In **Browser A (Alice)** Settings drawer, toggle **Allow analyses that use AI** to **OFF** (or call `PATCH http://localhost:8081/v1/rooms/$ROOM_ID/ai-switch` with `X-Session-Id` + `X-Owner-Token` and `{"ai_enabled": false}`).
   - Send `POST http://localhost:8082/v1/analyses` with `"consent": true`.
   - **Expected in Browser A:** Displays fallback notice `"AI analysis is currently disabled."` — proving the Host switch overrides caller `consent: true` via live `sync-service` lookup.
3. **No `LLM_API_KEY` Fallback (`PROVIDER_ERROR`):**
   - If `LLM_API_KEY` is unset (with `consent: true` and `ai_enabled: true`), `ai-ml-service` returns HTTP `200` with deterministic results and `ai_step: { "status": "skipped", "error_code": "PROVIDER_ERROR" }`, and `execution-service` renders `"AI analysis could not be completed right now."`.
4. **Inspect Telemetry Counters (US-75):**
   ```bash
   curl -s http://localhost:8000/v1/usage
   curl -s "http://localhost:8000/v1/rooms/$ROOM_ID/usage"
   ```
   - **Expected:** Reports `total_model_calls`, `total_tokens_used`, `total_cache_hits`, `total_fallback_activations`, `monthly_spend_usd`, `monthly_budget_usd`, `alert_80_percent_triggered`, `cost_cap_reached`, and `rooms_tracked` (zero code or user text stored).

---

## Troubleshooting & Demo Fallbacks

| Symptom | Cause | Fix / Fallback |
|---|---|---|
| Browser WebSocket closes immediately with `4404` | Navigated directly to `/room/<id>` without creating it, or `sync-service` restarted | Create the room via `http://localhost:3000` (**Create room**) or `POST /v1/rooms`. |
| `403 RUN_NOT_ALLOWED` or Host switch ignored | `docker-compose.yml` defaulted to `stub-permissions` | Restart stack with `EXECUTION_SPRING_PROFILES= bash tests/integration/up.sh`. |
| `503 RUNNER_UNAVAILABLE` on Run | Runtime image missing or Docker daemon not running | Rebuild missing `collab-sandbox-*` image (Step 0.1) and verify `docker ps`. |
| CORS / WebSocket origin error | Opened `http://127.0.0.1:3000` instead of `localhost` | Use `http://localhost:3000` to match `CLIENT_ORIGIN=http://localhost:3000`. |
| `AI analysis could not be completed right now.` | `LLM_API_KEY` unset or upstream provider unreachable | Expected graceful fallback (`PROVIDER_ERROR`). Deterministic rules, regression, and sanitizer findings still display. |
| Clean up demo stack | — | `docker compose --profile "*" down` |

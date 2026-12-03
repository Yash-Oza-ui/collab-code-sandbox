# White-Box Unit Testing and Coverage Report: client

## IT314 Software Engineering, Group 32 (CollabCode). Topic: unit testing (white-box coverage).

| Item | Value |
| :--- | :--- |
| **Prepared by** | Niranjan Panchal |
| **Code measured** | `client/` on `fix/US-07-open-room-main-module-and-writer-cursors` (`5736694`; 34 source files in `client/src/`) |
| **Module** | `client` (React 19, TypeScript, Vite `8.3.4`) |
| **Test framework** | Vitest `4.1.11` (`happy-dom` DOM environment, `vi` mocks/spies) |
| **Coverage tool** | `@vitest/coverage-v8` `4.1.11` (`text`, `html`, `json-summary` reporters) |
| **Build / Compiler** | TypeScript (`tsc -b`) + Vite (`vite build`, `804` modules) |
| **Mock boundaries** | `fetch`, `WebSocket`, `sessionStorage` / `localStorage`, `crypto`, and `@monaco-editor/react` |

---

## 1. Testing Objectives & Structural Methodology

White-box (structural) testing derives test cases directly from source code structure, predicates, and data flows rather than black-box UI expectations alone. For the `client` module we:

1. Measured statement, branch, function, and line coverage across all `client/src/` files using the existing test suite (the **"before"** baseline: `50` files, `458` tests).
2. Selected high-impact client modules guarding Open-mode cursor isolation, OAuth redirect safety, WebSocket room join/refusal handling, language resolution, and host/workspace APIs; drew their control-flow graphs (CFGs), computed cyclomatic complexity $V(G)$, and enumerated basis paths.
3. Matched each basis path and condition outcome to unit tests, adding **6 new test files** and expanding **20 existing test files** where V8 coverage showed unexecuted statements or branch outcomes.
4. Re-measured full coverage with the updated suite (the **"after"** numbers: `56` files, `497` tests).
5. Performed manual **fault-injection (mutation testing by hand)** on 5 single-line source mutants to verify whether the test assertions actually detect subtle logic/security defects rather than merely executing lines.

Every number in this report was produced by running the commands in Section 9 (`client/coverage/coverage-summary.json` and Vitest V8 output).

---

## 2. Structural Coverage Metrics & Adequacy Criteria

| Criterion | Meaning | How it is measured here |
| :--- | :--- | :--- |
| **Statement (Node) coverage** | Every executable statement runs at least once ($\text{TER} = \frac{\text{statements exercised}}{\text{total statements}}$) | V8 `Statements` and `Lines` counters |
| **Branch (Decision / Edge) coverage** | Every `true` and `false` outcome of every decision (`if`, `switch`, `?:`, `&&`, `||`, `??`, `?.`) is taken ($\text{TER} = \frac{\text{branches exercised}}{\text{total branches}}$) | V8 `Branches` counter |
| **Condition / MC-DC analysis** | Simple conditions inside compound predicates take `true` and `false` and independently affect the outcome | Condition tables in Section 5 |
| **Basis path coverage** | Linearly independent paths through the CFG are exercised | CFG & basis-path tables in Section 5 |
| **Cyclomatic complexity** | $V(G) = E - N + 2 = (\text{decisions}) + 1$ for a single-entry CFG | Computed from each analyzed CFG |

In the CFGs below, diamonds represent decisions (with source line numbers), green rectangles represent statement blocks, red rectangles represent early exits (`return` / `reject`), and rounded nodes mark entry/exit.

---

## 3. Suite Coverage Summary (Baseline vs. Final)

| Phase | Test files | Tests run (fail/skip) | Statements | Branches | Functions | Lines |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Before** (existing suite) | 50 | 458 (0 / 0) | 81.05% | 73.29% | 78.83% | 84.08% |
| **After** (+6 new, +20 expanded) | **56** | **497 (0 / 0)** | **90.77%** (`3532/3891`) | **83.05%** (`3303/3977`) | **94.16%** (`645/685`) | **93.38%** (`3291/3524`) |
| **Delta** | +6 files | +39 tests | **+9.72 pp** | **+9.76 pp** | **+15.33 pp** | **+9.30 pp** |

No application production code was altered for this testing pass (only `client/package.json`, `client/package-lock.json`, `client/vite.config.ts`, and `*.test.ts(x)` files were added or updated).

### 3.1 Per-File Coverage Breakdown (`client/src/`, 34 files)

**Milestones achieved:** **17 / 34** files at **100% across all four metrics** (Stmts, Branch, Funcs, Lines); **28 / 34** at **100% Lines**; **31 / 34** at **100% Functions**.

| File | % Stmts | % Branch | % Funcs | % Lines | Lines Covered / Total | Uncovered Lines / Missed Branch Lines |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `App.tsx` | 100 | 100 | 100 | 100 | 6 / 6 | — |
| `CollabCodeLogo.tsx` | 100 | 100 | 100 | 100 | 2 / 2 | — |
| `CreateRoomScreen.tsx` | 95.74 | 83.82 | 96 | 98.86 | 87 / 88 | `L45` (missed branches: `88, 93, 140`) |
| `DisplayNamePrompt.tsx` | 90.9 | 85.96 | 100 | 100 | 26 / 26 | Missed branches: `17-20, 47, 109, 152` |
| `GitHubCallbackScreen.tsx` | 100 | 100 | 100 | 100 | 26 / 26 | — |
| `GitHubImportModal.tsx` | 100 | 100 | 100 | 100 | 47 / 47 | — |
| `InsightsView.tsx` | 97.89 | 83.03 | 100 | 98.29 | 173 / 176 | `L114-115, 278` |
| `OpenModuleDrawer.tsx` | 98.21 | 89.04 | 100 | 100 | 42 / 42 | Missed branches: `54, 61, 75, 94-95, 152` |
| `PairRoomShell.tsx` | 97.91 | 96.02 | 100 | 97.72 | 43 / 44 | `L68` (missed branch: `141`) |
| `RoomPage.tsx` | 83.14 | 75.73 | 87.58 | 86.49 | 1127 / 1303 | `176` lines (mocked Monaco callbacks, WS/timer edges) |
| `RoomStatusCard.tsx` | 100 | 100 | 100 | 100 | 7 / 7 | — |
| `RunOutputPanel.tsx` | 92.85 | 86.44 | 100 | 100 | 39 / 39 | Missed branches: `23, 49-52, 152, 156-157, 193, 220-221` |
| `RunPanel.tsx` | 100 | 95.23 | 100 | 100 | 42 / 42 | Missed branches: `97, 104` |
| `WorkspacePanel.tsx` | 97.72 | 92.46 | 100 | 100 | 117 / 117 | Missed branches: `85-86, 98-100, 180, 191, 328, 410, 520, 562, 726` |
| `auditLogApi.ts` | 100 | 98.38 | 100 | 100 | 35 / 35 | Missed branch: `29` |
| `awareness.ts` | 100 | 100 | 100 | 100 | 24 / 24 | — |
| `awarenessWs.ts` | 87.28 | 73.66 | 93.84 | 91.96 | 538 / 585 | `47-49, 627-635, 637, 718-724, 756-757, 824, 855-856, 890-892, 956-961, 964, 1040, 1069-1070, 1149-1154, 1235, 1244, 1255` |
| `config.ts` | 100 | 100 | 100 | 100 | 5 / 5 | — |
| `createRoom.ts` | 100 | 100 | 100 | 100 | 26 / 26 | — |
| `displayName.ts` | 100 | 100 | 100 | 100 | 9 / 9 | — |
| `exportZip.ts` | 100 | 97.43 | 100 | 100 | 138 / 138 | Missed branch: `105` |
| `githubApi.ts` | 100 | 83.05 | 100 | 100 | 78 / 78 | Missed branches: `61, 71, 88, 100, 127, 153, 175, 182-184` |
| `hostApi.ts` | 100 | 100 | 100 | 100 | 63 / 63 | — |
| `lineAttribution.ts` | 98.94 | 92.3 | 100 | 100 | 77 / 77 | Missed branches: `47, 74, 104, 106-109` |
| `main.tsx` | 100 | 100 | 100 | 100 | 1 / 1 | — |
| `openModeCursors.ts` | 100 | 100 | 100 | 100 | 27 / 27 | — |
| `roomConnection.ts` | 96.77 | 75 | 100 | 100 | 60 / 60 | Missed branches: `149, 162-180, 195` |
| `roomDoc.ts` | 100 | 100 | 100 | 100 | 12 / 12 | — |
| `roomId.ts` | 100 | 100 | 100 | 100 | 3 / 3 | — |
| `roomLink.ts` | 100 | 100 | 100 | 100 | 1 / 1 | — |
| `runCode.ts` | 97.12 | 94.89 | 100 | 97.05 | 165 / 170 | `L55, 57, 59, 61, 63` (unreachable `switch` cases) |
| `sessionId.ts` | 100 | 100 | 100 | 100 | 16 / 16 | — |
| `userColor.ts` | 100 | 100 | 100 | 100 | 8 / 8 | — |
| `workspaceApi.ts` | 100 | 81.6 | 100 | 100 | 221 / 221 | Missed defensive JSON/error branches |
| **Total (34 files)** | **90.77** | **83.05** | **94.16** | **93.38** | **3291 / 3524** | — |

---

## 4. Target Functions Selected for CFG & Branch Inspection

We selected client functions where a wrong branch causes a real user-facing or security defect: cross-module cursor leaks, open-redirect / broken OAuth return, hung or mis-rejected room joins, or dead language-mapping logic.

| # | File | Function | Why it matters |
| :---: | :--- | :--- | :--- |
| 5.1 | `openModeCursors.ts` | `createModuleScopedAwareness(...)` & `clearYMonacoRemoteDecorations(...)` | Isolates remote cursors per module and strips stale `yRemoteSelection` decorations |
| 5.2 | `GitHubCallbackScreen.tsx` | `GitHubCallbackScreen(...)` (`returnPath` + OAuth effect) | Prevents unsafe external redirects (`startsWith('/')`) and handles unmount/storage errors |
| 5.3 | `roomConnection.ts` | `joinRoom(...)` (`onmessage` / `onopen` / `onclose`) | Attaches `owner_token`, handles `joined`, `join-refused`, malformed JSON, and `4404` close |
| 5.4 | `runCode.ts` | `getLanguageExtension(language)` | Maps room language to entry file extension; exposed dead `switch` code in coverage |

---

## 5. Control-Flow & Basis-Path Walkthroughs

### 5.1 `createModuleScopedAwareness(awareness, moduleId)` & `clearYMonacoRemoteDecorations(model)`
**File:** [openModeCursors.ts](file:///c:/Users/NIRANJAN/.antigravity-ide/collab-code-sandbox/client/src/openModeCursors.ts#L14-L68), lines `14–68`.

```mermaid
flowchart TD
  Start(["Start: Proxy get(target, prop)"]) --> D1{"D1 (L17): prop === 'getStates'"}
  D1 -- "T" --> G1["Filter target.getStates()"]
  G1 --> D2{"D2 (L21): clientId === target.clientID"}
  D2 -- "T" --> Skip1["Skip local client"]
  D2 -- "F" --> D3{"D3 (L22): state.module_id !== moduleId"}
  D3 -- "T" --> Skip2["Skip other module"]
  D3 -- "F" --> Keep["scoped.set(clientId, state)"]
  Skip1 --> RetMap["Return scoped Map"]
  Skip2 --> RetMap
  Keep --> RetMap
  D1 -- "F" --> D4{"D4 (L28): prop === 'setLocalStateField'"}
  D4 -- "T" --> D5{"D5 (L30): field !== 'selection'"}
  D5 -- "T" --> PassField["target.setLocalStateField(field, value)"]
  D5 -- "F" --> D6{"D6 (L35): target.getLocalState() === null"}
  D6 -- "T" --> EarlyRet(["Return (no-op)"])
  D6 -- "F" --> Update["target.setLocalState({ ...current, selection, module_id })"]
  D4 -- "F" --> D7{"D7 (L45): typeof value === 'function'"}
  D7 -- "T" --> BindFn(["Return value.bind(target)"])
  D7 -- "F" --> RawVal(["Return value"])
```

- **Cyclomatic complexity (`get` trap):** $V(G) = 7 \text{ decisions (D1–D7)} + 1 = \mathbf{8}$.
- **Basis paths & tests (`src/openModeCursors.test.ts`):**

| Path | Decisions taken | Expected behavior | Test in `openModeCursors.test.ts` |
| :--- | :--- | :--- | :--- |
| P1 | D1 T, D2 T | Local client filtered out | `hides the local client, which y-monaco would otherwise draw as a remote cursor` |
| P2 | D1 T, D2 F, D3 T | Peers in other modules excluded | `shows only peers whose selection belongs to the module being rendered` |
| P3 | D1 T, D2 F, D3 F | Matching peer returned | `shows only peers whose selection belongs to the module being rendered` |
| P4 | D1 F, D4 T, D5 T | Non-`selection` field forwarded | `keeps the previous module tag when the selection is cleared and passes other fields through` |
| P5 | D1 F, D4 T, D5 F, D6 T | Null local state exits cleanly | `does nothing when the local state is gone and forwards non-function properties` |
| P6 | D1 F, D4 T, D5 F, D6 F | Selection + `module_id` merged in one call | `tags published selections with the module, in a single awareness update` |
| P7 | D1 F, D4 F, D7 T | Methods (`on`/`off`) bound to `target` | `forwards change listeners to the real awareness so y-monaco redraws and can detach` |
| P8 | D1 F, D4 F, D7 F | Non-function (`clientID`) returned directly | `does nothing when the local state is gone and forwards non-function properties` *(new)* |

- **Result (`openModeCursors.ts`):** **100% Statements (`34/34`), 100% Branches (`30/30`), 100% Functions (`9/9`), 100% Lines (`27/27`)**.

---

### 5.2 `GitHubCallbackScreen` (`returnPath` & OAuth effect)
**File:** [GitHubCallbackScreen.tsx](file:///c:/Users/NIRANJAN/.antigravity-ide/collab-code-sandbox/client/src/GitHubCallbackScreen.tsx#L11-L60), lines `11–60`.

```mermaid
flowchart TD
  Start(["Start: GitHubCallbackScreen"]) --> TryRead["sessionStorage.getItem(GITHUB_OAUTH_RETURN_KEY)"]
  TryRead --> D1{"D1 (L21): stored && stored.startsWith('/')"}
  D1 -- "T" --> UseStored["returnPath = stored"]
  D1 -- "F / catch" --> UseRoot["returnPath = '/'"]
  UseStored --> Effect["useEffect: completeGitHubCallback(...)"]
  UseRoot --> Effect
  Effect --> D2{"D2 (L42): cancelled"}
  D2 -- "T" --> Stop(["Return (unmounted)"])
  D2 -- "F" --> D3{"D3 (L44): !res.ok"}
  D3 -- "T" --> SetErr["setError(res.error); render return link"]
  D3 -- "F" --> Nav["removeItem; navigate(returnPath)"]
  SetErr --> End(["End"])
  Nav --> End
```

- **Cyclomatic complexity:** $V(G) = 3 \text{ decisions (D1–D3)} + 1 = \mathbf{4}$ (plus `try/catch` storage fallback edges).
- **Basis paths & condition coverage (`src/GitHubCallbackScreen.test.tsx`):**
  - **D1 (`stored && stored.startsWith('/')`):** Covered for valid `'/room/abc'` (`navigates to stored returnPath`), non-slash `'https://evil.example'` (`falls back to '/'` link), missing key (`'/'`), and throwing `sessionStorage` (`falls back to '/'`).
  - **D2 (`cancelled`):** Covered by unmounting before `completeGitHubCallback` resolves (`navigate` not called).
  - **D3 (`!res.ok`):** Covered for both success (`navigate` called) and error (`role="alert"` + `'Return to home'`/`'Return to room'` link rendered).
- **Result (`GitHubCallbackScreen.tsx`):** **100% Statements (`27/27`), 100% Branches (`14/14`), 100% Functions (`6/6`), 100% Lines (`26/26`)**.

---

### 5.3 `joinRoom(...)` WebSocket Handshake (`roomConnection.ts`)
**File:** [roomConnection.ts](file:///c:/Users/NIRANJAN/.antigravity-ide/collab-code-sandbox/client/src/roomConnection.ts#L113-L195), lines `113–195`.

- **Key decisions covered in `src/roomConnection.test.ts` (`13` tests):**
  - Pre-aborted `AbortSignal` (`signal.aborted === true` before socket opens -> rejects immediately).
  - `socket.onopen`: `ownerToken` present vs absent vs throwing `localStorage`, plus `socket.send` throwing (`Unable to send the room join request.`).
  - `socket.onmessage`: invalid JSON (`The server sent an invalid response.`), `type === 'joined'` (before and after `settled`), and `type === 'join-refused'` (known `reason` vs non-string `'UNKNOWN'`).
  - `socket.onerror` and `socket.onclose`: `4404` (`Room not found or has closed.`) vs non-`4404` close (`Unable to connect to the room server.`).
- **Result (`roomConnection.ts`):** **96.77% Statements (`60/62`), 75% Branches (`27/36`), 100% Functions (`12/12`), 100% Lines (`60/60`)**.

---

### 5.4 `getLanguageExtension(language)` (`runCode.ts`)
**File:** [runCode.ts](file:///c:/Users/NIRANJAN/.antigravity-ide/collab-code-sandbox/client/src/runCode.ts#L50-L67), lines `50–67`.

```mermaid
flowchart TD
  Start(["Start: getLanguageExtension(language)"]) --> Opt["opt = getLanguageOption(language)"]
  Opt --> D1{"D1 (L52): opt defined?"}
  D1 -- "T" --> RetExt(["return opt.fileExtension"])
  D1 -- "F" --> Sw{"D2 (L53): switch (language.toLowerCase())"}
  Sw -- "python/js/java/cpp/c" --> Dead["Unreachable cases (L54-63)"]
  Sw -- "default" --> RetPy(["return 'py'"])
```

- **Finding (Unreachable / Dead Defensive Code):** `getLanguageOption(language)` searches `ALL_LANGUAGE_OPTIONS` and `DR1_LANGUAGES` case-insensitively and already matches `'python'`, `'javascript'`, `'java'`, `'cpp'`, and `'c'` (returning `opt` at line `52`). Consequently, `switch` cases at lines `54–63` can never be entered when `opt` is `undefined`—only `default: return 'py'` (line `65`) executes for unknown languages. This accounts for **all 5 uncovered lines** (`55, 57, 59, 61, 63`) in `runCode.ts` (`97.05%` lines).

---

## 6. Manual Mutation Checks (Fault Seeding Verification)

To verify that unit assertions actually catch real defects, we injected **five single-line mutants** one at a time, ran only the matching Vitest file, recorded the outcome, and immediately restored the original line (verified by re-running all 4 files afterward: `63/63` passed).

| Mutant | Change (`file:line`) | Test file run (count) | Failed test(s) | Result |
| :---: | :--- | :--- | :--- | :---: |
| **M1** | `openModeCursors.ts:22`: `!== moduleId` $\to$ `=== moduleId` | `openModeCursors.test.ts` (9) | `shows only peers whose selection belongs to the module being rendered` | **killed** |
| **M2** | `GitHubCallbackScreen.tsx:21`: `stored && stored.startsWith('/')` $\to$ `stored` | `GitHubCallbackScreen.test.tsx` (3) | *none* | **survived** |
| **M3** | `roomConnection.ts:127`: `ownerToken.length > 0` $\to$ `ownerToken.length >= 0` | `roomConnection.test.ts` (13) | *none* | **survived** |
| **M4** | `runCode.ts:52`: `if (opt) return opt.fileExtension` $\to$ `if (false)` | `runCode.test.ts` (38) | *none* | **survived** |
| **M5** | `roomConnection.ts:180`: `if (message.type === 'join-refused')` $\to$ `if (false)` | `roomConnection.test.ts` (13) | `rejects when the server refuses the join`; `handles send failures, malformed JSON, non-4404 close, and post-settle events` | **killed** |

**What the surviving mutants revealed (actionable white-box findings):**
- **M2 (`GitHubCallbackScreen.tsx:21`):** Although the non-slash redirect test achieved `100%` line/branch coverage, it simulated an error callback and asserted the fallback link `Return to home` rather than a successful callback asserting `navigate` received `'/'` instead of `'https://evil.example'`.
- **M3 (`roomConnection.ts:127`):** No test currently stores an empty string `""` in `localStorage` for `owner_token`, leaving the `length === 0` boundary unasserted.
- **M4 (`runCode.ts:52`):** `runCode.test.ts` passed because the redundant `switch` at lines `53–65` returned the same extensions for the tested languages (`python`, unknown); adding a `rust` or `go` assertion on `getLanguageExtension` would kill M4 immediately.

---

## 7. Test Suite Inventory (Added, Expanded, and Existing)

All 56 test files (`497` tests) run in `happy-dom` with mocked network/editor boundaries.

### 7.1 Newly added test files (6 files / 13 tests)
| File | Tests | Focus |
| :--- | :---: | :--- |
| `client/src/auditLogApi.test.ts` | 4 | `fetchAuditLog`, all `formatAuditEntry` branches, `formatAuditTimestamp` |
| `client/src/CollabCodeLogo.test.tsx` | 1 | `compact` & `sandbox` variants + custom `size` prop |
| `client/src/main.test.tsx` | 1 | Entry bootstrap (`createRoot(...).render(<App />)`) |
| `client/src/OpenModuleDrawer.test.tsx` | 3 | Empty state, writer grant/revoke, runnable toggle, rename validation & `Enter`, transfer, armed delete, `main` protection, Host `Make this the entry file` |
| `client/src/PairRoomShell.test.tsx` | 1 | Theme toggle, `People` rail button, drawers, invite toast/error, export, logo click, mobile tabs |
| `client/src/RoomPage.whitebox.test.tsx` | 3 | Pair language switch, Monaco US-53 author hover & decorations, `onShareRun`, `onEditRejected`, `onAnalysisResult`, `onDocError`/`onDocClose(4406)`, Insights verify/slowdown (Pair & Open), Open module Save/run/stdin, `4404` & `ROOM_FULL` retry |

### 7.2 Expanded existing test files (20 files / 282 tests)
`awarenessWs.test.ts` (56), `runCode.test.ts` (38), `workspaceApi.test.ts` (36), `WorkspacePanel.test.tsx` (21), `hostApi.test.ts` (19), `exportZip.test.ts` (16), `roomConnection.test.ts` (13), `createRoom.test.ts` (12), `CreateRoomScreen.test.tsx` (12), `RunPanel.test.tsx` (12), `openModeCursors.test.ts` (9), `InsightsView.test.tsx` (8), `roomDoc.test.tsx` (7), `DisplayNamePrompt.test.tsx` (5), `githubApi.test.ts` (4), `lineAttribution.test.ts` (4), `GitHubCallbackScreen.test.tsx` (3), `GitHubImportModal.test.tsx` (3), `RunOutputPanel.us72.test.tsx` (3), `sessionId.test.ts` (3).

### 7.3 Unmodified pre-existing test files (30 files / 202 tests)
`RoomPage.hostControls.test.tsx` (18), `RoomPage.displayName.test.tsx` (20), `RunOutputPanel.test.tsx` (20), `RoomPage.hostBadge.test.tsx` (13), `RoomPage.runPermission.test.tsx` (11), `RoomPage.preset.test.tsx` (9), `RoomPage.openModeFixes.test.tsx` (8), `RoomPage.observer.test.tsx` (7), `RoomPage.runResult.test.tsx` (7), `userColor.test.ts` (7), `RoomPage.editRequest.test.tsx` (6), `RoomPage.exportZip.test.tsx` (6), `RoomPage.workspace.test.tsx` (6), `RoomStatusCard.test.tsx` (6), `awareness.test.ts` (6), `roomId.test.ts` (6), `displayName.test.ts` (5), `App.test.tsx` (4), `RoomPage.github.test.tsx` (4), `RoomPage.runPanel.test.tsx` (4), `roomLink.test.ts` (4), `OpenRoomUi.test.tsx` (3), `RoomPage.auditLog.test.tsx` (3), `RoomPage.browserFixes.test.tsx` (3), `RoomPage.editAccess.test.tsx` (3), `RoomPage.us44.test.tsx` (3), `config.test.ts` (3), `RoomPage.us63.test.tsx` (2), `roomPage.us45.test.tsx` (2), `yjsMerge.test.ts` (1).

---

## 8. Uncovered Code & Key Observations

1. **Unreachable `switch` branches in `runCode.ts` (`L55, 57, 59, 61, 63`):** Shadowed by `getLanguageOption(language)` above (`L51–52`); safe to simplify to `return opt ? opt.fileExtension : 'py'`.
2. **Surviving mutants M2, M3, M4 (Section 6):** Identified three concrete assertion/boundary test improvements for `GitHubCallbackScreen.test.tsx`, `roomConnection.test.ts`, and `runCode.test.ts`.
3. **Mocked Monaco & orchestrator edge paths (`RoomPage.tsx`, `CreateRoomScreen.tsx:45`, `PairRoomShell.tsx:68`):** `RoomPage.tsx` (`1,127 / 1,303` lines) accounts for `176` of the `233` remaining uncovered lines project-wide due to mocked `@monaco-editor/react` callbacks and timer/WebSocket edge paths; `CreateRoomScreen.tsx:45` and `PairRoomShell.tsx:68` are `localStorage` exception fallbacks (`return 'dark';`).
4. **WebSocket polyfill & stale-socket guards (`awarenessWs.ts`, `47` of `585` lines):** `CloseEvent` polyfill (`L47–49`) does not run in `happy-dom` where `CloseEvent` is native; remaining lines are stale-socket / destroyed-session / `waitingForDoc` reconnect guards (`L627-637, 718-724, 824, 956-964, 1040, 1069-1070, 1149-1154, 1235, 1244, 1255`).
5. **Pre-existing ESLint status:** `npm --prefix client run build` passed (`0` errors), while `npm --prefix client run lint` failed only on **2 pre-existing errors** in [InsightsView.tsx](file:///c:/Users/NIRANJAN/.antigravity-ide/collab-code-sandbox/client/src/InsightsView.tsx#L96) (`L96`, `L109`, `react-hooks/set-state-in-effect`) and `16` pre-existing warnings; all `26` newly added or updated test files had `0` errors and `0` warnings.

---

## 9. Local Execution & Reproduction Steps

Run from the repository root (`PowerShell`). The HTML report is written to [client/coverage/index.html](file:///c:/Users/NIRANJAN/.antigravity-ide/collab-code-sandbox/client/coverage/index.html) and JSON summary to [client/coverage/coverage-summary.json](file:///c:/Users/NIRANJAN/.antigravity-ide/collab-code-sandbox/client/coverage/coverage-summary.json).

TypeScript check and production build:
```powershell
npm --prefix client run build
```

Full unit test suite with V8 code coverage:
```powershell
npm --prefix client run test:coverage -- --maxWorkers=2
```

Fast unit test pass without coverage:
```powershell
npm --prefix client test
```

Single test file (e.g., during white-box case development):
```powershell
npm --prefix client test -- src/openModeCursors.test.ts
```

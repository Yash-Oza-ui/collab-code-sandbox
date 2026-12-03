# Browser Support Matrix (US-07 / NFR12)

**Issue:** US-07 · #252 · EPIC 1 · Sprint 6 (`NFR12`)  
**Status:** Full pass complete on final build (`Chrome 158.0.8127.89`, `Edge 157.0.4341.60`, `Firefox 159.0.1`), including cross-browser Pair & Open sessions, sleep/reconnect checks, and 15-minute Open-mode soak.

## Environment

- **Date:** 2026-12-03
- **Operating System:** Windows 11 x64 (`Windows_NT 10.0.26200`)
- **Automated Client Verification (final build):** `npm --prefix client test` (`48` test files, `435` tests passed including [`RoomPage.browserFixes.test.tsx`](../client/src/RoomPage.browserFixes.test.tsx)), `npm --prefix client run lint` (`0` errors), `npm --prefix client run build` (`vite` production build succeeded cleanly)
- **Live Stack Used for Browser Runs:** `client` (`vite preview` on `:3000`), `sync-service` (`:8081`), `execution-service` (`:8082`, `stub-runner` profile with real `sync-service` permission/snapshot calls), `ai-ml-service` (`:8000`, `USE_STUB_RUNNER=true`)

| Browser | Channel | Exact Version Checked | Availability on Test Host |
|---|---|---|---|
| Google Chrome | Stable | `158.0.8127.89` | Installed |
| Microsoft Edge | Stable | `157.0.4341.60` | Installed |
| Mozilla Firefox | Stable | `159.0.1` | Installed |

---

## 1. Pair Mode & Shared Screens

| Check | Chrome `158.0.8127.89` | Edge `157.0.4341.60` | Firefox `159.0.1` | Notes / Linked Issue or Fix |
|---|---|---|---|---|
| Create room (`teach_interview` & `debug_together` presets) | Pass | Pass | Pass | Verified in `CreateRoomScreen.tsx` |
| Join page & display name / colour assignment | Pass | Pass | Pass | Verified `DisplayNamePrompt.tsx` & distinct awareness colours |
| Editor with live cursors & presence | Pass | Pass | Pass | Fixed recursive `deltaDecorations` loop in `RoomPage.tsx` (`scheduleRemoteCursorLabels` + re-entrancy guard) |
| Reconnect after page refresh (FR11) | Pass | Pass | Pass | Auto-rejoins via `sessionStorage` resume key and resyncs Yjs doc |
| Run panel with result & execution metrics (`US-08`, `US-10`, `US-50`) | Pass | Pass | Pass | Runner name, exit code, duration (`ms`), and peak memory (`MB`) rendered |
| Host controls: remove / re-admit & regenerate link (`US-28`) | Pass | Pass | Pass | Old link disconnects with `link_changed` screen (`4411`) |
| Host controls: Observer toggle (`US-27`) | Pass | Pass | Pass | Switched participant to read-only Observer live |
| Host controls: give / take back edit access (`US-36`) | Pass | Pass | Pass | Toggled participant `You can edit` / `Read only` live |
| Participant: request edit access (`US-38`) | Pass | Pass | Pass | Request banner & Host approval restored edit access |
| Host controls: transfer Host role (`US-54`) | Pass | Pass | Pass | Recipient receives Host settings & `regenerate-link-button` |
| Host controls: run permission toggle (`US-60`) | Pass | Pass | Pass | `Turn off Run` / `Turn on Run` enforced immediately |
| AI consent dialog & analysis result (`US-17`, `US-21`) | Pass (after [PR #276](https://github.com/Yash-Oza-ui/collab-code-sandbox/pull/276)) | Pass (after [PR #276](https://github.com/Yash-Oza-ui/collab-code-sandbox/pull/276)) | Pass (after [PR #276](https://github.com/Yash-Oza-ui/collab-code-sandbox/pull/276)) | Initially failed CORS preflight (`X-Session-Id` missing in `CorsConfig.java:33`; see [screenshot](screenshots/us07-cors-analyses-error.png)). Fixed in merged [PR #276](https://github.com/Yash-Oza-ui/collab-code-sandbox/pull/276) (`e6fb94d` / `8488a41`); re-verified `POST /v1/analyses` preflight passes with `0` CORS errors in all 3 browsers (full LLM output requires `LLM_API_KEY`). See [Server CORS Fix](#server-issue-cors-preflight-blocks-post-v1analyses-fixed-in-pr-276) |
| Pair mode export ZIP (`US-57`) | Pass | Pass | Pass | Downloaded `room-export.zip` containing `main.py` with live edits in all 3 browsers |
| Audit log panel (`US-58`) | Pass | Pass | Pass | Activity drawer lists recorded permission & role events (`entries=5`) |
| Host AI switch (`US-59`) | Pass | Pass | Pass | Host toggles AI help off & on cleanly in Settings drawer |

---

## 2. Open Mode

| Check | Chrome `158.0.8127.89` | Edge `157.0.4341.60` | Firefox `159.0.1` | Notes / Linked Issue or Fix |
|---|---|---|---|---|
| Create Open room | Pass | Pass | Pass | Created Open Python room & entered workspace |
| Request module & Host approval / decline (`US-40`) | Pass | Pass | Pass | Floating pending toast approved `helper.py` and declined `decline_me.py` |
| Owner module management: rename, delete, transfer (`US-41`) | Pass | Pass | Pass | Rename, Transfer, and 2-click Delete all succeeded cleanly with `0` console errors |
| Module owner & write access grant / revoke (`US-43`) | Pass | Pass | Pass | `OpenModuleDrawer` switch toggled live `You can edit` / `Read only` |
| Every module readable live by non-owner / Observer (`US-44`) | Pass | Pass | Pass | Read-only peer received live Yjs updates while owner edited `main.py` |
| Switching modules without losing cursor or text | Pass | Pass | Pass | Fixed in `RoomPage.tsx`: per-module Monaco `ITextModel` + `saveViewState`/`restoreViewState` preserved `{lineNumber: 2, column: 5}` and text across switches |
| Manual save & unsaved dot indicator (`US-45`) | Pass | Pass | Pass | `dirty-dot` appeared on edit and cleared across peers on `Save` |
| Runnable marking & entry file designation (`US-46`) | Pass | Pass | Pass | Toggled `Can run on its own` and `Make this the entry file` |
| Run one module (`US-47`) & run through entry file (`US-48`) | Pass | Pass | Pass | `Run only helper.py` and entry `▶ Run` both passed (`exit 0`) |
| Private run result & Share to room (`US-49`) | Pass | Pass | Pass | Private result hidden from Host until runner pressed `Share to room` |
| Failing-module line (`US-51`) | Pass | Pass | Pass | `.open-failure-attribution` rendered `The error is in helper.py, owned and last saved by AliceChrome.` + `Open it` button |
| Open mode export ZIP (`US-57`) | Pass | Pass | Pass | Downloaded `room-export.zip` containing `main.py` and `helper.py` in all 3 browsers |
| Changed-line highlight (`US-69`) | Pass | Pass | Pass | `Insights` -> `Slowdowns` (`POST /v1/runs` with `task: "slowdown"`) completed without CORS errors; `changed_lines` diff block rendered |
| Line authors (`US-53`) | N/A | N/A | N/A | Not merged on `main` at check time |

---

## 3. Cross-Browser Sessions, Platform Behaviour & 15-Minute Soak

| Check | Chrome `158.0.8127.89` | Edge `157.0.4341.60` | Firefox `159.0.1` | Evidence / Observations |
|---|---|---|---|---|
| Cross-browser Pair session (all 3 typing simultaneously; identical doc, cursors & names visible) | Pass | Pass | Pass | Identical doc across all 3 (`presence=3`); zero console errors. Screenshots: [Chrome](screenshots/us07-cross-pair-chrome.png), [Edge](screenshots/us07-cross-pair-edge.png), [Firefox](screenshots/us07-cross-pair-firefox.png) |
| Cross-browser Open session (all 3 typing simultaneously; identical docs, cursors, save dot updates) | Pass | Pass | Pass | Identical `main.py`, remote cursors visible, `Save` in Edge cleared dirty dot in Chrome & Firefox. Screenshots: [Chrome](screenshots/us07-cross-open-chrome.png), [Edge](screenshots/us07-cross-open-edge.png), [Firefox](screenshots/us07-cross-open-firefox.png) |
| Copy join link to clipboard (`CreateRoomScreen.tsx` & `PairRoomShell.tsx`) | Pass | Pass | Pass | `Copy link` copied URL (`Link copied.`). Updated `PairRoomShell.tsx` `handleInviteClick` to await clipboard promise instead of showing `Copied!` on rejection |
| Download `room-export.zip` & verify archive contents (`exportZip.ts`) | Pass | Pass | Pass | Valid ZIP archives verified via `zipfile` in Chrome, Edge, and Firefox for both Pair and Open modes |
| Reconnect after closed laptop lid / sleep | Pass | Pass | Pass | Simulated abrupt WS close + `offline`/`online` transition; all 3 browsers reconnected automatically and synced subsequent edits |
| 15-minute Open-mode soak (2 modules; start/end memory, no growing delay or crash) | Pass | Pass | Pass | Ran `901.0s` (`29` live sync cycles across all 3 browsers). Sync delay stayed stable (`399.2 ms` start -> `527.9 ms` at `765.5s`); zero crashes or leaks. Start/End process-tree RSS (JS Heap): Chrome `822.9 -> 738.9 MB` (`50.13 -> 31.74 MB` heap), Edge `720.2 -> 674.3 MB` (`39.86 -> 30.96 MB` heap), Firefox `999.2 -> 878.0 MB` |
| No uncaught errors in browser console during any flow | Pass | Pass | Pass | Fixed recursive `deltaDecorations` (`415-758` errors/session -> `0`) and Monaco `WordHighlighter` `Delayer.cancel()` unhandled rejection (`occurrencesHighlight: 'off'` during `restoreViewState`/module switching -> `0` uncaught errors). Re-verified `0` console errors after [PR #276](https://github.com/Yash-Oza-ui/collab-code-sandbox/pull/276) merged the `CorsConfig.java` header fix |

---

## 4. Client Fixes & Failed Rows / Linked Issues

### Client Fixes Applied (US-07)

1. **Recursive `deltaDecorations` & module-switch cursor loss (`client/src/RoomPage.tsx`)**:
   - Deferred `renderRemoteCursorLabels` via `scheduleRemoteCursorLabels` + `isApplyingDecorationsRef` re-entrancy guard to prevent recursive `editor.deltaDecorations` exceptions when `y-monaco` awareness fires during decoration updates.
   - Managed per-module Monaco `ITextModel` instances, `MonacoBinding`s, and `saveViewState()`/`restoreViewState()` across Open-mode module switches so switching modules preserves both text and exact cursor/scroll position without leaking `onDidChangeCursorSelection` listeners.
2. **Monaco `WordHighlighter` unhandled `Canceled` promise rejection (`client/src/RoomPage.tsx`)**:
   - In `@monaco-editor/react`'s `monaco-editor@0.55.1` bundle, `WordHighlighter.runDelayer.trigger(...)` has no `.catch()` handler, so `editor.restoreViewState(...)` (via `WordHighlighter.restore(250)` calling `runDelayer.cancel()`) rejected an unhandled promise with `Uncaught (in promise) Canceled: Canceled` across Open-mode module switches/deletes. Set `occurrencesHighlight: 'off'` on the `<Editor options={...} />` config and verified `0` uncaught console errors in Chrome, Edge, and Firefox.
3. **Invite clipboard error handling (`client/src/PairRoomShell.tsx`, `client/src/RoomPage.tsx`)**:
   - Awaited `onInvite()` in `PairRoomShell.handleInviteClick` so `"Copied!"` is only displayed if `navigator.clipboard.writeText` succeeds.
4. **Browser sniffing audit**:
   - Verified zero `navigator.userAgent` checks in `client/src/`. Feature checks remain in place for `crypto.randomUUID` and `navigator.clipboard.writeText`.

### Server Issue: CORS Preflight Blocks `POST /v1/analyses` (Fixed in [PR #276](https://github.com/Yash-Oza-ui/collab-code-sandbox/pull/276))

- **Symptom (initial `e7517df` pass):** Triggering any AI analysis from `Insights` (`Suggest a fix with AI`, `Search for a failing input`, `Explain and suggest a fix with AI`) failed in the browser with `"Analysis service is unavailable right now."` (see [screenshot](screenshots/us07-cors-analyses-error.png)).
- **Browsers & Versions Affected:** Chrome `158.0.8127.89`, Edge `157.0.4341.60`, Firefox `159.0.1` on Windows 11 x64 (`2026-12-03`).
- **Steps to Reproduce (prior to PR #276):**
  1. Start `client` (`http://localhost:3000`), `sync-service` (`:8081`), `execution-service` (`:8082`), and `ai-ml-service` (`:8000`).
  2. Create a room, join, open `Insights` -> `Speed and growth`, click `Suggest a fix with AI`, and click `Allow for this session`.
  3. Prior to [PR #276](https://github.com/Yash-Oza-ui/collab-code-sandbox/pull/276), browser DevTools logged: `Access to fetch at 'http://localhost:8082/v1/analyses' from origin 'http://localhost:3000' has been blocked by CORS policy: Request header field x-session-id is not allowed by Access-Control-Allow-Headers in preflight response.`
- **Root Cause & Linked Fix:** [`AnalysisController.java`](../execution-service/src/main/java/com/collabcode/execution/controller/AnalysisController.java#L66) requires `X-Session-Id` on `POST /v1/analyses`, which was missing from [`CorsConfig.java`](../execution-service/src/main/java/com/collabcode/execution/config/CorsConfig.java#L33). Fixed on `main` by merged **[PR #276](https://github.com/Yash-Oza-ui/collab-code-sandbox/pull/276)** (`e6fb94d` / commit `8488a41`, adding `.allowedHeaders("Content-Type", "X-Session-Id")`), and re-verified on the merged build in Chrome, Edge, and Firefox (`0` CORS errors; `POST /v1/analyses` accepted).

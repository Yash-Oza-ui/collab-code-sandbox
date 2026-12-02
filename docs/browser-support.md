# Browser Support Matrix (US-07 / NFR12)

**Issue:** US-07 · #252 · EPIC 1 · Sprint 6 (`NFR12`)  
**Status:** Pass 1 scaffold (`Part of #252`) — live interactive checks, cross-browser recordings, and 15-minute soak pending Firefox installation, running backend stack, and final Sprint 5 client UI merges (`US-47`/`US-48` client UI, `US-51`, `US-69`).

## Environment

- **Date:** 2026-12-01
- **Operating System:** Windows 11 x64 (`Windows_NT 10.0.26200`)
- **Automated Client Baseline (Pass 1):** `npm --prefix client test` (`38` test files, `397` tests passed), `npm --prefix client run build` (`vite` production build succeeded in `1.00s`)

| Browser | Channel | Exact Version Checked | Availability on Test Host |
|---|---|---|---|
| Google Chrome | Stable | `157.0.8103.79` | Installed |
| Microsoft Edge | Stable | `158.0.4370.45` | Installed |
| Mozilla Firefox | Stable | *(TBD — install current stable release on check day)* | Not installed yet |

---

## 1. Pair Mode & Shared Screens

| Check | Chrome | Edge | Firefox | Notes / Linked Issue or Fix |
|---|---|---|---|---|
| Create room (`teach_interview` & `debug_together` presets) | Pending | Pending | Pending | Existing client UI in `CreateRoomScreen.tsx` |
| Join page & display name / colour assignment | Pending | Pending | Pending | Existing client UI in `DisplayNamePrompt.tsx` |
| Editor with live cursors & presence | Pending | Pending | Pending | Monaco + `y-monaco` + awareness |
| Reconnect after page refresh (FR11) | Pending | Pending | Pending | — |
| Run panel with result & execution metrics (`US-08`, `US-10`, `US-50`) | Pending | Pending | Pending | — |
| Host controls: remove / re-admit & regenerate link (`US-28`) | Pending | Pending | Pending | — |
| Host controls: Observer toggle (`US-27`) | Pending | Pending | Pending | — |
| Host controls: give / take back edit access (`US-36`) | Pending | Pending | Pending | — |
| Participant: request edit access (`US-38`) | Pending | Pending | Pending | — |
| Host controls: transfer Host role (`US-54`) | Pending | Pending | Pending | — |
| Host controls: run permission toggle (`US-60`) | Pending | Pending | Pending | — |
| AI consent dialog & analysis result (`US-17`, `US-21`) | Pending | Pending | Pending | — |
| Pair mode export ZIP (`US-57`) | Pending | Pending | Pending | Verify `URL.revokeObjectURL` timing in Firefox (`exportZip.ts:226`) |
| Audit log panel (`US-58`) | Pending | Pending | Pending | — |
| Host AI switch (`US-59`) | Pending | Pending | Pending | — |

---

## 2. Open Mode

| Check | Chrome | Edge | Firefox | Notes / Linked Issue or Fix |
|---|---|---|---|---|
| Create Open room | Pending | Pending | Pending | — |
| Request module & Host approval / decline (`US-40`) | Pending | Pending | Pending | — |
| Owner module management: rename, delete, transfer (`US-41`) | Pending | Pending | Pending | — |
| Module owner & write access grant / revoke (`US-43`) | Pending | Pending | Pending | — |
| Every module readable live by non-owner / Observer (`US-44`) | Pending | Pending | Pending | — |
| Switching modules without losing cursor or text | Pending | Pending | Pending | — |
| Manual save & unsaved dot indicator (`US-45`) | Pending | Pending | Pending | — |
| Runnable marking & entry file designation (`US-46`) | Pending | Pending | Pending | — |
| Run one module (`US-47`) & run through entry file (`US-48`) | Pending | Pending | Pending | Client RunPanel UI not merged on `main` yet |
| Private run result & Share to room (`US-49`) | Pending | Pending | Pending | — |
| Failing-module line (`US-51`) | Pending | Pending | Pending | Not built in client on `main` yet |
| Open mode export ZIP (`US-57`) | Pending | Pending | Pending | Verify `URL.revokeObjectURL` timing in Firefox (`exportZip.ts:226`) |
| Changed-line highlight (`US-69`) | Pending | Pending | Pending | Not merged to `main` yet |
| Line authors (`US-53`) | N/A | N/A | N/A | Provisional Sprint 6 (T-21 proposed dropping/present-only) |

---

## 3. Cross-Browser Sessions, Platform Behaviour & 15-Minute Soak

| Check | Chrome | Edge | Firefox | Evidence / Observations |
|---|---|---|---|---|
| Cross-browser Pair session (all 3 typing simultaneously; identical doc, cursors & names visible) | Pending | Pending | Pending | Video recording link: *(TBD)* |
| Cross-browser Open session (all 3 typing simultaneously; identical docs, cursors, save dot updates) | Pending | Pending | Pending | Video recording link: *(TBD)* |
| Copy join link to clipboard (`CreateRoomScreen.tsx`) | Pending | Pending | Pending | Verify `navigator.clipboard.writeText` + manual fallback |
| Download `room-export.zip` & verify archive contents (`exportZip.ts`) | Pending | Pending | Pending | Watch synchronous `URL.revokeObjectURL` in Firefox |
| Reconnect after closed laptop lid / sleep | Pending | Pending | Pending | — |
| 15-minute Open-mode soak (2 modules; start/end memory, no growing delay or crash) | Pending | Pending | Pending | Start/End MB: Chrome `TBD`, Edge `TBD`, Firefox `TBD` |
| No uncaught errors in browser console during any flow | Pending | Pending | Pending | — |

---

## 4. Static Audit & Failures / Open Issues

- **Browser sniffing check:** Verified zero `navigator.userAgent` checks in `client/src/`. Feature checks exist for `crypto.randomUUID` (`sessionId.ts`, `runCode.ts`, `awarenessWs.ts`) and `navigator.clipboard.writeText` error fallback (`CreateRoomScreen.tsx`).
- **Failures / Linked Issues:** None recorded yet (Pass 1 live run pending Firefox + backend stack).

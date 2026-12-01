# T-21: Yjs garbage-collection (`gc`) decision for line attribution (US-53)

- **Status:** Proposed (Sprint 6 closes the build-or-drop decision for US-53)
- **Traceability:** T-21 · CR14 · FR30 (Provisional) · US-53 · US-44 · US-06 · US-63 · T-22
- **Date:** 2026-11-30
- **Machine:** Windows 11 x64 (`win32`), Node `v24.19.0`, AMD Ryzen 5 5600H, 15.4 GB RAM (`--expose-gc`)

## Context (CR14)

> Showing who wrote which line needs the shared document to keep deleted content, which raises memory use and could affect edit sync at the maximum room size. The decision on keeping deleted content is made before FR30 is built and tested with long sessions under T1-O. FR30 is Low priority and can be dropped without affecting any other requirement.

Currently, `Y.Doc` instances are created with Yjs's default `gc: true` in `client/src/roomDoc.ts` (`createRoomDoc`), `client/src/RoomPage.tsx`, and `client/src/awarenessWs.ts`.

## Method & Raw Results

1. **Long-session growth, sync, and heap (`tests/load/t21-gc-growth.mjs` -> `tests/load/sample-results/t21-gc-growth.json`):**
   Scripted 5-module Open-mode sessions (US-44 layout, made-up placeholder edits only: typing, deletions, pastes) at 500, 2,000, 5,000, and 10,000 total cycles.

   | Cycles (5 modules) | `gc` | Visible bytes | Encoded state (bytes) | State / visible | New-client sync (median ms) | Heap used (MB) |
   |---|---|---|---|---|---|---|
   | 500 | `true` | 36,579 | 48,401 | 1.32x | 1.28 | 7.10 |
   | 500 | `false` | 36,579 | 53,457 | 1.46x | 2.32 | 7.21 |
   | 2,000 | `true` | 37,412 | 84,835 | 2.27x | 5.05 | 8.02 |
   | 2,000 | `false` | 37,412 | 106,159 | 2.84x | 4.79 | 8.08 |
   | 5,000 | `true` | 39,412 | 156,235 | 3.96x | 6.50 | 9.26 |
   | 5,000 | `false` | 39,412 | 209,559 | 5.32x | 6.82 | 9.52 |
   | 10,000 | `true` | 42,758 | 277,398 | 6.49x | 10.91 | 11.07 |
   | 10,000 | `false` | 42,758 | 384,054 | 8.98x | 11.00 | 11.58 |

2. **US-06 / T-22 `T1-O` latency repeat (10 users, 5 modules, 50 edits/typist @ 200 ms, `editCheck=ON`):**
   - `gc: true` (`tests/load/sample-results/t21-T1-O-gc-on.json`): `p50 = 2.45 ms`, `p95 = 4.37 ms`, `max = 7.04 ms` (1,250 samples, NFR1 < 200 ms).
   - `gc: false` (`tests/load/sample-results/t21-T1-O-gc-off.json`): `p50 = 2.00 ms`, `p95 = 3.22 ms`, `max = 4.56 ms` (1,250 samples, NFR1 < 200 ms).

## Consequences

- **Intentionally deleted text (FR32):**
  - With `gc: true`, Yjs compacts deleted item payloads into `GC` structs; deleted text is **not** kept in the shared document state.
  - With `gc: false`, text a user deleted on purpose **remains inside the shared `Y.Doc` binary state** and is transmitted in `SyncStep2` to every new joiner until the room is closed/deleted (FR32 / US-56). (Runs and US-57 zip exports still read only current visible text.)
- **Interaction with US-63 (module size limits):**
  - At 10,000 cycles (~42.8 KB visible text), `gc: false` reaches **384,054 bytes** (`8.98x` visible text, **+38.4%** larger than `gc: true`). A document's binary Yjs update grows significantly even when its visible text stays short, which affects WebSocket frame size budgets and US-63 module limits (noted for Femina Rathod in `#dev`).
- **Impact on US-53 (line attribution):**
  - With `gc: true`, US-53 **cannot** attribute deleted lines—only lines currently present in the document.
  - With `gc: false`, deleted-line history is preserved in Yjs structs, enabling deleted-line attribution at the cost of +38% state growth and retaining deleted text in `SyncStep2`.

## Recommendation (Proposed)

Keep **`gc: true` (no code change)**, and in Sprint 6 either scope **US-53** to **present lines only** or **drop US-53** (`FR30`, Low priority) per CR14:
- Edit-sync latency (`p95 < 5 ms`) and client sync (`~11 ms`) are healthy under both settings, but keeping `gc: true` avoids retaining intentionally deleted text in `SyncStep2` payloads sent to every new joiner and avoids +38% binary state growth against US-63 limits.
- If the team instead decides in Sprint 6 to enable `gc: false`, route `RoomPage.tsx` and `awarenessWs.ts` through `createRoomDoc()` in `client/src/roomDoc.ts` (`new Y.Doc({ gc: false })`) in a separate `refactor/T-21-yjs-gc-setting` PR.
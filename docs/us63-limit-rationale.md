# US-63: Resource Limit Rationale (NFR15)

## Purpose

US-63 introduces configurable limits on room membership, module count, and saved-module size to prevent a single room from exhausting the service.

## T-22 Baseline Measurements

The following tests were conducted on a local Windows development machine using the existing T-22 load harness.

| Scenario | Members | Modules | p95 Latency | NFR1 Target | Result |
|---|---:|---:|---:|---:|---|
| T1-O (Open Room) | 10 | 5 | 8.20 ms | 200 ms | PASS |
| T1-P (Pair Room) | 10 | Not applicable | 4.16 ms | 200 ms | PASS |
| T1-O, modules near the size limit | 10 | 5 × ~893 KB | 12.06 ms | 200 ms | PASS |

Evidence:
- `docs/us63-baseline/T1-O.json`
- `docs/us63-baseline/T1-P.json`
- `docs/us63-baseline/T1-O-near-limit.json`

The near-limit run used the harness unchanged, with the people limit at 10 (the extra join was refused with `ROOM_FULL`):

```text
node tests/load/harness.mjs --variant T1-O --users 10 --edits 50 --modules 5 --seed-lines 80000
```

`--seed-lines 80000` is split over the 5 modules, so each module was seeded with 16,000 lines = 892,922 UTF-8 bytes (85% of the 1,048,576-byte limit). Every module was synced to all 10 members, and p95 edit latency stayed at 12.06 ms (max 22.71 ms), well under the 200 ms NFR1 target. The machine hostname was removed from the saved file. The `workload_note` and `limits_in_force` fields are fixed text written by the harness and do not describe this run; `seed_lines` and the latency numbers do.

## Provisional Configuration Defaults

| Resource | Default | Reason |
|---|---:|---|
| Maximum people per room | 10 | Matches the required supported maximum for the US-31 final-host test. Both baseline scenarios supported 10 members with p95 below 200 ms. |
| Maximum modules per Open room | 10 | Provisional upper bound. T1-O confirms acceptable performance at five modules but does not establish the safety of ten modules. Further load testing is required. |
| Maximum saved-module size | 1,048,576 bytes (UTF-8) | Matches the 1 MiB cap on one document frame (`WebSocketConfig`, `DocumentHandler.MAX_BINARY_BYTES`): a joiner receives a whole module in one frame, so a larger saved module could not be delivered to a late joiner anyway. The near-limit run above shows 5 modules close to this size keep p95 far below 200 ms, so no lower value is needed. Still provisional until the US-31 final-host run. |

All three values are configurable using the corresponding environment variables listed in `docs/host-config.md`.

## Enforcement Locations

- **People limit:** `RoomService.join()` refuses excess members with `join-refused` `ROOM_FULL` and a plain-words message, which the join page shows. Existing members can reconnect without being counted twice: a person is counted once per session, so a second tab is not another person.
- **Host return:** the Host is always able to return. A join with the valid owner token is never refused by the people limit. If the Host comes back from a new session (for example another browser) while the room is full, the Host is added as a member, so the roster can be one above the limit until someone leaves.
- **Module count:** `ModuleService` enforces the limit when modules are created or pending requests are approved. Excess operations return `LIMIT_REACHED` (HTTP 409).
- **Module size:** `ModuleService.saveModule()`, the single save function from US-45, is the one place the server sees a module's whole text. It checks the UTF-8 byte length of `text` before anything is stored. A save over the limit returns `LIMIT_REACHED` (HTTP 409) with a message that names the configured limit; the previous saved version, its version number, `saved_by`, `saved_at` and the dirty dot stay exactly as they were, and no `module-updated` is sent. Permission is checked first, so a member who may not save never learns the limit. Runs read saved versions only (US-47), so a run never sees text over the limit. The client shows the server's plain-words message, never the code.

Pair mode has no modules, so module-count and module-size limits do not apply.

Each limit is per room: one room reaching a limit does not affect another room.

Integration tests on the real sync-service: `tests/integration/test-us63-room-limits.sh` (people limit, reconnect and second tab, Host return, module count on creation and approval, per-room isolation, Pair mode) and `tests/integration/test-us63-module-size-limit.sh` (at the limit saved, one byte over refused, UTF-8 bytes, old version kept). Both read the limits from the same settings as sync-service, so changing a value in `.env` changes the behaviour and the tests with no code change.

## Live Document Limitation

The WebSocket relay forwards Yjs document updates without parsing document content, as required by CR13. Consequently, a live document can grow between saves. A saved-module size limit cannot prevent that transient growth.

Between saves the live document can therefore become larger than the limit through many small edits; each single frame is still capped at 1 MiB. Such a module cannot be saved until it is made smaller, and the last saved version stays the one that runs. Closing this gap would require the relay to parse documents, which CR13 forbids.

T-21 (keeping deleted content in Yjs documents) recorded its measurements in `docs/decisions/t21-yjs-gc.md` (status: Proposed). In 5-module sessions of 500 to 10,000 edit cycles, the encoded document state was 1.32x to 6.49x the visible text with the current `gc: true`, and up to 38% larger with `gc: false`; T1-O p95 stayed below 5 ms with both settings. The note recommends keeping `gc: true`. This does not change where or how the limit is enforced, because the limit is checked on the saved text, not on the document state. It does mean that the document a joiner receives can be several times larger than its saved text, so after a long editing session a module whose text is close to the limit can have a document state above the 1 MiB frame cap. The 1 MiB default therefore stays provisional until the Sprint 6 T-21 decision and the US-31 final-host run.

## Final-Host Verification

The measurements above were taken on a development machine. US-31 repeated them on the final host (the deployed sync-service on the Azure VM, `main` at `9a973f6`) on 2026-12-03. The full table is in `docs/us31-final-host-latency.md`, and the raw files are in `docs/us31-final-host/2026-12-03/`.

Limit values in force on the final host: people per room **10**, modules per Open room **10**, saved-module size **1,048,576 bytes**. These are the defaults; no host value was changed.

| Scenario on the final host | Members | Modules | p95 Latency | NFR1 Target | Result |
|---|---:|---:|---:|---:|---|
| T1-P (Pair Room) | 10 | Not applicable | 52.19 ms | 200 ms | PASS |
| T1-O (Open Room) | 10 | 5 | 51.66 ms | 200 ms | PASS |
| T1-O, nine modules (nearest measurable case to ten) | 10 | 9 | 65.53 ms | 200 ms | PASS |
| T1-O, ten modules | 10 | 10 | Not measurable (no reader) | 200 ms | Ten modules created and approved |

- **People limit:** in every 10-user run, 10 people joined and the eleventh join was refused with `ROOM_FULL` (harness `room_full_check.status: "ENFORCED"`). `us63-room-limits.mjs` against the final host also passed: eleventh join refused, a reconnect from the same session accepted and counted once, and the Host returning with the owner token accepted.
- **Module count:** ten modules were requested and approved. `us63-room-limits.mjs` got `LIMIT_REACHED` on creation and on approval past ten, and the refused request stayed pending.
- **Module size:** `us63-module-size-limit.mjs` against the final host: a save of exactly 1,048,576 bytes was stored; one byte over was refused with `LIMIT_REACHED`, and the old version stayed.
- **Ten modules:** the harness gives each module to one user, so with ten modules and ten users nobody is left to read, and latency cannot be measured without changing the harness. Nine modules with nine typists met NFR1 (p95 65.53 ms), so the module-count default of 10 stays.

## Follow-ups (not blocking US-63)

- A T1-O run at ten modules, to confirm the provisional module-count default of 10. US-31 created and approved ten modules on the final host and measured nine (section "Final-Host Verification"). A latency figure at exactly ten modules and ten users needs a reader, which the unchanged harness does not have.
- T-21: when the Sprint 6 `gc` decision is made (`docs/decisions/t21-yjs-gc.md`), check the 1 MiB size default against the document-state growth T-21 measured.
- US-31: repeat these runs on the final deployment host. Done on 2026-12-03 (see "Final-Host Verification").
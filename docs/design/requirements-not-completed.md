# Requirements Not Completed: Limitations and Future Work

IT314 Software Engineering, Group 32.

| Item | Value |
|---|---|
| Project | CollabCode, repository `Yash-Oza-ui/collab-code-sandbox` |
| Prepared by | Femina Rathod, Group 32 |
| Code described | `main` at commit `096682f` (3 December 2026) |
| Requirement sources | `docs/IT314_Group32_Requirements_v2_Final.md` (FR, NFR, DR), `docs/IT314_Group32_Backlog_v2_Final.md` (US) |

We checked every FR, NFR and DR requirement in Requirements v2 and every active story in Backlog v2 against the code on `main`. Almost all of them are built. This document lists the few that are not built, the ones that work only in part, and the decisions or measurements that are still open, with the evidence we found and what we plan to do next.

File and line references are to the current `main` branch. "grep" means we searched `sync-service`, `execution-service`, `ai-ml-service` and `client/src` for the named text.

## 1. Not implemented

| ID | Requirement (short) | What is missing | Why | Planned approach |
|---|---|---|---|---|
| FR9.3 (US-27) | The Host can switch on join approval for a room. Instant join stays the default. | Only the server-side check exists: a join is refused with `APPROVAL_PENDING` when the flag is set (`RoomService.java:132`). Nothing can set the flag. `Room.setRequiresApproval` (`Room.java:140`) is called only when a room is reloaded from the database (`JpaRoomPersistence.java:374`). No controller has an endpoint for it, and grep finds no `APPROVAL_PENDING` or approval screen in `client/src`. There is also no way for the Host to approve or decline a waiting guest. | Medium priority. Instant join covered the demo needs, and the approval flow was not reached in the sprint plan. | Add a Host endpoint and a Settings toggle that set the flag, hold the waiting guest on the control socket, and send the Host an approve or decline prompt like the existing edit-access request. |

## 2. Partly implemented

| ID | Requirement (short) | What works today / what is missing | Why | Planned approach |
|---|---|---|---|---|
| FR9.1 (US-27) | The Host is notified each time someone joins. | Works: the server sends a `roster` message on every join, and the member list updates live for the Host (`RoomPage.tsx:1283`). Missing: there is no separate "X joined" notification. grep finds no join toast or banner in `client/src`. A Host who is not looking at the member list can miss a new joiner. | The live member list was treated as enough during the sprints. | Compare the old and new roster in the client and show a short "X joined" notice to the Host. |
| NFR4.1 (US-13) | Wall-clock time is limited to 5 s per run. | Works: Python runs are stopped at 5 s inside the container by `runner.py`. Missing: for C, C++, Java and JavaScript the run is only stopped after `wall-time-seconds` plus a 30 s start-up grace (`DockerRunner.java:431-434`, `CONTAINER_STARTUP_GRACE_SECONDS` at `DockerRunner.java:53`), because only Python gets the runner wrapper (`DockerRunner.java:377-384`). Listed as K2 in `docs/design/system-design.md` section 7.3. | The in-container timer was built for the Python image first and not copied to the other images in time. | Wrap the run command of the other images in `timeout` (or a small supervisor like `runner.py`) so every language stops at the configured limit. |
| FR6 (US-10) | Execution time and peak memory are captured for every run. | Works: time is measured for every language, with elapsed time used when no metrics file exists (`DockerRunner.java:449-451`). Missing: peak memory is reported as 0 for C, C++, Java and JavaScript, because only the Python image writes the metrics file (K2 in `docs/design/system-design.md`). | Same cause as the NFR4.1 row. | Read peak memory from the container cgroup (or `docker stats`) for all images, using the same supervisor as above. |
| FR30 (US-53) | The Open mode workspace shows who wrote which line, where feasible. | Works: in Open mode the relay tags each live edit with the sender's member id (`doc-update-author`, `DocumentHandler.java:387-395`), and the client marks lines with their author (`lineAttribution.ts`, used at `RoomPage.tsx:344`). Missing: only live edits made while you are connected are attributed. Older content, content from a snapshot and lines edited by several people show as unknown (`docs/decisions/us53-line-authors.md`, Closure). Pair mode has no line authors. | FR30 is Low priority and Provisional. The team chose a small, safe version (CR14). | Keep the current version, and after the final-host T1-O run decide whether to store authors on the server so they survive a reload. |
| FR38.1 (US-70) | Find an input that gives wrong output, crashes or times out. Wrong output is checked against a trusted reference solution when one is available. | Works: edge-case search for crashes and timeouts, and the reference comparison code in `ai-ml-service` (`failing_input.py:279-289`). Missing: no part of the system ever supplies a reference solution. `InternalRunRequest.reference_solution` (`InternalRunRequest.java:28`) is never set (grep finds no `setReference_solution` call), and the client has no field for it. So in practice only crashes and timeouts are found. | The requirement allows this case, and `docs/ai-ml-contract.md` (line 1317) records that the trusted source of a reference solution is still unresolved. | Let the Host attach a reference solution to the room, send it from execution-service with the internal token, and keep it out of every AI call. |
| FR40.3 (US-77) | Use the cheapest method first: cache, rules and statistics, a local model if one is available, then a paid model. | Works: the chain tries cache, then rules, then the paid model, and falls back with a message (`app/chain.py`). Missing: no local model is set up. `set_local_model_runner` (`chain.py:175`) is defined but never called outside tests, so the local-model step is always skipped. | The requirement says "if one is available", and we had no hardware or time to host one. | Plug a small self-hosted model into `set_local_model_runner` at start-up when a host has one, behind a config flag. |
| NFR14 (US-64, US-63) | Repeated-run features stay within a configurable aggregate time budget and a configurable number of runs per request. | Works: the per-request budget and run cap are enforced in execution-service (`RunBudgetFactory`, `app.execution.limits.aggregate-time-budget-ms` and `max-runs-per-request` in `application.yml`). Missing: the extra per-session limits in sync-service, `app.room.limits.aggregate-run-budget-ms` and `app.room.limits.max-runs-per-session` (sync-service `application.properties`, lines 59 and 63), are bound in `RoomLimitsProperties.java:39` and `:45` but read nowhere else (grep). `docs/host-config.md` lines 49 and 50 mark them as not started. | The per-request budget meets NFR14 as written. The per-session limit was an extra idea and was not reached. | Either enforce the two keys in the run path (count runs and time per session) or remove them from config and `host-config.md` so nobody relies on them. |

## 3. Open decisions and things not yet measured

| ID | Requirement (short) | What is open | Why | Planned approach |
|---|---|---|---|---|
| NFR2 (US-31) | A room supports up to 10 users without breaking NFR1, measured on development machines and then on the final host. | The T1-P, T1-A and T1-O runs exist only from a development laptop (`tests/load/results/*.json`, `"hostname"` at line 31 and the "Development-machine run" disclaimer at line 38). There are no final-host results in the repo, so NFR2 stays Provisional (CR03). | The final-host run is in Sprint 6 and was not completed before the deadline. | Run the T-22 harness with `--url` pointing at the deployed sync-service for all three variants at 2, 5 and 10 users, and commit the results. |
| NFR1 (US-06) | Edits reach other users within 200 ms at the 95th percentile under T1. | Met on the development machine (p95 at most 25.18 ms), but `docs/us06-edit-sync-latency.md` line 7 says NFR1 "remains UNVERIFIED" until the final-host run. | Depends on the NFR2 final-host run above. | Mark NFR1 verified only after the final-host run, plus a two-browser sample over the real network, as listed in section 3 of that file. |
| NFR13 (CR13) | The server checks write permission on every change. | The check is built and on in every load run. CR13 says NFR13 is not marked verified until NFR1 is met on the final host with checks on. | Same dependency as NFR1. | Close together with the NFR1 and NFR2 final-host run. |
| FR15 (US-30) | Execution history is deleted after a limited time. Proposed period about 24 hours. | The sweep is built and the period is configurable, with default 86400 s (sync-service `application.properties`, line 68). The period is still marked provisional (`docs/decisions/history-retention.md` line 5, `docs/host-config.md` line 51), so FR15 is still Provisional. | The team has not confirmed the period. The decision was planned for Sprint 6. | Confirm 24 hours (or a new value) in the decision record and mark FR15 Final. |
| DR3 (US-16) | Limits are read from configuration and set per deployment host. | All limits are config keys (`docs/host-config.md`). The values are placeholder defaults, and the file says final values are recorded only after the host is tested (line 4, line 106). No such record exists yet. This includes the Host-leaves timeout of FR31.2 (30000 ms, line 48). | Final values depend on the final-host load test. | After the NFR2 run, record the chosen values for the deployed host and mark DR3 Final. |
| NFR15 (US-63) | Limits on modules, module size and people, with values set from testing. | The limits are enforced. The module count (10) and module size (1 MiB) are still marked provisional (`docs/us63-limit-rationale.md` lines 35 and 36), because T1-O was measured at five modules and not on the final host. | Needs a ten-module T1-O run and the final-host run. | Run T1-O at ten modules on the final host and update the rationale with the final values. |
| FR30 (US-53, T-21) | Build or drop line authors (Sprint 6 decision). | `docs/decisions/us53-line-authors.md` records a BUILD decision, but its Closure section says the approval is "not independently verified" and asks for a fresh T1-O check. `docs/decisions/t21-yjs-gc.md` line 3 is still "Proposed". | Review steps were still in progress at the deadline. | Record the approval, rerun T1-O with attribution on, and change T-21 to Accepted. |

## 4. Removed by change request (not counted as missing)

These were removed on purpose in Requirements v2 (section 7.5) and Backlog v2 (section 3). They are not gaps.

| ID | Requirement (short) | Removed story |
|---|---|---|
| FR7.1 to FR7.3 | AI code review | US-18, US-19 |
| FR8.1, FR8.2 | Anomaly warning from a score | US-26 (FR37 slowdown detection is the replacement) |
| FR13.1, FR13.2 | AI explanation of any failed run | US-20 (narrowed to C and C++ in FR39, US-74) |
| NFR6 | Wait for retry-after on HTTP 429 | US-23 (FR40.5 fallback covers it) |
| NFR7.3 | Alert when the cap is reached | None (NFR7.4 alerts at 80 percent) |

Items in section 1.2 of Requirements v2, such as vote-to-run and GitHub push, were out of scope or deferred from the start, so they are not listed here.

## 5. Other known limits

While writing the System Design (section 7.3) we also found some hardening work that is not tied to one requirement row. We plan to do it after the course:

- **K1:** the run container has no CPU limit (`--cpus`). We plan to add one next to the memory and PID limits.
- **K3:** the compile container (C, C++, Java) does not drop Linux capabilities and does not set `no-new-privileges`, while the run container does (`DockerRunner.java:291-305`). We plan to use the same flags for both.
- **K4:** the `sanitizers` field of `RunSpec` is accepted but ignored. A sanitizer build always uses `-fsanitize=address,undefined` (`DockerRunner.java:876`). We plan to pass the chosen sanitizers through to the compile command.
- **K5:** calls from execution-service to ai-ml-service do not send `X-Internal-Token`, and `DELETE /v1/rooms/{room_id}/state` does not check it (`analyses.py:994`). We plan to send and check the token, as we already do for sync-service.

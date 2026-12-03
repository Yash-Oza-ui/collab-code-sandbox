# White-Box Unit Testing and Coverage Report: sync-service and execution-service

IT314 Software Engineering, Group 32 (CollabCode). Topic: unit testing (white-box coverage).

| Item | Value |
|---|---|
| Prepared by | Femina Rathod, Group 32 |
| Code measured | `main` at commit `246f547` (no source change in either service since `9a973f6`) |
| Services | `sync-service` (Spring Boot 3.2.5) and `execution-service` (Spring Boot 3.3.4) |
| Test framework | JUnit 5, AssertJ, Mockito, Spring Test (`spring-boot-starter-test`) |
| Coverage tool | JaCoCo 0.8.12 (Maven plugin, run from the command line) |
| JDK used for the run | Java 22.0.1, compiling for release 21 (`<java.version>21</java.version>`) |
| Database for sync-service tests | Embedded PostgreSQL 16.4 (zonky), started by the tests themselves |

## 1. Goal and approach

White-box (structural) testing designs tests from the code itself. For this report we:

1. Measured statement (line) and branch coverage of both services with the existing test suite (the "before" numbers).
2. Picked the methods that guard limits and permissions, drew their control-flow graphs (CFGs), computed the cyclomatic complexity V(G) and listed the basis paths.
3. Matched every basis path to a test. Where JaCoCo showed a branch outcome that no test reached, we wrote a new unit test for it.
4. Measured coverage again with the new tests (the "after" numbers).
5. Checked that the new tests can catch real faults by injecting five small faults (mutants) and running the tests against each one.

Every number in this report was produced by running the commands in section 9. The tables are generated from the JaCoCo XML reports, not typed by hand.

## 2. Coverage criteria used

| Criterion | Meaning | How it is measured here |
|---|---|---|
| Statement (line) coverage | Every executable line runs at least once | JaCoCo `LINE` counter |
| Branch (decision) coverage | Every outcome (true and false) of every decision is taken | JaCoCo `BRANCH` counter. JaCoCo counts each simple condition of `&&` and `\|\|` as its own two-way branch, so its branch coverage is also condition coverage |
| Condition coverage | Every simple condition inside a compound decision is both true and false | Condition tables in section 5 |
| Basis path coverage | A set of V(G) linearly independent paths through the CFG is executed | Path tables in section 5 |
| Cyclomatic complexity | V(G) = E - N + 2 = (number of decisions) + 1 for one CFG | Computed from our CFGs. JaCoCo's own complexity counter counts simple conditions, so it is higher for compound decisions |

In the CFGs, a diamond is a decision (with the source line), a green box is a statement block, a red box is an exit (return or throw) and the blue rounded boxes are entry and exit. A compound decision such as `a && b` is drawn as one diamond; its simple conditions are covered in the condition tables.

## 3. Overall coverage, before and after

| Service | Phase | Tests run (fail/err) | Line | Branch | Instruction | Method | Cyclomatic complexity covered |
|---|---|---|---|---|---|---|---|
| sync-service | before | 505 (0/0) | 4212/4951 (85.07%) | 1846/2764 (66.79%) | 19638/23120 (84.94%) | 782/861 (90.82%) | 1380/2245 (61.47%) |
| sync-service | after | 524 (0/0) | 4229/4951 (85.42%) | 1869/2764 (67.62%) | 19731/23120 (85.34%) | 782/861 (90.82%) | 1399/2245 (62.32%) |
| execution-service | before | 259 (0/0) | 2290/3151 (72.68%) | 909/1691 (53.76%) | 10159/14158 (71.75%) | 523/634 (82.49%) | 773/1490 (51.88%) |
| execution-service | after | 277 (0/0) | 2311/3151 (73.34%) | 927/1691 (54.82%) | 10243/14158 (72.35%) | 528/634 (83.28%) | 789/1490 (52.95%) |

"before" is the existing suite on `main`. "after" adds the 5 new test classes listed in section 7 (37 new test methods). No production code was changed.

**Note on execution-service.** Docker is not installed on the machine used for this measurement. Five Docker test classes (`DockerRunnerTest`, `DockerRunnerIsolationTest`, `DockerRunnerResourceLimitsTest`, `DockerRunnerBatchTest`, `RunControllerUS08DockerTest`, 43 test methods in total) check in `@BeforeAll` for a running Docker engine and the `collab-sandbox-python:0.2.0` runtime image, and are aborted by a JUnit assumption when either is missing, so surefire reports 0 tests for them. They are not in the test counts above and the code they exercise (mainly `DockerRunner`) shows as uncovered. The `spring-boot` job in `.github/workflows/ci.yml` runs `mvn verify` without building that image first, so these classes are expected to be skipped in CI as well. They start real containers, so they are integration tests rather than unit tests; running them needs Docker and `docker build -t collab-sandbox-python:0.2.0 execution-service/runtime-images/python`.

### 3.1 sync-service by package

| Package | Line before | Line after | Branch before | Branch after |
|---|---|---|---|---|
| `com.collabcode.syncservice` | 1/3 (33.33%) | 1/3 (33.33%) | no branches | no branches |
| `com.collabcode.syncservice.audit` | 33/35 (94.29%) | 33/35 (94.29%) | 14/18 (77.78%) | 14/18 (77.78%) |
| `com.collabcode.syncservice.config` | 45/49 (91.84%) | 45/49 (91.84%) | 2/6 (33.33%) | 2/6 (33.33%) |
| `com.collabcode.syncservice.controller` | 834/1056 (78.98%) | 834/1056 (78.98%) | 421/670 (62.84%) | 421/670 (62.84%) |
| `com.collabcode.syncservice.handler` | 481/680 (70.74%) | 494/680 (72.65%) | 246/398 (61.81%) | 260/398 (65.33%) |
| `com.collabcode.syncservice.internal` | 312/345 (90.43%) | 312/345 (90.43%) | 205/300 (68.33%) | 205/300 (68.33%) |
| `com.collabcode.syncservice.module` | 524/593 (88.36%) | 527/593 (88.87%) | 329/444 (74.10%) | 334/444 (75.23%) |
| `com.collabcode.syncservice.persistence` | 357/383 (93.21%) | 357/383 (93.21%) | 75/104 (72.12%) | 75/104 (72.12%) |
| `com.collabcode.syncservice.persistence.entity` | 195/222 (87.84%) | 195/222 (87.84%) | 3/26 (11.54%) | 3/26 (11.54%) |
| `com.collabcode.syncservice.platform.github` | 495/596 (83.05%) | 495/596 (83.05%) | 193/330 (58.48%) | 193/330 (58.48%) |
| `com.collabcode.syncservice.room` | 708/737 (96.07%) | 709/737 (96.20%) | 275/340 (80.88%) | 279/340 (82.06%) |
| `com.collabcode.syncservice.run` | 227/252 (90.08%) | 227/252 (90.08%) | 83/128 (64.84%) | 83/128 (64.84%) |

### 3.2 execution-service by package

| Package | Line before | Line after | Branch before | Branch after |
|---|---|---|---|---|
| `com.collabcode.execution` | 1/3 (33.33%) | 1/3 (33.33%) | no branches | no branches |
| `com.collabcode.execution.analysis` | 163/211 (77.25%) | 163/211 (77.25%) | 53/90 (58.89%) | 53/90 (58.89%) |
| `com.collabcode.execution.broadcast` | 39/108 (36.11%) | 39/108 (36.11%) | 9/28 (32.14%) | 9/28 (32.14%) |
| `com.collabcode.execution.budget` | 105/117 (89.74%) | 107/117 (91.45%) | 23/34 (67.65%) | 28/34 (82.35%) |
| `com.collabcode.execution.config` | 67/85 (78.82%) | 83/85 (97.65%) | 15/28 (53.57%) | 25/28 (89.29%) |
| `com.collabcode.execution.controller` | 641/727 (88.17%) | 641/727 (88.17%) | 326/530 (61.51%) | 326/530 (61.51%) |
| `com.collabcode.execution.exception` | 58/64 (90.62%) | 58/64 (90.62%) | 12/16 (75.00%) | 12/16 (75.00%) |
| `com.collabcode.execution.failure` | 156/190 (82.11%) | 156/190 (82.11%) | 100/158 (63.29%) | 100/158 (63.29%) |
| `com.collabcode.execution.lookup` | 20/75 (26.67%) | 20/75 (26.67%) | 1/42 (2.38%) | 1/42 (2.38%) |
| `com.collabcode.execution.model` | 216/254 (85.04%) | 216/254 (85.04%) | 14/26 (53.85%) | 14/26 (53.85%) |
| `com.collabcode.execution.permission` | 118/123 (95.93%) | 118/123 (95.93%) | 49/64 (76.56%) | 49/64 (76.56%) |
| `com.collabcode.execution.queue` | 32/32 (100.00%) | 32/32 (100.00%) | 6/6 (100.00%) | 6/6 (100.00%) |
| `com.collabcode.execution.runner` | 389/799 (48.69%) | 389/799 (48.69%) | 181/455 (39.78%) | 181/455 (39.78%) |
| `com.collabcode.execution.snapshot` | 176/220 (80.00%) | 176/220 (80.00%) | 78/126 (61.90%) | 78/126 (61.90%) |
| `com.collabcode.execution.store` | 87/119 (73.11%) | 90/119 (75.63%) | 29/72 (40.28%) | 32/72 (44.44%) |
| `com.collabcode.execution.util` | 22/24 (91.67%) | 22/24 (91.67%) | 13/16 (81.25%) | 13/16 (81.25%) |

## 4. Methods chosen for white-box analysis

We chose methods where a wrong branch is a real defect: a permission bypass, a limit that is not enforced, or a resource leak.

| # | Service | Method | Why it matters |
|---|---|---|---|
| 5.1 | sync | `RoomService.join(...)` | Room access, blocked users, unique names, room member limit (US-63) |
| 5.2 | sync | `ModuleService.saveModule(...)` | Write permission and module size limit (US-45, US-63, NFR15) |
| 5.3 | sync | `DocumentHandler.isDocumentChange(byte[])` | Decides which Yjs frames are edits (CR13, US-35) |
| 5.4 | sync | Edit-permission check in `DocumentHandler.handleBinaryMessage` | Drops edits from members without write access (CR13, V2.12) |
| 5.5 | execution | `RunQueueGate.run(...)` | The one queue limit for every run (FR16, US-11) |
| 5.6 | execution | `RunBudget.checkBudgetBeforeNextRun()` and `RunBudget.recordRun(...)` | Per-request run cap and time budget (NFR14, US-64) |
| 5.7 | execution | `RequestBodySizeLimitFilter.doFilterInternal(...)` | Request body size limit, HTTP 413 |

## 5. Analysis of each method

### 5.1 `RoomService.join(roomId, sessionId, displayName, ownerToken, requireHost)`

File: `sync-service/src/main/java/com/collabcode/syncservice/room/RoomService.java`, lines 88-144.

![CFG of RoomService.join](cfg/cfg-roomservice-join.svg)

**V(G)** = E - N + 2 = 27 - 20 + 2 = **9** (8 decisions D1-D8 + 1). JaCoCo counts 15 simple conditions here (30 branches), so its complexity for this method is 16.

**Basis paths and the tests that execute them**

| Path | Decisions taken | Expected result | Test |
|---|---|---|---|
| P1 | D1 T (room null) | `ROOM_CLOSED` | `RoomServiceJoinWhiteBoxTest.unknownRoom_isRefusedWithRoomClosed` (new) |
| P1' | D1 T (room closed) | `ROOM_CLOSED` | `RoomServiceJoinWhiteBoxTest.closedRoom_isRefusedWithRoomClosed_evenForHostToken` (new) |
| P2 | D1 F, D2 T | `USER_BLOCKED` | `RoomServiceBlockTest.removedSession_cannotRejoin_refusedUserBlocked` |
| P3 | D1-D2 F, D3 T | same member returned (reconnect) | `RoomServiceTest.sameSessionSameName_reconnectIsAccepted_notDuplicated` |
| P4 | D1-D3 F, D4 T | `HOST_NOT_PRESENT` | `RoomServiceTest.requireHost_pairRoomRefusesNewJoinerUntilHostJoins` |
| P5 | D1-D4 F, D5 T | `NAME_TAKEN` | `RoomServiceTest.duplicateName_fromDifferentSession_isRefused` |
| P6 | D1-D5 F, D6 T | `ROOM_FULL` | `RoomServiceTest.us63_limitTwo_acceptsTwo_thenRefusesThird_andAllowsReconnect` |
| P7 | D1-D6 F, D7 T | `APPROVAL_PENDING` | `RoomServiceTest.takenNameIsRejectedEvenWhenRoomRequiresApproval` |
| P8 | D1-D7 F, D8 T | joined as `HOST` | `RoomServiceTest.validOwnerToken_joinsAsHost` |
| P9 | D1-D7 F, D8 F | joined as `PARTICIPANT` | `RoomServiceTest.missingOrWrongToken_joinsAsParticipant` |

**Condition coverage of the compound decisions**

| Decision | Simple conditions | Cases needed | Covered by |
|---|---|---|---|
| D1 `room == null \|\| room.isClosed()` | null; not null and closed; not null and open | 3 | new tests (null, closed) and every successful join (open) |
| D4 `requireHost && PAIR && !owner && !hostPresent` | each condition false once while the earlier ones are true, plus all true | 5 | `requireHost_*` tests in `RoomServiceTest` (JaCoCo: all 8 branches of lines 110-111 covered before and after) |
| D6 `max > 0 && size >= max && !owner` | max = 0; size below max; owner at capacity; all true | 4 | `zeroMemberLimit_meansNoCap` (new), `memberCap_boundaryValues` (new), `us63_hostWithValidOwnerTokenCanReturnAtCapacity`, `us63_limitTwo_*` |

**Boundary values for the member limit (D6):** with a cap of 3, the 3rd join (size 2 < 3) is accepted and the 4th (size 3 == 3) is refused with `ROOM_FULL` (`memberCap_boundaryValues`).

**JaCoCo before and after**

| JaCoCo counter | Before | After |
|---|---|---|
| Lines | 26/26 (100.00%) | 26/26 (100.00%) |
| Branches | 27/30 (90.00%) | 29/30 (96.67%) |
| Instructions | 124/125 (99.20%) | 124/125 (99.20%) |
| Cyclomatic complexity (JaCoCo, paths covered) | 13/16 (81.25%) | 15/16 (93.75%) |

**Finding: one branch outcome is infeasible.** Line 137 is `boolean canRun = role != Role.OBSERVER;`. Line 136 only ever assigns `HOST` or `PARTICIPANT`, so `role != OBSERVER` is always true inside `join` and its false outcome can never run. This is why branch coverage of `join` stays one short of 100% after the new tests. It is not a missing test. The expression could be replaced by `true`, or left as a guard for a future observer join.

### 5.2 `ModuleService.saveModule(roomId, moduleId, caller, text)`

File: `sync-service/src/main/java/com/collabcode/syncservice/module/ModuleService.java`, lines 637-669.

![CFG of ModuleService.saveModule](cfg/cfg-moduleservice-savemodule.svg)

**V(G)** = 21 - 16 + 2 = **7** (6 decisions + 1). `requireOpenRoom` (line 638) can also throw `ROOM_NOT_FOUND` or `PAIR_MODE_NO_MODULES`; that exception edge belongs to the callee and is tested by `SaveModuleTest.missingModuleAndPairModeAreRefusedAndRoomDeleteClearsSavedVersions`.

| Path | Decisions taken | Expected result | Test |
|---|---|---|---|
| P1 | D1 T | `SESSION_NOT_FOUND` | `SaveModuleWhiteBoxTest.nullCaller_isRefused` (new) |
| P2 | D1 F, D2 T | `MODULE_NOT_FOUND` | `SaveModuleTest.missingModuleAndPairModeAreRefusedAndRoomDeleteClearsSavedVersions` |
| P3 | D1-D2 F, D3 T | `MODULE_PENDING` | `SaveModuleWhiteBoxTest.pendingModule_isRefused` (new) |
| P4 | D1-D3 F, D4 T | `NOT_MODULE_WRITER` | `SaveModuleTest.readerObserverAndHostWithoutWriteAccessAreRefused` |
| P5 | D1-D4 F, D5 T | `INVALID_REQUEST`, previous version kept | `SaveModuleWhiteBoxTest.nullText_isRefusedAndPreviousVersionKept` (new) |
| P6 | D1-D5 F, D6 T | `LIMIT_REACHED`, previous version kept | `SaveModuleTest.us63_saveAtTheLimitIsAcceptedAndOneByteOverIsRefusedLeavingPreviousVersion` |
| P7 | all F | new version saved | `SaveModuleTest.ownerAndWriterCanSaveAndVersionsRiseMonotonically` |

Condition coverage: D4 (`OBSERVER || !canEdit`) is covered for observer, non-writer participant and writer by `readerObserverAndHostWithoutWriteAccessAreRefused` and the writer tests. D6 (`max > 0 && bytes > max`) is covered for limit 0 (`zeroSizeLimit_meansNoLimit`, new), at the limit and one byte over (`us63_saveAtTheLimit...`) and for multi-byte UTF-8 text (`us63_sizeIsCountedInUtf8BytesNotCharacters`).

| JaCoCo counter | Before | After |
|---|---|---|
| Lines | 18/21 (85.71%) | 21/21 (100.00%) |
| Branches | 13/16 (81.25%) | 16/16 (100.00%) |
| Instructions | 90/105 (85.71%) | 105/105 (100.00%) |
| Cyclomatic complexity (JaCoCo, paths covered) | 6/9 (66.67%) | 9/9 (100.00%) |

The new tests also cover the two branch outcomes of `ModuleService.canEdit` that no test reached (null member, unknown module):

| JaCoCo counter | Before | After |
|---|---|---|
| Lines | 4/4 (100.00%) | 4/4 (100.00%) |
| Branches | 6/8 (75.00%) | 8/8 (100.00%) |
| Instructions | 24/24 (100.00%) | 24/24 (100.00%) |
| Cyclomatic complexity (JaCoCo, paths covered) | 3/5 (60.00%) | 5/5 (100.00%) |

### 5.3 `DocumentHandler.isDocumentChange(byte[] bytes)`

File: `sync-service/src/main/java/com/collabcode/syncservice/handler/DocumentHandler.java`, lines 473-485.

![CFG of DocumentHandler.isDocumentChange](cfg/cfg-documenthandler-isdocumentchange.svg)

**V(G)** = 12 - 10 + 2 = **4**. This method was already fully covered by `DocumentHandlerUnitTest`, so no new test was needed. It is included because it is the input to the edit-permission check (5.4) and shows full condition coverage.

| Path / condition case | Input frame | Result | Test in `DocumentHandlerUnitTest` |
|---|---|---|---|
| D1 T (null) | `null` | false | `nullFrame_isNotDocumentChange` |
| D1 T (empty) | `{}` | false | `emptyFrame_isNotDocumentChange` |
| D2 T (awareness) | `{1, ...}` | false | `awarenessFrame_isNotDocumentChange` |
| D2 T (query awareness) | `{3, ...}` | false | `queryAwarenessFrame_isNotDocumentChange` |
| D3 T, length < 2 | `{0}` | false | `singleByteFrame_isNotDocumentChange` |
| D3 T, step-1 | `{0, 0, ...}` | false | `step1_isNotDocumentChange` |
| D3 T, step-2 / update | `{0, 1, ...}`, `{0, 2, ...}` | true | `step2_isDocumentChange`, `update_isDocumentChange` |
| D3 F (any other type) | `{2, ...}` and others | true | `unknownMessageType_isTreatedAsPossibleChange` |

| JaCoCo counter | Before | After |
|---|---|---|
| Lines | 8/8 (100.00%) | 8/8 (100.00%) |
| Branches | 14/14 (100.00%) | 14/14 (100.00%) |
| Instructions | 35/35 (100.00%) | 35/35 (100.00%) |
| Cyclomatic complexity (JaCoCo, paths covered) | 8/8 (100.00%) | 8/8 (100.00%) |

### 5.4 Edit-permission check in `DocumentHandler.handleBinaryMessage`

File: `sync-service/src/main/java/com/collabcode/syncservice/handler/DocumentHandler.java`, lines 340-364. The fragment decides whether a binary Yjs frame from a member is relayed or dropped with an `edit-rejected` message on the member's control socket.

![CFG of the edit-permission check](cfg/cfg-documenthandler-editcheck.svg)

**V(G)** = 19 - 15 + 2 = **6** (decisions D1-D5 + 1). Before this work the check was exercised only by the socket-level integration tests (such as `SocketsAndEditCheckIntegrationTest`). `Us03RegressionTest` calls `handleBinaryMessage` directly, but only with awareness frames, which take the D1 false edge and skip the check. JaCoCo showed that 5 of the 22 branch outcomes in lines 340-353 were never taken, one at each of lines 340, 345, 347, 351 and 353. These are the simple conditions that are false only in unusual cases: the check switched off by the load-test profile, a room that is no longer in the store, and a session that is not on the roster. The new class `DocumentHandlerEditCheckWhiteBoxTest` calls `handleBinaryMessage` directly with real in-memory services and mocked WebSocket sessions, so each path can be checked exactly: whether the peer received the frame, and which `reason` the control socket received.

| Path | Decisions taken | Situation | Expected | Test (all new, in `DocumentHandlerEditCheckWhiteBoxTest`) |
|---|---|---|---|---|
| P1 | D1 F (check disabled) | load-test profile, non-editor sends an update | relayed | `editCheckDisabled_relaysUpdateFromNonEditor` |
| P2 | D1 F (not a change) | non-editor sends a step-1 frame | relayed | `readOnlyFrame_isNotChecked` |
| P3 | D1 T, D2 F, D3 F | Pair room, member with edit access | relayed | `pairEditor_isRelayed` |
| P4 | D1 T, D2 F, D3 T, D4 F, D5 F | Pair room, member without edit access | `no_edit_access` | `pairNonEditor_isRejectedWithNoEditAccess` |
| P5 | D1 T, D2 T, D3 F | Open room, module owner | relayed | `openModuleWriter_isRelayed` |
| P6 | D1 T, D2 T, D3 T, D4 F, D5 T | Open room, participant who is not a writer | `not_module_writer` | `openNonWriter_isRejectedWithNotModuleWriter` |
| P7 | D1 T, D2 T, D3 T, D4 T | Open room, observer | `observer` | `openObserver_isRejectedWithObserver` |
| P8 | D2 F and D5 F through `room == null` | room no longer in the store, unknown session | `no_edit_access` | `unknownRoomAndSession_isRejectedWithNoEditAccess` |
| P9 | D4 F through `member == null` | Open room, session not on the roster | `not_module_writer` | `openRoomUnknownSession_isRejectedWithNotModuleWriter` |

P1-P7 are the 6 basis paths plus one extra (P2 takes the same D1 F edge as P1 but through the other simple condition). P8 and P9 add the simple-condition cases needed for full condition coverage.

| JaCoCo counter | Before | After |
|---|---|---|
| Branches in lines 340-353 | 17/22 (77.27%) | 22/22 (100.00%) |

The rest of `handleBinaryMessage` (frame-size limit, awareness sanitising, US-53 author frames) is outside this analysis; its overall numbers are:

| JaCoCo counter | Before | After |
|---|---|---|
| Lines | 49/73 (67.12%) | 62/73 (84.93%) |
| Branches | 49/78 (62.82%) | 63/78 (80.77%) |
| Instructions | 244/366 (66.67%) | 320/366 (87.43%) |
| Cyclomatic complexity (JaCoCo, paths covered) | 17/40 (42.50%) | 27/40 (67.50%) |

### 5.5 `RunQueueGate.run(requestId, work)`

File: `execution-service/src/main/java/com/collabcode/execution/queue/RunQueueGate.java`, lines 59-69.

![CFG of RunQueueGate.run](cfg/cfg-runqueuegate-run.svg)

**V(G)** = 6 - 6 + 2 = **2**. Both paths and the exception path were already tested:

| Path | Situation | Expected | Test in `RunQueueGateTest` |
|---|---|---|---|
| P1 | D1 T: no free slot | `QueueFullException`, `work` not called | `run_whenFull_refusesAndDoesNotCallWork` |
| P2 | D1 F: slot free | `work` runs, slot released | `run_whenSlotFree_executesWork` |
| P2 with exception | `work` throws | `finally` still releases the slot | `run_whenWorkThrows_slotIsReleased` |

Boundary: with a limit of 2, two runs are accepted at once and the third is refused (`run_limitOfTwo_allowsTwoRefusesThird`). The constructor's two guards (limit < 1, retry-after < 1) are covered by `constructor_rejectsLimitBelowOne` and `constructor_rejectsRetryAfterBelowOne`.

| JaCoCo counter | Before | After |
|---|---|---|
| Lines | 5/5 (100.00%) | 5/5 (100.00%) |
| Branches | 2/2 (100.00%) | 2/2 (100.00%) |
| Instructions | 28/28 (100.00%) | 28/28 (100.00%) |
| Cyclomatic complexity (JaCoCo, paths covered) | 2/2 (100.00%) | 2/2 (100.00%) |

### 5.6 `RunBudget.checkBudgetBeforeNextRun()` and `RunBudget.recordRun(result, wallElapsedMs)`

File: `execution-service/src/main/java/com/collabcode/execution/budget/RunBudget.java`, lines 126-178.

![CFG of RunBudget.checkBudgetBeforeNextRun](cfg/cfg-runbudget-checkbudget.svg)

`checkBudgetBeforeNextRun`: **V(G)** = 7 - 6 + 2 = **3**.

| Path | Situation | Expected | Test |
|---|---|---|---|
| P1 | D1 T: runs completed == cap | `MAX_RUNS_PER_REQUEST` | `RunBudgetTest.execute_whenRunCapReached_refusesNextRunAndPreservesPriorRuns` |
| P2 | D1 F, D2 T: time used >= budget | `AGGREGATE_TIME_BUDGET` | `RunBudgetTest.execute_whenAggregateTimeBudgetReached_refusesNextRunAndPreservesPriorRuns` |
| P3 | both F | run allowed | `RunBudgetTest.execute_withinLimits_completesAllRuns` |
| boundary | time used exactly == budget (100 of 100 ms) | refused | `RunBudgetRecordRunWhiteBoxTest.totalExactlyAtBudget_refusesNextRun` (new) |
| order | both limits reached | run cap reported first | `RunBudgetRecordRunWhiteBoxTest.runCapCheckedFirst` (new) |

| JaCoCo counter | Before | After |
|---|---|---|
| Lines | 13/13 (100.00%) | 13/13 (100.00%) |
| Branches | 4/4 (100.00%) | 4/4 (100.00%) |
| Instructions | 121/121 (100.00%) | 121/121 (100.00%) |
| Cyclomatic complexity (JaCoCo, paths covered) | 3/3 (100.00%) | 3/3 (100.00%) |

![CFG of RunBudget.recordRun](cfg/cfg-runbudget-recordrun.svg)

`recordRun`: **V(G)** = 12 - 10 + 2 = **4**, so a basis set has 4 paths. Starting from the baseline path D1 T, D2 T, D3 T and flipping one decision at a time gives:

| Basis path | D1 `result != null` | D2 `compile != null && compile > 0` | D3 `result != null` | Feasible? | Test (new, in `RunBudgetRecordRunWhiteBoxTest`) |
|---|---|---|---|---|---|
| B1 (baseline) | T | T | T | yes | `positiveCompileTime_isAdded` |
| B2 (flip D1) | F | - | F | yes | `nullResult_countsRunWithWallTimeOnly` |
| B3 (flip D2) | T | F | T | yes | `nullCompileTime_isIgnored`, `zeroCompileTime_isIgnored` |
| B4 (flip D3) | T | T | F | **no** | none possible |

**Finding: infeasible path.** D1 and D3 test the same value (`result != null`) and nothing changes `result` in between, so D3 always equals D1. B4 (and also "D1 F, D3 T") can never run. Three feasible paths already take every branch outcome, which is why branch coverage reaches 100% while only 3 of the 4 basis paths are executable. This is a standard limit of path coverage: V(G) is an upper bound on the independent paths, not a promise that all of them are feasible.

| JaCoCo counter | Before | After |
|---|---|---|
| Lines | 11/11 (100.00%) | 11/11 (100.00%) |
| Branches | 5/8 (62.50%) | 8/8 (100.00%) |
| Instructions | 48/48 (100.00%) | 48/48 (100.00%) |
| Cyclomatic complexity (JaCoCo, paths covered) | 2/5 (40.00%) | 5/5 (100.00%) |

### 5.7 `RequestBodySizeLimitFilter.doFilterInternal(...)`

File: `execution-service/src/main/java/com/collabcode/execution/config/RequestBodySizeLimitFilter.java`, lines 34-104.

![CFG of RequestBodySizeLimitFilter.doFilterInternal](cfg/cfg-requestbodysizelimitfilter.svg)

**V(G)** = 9 - 8 + 2 = **3**.

**Finding: the 413 path was never tested.** In the "before" run JaCoCo marked lines 55-62 (writing the HTTP 413 response) as never executed, together with the invalid-limit guard (line 44) and the `isFinished`, `isReady` and `setReadListener` methods of the wrapped input stream (lines 78-97). The existing controller tests send bodies under the limit, so the filter that enforces the limit had no test for the case it exists for. The new class `RequestBodySizeLimitFilterWhiteBoxTest` uses Spring's `MockHttpServletRequest`, `MockHttpServletResponse` and `MockFilterChain`:

| Path / case | Input | Expected | Test (all new) |
|---|---|---|---|
| P1, D1 T (max <= 0) | limit 0 | `IllegalStateException`, chain not called | `zeroLimit_isRejectedAsMisconfiguration` |
| P1, D1 T (max >= Integer.MAX_VALUE) | limit 2147483647 | `IllegalStateException` | `hugeLimit_isRejectedAsMisconfiguration` |
| P2, D2 T (body > max) | 101 bytes, limit 100 | 413 with the JSON error body, chain not called | `bodyOneByteOverLimit_gets413` |
| P2, D2 T (body > max, no Content-Length) | 101 bytes sent chunked (length -1), limit 100 | 413 | `chunkedBodyOverLimit_gets413` |
| P2, D2 T (Content-Length > max) | header says 5000, 10 bytes sent | 413 | `declaredContentLengthOverLimit_gets413` |
| P3, D2 F (boundary) | exactly 100 bytes, limit 100 | passed on, controller reads the same 100 bytes | `bodyExactlyAtLimit_isPassedOnUnchanged` |
| `shouldNotFilter` | GET `/v1/runs`, POST `/v1/analyses`, POST `/v1/runs/abc` with 500 bytes | not checked, original request passed on | `otherMethodsAndPaths_areNotChecked` |
| wrapped stream `setReadListener` | listener drains / does not drain / empty body / listener throws | data+all-read / data / all-read / onError | 4 `readListener_*` tests |

Boundary value analysis on the limit: 100 bytes (== max) is accepted and 101 bytes (max + 1) is refused.

**MC/DC for D2** (`A || B` with A = `body.length > max`, B = `contentLength > max`). Plain condition coverage is met as soon as A and B are each true once and false once, but that does not prove each condition matters. Modified condition/decision coverage (MC/DC) also needs, for each condition, two cases that differ only in that condition and give different results:

| Case | A | B | D2 | Test |
|---|---|---|---|---|
| 1 | T | F | T | `chunkedBodyOverLimit_gets413` |
| 2 | F | T | T | `declaredContentLengthOverLimit_gets413` |
| 3 | F | F | F | `bodyExactlyAtLimit_isPassedOnUnchanged` |
| (4) | T | T | T | `bodyOneByteOverLimit_gets413` |

Cases 1 and 3 show that A alone changes the result; cases 2 and 3 show the same for B. Case 4 alone shows neither: in it B is also true, so the result does not depend on A. Section 6 shows this gap in practice.

| JaCoCo counter | Before | After |
|---|---|---|
| Lines | 9/15 (60.00%) | 15/15 (100.00%) |
| Branches | 4/8 (50.00%) | 8/8 (100.00%) |
| Instructions | 43/63 (68.25%) | 63/63 (100.00%) |
| Cyclomatic complexity (JaCoCo, paths covered) | 1/5 (20.00%) | 5/5 (100.00%) |

## 6. Fault injection check (mutation testing by hand)

High coverage only shows that code ran, not that a test would notice a bug. To check the new tests, we changed one line of production code at a time in a scratch copy, ran only the matching new test class, and restored the line. A mutant is "killed" when at least one test fails.

| Mutant | Change (file:line) | Test class run (tests) | Failed tests | Result |
|---|---|---|---|---|
| M1 | `if (!canEdit)` -> `if (false)` (edit check bypassed)<br>`DocumentHandler.java:348` | `DocumentHandlerEditCheckWhiteBoxTest` (9) | `unknownRoomAndSession_isRejectedWithNoEditAccess`, `pairNonEditor_isRejectedWithNoEditAccess`, `openRoomUnknownSession_isRejectedWithNotModuleWriter`, `openNonWriter_isRejectedWithNotModuleWriter`, `openObserver_isRejectedWithObserver` | killed |
| M2 | `if (module.pending())` -> `if (false)`<br>`ModuleService.java:646` | `SaveModuleWhiteBoxTest` (5) | `pendingModule_isRefused` | killed |
| M3 | `maxMembersPerRoom > 0` -> `maxMembersPerRoom >= 0`<br>`RoomService.java:124` | `RoomServiceJoinWhiteBoxTest` (5) | `zeroMemberLimit_meansNoCap` | killed |
| M4 | `body.length > maxBytes` -> `body.length > maxBytes + 1`<br>`RequestBodySizeLimitFilter.java:53` | `RequestBodySizeLimitFilterWhiteBoxTest` (11) | `chunkedBodyOverLimit_gets413` | killed |
| M5 | `reportedMs += result.getCompileTimeMs()` -> `reportedMs += 0.0`<br>`RunBudget.java:168` | `RunBudgetRecordRunWhiteBoxTest` (7) | `positiveCompileTime_isAdded` | killed |

**M4 survived the first version of the tests.** At first `RequestBodySizeLimitFilterWhiteBoxTest` sent the 101-byte body with a correct Content-Length of 101, so condition B (`contentLength > max`) was true as well and returned 413 even with the broken condition A. The test had branch and condition coverage of line 53 but not MC/DC. We added `chunkedBodyOverLimit_gets413`, which sends the body with no Content-Length (`-1`, as with chunked transfer encoding); with it the mutant is killed. The table above is the final run, after that test was added. A sixth candidate, changing `compileTimeMs > 0.0` to `compileTimeMs >= 0.0` in line 167, is an **equivalent mutant**: it only adds 0.0, which changes nothing, so no test can kill it. We left it out of the table.

## 7. New test files

All new tests are plain unit tests (no Spring context, no database, no Docker). In the final run each new test class finished in under 0.3 seconds (surefire times).

| File | Tests | Covers |
|---|---|---|
| `sync-service/src/test/java/com/collabcode/syncservice/handler/DocumentHandlerEditCheckWhiteBoxTest.java` | 9 | 5.4 |
| `sync-service/src/test/java/com/collabcode/syncservice/room/RoomServiceJoinWhiteBoxTest.java` | 5 | 5.1 |
| `sync-service/src/test/java/com/collabcode/syncservice/module/SaveModuleWhiteBoxTest.java` | 5 | 5.2 |
| `execution-service/src/test/java/com/collabcode/execution/config/RequestBodySizeLimitFilterWhiteBoxTest.java` | 11 | 5.7 |
| `execution-service/src/test/java/com/collabcode/execution/budget/RunBudgetRecordRunWhiteBoxTest.java` | 7 | 5.6 |

## 8. Findings and remaining gaps

1. **Untested 413 path (fixed by tests).** No test reached the HTTP 413 response of `RequestBodySizeLimitFilter` (section 5.7).
2. **Infeasible branch** at `RoomService.java` line 137 (`role != Role.OBSERVER` is always true in `join`). It keeps `join` one branch short of 100%.
3. **Infeasible basis path** in `RunBudget.recordRun`: V(G) = 4 but only 3 paths can run, because D1 and D3 test the same value.
4. **Edit-permission check** was exercised only through socket-level integration tests; it now has one unit test per path, including the load-test switch.
5. **Lowest covered areas** (from section 3), as candidates for the next round of tests:
   - `execution.runner`: `DockerRunner` (383 of 639 lines not covered after this work), whose tests need Docker and the runtime image (section 3).
   - `execution.broadcast`: `RoomBroadcastService` (69 of 108 lines not covered); most controller tests replace it with a Mockito mock.
   - `execution.lookup`: `HttpWorkspaceModuleLookup` has no unit test.
   - `syncservice.persistence.entity`: the `equals` methods of the JPA composite-key classes (`MemberKey`, `ModuleWriterKey`, `RunSavedVersionKey`, `ModuleKey`).
   - `syncservice.handler`, `syncservice.controller` and `syncservice.platform.github`: branch coverage between 58% and 63% before this work.

## 9. How to reproduce

JaCoCo is not in either `pom.xml`, so it is called by its full plugin name. Run from the repository root (PowerShell). The HTML report is written to `target/site/jacoco/index.html`.

sync-service:

```powershell
cd sync-service; mvn org.jacoco:jacoco-maven-plugin:0.8.12:prepare-agent test org.jacoco:jacoco-maven-plugin:0.8.12:report; cd ..
```

execution-service sets a fixed `<argLine>` for surefire, which replaces the JaCoCo agent that `prepare-agent` puts in the `argLine` property. For the coverage run we used a copy of the pom whose surefire line is `<argLine>@{argLine} -Dnet.bytebuddy.experimental=true</argLine>` (the committed `pom.xml` is unchanged):

```powershell
cd execution-service; (Get-Content pom.xml) -replace '<argLine>-Dnet.bytebuddy','<argLine>@{argLine} -Dnet.bytebuddy' | Set-Content pom-coverage.xml; mvn -f pom-coverage.xml org.jacoco:jacoco-maven-plugin:0.8.12:prepare-agent test org.jacoco:jacoco-maven-plugin:0.8.12:report; Remove-Item pom-coverage.xml; cd ..
```

Only the new tests:

```powershell
cd sync-service; mvn test "-Dtest=*WhiteBoxTest"; cd ..
```

```powershell
cd execution-service; mvn test "-Dtest=*WhiteBoxTest"; cd ..
```

The CSV summaries of the four JaCoCo runs are in `docs/testing/jacoco-summary/`.

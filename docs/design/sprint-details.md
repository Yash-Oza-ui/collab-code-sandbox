# Sprint Details: CollabCode (collaborative code sandbox)

IT314 Software Engineering, Group 32.

| Item | Value |
|---|---|
| Project | CollabCode, repository `Yash-Oza-ui/collab-code-sandbox` |
| Prepared by | Femina Rathod, Group 32 |
| Code described | `main` at commit `096682f` (3 December 2026) |
| Plans used | `docs/IT314_Group32_FR_NFR_DR_EPICs_Sprints_REV.md` section 5 (Sprint 1), `docs/IT314_Group32_Backlog_v2_Final.md` section 9 (Sprints 2 to 6) |

We worked in six sprints. Sprint 1 followed the first plan, which started on 1 October. After the change request CHG-01 we wrote Backlog version 2, which re-planned the rest of the work as Sprints 2 to 6.

For every sprint this document gives the goal, the stories and tasks, some of the pull requests that delivered them, one class diagram and one sequence diagram. The class diagram shows only the main classes that the sprint added or changed. The sequence diagram shows the main flow that the sprint made work. All names in the diagrams are real class, method and endpoint names from the code. The line numbers in the captions point to the current code on `main`, so a method may look a little different from how it looked at the end of that sprint.

| Sprint | Name |
|---|---|
| Sprint 1 | Service scaffolding, EPIC 1 and EPIC 2 basics |
| Sprint 2 | Re-plan sprint: carry-over and foundations |
| Sprint 3 | Execution core and Pair mode enforcement |
| Sprint 4 | Pair mode complete, workspace begins, analyses core |
| Sprint 5 | Open mode runs and room lifecycle |
| Sprint 6 | Stabilisation |

## Sprint 1: Service scaffolding, EPIC 1 and EPIC 2 basics

- Goal: Set up the four service folders, the CI build and secret scanning. Get the first pieces of the editor (EPIC 1) and the execution engine (EPIC 2) working, with the API contracts written down.
- Stories and tasks (version 1 plan, Sprint 1 started on 1 October):
  - Service scaffolding for client, sync-service, execution-service and ai-ml-service.
  - EPIC 1 basics: FR1 (create a room), FR2 (merge edits), FR14 (display name).
  - Owner identity that survives a refresh: FR9.5.
  - EPIC 2 basics: FR4.1 (run request), FR4.2 (stdout and stderr), FR4.5 (result shown to everyone), FR5 (Docker per run).
  - CI, secret scanning and review rules: NFR10 (US-32), NFR11 (US-33).
  - Integration-test skeleton (T-08) and API contracts (T-06), including the contract between execution-service and ai-ml-service.
  - Category C prep: synthetic dataset for the anomaly model.
  - What git shows was really merged: the first Yjs relay in sync-service, the execution-service scaffold with limits and the `POST /v1/runs` endpoint, the US-08 run endpoint with a stub runner and room broadcast, ai-ml-service request logging (part of US-25), runtime images (T-14), the LLM explanation prototype (T-16), CI and gitleaks.
- Delivered in: PR #27 (gitleaks, US-32, 11 Oct), PR #28 (CI, 11 Oct), PR #29 (integration skeleton, T-08, 12 Oct), PR #31 and PR #49 (service contracts, T-06, 12 and 13 Oct), PR #43 (synthetic dataset, 12 Oct), PR #45 (LLM prototype, T-16, 12 Oct), PR #52 (runtime images, T-14, 25 Oct), PR #35 (sync relay, 26 Oct), PR #36 (execution scaffold, 26 Oct), PR #46 (client Yjs doc, 26 Oct), PR #48 (US-08 run endpoint, 29 Oct), PR #44 (ai-ml-service logging, 29 Oct).

```mermaid
classDiagram
    direction LR
    class RelayHandler {
        +afterConnectionEstablished(session)
        #handleBinaryMessage(session, message)
        -sendBinaryBytes(target, bytes)
    }
    class RoomRegistry {
        +add(roomId, session)
        +remove(session)
        +getOthers(roomId, sender) List~WebSocketSession~
        +getAll(roomId) List~WebSocketSession~
    }
    class InternalMessageController {
        <<RestController /internal>>
        +broadcast(roomId, token, request) ResponseEntity
    }
    class RunController {
        <<RestController /v1>>
        +run(RunRequest) ResponseEntity
    }
    class RunRequest {
        -String request_id
        -String room_id
        -String language
        -String stdin
    }
    class CodeRunner {
        <<interface>>
        +execute(RunSpec) ExecutionResult
    }
    class FakeCodeRunner {
        +execute(RunSpec) ExecutionResult
    }
    class ExecutionResult {
        -String stdout
        -String stderr
        -int exitCode
        -boolean timedOut
    }
    class RoomBroadcastService {
        +broadcast(roomId, sessionId, RunResponse)
        +buildPayload(RunResponse, sessionId) Map
    }
    class ExecutionLimitsProperties {
        -int wallTimeSeconds
        -int memoryMb
        -int pidsLimit
        -long maxOutputBytes
    }
    RelayHandler --> RoomRegistry
    InternalMessageController --> RoomRegistry
    RunController ..> RunRequest
    RunController --> CodeRunner
    CodeRunner <|.. FakeCodeRunner
    CodeRunner ..> ExecutionResult
    RunController --> RoomBroadcastService
    RoomBroadcastService ..> InternalMessageController : HTTP POST
```
*Figure 1.1. Sprint 1 classes: the first edit relay in sync-service and the run endpoint with a stub runner in execution-service.*

Note: in Sprint 1 `CodeRunner.execute` took language, code and stdin. T-19 in Sprint 2 changed it to take a `RunSpec`, which is what the code has now. `RelayHandler` is still in the code but is no longer registered; Sprint 2 replaced it with `ControlHandler` and `DocumentHandler`.

```mermaid
sequenceDiagram
    autonumber
    participant A as Browser A
    participant B as Browser B
    participant RH as RelayHandler
    participant RR as RoomRegistry
    participant RC as RunController
    participant FR as FakeCodeRunner
    participant BS as RoomBroadcastService
    participant IM as InternalMessageController
    A->>RH: open socket /ws/rooms/roomId?session_id=...
    RH->>RR: add(roomId, session)
    A->>RH: binary Yjs update
    RH->>RR: getOthers(roomId, session)
    RH-->>B: same binary frame
    A->>RC: POST /v1/runs
    RC->>FR: execute(RunSpec)
    FR-->>RC: ExecutionResult (stub output)
    RC->>BS: broadcast(roomId, sessionId, response)
    BS->>IM: POST /internal/rooms/roomId/messages
    IM->>RR: getAll(roomId)
    IM-->>B: run-result
    RC-->>A: 200 RunResponse
```
*Figure 1.2. Sprint 1 flow: a Yjs update is relayed to the other browser, and a stub run result is sent to everyone in the room. Code: `RelayHandler.handleBinaryMessage` (`RelayHandler.java:144`), `RunController.run` (`RunController.java:111`), `RoomBroadcastService.broadcast` (`RoomBroadcastService.java:72`), `InternalMessageController.broadcast` (`InternalMessageController.java:292`).*

Not delivered in this sprint: FR1 room creation (US-01), FR14 display name (US-05), FR9.5 owner token (T-10), FR5 Docker isolation (US-09, PR #40) and NFR11 review rules (US-33). FR2 (US-02) and US-08 were only partly done. All of these moved to Sprint 2.

## Sprint 2: Re-plan sprint: carry-over and foundations

- Goal: Clear the carry-over from the old Sprint 1, publish the version 2 contracts, land the one-spec runner and the Docker isolation, and put the room, role and permission model in place. The AI/ML team builds the parts that need no sandbox (contract, consent, logging, caching, rules, counters).
- Stories and tasks:
  - T-17 Service contracts version 2, T-23 Architecture decision record: two room modes, T-25 Requirements, Backlog and source documents into docs/, labels.
  - T-19 One spec object for the runner, T-20 Room, role and permission model, T-18 AI/ML contract version 2.
  - US-33 Reviewed and build-checked merges, US-01 Create a room and share a join link, US-02 Merge simultaneous edits safely, US-05 Display name on joining.
  - T-11 Client run panel, T-10 Host identity (owner token), US-27 Basic participant and Host controls, T-08 Integration skeleton wired into CI.
  - US-08 Run code and see the result, US-09 Isolate every run in a temporary Docker container, US-11 Clear message when the system is busy, US-15 Self-managed Docker execution.
  - US-17 AI consent before code leaves the sandbox, US-25 AI/ML calls logged, US-22 AI requests controlled, US-67 Look for slow patterns with rules first, US-75 Count AI usage, US-76 Send only the relevant code.
- Delivered in: PR #79 and PR #83 (T-17, 1 and 2 Nov), PR #78 (T-23, 3 Nov), PR #77 (T-25, 2 Nov), PR #88 (T-20 room and role model, 3 Nov), PR #89 (T-10, 3 Nov), PR #90 (US-11, 3 Nov), PR #91 (US-27 server, 3 Nov), PR #85 (US-17, 7 Nov), PR #100 (US-01, 12 Nov), PR #94 (US-25, 12 Nov), PR #93 (T-20 sockets and edit check, 13 Nov), PR #106 (US-02, 14 Nov), PR #103 (US-22, 14 Nov), PR #87 (US-05, 14 Nov), PR #86 (T-19, 15 Nov), PR #109 (T-11, 15 Nov), PR #107 (US-67, 16 Nov), PR #40 (US-09, 17 Nov), PR #114 (US-08 runner hookup, 17 Nov), PR #115 (US-15, 17 Nov).

```mermaid
classDiagram
    direction LR
    class RoomController {
        <<RestController /v1>>
        +createRoom(CreateRoomRequest) ResponseEntity
    }
    class Room {
        -String roomId
        -RoomMode mode
        -String preset
        -String ownerTokenHash
        -Map members
    }
    class Member {
        -String memberId
        -String displayName
        -Role role
        -boolean canEdit
        -boolean canRun
    }
    class OwnerTokens {
        <<utility>>
        +generate()$ String
        +hash(token)$ String
        +matches(token, storedHash)$ boolean
    }
    class RoomService {
        +join(roomId, sessionId, displayName, ownerToken, requireHost) JoinOutcome
        +findMemberBySession(roomId, sessionId) Member
        +changeRole(roomId, memberId, newRole) Member
    }
    class ControlHandler {
        +afterConnectionEstablished(session)
        -handleJoin(session, roomId, rawText)
        +broadcastRoster(roomId)
    }
    class DocumentHandler {
        #handleBinaryMessage(session, message)
        +isDocumentChange(bytes)$ boolean
    }
    class RunSpec {
        -String language
        -List~RunFile~ files
        -String entry
        -String stdin
    }
    class DockerRunner {
        +execute(RunSpec) ExecutionResult
    }
    class RunQueueGate {
        +run(requestId, work) T
        +inFlight() int
    }
    RoomController ..> Room : creates
    RoomController ..> OwnerTokens
    Room "1" *-- "0..*" Member : members
    RoomService ..> Room
    RoomService ..> OwnerTokens
    ControlHandler --> RoomService
    DocumentHandler --> RoomService
    DockerRunner ..> RunSpec
```
*Figure 2.1. Sprint 2 classes: room, member and owner token model, the two socket handlers, the run spec, the Docker runner and the queue gate.*

The AI/ML items of this sprint (US-17, US-22, US-25, US-67, US-75, US-76) are Python modules in ai-ml-service, for example `call_llm_with_consent` in `client.py`, `UsageTracker` in `counters.py` and `RoomRateLimiter` in `limiter.py`. They are not drawn here to keep the figure small.

```mermaid
sequenceDiagram
    autonumber
    participant A as Host browser
    participant B as Second browser
    participant RC as RoomController
    participant CH as ControlHandler
    participant RS as RoomService
    participant DH as DocumentHandler
    participant RR as RoomRegistry
    A->>RC: POST /v1/rooms (mode, preset)
    RC->>RC: RoomIds.generate and OwnerTokens.generate
    RC-->>A: 201 room_id, owner_token
    A->>CH: join (display_name, owner_token)
    CH->>RS: join(roomId, sessionId, name, ownerToken, true)
    RS-->>CH: JoinOutcome.joined(member) as HOST
    CH-->>A: joined
    B->>CH: join (display_name)
    CH-->>A: roster
    A->>DH: binary Yjs update on /docs/docId
    DH->>DH: isDocumentChange(bytes)
    DH->>RS: findMemberBySession(roomId, sessionId)
    DH->>RR: getOthers(roomId, session)
    DH-->>B: same binary frame
    B->>B: Yjs merges the text
```
*Figure 2.2. Sprint 2 flow: the Host creates a room, two people join, and an edit is checked and merged in the other browser. Code: `RoomController.createRoom` (`RoomController.java:45`), `ControlHandler.handleJoin` (`ControlHandler.java:312`), `RoomService.join` (`RoomService.java:88`), `DocumentHandler.handleBinaryMessage` (`DocumentHandler.java:321`).*

Not shown in git: US-33 (main branch protection). It is a GitHub setting, so there is no merged PR for it in the log.

## Sprint 3: Execution core and Pair mode enforcement

- Goal: Execution limits, metrics, run record and the repeated-run budget. Pair mode rights enforced on the server, run permission, the sanitizer run, the cost cap and the slowdown flag against the run record.
- Stories and tasks:
  - US-13 Strict resource limits, US-16 Resource limits configurable per host, US-12 Strong sandbox isolation, US-14 Main coursework languages.
  - US-10 Execution time and memory metrics, US-52 Keep a record of every run, US-50 Label every result with who ran it, US-64 Budget for repeated runs.
  - US-73 Run C or C++ with sanitizers and read the report, US-60 Control who can run.
  - US-34 Choose a room mode when creating a room, US-35 Only people with edit access can edit in Pair mode, US-61 Unique display names.
  - US-04 Reconnect and resync, US-03 See live cursors and presence, US-62 Unguessable room links, US-54 Transfer the Host role, US-28 A removed user stays out, T-22 Load-test harness.
  - US-21 Withdraw AI consent, US-68 Flag a run that is much slower than usual, US-24 Monthly AI cost cap, US-77 Use the cheapest method first.
- Delivered in: PR #141 (US-13, 17 Nov), PR #145 (US-16, 17 Nov), PR #140 and PR #152 (US-34, 17 and 18 Nov), PR #147 (US-04, 17 Nov), PR #148 (US-21, 17 Nov), PR #153 (US-52, 18 Nov), PR #142 (US-62, 18 Nov), PR #143 (T-22, 18 Nov), PR #154 (US-64, 18 Nov), PR #157 (US-28, 19 Nov), PR #158 (US-54, 19 Nov), PR #149 (US-10, 19 Nov), PR #163 (US-60, 19 Nov), PR #164 (US-35, 19 Nov), PR #160 (US-14, 19 Nov), PR #165 (US-61, 19 Nov), PR #155 (US-68, 19 Nov), PR #150 (US-50, 20 Nov), PR #162 (US-12, 20 Nov), PR #167 and PR #168 (US-03, 20 Nov), PR #169 (US-73, 20 Nov), PR #156 (US-24, 20 Nov), PR #166 (US-77, 20 Nov).

```mermaid
classDiagram
    direction LR
    class RunController {
        <<RestController /v1>>
        +run(RunRequest) ResponseEntity
    }
    class PermissionLookupService {
        <<interface>>
        +lookup(roomId, sessionId) PermissionLookupResult
    }
    class DockerRunner {
        +execute(RunSpec) ExecutionResult
        #buildIsolatedContainerProcess(...) ProcessBuilder
        ~buildCompileCommand(language, spec) List
    }
    class ExecutionLimitsProperties {
        -int wallTimeSeconds
        -int memoryMb
        -int pidsLimit
        -long maxOutputBytes
        -int sanitizerMemoryMb
        -int maxRunsPerRequest
    }
    class ExecutionResult {
        -double executionTimeMs
        -double peakMemoryMb
        -boolean timedOut
        -boolean oomKilled
        -String failureKind
    }
    class RunBudget {
        -int runsCompleted
        -double totalRunTimeMs
        +checkBudgetBeforeNextRun()
        +recordRun(result, wallElapsedMs)
    }
    class Room {
        -boolean hostOnlyRun
        +runDeniedReason(member) String
        +canRun(member) boolean
        +isBlocked(sessionId) boolean
    }
    class RoomService {
        +setMemberRunAllowed(roomId, memberId, allowed) Member
        +setHostOnlyRun(roomId, hostOnlyRun) Room
        +removeMember(roomId, memberId) Member
        +transferHost(roomId, targetMemberId, newOwnerTokenHash) Member
    }
    class RunRecord {
        -String runnerMemberId
        -String runnerDisplayName
        -String ranAt
        -String inputHash
        -double executionTimeMs
        -double peakMemoryMb
    }
    class RunRecordStore {
        +record(RunRecord)
        +findByRoom(roomId) List~RunRecord~
        +findByRoomAndInputHash(roomId, inputHash) List~RunRecord~
    }
    RunController --> PermissionLookupService
    RunController --> DockerRunner : via CodeRunner
    DockerRunner --> ExecutionLimitsProperties
    DockerRunner ..> ExecutionResult
    RunBudget ..> ExecutionResult : records
    PermissionLookupService ..> Room : via internal session lookup
    RoomService ..> Room
    RunRecordStore o-- RunRecord
```
*Figure 3.1. Sprint 3 classes: run limits and metrics, the repeated-run budget, run permission on the room, Host controls and the run record.*

The AI/ML items of this sprint (US-21, US-68, US-24, US-77 and the Python part of US-73 in `sanitizer.py`) are in ai-ml-service and are not drawn here. The client parts (US-03, US-04, US-34, US-50) are TypeScript modules in `client/src`.

```mermaid
sequenceDiagram
    autonumber
    participant U as Browser
    participant RC as RunController
    participant PL as HttpPermissionLookupService
    participant IM as InternalMessageController
    participant QG as RunQueueGate
    participant DR as DockerRunner
    participant BS as RoomBroadcastService
    participant RS as RunRecordStore
    U->>RC: POST /v1/runs (room_id, session_id, source)
    RC->>PL: lookup(roomId, sessionId)
    PL->>IM: GET /internal/rooms/roomId/sessions/sessionId
    IM->>IM: room.runDeniedReason(member)
    IM-->>PL: can_run, run_denied_reason
    PL-->>RC: PermissionLookupResult
    alt can_run is false
        RC-->>U: 403 RUN_NOT_ALLOWED
    else can_run is true
        RC->>QG: run(requestId, work)
        QG->>DR: execute(RunSpec)
        DR->>DR: docker run with memory, pids and time limits
        DR-->>RC: ExecutionResult with time and memory
        RC->>BS: broadcast(roomId, sessionId, response)
        BS->>IM: POST /internal/rooms/roomId/messages
        IM->>RS: record(runRecord)
        RC-->>U: 200 RunResponse
    end
```
*Figure 3.2. Sprint 3 flow: a run is checked against the room's run rights, runs in a limited container, and is saved as a run record. Code: `RunController.run` (`RunController.java:111`), `HttpPermissionLookupService.lookup` (`HttpPermissionLookupService.java:73`), `Room.runDeniedReason` (`Room.java:157`), `DockerRunner.execute` (`DockerRunner.java:222`).*

## Sprint 4: Pair mode complete, workspace begins, analyses core

- Goal: Finish the Pair mode edit controls (give and take back edit access, presets, edit requests) and start the Open mode workspace with modules, owners and write access. Run the first AI analyses on real runs: growth estimate, verified fix, failing-input search, crash explanation and the fallback message.
- Stories and tasks: US-71 Run a batch of generated tests in one container, US-65 Measure time complexity, US-66 Verify a suggested fix, US-70 Search for a failing input, US-74 Explain a crash in plain language, US-78 Show a fallback message, US-36 Give and take back edit access, US-37 Pair mode presets, US-38 Request edit access, US-39 Workspace with several modules, US-40 Request a module and get one owner, US-44 Read every module live, US-43 Control write access to a module, US-46 Mark a module runnable and set the entry file, US-30 Execution history deleted after a limited time, US-55 Close the room when the Host leaves, US-56 Delete room data with the room, US-06 Edit sync latency.
- Delivered in: PR #189 and #192 (US-39, 20 Nov), #197 (US-40, 20 Nov), #198 (US-36, 20 Nov), #193 (US-71, 20 Nov), #191 (US-30, 20 Nov), #201 (US-06, 20 Nov), #200 (US-43, 21 Nov), #203 (US-46, 21 Nov), #225 (US-37, 21 Nov), #196 (US-65, 21 Nov), #205 (US-66, 21 Nov), #199 (US-70, 21 Nov), #195 (US-74, 21 Nov), #190 (US-78, 21 Nov), #194 (US-55, 21 Nov), #206 (US-56, 21 Nov), #226 and #235 (US-38, 22 Nov), #231 (US-44, 22 Nov).

```mermaid
classDiagram
    direction LR
    class ModuleController {
        +createModule(...) ResponseEntity
        +approveModule(...) ResponseEntity
        +grantWriteAccess(...) ResponseEntity
        +revokeWriteAccess(...) ResponseEntity
        +updateModule(...) ResponseEntity
    }
    class ModuleService {
        +createModule(roomId, ownerMemberId, name, pending) ModuleRecord
        +approve(roomId, moduleId, caller, ownerToken, newOwnerId) ModuleRecord
        +grantWriteAccessResult(...) WriteAccessResult
        +canEdit(roomId, moduleId, member) boolean
        +setRunnable(roomId, moduleId, caller, runnable) ModuleRecord
        +setEntry(roomId, moduleId, caller, ownerToken, isEntry) EntryChangeResult
    }
    class ModuleRecord {
        -String moduleId
        -String ownerMemberId
        -Set~String~ writers
        -boolean runnable
        -boolean isEntry
        -boolean pending
        +canEdit(memberId) boolean
    }
    class MemberController {
        +changeRole(...) ResponseEntity
        +setEditAccess(...) ResponseEntity
    }
    class EditRequestController {
        +approve(...) ResponseEntity
        +decline(...) ResponseEntity
        +listPending(...) ResponseEntity
    }
    class Room {
        -String preset
        +addEditRequest(memberId, displayName, requestedAt) boolean
        +removeEditRequest(memberId) EditRequest
        +getPendingEditRequests() Map
    }
    class HostDepartureManager {
        +hostDisconnected(roomId, sessionId)
        +hostReturned(roomId, member)
        +checkExpiredDepartures()
        +closeRoom(roomId)
    }
    class RoomCleanupCoordinator {
        +endRoom(roomId, reason) boolean
    }
    class DockerRunner {
        +execute(RunSpec) ExecutionResult
        +executeBatch(BatchRunSpec, RunBudget) List
    }
    class MeasurementRunner {
        <<Python abstract>>
        +run_measurement()
        +run_sanitizer()
    }
    ModuleController --> ModuleService
    ModuleService "1" o-- "0..*" ModuleRecord
    EditRequestController --> Room : pending edit requests
    MemberController ..> Room : edit access
    HostDepartureManager --> RoomCleanupCoordinator
    MeasurementRunner ..> DockerRunner : POST /internal/runs
```
*Figure 4.1. Sprint 4 classes: module workspace, Pair mode edit access, room closing and the runner used by the AI analyses.*

```mermaid
sequenceDiagram
    autonumber
    actor P as Participant
    actor H as Host
    actor W as Writer
    participant MC as ModuleController
    participant MS as ModuleService
    participant CH as ControlHandler
    participant DH as DocumentHandler
    P->>MC: requestModule, POST /v1/rooms/roomId/modules
    MC->>MS: createModule(roomId, ownerMemberId, name, pending)
    MC->>CH: broadcastModuleUpdated(roomId, payload)
    CH-->>H: module-updated (pending)
    H->>MC: approveModule, POST .../modules/moduleId/approve
    MC->>MS: approve(roomId, moduleId, caller, ownerToken, newOwnerId)
    MC->>CH: broadcastModuleUpdated(roomId, payload)
    CH-->>P: module-updated (P is the owner)
    P->>MC: grantWriteAccess, POST .../modules/moduleId/writers
    MC->>MS: grantWriteAccessResult(roomId, moduleId, caller, ownerToken, targetMemberId)
    MC->>CH: broadcastModuleUpdated(roomId, payload)
    W->>DH: Yjs update on the module document
    DH->>MS: canEdit(roomId, moduleId, member)
    DH-->>H: relay update to everyone reading the module
```
*Figure 4.2. Sprint 4 flow: a participant requests a module, the Host approves it, the owner gives write access, and the writer's edits reach every reader. Code: `ModuleController.createModule` (`ModuleController.java:137`), `ModuleService.approve` (`ModuleService.java:169`), `ModuleService.grantWriteAccessResult` (`ModuleService.java:471`), `DocumentHandler.handleBinaryMessage` (`DocumentHandler.java:321`).*

## Sprint 5: Open mode runs and room lifecycle

- Goal: In an Open mode room, people can save a module, run one module, run a selection through the entry file, keep a result private or share it, and see which module failed and who owns it. Add the audit log, the Host AI switch, room limits, the remaining analyses (minimiser, changed lines) and the AI/ML evaluation report.
- Stories and tasks: US-45 Save a module manually, US-47 Run one runnable module, US-48 Run a selection of modules or the whole workspace, US-49 Keep a run result private or share it, US-51 Name the failing module and its people, US-42 A module never loses its owner, US-41 Owner manages a module, US-57 Export the room's files, US-58 Audit log of permission changes, US-59 Host AI switch, US-63 Limits on modules and room size, US-69 Highlight what changed in a slow run, US-72 Minimise a failing input and save it as a test, T-21 Yjs garbage-collection decision, T-24 AI/ML evaluation report.
- Delivered in: PR #224 (US-72, 21 Nov), #227 (US-59, 21 Nov), #232 and #236 (US-58, 22 Nov), #229 (T-24 Task 3, 22 Nov), #230 (T-24 Tasks 4 and 5, 23 Nov), #237 (US-63 room limits, 23 Nov), #242 (US-45, 24 Nov), #233 (US-42, 24 Nov), #240 (US-57 export as zip, 24 Nov), #243 (US-47, 25 Nov), #244 (US-49, 26 Nov), #245 (US-48, 28 Nov), #250 and #251 (T-21, 30 Nov), #249 (US-41, 30 Nov), #247 (US-63 module size, 1 Dec), #239 (US-69, 1 Dec), #274 (US-51, 3 Dec), #265 (T-24 Tasks 1 and 2, 3 Dec).

```mermaid
classDiagram
    direction LR
    class ModuleController {
        +saveModule(...) ResponseEntity
        +updateModule(...) ResponseEntity
        +transferModule(...) ResponseEntity
        +deleteModule(...) ResponseEntity
    }
    class ModuleService {
        -int maxModulesPerRoom
        -long maxModuleSizeBytes
        +saveModule(roomId, moduleId, caller, text) ModuleRecord
        +readModuleSnapshot(roomId, moduleId) SnapshotReadResult
        +readEntrySnapshot(roomId, moduleIdsObj) SnapshotReadResult
        +transferModule(roomId, moduleId, caller, toMemberId) ModuleRecord
        +removeMemberAndReassignModules(...) MemberRemovalResult
    }
    class InternalMessageController {
        +getSession(...) ResponseEntity
        +getSnapshot(...) ResponseEntity
        +broadcast(...) ResponseEntity
    }
    class RunController {
        +run(RunRequest) ResponseEntity
        +shareRun(requestId, body) ResponseEntity
    }
    class HttpSavedVersionReader {
        +readSnapshot(roomId, SavedSource) SnapshotResult
    }
    class FailureAttributor {
        +attributeFailure(roomId, language, result, snapshot, source) FailureInfo
    }
    class FailureInfo {
        -String module_id
        -String name
        -MemberInfo owner
        -MemberInfo last_saved_by
    }
    class AuditLogService {
        +record(roomId, action, actor, target, ...) AuditLogEntry
    }
    class AiSwitchController {
        +setAiSwitch(roomId, sessionId, ownerToken, rawBody) ResponseEntity
    }
    class MinimizationResult {
        <<Python dataclass>>
        +str input
        +str status
        +int rounds
        +int tests_executed
    }
    ModuleController --> ModuleService
    ModuleController --> AuditLogService : write access changes
    InternalMessageController --> ModuleService
    RunController --> HttpSavedVersionReader
    HttpSavedVersionReader ..> InternalMessageController : POST /internal/rooms/roomId/snapshot
    RunController --> FailureAttributor
    FailureAttributor ..> FailureInfo : creates
```
*Figure 5.1. Sprint 5 classes: saving modules, running from saved versions, failure attribution, audit log, AI switch and the input minimiser.*

```mermaid
sequenceDiagram
    autonumber
    actor U as Module owner
    participant MC as ModuleController
    participant MS as ModuleService
    participant RC as RunController
    participant IM as InternalMessageController
    participant DR as DockerRunner
    participant FA as FailureAttributor
    participant RB as RoomBroadcastService
    U->>MC: saveModule, POST .../modules/moduleId/save
    MC->>MS: saveModule(roomId, moduleId, caller, text)
    MC-->>U: saved module with new version
    U->>RC: executeRun, POST /v1/runs with a saved source
    RC->>IM: lookup, GET /internal/rooms/roomId/sessions/sessionId
    RC->>IM: readSnapshot, POST /internal/rooms/roomId/snapshot
    IM->>MS: readModuleSnapshot(roomId, moduleId)
    RC->>DR: execute(runSpec) inside RunQueueGate.run
    RC->>FA: attributeFailure(roomId, language, result, snapshot, source)
    RC->>RB: broadcast(roomId, sessionId, response)
    RB->>IM: POST /internal/rooms/roomId/messages
    IM-->>U: run-result, visibility private
    U->>RC: shareRun, POST /v1/runs/requestId/share
    RC->>RB: broadcast(roomId, null, response)
    RB->>IM: POST /internal/rooms/roomId/messages
    Note over IM: run-result now goes to the whole room
```
*Figure 5.2. Sprint 5 flow: the owner saves a module, runs the saved version, gets a private result with the failing module named, then shares it with the room. Code: `ModuleService.saveModule` (`ModuleService.java:637`), `RunController.run` (`RunController.java:111`), `FailureAttributor.attributeFailure` (`FailureAttributor.java:48`), `RunController.shareRun` (`RunController.java:261`).*

## Sprint 6: Stabilisation

- Goal: Final-host load tests, host values, browser check, the optional items, final documentation and the demo. This sprint is light on purpose so that anything that slipped from earlier sprints can land here.
- Stories and tasks: US-53 Show who wrote which line, US-29 GitHub login and public import, US-31 Room size and load test, US-07 Browser support, T-26 Final documentation and demo script.
- Delivered in: PR #257 (US-53 decision, 1 Dec), #260 and #262 (US-29 contract and server, 1 Dec), #261 (US-07 browser check, 1 Dec), #263 (US-29 client, 2 Dec), #268 (US-53 line authors, 3 Dec), #277 and #284 (US-07 browser fixes, 3 Dec). Other stabilisation work merged in the same days: #279 (persistent database, 3 Dec) and #292 (white-box unit tests, 3 Dec).
- Not delivered: US-31 (final-host load run) and T-26 (final documentation and demo script). There is no commit or PR with these IDs in `git log`, and `tests/load/README.md` and `docs/us63-limit-rationale.md` still list the US-31 final-host run as future work. Only the T-22 harness results from earlier sprints are in `tests/load/results`.

```mermaid
classDiagram
    direction LR
    class GitHubAuthController {
        +login() ResponseEntity
        +callback(...) ResponseEntity
        +session(...) ResponseEntity
        +logout(...) ResponseEntity
    }
    class GitHubImportController {
        +importPublicFile(...) ResponseEntity
    }
    class GitHubApiClient {
        +buildAuthorizationUrl(state) String
        +exchangeCodeForToken(code, state) String
        +fetchUserProfile(accessToken) GitHubUserProfile
        +fetchPublicFile(coords, optionalAccessToken) FetchedFile
    }
    class GitHubSessionStore {
        +createPendingState() PendingState
        +consumePendingState(state, bindingCookie) boolean
        +createSession(accessToken, githubUsername, avatarUrl) GitHubSession
        +getSession(sessionId) GitHubSession
    }
    class GitHubImportRateLimiter {
        +checkAndConsume(roomId)
    }
    class GitHubRepoCoordinates {
        <<record>>
        +String owner
        +String repo
        +String path
        +String ref
        +parse(...)$ GitHubRepoCoordinates
    }
    class DocumentHandler {
        #handleBinaryMessage(session, BinaryMessage)
    }
    class LineAttribution {
        <<TypeScript>>
        -Span[] spans
        +getLineAuthor(start, content) string
        +getLineUpdatedAt(start, content) number
        +destroy()
    }
    GitHubAuthController --> GitHubSessionStore
    GitHubAuthController --> GitHubApiClient
    GitHubImportController --> GitHubSessionStore
    GitHubImportController --> GitHubApiClient
    GitHubImportController --> GitHubImportRateLimiter
    GitHubImportController ..> GitHubRepoCoordinates : parse
    DocumentHandler ..> LineAttribution : doc-update-author frame
```
*Figure 6.1. Sprint 6 classes: optional GitHub sign-in and public file import (US-29), and line authors on hover (US-53).*

```mermaid
sequenceDiagram
    autonumber
    actor B as User browser
    participant AC as GitHubAuthController
    participant SS as GitHubSessionStore
    participant API as GitHubApiClient
    participant GH as GitHub
    participant IC as GitHubImportController
    participant RL as GitHubImportRateLimiter
    B->>AC: startGitHubLogin, GET /v1/auth/github/login
    AC->>SS: createPendingState()
    AC->>API: buildAuthorizationUrl(state)
    AC-->>B: authorization_url and state cookie
    B->>GH: user signs in and approves
    GH-->>B: redirect back with code and state
    B->>AC: completeGitHubCallback, GET /v1/auth/github/callback
    AC->>SS: consumePendingState(state, bindingCookie)
    AC->>API: exchangeCodeForToken(code, state)
    AC->>API: fetchUserProfile(accessToken)
    AC->>SS: createSession(accessToken, githubUsername, avatarUrl)
    AC-->>B: session cookie
    B->>IC: importGitHubFile, POST /v1/rooms/roomId/import
    IC->>RL: checkAndConsume(roomId)
    IC->>API: fetchPublicFile(coords, accessToken)
    IC-->>B: file content
    Note over B: content is written into the module's Yjs text
```
*Figure 6.2. Sprint 6 flow: a user signs in with GitHub and imports a public file into the room. Code: `GitHubAuthController.callback` (`GitHubAuthController.java:81`), `GitHubImportController.importPublicFile` (`GitHubImportController.java:60`), `GitHubApiClient.fetchPublicFile` (`GitHubApiClient.java:193`), `importGitHubFile` (`githubApi.ts:171`).*

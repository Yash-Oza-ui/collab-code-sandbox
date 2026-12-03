# Object Design: CollabCode (collaborative code sandbox)

IT314 Software Engineering, Group 32. This document is the companion to `docs/design/system-design.md`. It covers all the implemented sprints together.

| Item | Value |
|---|---|
| Project | CollabCode, repository `Yash-Oza-ui/collab-code-sandbox` |
| Prepared by | Femina Rathod, Group 32 |
| Code described | `main` at commit `096682f` (3 December 2026) |
| Requirement sources | `docs/IT314_Group32_Requirements_v2_Final.md`, `docs/IT314_Group32_Backlog_v2_Final.md` |

Every class, attribute and method in the diagrams exists in the code at that commit. The diagrams show the members that matter for the design, not every getter. We write a method reference as `Class.method` (`File.java:line`), where the line is the line of the method declaration. The Java packages are below `com.collabcode.syncservice` (sync-service) and `com.collabcode.execution` (execution-service).

## 1. Object design goals

| Goal | How it shows in the classes |
|---|---|
| One owner for each kind of state | `RoomService` owns rooms and members, `ModuleService` owns modules, `AuditLogService` owns the audit log and `RunRecordStore` owns run records. Controllers and socket handlers never change state themselves. |
| Each rule is checked in exactly one place | Run permission: `Room.runDeniedReason` (`Room.java:157`). Edit permission: `ModuleService.canEdit` (`ModuleService.java:597`) and `Member.isCanEdit`. Host check: `HostGuard.requireHost` (`HostGuard.java:54`). Join rules: `RoomService.join` (`RoomService.java:88`). |
| Infrastructure that can be replaced | Every outside dependency sits behind an interface: `RoomPersistence`, `CodeRunner`, `PermissionLookupService`, `SavedVersionReader`, `WorkspaceModuleLookup` (Java) and `MeasurementRunner` (Python). Tests and the `stub-*` Spring profiles swap the implementation. |
| Thread safety without a database round trip on the hot path | `synchronized` service methods, `ConcurrentHashMap` state, and `volatile` fields on `Room`, `Member` and `ModuleRecord`. |
| No secrets or user text in logs (NFR8.2, NFR10) | Owner tokens and session ids are stored only as hashes (`OwnerTokens`, `SessionIds`). `PersistenceUnavailableException` carries no cause. |

## 2. Reuse

### 2.1 Off-the-shelf components

| Component | Version (from build files) | Used for |
|---|---|---|
| Spring Boot (web, websocket, actuator, data-jpa, validation) | 3.2.5 (sync-service), 3.3.4 (execution-service) | REST controllers, WebSocket handlers, health, JPA |
| Flyway + PostgreSQL JDBC | Spring Boot BOM | Migrations of schema `sync` (`V1__initial_schema.sql`) |
| PostgreSQL | 16.4 (`postgres:16.4-alpine`) | Persistent store of sync-service |
| Docker CLI | in the execution-service image (`apk add docker-cli`) | Starting sandbox containers through `ProcessBuilder` |
| React, Vite, TypeScript | `react ^19.2.8`, `vite ^8.3.0` | Browser client |
| Yjs, y-protocols, y-monaco, Monaco editor | `yjs ^13.6.33`, `y-protocols ^1.0.7`, `y-monaco ^0.1.6`, `monaco-editor ^0.57.0` | CRDT documents, wire format for sync and awareness, editor binding |
| FastAPI, uvicorn, httpx, pydantic | 0.115.0, 0.30.6, 0.27.2, 2.9.2 | HTTP API of ai-ml-service and its outgoing calls |

`client/package.json` also lists `y-websocket ^3.1.0`, but the running client does not use it. Instead, it has its own two-socket implementation of the same wire protocol in `client/src/awarenessWs.ts`. `WebsocketProvider` is imported only by `roomConnection.ts`, and only a test uses that file.

### 2.2 Design patterns used

| Pattern | Where (classes) | Why we use it |
|---|---|---|
| **Publish/subscribe (Observer)** | `RoomRegistry` keeps the sockets of each room. `ControlHandler.broadcastRoster` (`ControlHandler.java:418`), `ControlHandler.broadcastModuleUpdated` (`ControlHandler.java:439`), `InternalMessageController.broadcast` (`InternalMessageController.java:292`) and `DocumentHandler.handleBinaryMessage` (`DocumentHandler.java:321`) publish to them. | A change made by one person reaches everyone in the room (FR2, FR3, FR4.5) |
| **Port and adapter + Null Object** | Port `RoomPersistence`, adapter `JpaRoomPersistence`, null object `NoOpRoomPersistence.INSTANCE` | Domain services do not depend on JPA. Unit tests build services with `new` and no database. |
| **Repository** | 8 Spring Data `JpaRepository` interfaces in `persistence.repository`, plus `RoomStore` and `RunRecordStore` as in-memory repositories | Access to stored objects as if they were a collection |
| **Strategy (chosen by Spring profile)** | `CodeRunner` → `DockerRunner` / `FakeCodeRunner`; `PermissionLookupService` → `HttpPermissionLookupService` / `StubPermissionLookupService`; `SavedVersionReader` → `HttpSavedVersionReader` / `StubSavedVersionReader`; `WorkspaceModuleLookup` → `HttpWorkspaceModuleLookup` / `StubWorkspaceModuleLookup`; Python `MeasurementRunner` → `HttpInternalRunClient` / `StubMeasurementRunner` | The same controller logic runs with a real or a test implementation |
| **Template Method** | `ControlHandler` and `DocumentHandler` override the hooks of Spring's `AbstractWebSocketHandler`. `DockerRunner.execute` (`DockerRunner.java:222`) is a fixed algorithm with protected hooks (`createContainerName`, `buildIsolatedContainerProcess`, `stopContainer`) that the tests override. | The control flow is fixed, the steps can change |
| **Facade / coordinator** | `RunController.run` (`RunController.java:111`) coordinates validation, permission, snapshot, queue, runner, store, broadcast and analysis. Also `RoomCleanupCoordinator.endRoom` (`RoomCleanupCoordinator.java:51`) and `chain.answer` in `app/chain.py`. | One entry point for a use case with many steps |
| **Chain of Responsibility** | `answer` in `ai-ml-service/app/chain.py` (`chain.py:415`): cache → rules → local model hook → paid model. It stops at the first stage that answers. | Try the cheapest method first (FR40.3) |
| **Guard / bulkhead** | `RunQueueGate` (a `Semaphore`), `RunBudget`, `UsageTracker.reserve_call`, `RoomRateLimiter.check_and_reserve`, `GitHubImportRateLimiter` | Protect shared resources (FR16, NFR14, NFR7.2, NFR5.3) |
| **Factory / static factory** | `RunBudgetFactory.create`; `JoinOutcome.joined` / `refused`; `RoomMessages` message builders; `OwnerTokens.generate`, `RoomIds.generate`, `MemberIds.generate`; `ModuleChanges.upsert` | Objects are created the same way, in one place |
| **Immutable value object** | `ModuleState` (with `with*` methods), `RunSpec`, `BatchRunSpec`, `ExecutionResult`, `MemberRights`, `RestoredState` | Safe to share between threads, and safe to write to the database before the change is applied in memory |
| **Polymorphic DTO** | `RunSource` with `@JsonSubTypes` `InlineSource` (`kind: inline`) and `SavedSource` (`kind: saved`), with `UnknownSource` as the default | One `source` field for two run shapes (Pair vs Open, `docs/api-contracts.md` V2.8) |
| **Intercepting filter** | `RequestBodySizeLimitFilter` (a `OncePerRequestFilter`) on `POST /v1/runs` and `POST /internal/runs` | Reject bodies over 1 MiB before they are parsed |
| **Exception translation (controller advice)** | `GlobalExceptionHandler`, `QueueFullExceptionHandler`, `RunBudgetExceededExceptionHandler`, `PersistenceErrorAdvice` | Each error code gets one error envelope and one status |
| **Retry with exponential backoff** | `RoomEndedNotifier.retryPending` (`RoomEndedNotifier.java:67`), and `scheduleReconnect` in the client's `awarenessWs.ts` | Get through short outages (US-56, FR11.1) |

No class implements a Builder. There is also no Strategy class for each language. Behaviour that depends on the language is a `switch` in `DockerRunner.buildCompileCommand` (`DockerRunner.java:876`), `DockerRunner.buildRunCommand` (`DockerRunner.java:927`) and `FailureParser.parseFailingModule` (`FailureParser.java:101`).

## 3. Class diagrams

### 3.1 sync-service: rooms, members and the relay

```mermaid
classDiagram
    direction LR
    class Room {
        -String roomId
        -RoomMode mode
        -String preset
        -String language
        -String ownerTokenHash
        -boolean aiEnabled
        -boolean closed
        -boolean requiresApproval
        -boolean hostOnlyRun
        -Map~String,Member~ members
        -Map~String,BlockedSession~ blocked
        +runDeniedReason(Member) String
        +canRun(Member) boolean
        +isBlocked(String sessionId) boolean
        +addEditRequest(memberId, name, at) boolean
        +addAuditEntry(AuditLogEntry)
        +clearSensitiveState()
    }
    class Member {
        -String memberId
        -String sessionId
        -String sessionIdHash
        -String displayName
        -Role role
        -boolean canEdit
        -boolean canRun
        +matchesSession(String) boolean
    }
    class Role {
        <<enumeration>>
        HOST
        PARTICIPANT
        OBSERVER
    }
    class RoomMode {
        <<enumeration>>
        PAIR
        OPEN
    }
    class RoomStore {
        -Map~String,Room~ rooms
        +put(Room)
        +get(String) Room
        +rekey(String, String)
        +remove(String)
    }
    class RoomService {
        -int maxMembersPerRoom
        +join(roomId, sessionId, name, ownerToken, requireHost) JoinOutcome
        +findMemberBySession(roomId, sessionId) Member
        +changeRole(roomId, memberId, Role) Member
        +setEditAccess(roomId, memberId, boolean) Member
        +setMemberRunAllowed(roomId, memberId, boolean) Member
        +setHostOnlyRun(roomId, boolean) Room
        +setAiEnabled(roomId, boolean) Room
        +removeMember(roomId, memberId, ModuleChanges) Member
        +regenerateLink(roomId) Room
        +transferHost(roomId, targetId, newOwnerTokenHash) Member
    }
    class JoinOutcome {
        +joined(Member)$ JoinOutcome
        +refused(String reason)$ JoinOutcome
        +isJoined() boolean
    }
    class OwnerTokens {
        <<utility>>
        +generate()$ String
        +hash(String)$ String
        +matches(token, hash)$ boolean
    }
    RoomService --> RoomStore
    RoomService ..> JoinOutcome : creates
    RoomService ..> OwnerTokens
    RoomStore "1" o-- "0..*" Room
    Room "1" *-- "0..*" Member : members
    Room --> RoomMode
    Member --> Role
```

*Figure 1a. Room model (`room` package).*

```mermaid
classDiagram
    direction LR
    class AbstractWebSocketHandler {
        <<Spring>>
    }
    class ControlHandler {
        -handleJoin(session, roomId, rawText)
        -handleRequestEditAccess(session, roomId)
        +broadcastRoster(roomId)
        +broadcastModuleUpdated(roomId, Map)
        +sendToHostControlSessions(roomId, Map)
    }
    class DocumentHandler {
        -boolean editCheckDisabled
        #handleBinaryMessage(session, BinaryMessage)
        +isDocumentChange(byte[])$ boolean
        -sendEditRejected(...)
        -sanitizeAwarenessFrame(...) byte[]
    }
    class RoomRegistry {
        +add(roomId, WebSocketSession)
        +remove(WebSocketSession)
        +getOthers(roomId, session) List
        +getJoinedControlSessions(roomId) List
    }
    class RoomService
    class ModuleService
    class HostDepartureManager {
        +hostDisconnected(roomId, sessionId)
        +hostReturned(roomId, Member)
        +checkExpiredDepartures()
        +closeRoom(roomId)
    }
    class RoomCleanupCoordinator {
        +endRoom(roomId, reason) boolean
    }
    AbstractWebSocketHandler <|-- ControlHandler
    AbstractWebSocketHandler <|-- DocumentHandler
    ControlHandler --> RoomService
    ControlHandler --> RoomRegistry
    ControlHandler --> HostDepartureManager
    DocumentHandler --> RoomService
    DocumentHandler --> ModuleService
    DocumentHandler --> RoomRegistry
    HostDepartureManager --> RoomCleanupCoordinator
```

*Figure 1b. The two socket handlers and the room lifecycle classes (`handler` and `room` packages). Both handlers are created as beans in `WebSocketConfig`.*

Notes:

- `Room` and `Member` are plain classes kept in memory. `RoomStore.put` (`RoomStore.java:33`) writes the room to the database before it adds the room to the map.
- We keep roles and rights separate on purpose. `role` says who someone is. `canEdit` and `canRun` are the rights that the Host can change. `RoomService.computeCanEdit` (`RoomService.java:414`) gives the default edit right. Observer: never. Open mode: never, because rights are per module. Pair Host: always. Pair participant: only with the `debug_together` preset (FR19.2).

### 3.2 sync-service: Open mode workspace

```mermaid
classDiagram
    direction TB
    class ModuleService {
        -int maxModulesPerRoom
        -long maxModuleSizeBytes
        -Map~String,Map~String,ModuleRecord~~ byRoom
        -RoomPersistence persistence
        +createModule(roomId, ownerMemberId, name, pending) ModuleRecord
        +approve(roomId, moduleId, caller, ownerToken, newOwnerId) ModuleRecord
        +decline(roomId, moduleId, caller, ownerToken) ModuleRecord
        +grantWriteAccessResult(...) WriteAccessResult
        +revokeWriteAccessResult(...) WriteAccessResult
        +canEdit(roomId, moduleId, Member) boolean
        +saveModule(roomId, moduleId, caller, text) ModuleRecord
        +setRunnable(roomId, moduleId, caller, boolean) ModuleRecord
        +setEntry(roomId, moduleId, caller, ownerToken, boolean) EntryChangeResult
        +renameModule(...) ModuleRecord
        +deleteModule(...) ModuleRecord
        +transferModule(...) ModuleRecord
        +removeMemberAndReassignModules(...) MemberRemovalResult
        +readModuleSnapshot(roomId, moduleId) SnapshotReadResult
        +readEntrySnapshot(roomId, moduleIds) SnapshotReadResult
        +markDirty(roomId, moduleId) boolean
    }
    class ModuleRecord {
        -String moduleId
        -String name
        -String ownerMemberId
        -Set~String~ writers
        -boolean runnable
        -boolean isEntry
        -int version
        -boolean pending
        -boolean dirty
        -String savedByMemberId
        -Instant savedAt
        -String savedText
        +canEdit(String memberId) boolean
        +state() ModuleState
        +applyState(ModuleState, String)
        +applySave(Member, text, at, version)
        +markDirty() boolean
    }
    class ModuleState {
        <<record>>
        +withName(String) ModuleState
        +withOwnerAndWriters(String, Set) ModuleState
        +withPending(boolean) ModuleState
        +withRunnable(boolean) ModuleState
        +withEntry(boolean) ModuleState
        +withSaved(int, String, String, Instant) ModuleState
    }
    class ModuleChanges {
        <<record>>
        +upsert(ModuleState...)$ ModuleChanges
        +delete(String...)$ ModuleChanges
    }
    class ModuleFileNameValidator {
        <<utility>>
        +validate(name, language)$
    }
    class ModuleController {
        <<RestController /v1>>
        +createModule(...) ResponseEntity
        +approveModule(...) ResponseEntity
        +declineModule(...) ResponseEntity
        +grantWriteAccess(...) ResponseEntity
        +saveModule(...) ResponseEntity
    }
    class RoomPersistence {
        <<interface>>
    }
    ModuleController --> ModuleService
    ModuleController --> ControlHandler : broadcast module-updated
    ModuleService "1" o-- "0..*" ModuleRecord
    ModuleRecord ..> ModuleState : state()
    ModuleService ..> ModuleChanges
    ModuleService ..> ModuleFileNameValidator
    ModuleService --> RoomPersistence
    class ControlHandler
```

*Figure 2. Workspace classes (`module` package and `ModuleController`).*

`ModuleService` keeps these invariants (written as OCL-style constraints):

```
context ModuleRecord inv oneOwner:      self.ownerMemberId <> null                         -- FR21.3
context ModuleService inv oneEntry:     byRoom[r]->select(m | m.isEntry)->size() <= 1   -- FR20.3, ux_module_one_entry
context ModuleService inv cap:          byRoom[r]->select(m | not m.pending)->size() <= maxModulesPerRoom
                                        (when maxModulesPerRoom > 0)                        -- NFR15
context ModuleService inv uniqueName:   byRoom[r]->isUnique(m | m.name)                    -- DR4
```

### 3.3 sync-service: persistence

```mermaid
classDiagram
    direction TB
    class RoomPersistence {
        <<interface>>
        +createRoom(Room)
        +updateRoomSettings(roomId, aiEnabled, requiresApproval, hostOnlyRun)
        +addMember(roomId, Member)
        +updateMemberRights(roomId, List~MemberRights~)
        +transferHost(roomId, newOwnerTokenHash, List~MemberRights~)
        +removeMember(roomId, memberId, removedAt, ModuleChanges)
        +saveModules(roomId, ModuleChanges)
        +endRoom(roomId, reason, closedAt)
        +insertRunRecord(RunRecord, ranAt)
        +deleteRunRecordsOlderThan(Instant) int
        +insertSavedTest(...)
        +insertAuditEntry(roomId, entry, maxEntries) Long
        +loadAll() RestoredState
    }
    class JpaRoomPersistence {
        <<Component>>
        -inTx(...)
        -openRoom(roomId) RoomEntity
    }
    class NoOpRoomPersistence {
        +INSTANCE$ NoOpRoomPersistence
    }
    class RoomStateLoader {
        +afterSingletonsInstantiated()
    }
    class RoomRepository {
        <<interface>>
        +findByRoomIdForUpdate(String) Optional
        +findByClosedAtIsNullOrderByIdAsc() List
    }
    class MemberRepository {
        <<interface>>
    }
    class ModuleRepository {
        <<interface>>
    }
    class RunRecordRepository {
        <<interface>>
    }
    class AuditEntryRepository {
        <<interface>>
    }
    class RoomEntity
    class MemberEntity
    class ModuleEntity
    class RunRecordEntity
    class PersistenceUnavailableException
    RoomPersistence <|.. JpaRoomPersistence
    RoomPersistence <|.. NoOpRoomPersistence
    JpaRoomPersistence --> RoomRepository
    JpaRoomPersistence --> MemberRepository
    JpaRoomPersistence --> ModuleRepository
    JpaRoomPersistence --> RunRecordRepository
    JpaRoomPersistence --> AuditEntryRepository
    JpaRoomPersistence ..> PersistenceUnavailableException : throws
    RoomRepository ..> RoomEntity
    MemberRepository ..> MemberEntity
    ModuleRepository ..> ModuleEntity
    RunRecordRepository ..> RunRecordEntity
    RoomStateLoader --> RoomPersistence
```

*Figure 3. Persistence port and adapter (`persistence` package). Three more repositories are left out of the figure: `ModuleWriterRepository`, `RunSavedVersionRepository` and `SavedTestCaseRepository`.*

### 3.4 execution-service

```mermaid
classDiagram
    direction LR
    class RunController {
        <<RestController /v1>>
        +run(RunRequest) ResponseEntity
        +shareRun(requestId, body) ResponseEntity
        -triggerAsyncAnalysis(...)
        -buildResponse(...) RunResponse
    }
    class PermissionLookupService {
        <<interface>>
        +lookup(roomId, sessionId) PermissionLookupResult
    }
    class SavedVersionReader {
        <<interface>>
        +readSnapshot(roomId, SavedSource) SnapshotResult
    }
    class CodeRunner {
        <<interface>>
        +execute(RunSpec) ExecutionResult
    }
    class RunQueueGate {
        -Semaphore slots
        +run(requestId, Supplier) T
        +inFlight() int
    }
    class RoomBroadcastService {
        +broadcast(roomId, sessionId, RunResponse)
        +broadcastAnalysisResult(...)
    }
    class RunResultStore {
        +save(StoredRun)
        +get(requestId) StoredRun
        +deleteByRoom(roomId)
    }
    class AnalysisService {
        +performAnalysisWithFreshSwitchAsync(...)
        +performAnalysis(...)
    }
    class FailureAttributor {
        +attributeFailure(...) FailureInfo
    }
    RunController --> PermissionLookupService
    RunController --> SavedVersionReader
    RunController --> RunQueueGate
    RunController --> CodeRunner
    RunController --> FailureAttributor
    RunController --> RunResultStore
    RunController --> RoomBroadcastService
    RunController --> AnalysisService
    AnalysisService --> RoomBroadcastService
```

*Figure 4a. The run use case in execution-service: `RunController` and the classes it works with.*

```mermaid
classDiagram
    direction TB
    class PermissionLookupService {
        <<interface>>
    }
    class HttpPermissionLookupService
    class StubPermissionLookupService
    class SavedVersionReader {
        <<interface>>
    }
    class HttpSavedVersionReader
    class BatchRunner {
        <<interface>>
        +executeBatch(BatchRunSpec, RunBudget) List
    }
    class CodeRunner {
        <<interface>>
        +execute(RunSpec) ExecutionResult
    }
    class DockerRunner {
        +execute(RunSpec) ExecutionResult
        +executeBatch(BatchRunSpec, RunBudget) List
        #buildIsolatedContainerProcess(...) ProcessBuilder
        ~buildCompileCommand(language, RunSpec) List
        ~buildRunCommand(language, RunSpec) List
    }
    class FakeCodeRunner
    class RunSource {
        <<abstract>>
    }
    class InlineSource
    class SavedSource
    class UnknownSource
    PermissionLookupService <|.. HttpPermissionLookupService
    PermissionLookupService <|.. StubPermissionLookupService
    SavedVersionReader <|.. HttpSavedVersionReader
    BatchRunner <|-- CodeRunner
    CodeRunner <|.. DockerRunner
    CodeRunner <|.. FakeCodeRunner
    RunSource <|-- InlineSource
    RunSource <|-- SavedSource
    RunSource <|-- UnknownSource
```

*Figure 4b. Interfaces and their implementations. The `Stub*` and `Fake*` classes are active only under the `stub-permissions`, `stub-snapshot` and `stub-runner` Spring profiles. `StubSavedVersionReader` and the `WorkspaceModuleLookup` pair follow the same pattern and are left out.*

```mermaid
classDiagram
    direction LR
    class InternalRunController {
        <<RestController /internal>>
        +executeInternalRuns(token, rawBody) ResponseEntity
    }
    class RunBudgetFactory {
        +create(requestId) RunBudget
    }
    class RunBudget {
        -int runsCompleted
        -double totalRunTimeMs
        +execute(Supplier) ExecutionResult
        +checkBudgetBeforeNextRun()
        +recordRun(ExecutionResult, double)
    }
    class RunQueueGate {
        -Semaphore slots
        +run(requestId, Supplier) T
    }
    class RunSpec {
        <<value>>
        -String language
        -List~RunFile~ files
        -String entry
        -String stdin
        -boolean sanitizer
    }
    class ExecutionResult {
        <<value>>
        -String stdout
        -String stderr
        -int exitCode
        -double executionTimeMs
        -double peakMemoryMb
        -boolean timedOut
        -boolean oomKilled
        -String failureKind
    }
    InternalRunController --> RunBudgetFactory
    RunBudgetFactory ..> RunBudget : creates
    RunBudget --> RunQueueGate
    RunBudget ..> ExecutionResult : records
    InternalRunController ..> RunSpec : builds
```

*Figure 4c. Repeated runs for ai-ml-service (`/internal/runs`) and the value types.*

### 3.5 ai-ml-service

ai-ml-service is written in Python. Most of it is functions in modules. The classes below are the ones that hold state or define an interface.

```mermaid
classDiagram
    direction TB
    class MeasurementRunner {
        <<abstract>>
        +run_measurement(...)*
        +run_sanitizer(...)
    }
    class HttpInternalRunClient {
        +run_measurement(...)
        +run_sanitizer(...)
    }
    class StubMeasurementRunner
    class LLMClient {
        +complete(...) str
        -_execute_complete(...) str
    }
    class UsageTracker {
        +reserve_call(...) CallReservation
        +is_cost_cap_reached() bool
        +record_model_call(...)
        +get_room_usage(room_id)
        +clear_room(room_id)
    }
    class CallReservation {
        +commit(...)
        +release()
    }
    class RoomRateLimiter {
        +check_and_reserve(room_id) bool
    }
    class AnalysisCache {
        +get(key)
        +set(key, value)
    }
    class SlowdownStore
    class ChainRequest {
        <<dataclass>>
    }
    class ChainResponse {
        <<dataclass>>
    }
    class chain_answer {
        <<function app/chain.py>>
        +answer(ChainRequest) ChainResponse
    }
    class call_llm_with_consent {
        <<function app/llm/client.py>>
    }
    MeasurementRunner <|-- HttpInternalRunClient
    MeasurementRunner <|-- StubMeasurementRunner
    UsageTracker ..> CallReservation : creates
    chain_answer ..> ChainRequest
    chain_answer ..> ChainResponse
    chain_answer --> AnalysisCache
    chain_answer --> UsageTracker
    chain_answer --> RoomRateLimiter
    chain_answer --> call_llm_with_consent
    call_llm_with_consent --> LLMClient
    call_llm_with_consent --> UsageTracker
```

*Figure 5. ai-ml-service classes and the two main functions. `MeasurementRunner` is defined at `internal_runner.py:286`, `HttpInternalRunClient` at `internal_runner.py:514`, `LLMClient` at `client.py:131`, `UsageTracker` at `counters.py:192`, `RoomRateLimiter` at `limiter.py:17`, `AnalysisCache` at `cache.py:710` and `SlowdownStore` at `slowdown.py:163`.*

### 3.6 Client modules

The client has no classes of its own. It is made of React function components and TypeScript modules in `client/src`, which is a flat folder.

```mermaid
flowchart LR
    App["App.tsx<br/>path routing"] --> CRS["CreateRoomScreen.tsx<br/>create room, GitHub sign-in"]
    App --> GCS["GitHubCallbackScreen.tsx"]
    App --> RP["RoomPage.tsx<br/>room UI, Monaco + Yjs binding"]
    CRS --> CR["createRoom.ts<br/>POST /v1/rooms, owner token"]
    RP --> AW["awarenessWs.ts<br/>connectAwarenessWs: control + document sockets"]
    RP --> RC["runCode.ts<br/>executeRun, shareRun"]
    RP --> WA["workspaceApi.ts<br/>modules, save, approve"]
    RP --> HA["hostApi.ts<br/>Host controls, edit requests"]
    RP --> GA["githubApi.ts<br/>session, import"]
    RP --> PRS["PairRoomShell.tsx / RunPanel.tsx"]
    RP --> OMD["OpenModuleDrawer.tsx / WorkspacePanel.tsx"]
    RP --> ROP["RunOutputPanel.tsx / InsightsView.tsx"]
    AW --> CFG["config.ts<br/>VITE_SYNC_WS_URL"]
    RC --> CFG
    CR --> CFG
    WA --> CFG
    AW --> SID["sessionId.ts<br/>collab_session_id"]
```

*Figure 6. Client module dependencies.*

## 4. Interface specification (contracts)

We wrote the pre- and postconditions from the code. "Throws X" means the method raises X and the controller maps it to the error code shown.

### 4.1 `RoomService.join` (`RoomService.java:88`)

`synchronized JoinOutcome join(String roomId, String sessionId, String displayName, String ownerToken, boolean requireHost)`

- **Pre:** `sessionId` is a UUID v4 and `displayName` is 1 to 50 characters long. `ControlHandler` checks both before the call.
- **Post (refused):** returns `refused(reason)` and changes nothing. The checks run in this order:
  1. `ROOM_CLOSED` (unknown or closed room).
  2. `USER_BLOCKED` (FR9.6).
  3. A returning session is accepted as it is.
  4. `HOST_NOT_PRESENT` (Pair mode, the Host is absent and `requireHost` is set).
  5. `NAME_TAKEN` (FR42, case-insensitive).
  6. `ROOM_FULL` (member count ≥ `max-members-per-room`, unless the owner token matches, NFR15).
  7. `APPROVAL_PENDING` (FR9.3).
- **Post (joined):** a returning session gets its existing `Member` back. Any other session gets a new `Member`. Its `role = HOST` if `OwnerTokens.matches(ownerToken, ownerTokenHash)`, else `PARTICIPANT`. It has `canRun = true` and `canEdit = computeCanEdit(room, role)`. The new member is written through `RoomPersistence.addMember` first and then added to `room.members`.
- **Throws:** `PersistenceUnavailableException` if the database refuses. Memory stays unchanged and the control socket is closed with `1011`.

### 4.2 `DocumentHandler.isDocumentChange` (`DocumentHandler.java:473`) and the edit check

`static boolean isDocumentChange(byte[] bytes)`

- **Post:** returns `false` for an empty frame, an awareness frame (first byte 1), a query-awareness frame (3) and Yjs sync step 1 (`0,0`). Returns `true` for every other frame. Only the first two bytes are read (CR13).

`DocumentHandler.handleBinaryMessage` (`DocumentHandler.java:321`):

- **Pre:** the socket has passed `afterConnectionEstablished`, so the member has joined and the `doc_id` is known.
- **Post:** a frame larger than 1 MiB closes the socket with `1009`. A document change from a sender who may not edit is dropped, and `edit-rejected` is sent to the sender's control socket. The edit check is `member.isCanEdit()` in Pair mode and `ModuleService.canEdit` in Open mode. Every other frame is forwarded unchanged to the other sockets of the same room **and the same `doc_id`**. Awareness frames are sanitised and also echoed back to the sender.
- **Invariant:** the handler never stores or parses document content.

### 4.3 `ModuleService.approve` (`ModuleService.java:169`)

`synchronized ModuleRecord approve(String roomId, String moduleId, Member caller, String ownerToken, String optionalNewOwnerId)`

- **Pre:** the room is Open (`requireOpenRoom`). `caller.role == HOST` and `OwnerTokens.matches(ownerToken, room.ownerTokenHash)`, otherwise `SecurityException("NOT_OWNER")` → 403. The module exists, otherwise `MODULE_NOT_FOUND`. If a new owner is given, that person is a member and not an Observer.
- **Post:** if the module was pending and the number of approved modules is already `max-modules-per-room`, it throws `LIMIT_REACHED` (→ 409) and nothing changes. Otherwise the module is no longer pending. Its owner is `optionalNewOwnerId` if given, or else the requester (FR21.2). The change is written to the database before memory (`persistAndApply`).

### 4.4 `ModuleService.saveModule` (`ModuleService.java:637`)

`synchronized ModuleRecord saveModule(String roomId, String moduleId, Member caller, String text)`

- **Pre:** the room is Open. The module exists and is not pending (`MODULE_PENDING`). `caller` is not an Observer and `module.canEdit(caller.memberId)` is true, otherwise `NOT_MODULE_WRITER`. `text != null`.
- **Pre (NFR15):** the UTF-8 length of `text` is ≤ `max-module-size-bytes` when that limit is > 0. Otherwise the result is `LIMIT_REACHED` and the previous saved version is kept.
- **Post:** `version` = old version + 1, `savedText = text`, `savedByMemberId = caller.memberId`, `savedAt = now`, `dirty = false`. The change is written to the database first (FR24.1, FR25.1).

### 4.5 `RoomPersistence` (port)

- **Contract for every method:** the method runs as one database transaction, which first locks the room row. If it fails, it throws `PersistenceUnavailableException` and has written nothing. Callers apply the change to memory only after the method returns.
- `loadAll()` returns the open rooms with all their children, the tombstones and the pending remote clean-ups. It is called once, by `RoomStateLoader.afterSingletonsInstantiated` (`RoomStateLoader.java:54`).
- `NoOpRoomPersistence` meets the contract in the simplest way: it stores nothing, and `loadAll` returns an empty state.

### 4.6 `CodeRunner.execute` (`CodeRunner.java:25`) / `DockerRunner.execute` (`DockerRunner.java:222`)

`ExecutionResult execute(RunSpec spec)`

- **Pre:** `spec.language` is one of `cpp`, `c`, `java`, `javascript`, `python` (DR1). File names are plain names with the language's extension (DR4). The entry file is one of the files.
- **Post:** exactly one new container ran the code, plus one compile container for C, C++ and Java. Both are removed and the workspace directory is deleted, even when something fails (FR5.1, FR5.2). The result always carries `stdout` and `stderr` (FR4.2). It also carries `exitCode`, `executionTimeMs`, `peakMemoryMb`, `timedOut`, `oomKilled` and `failureKind` (`compile_error`, `timeout`, `non_zero_exit` or null).

### 4.7 `RunQueueGate.run` (`RunQueueGate.java:59`)

`<T> T run(String requestId, Supplier<T> work)`

- **Pre:** none.
- **Post:** if fewer than `max-queue-length` runs are in flight, `work` is executed and its value is returned. The slot is released in `finally`. Otherwise `QueueFullException` is thrown and `work` is **not** called (→ 503 `QUEUE_FULL` with `Retry-After`, FR16).
- **Invariant:** `0 ≤ inFlight() ≤ maxQueueLength`.

### 4.8 `RunBudget` (`RunBudget.java:36`)

- `checkBudgetBeforeNextRun` (`RunBudget.java:126`): **Post:** throws `RunBudgetExceededException(MAX_RUNS_PER_REQUEST)` when `runsCompleted ≥ maxRuns`. Throws it with `(AGGREGATE_TIME_BUDGET)` when `totalRunTimeMs ≥ aggregateTimeBudgetMs`. Otherwise it simply returns (NFR14).
- `recordRun` (`RunBudget.java:163`): **Post:** `runsCompleted` goes up by 1, and `totalRunTimeMs` += max(wall time, execution + compile time).

### 4.9 `PermissionLookupService.lookup` (`PermissionLookupService.java:18`)

- **Post:** returns the caller's `member_id`, `display_name`, `role`, `mode`, `language`, `can_run`, `run_denied_reason` and `ai_enabled`, as sync-service sees them right now. The result is never cached (FR41.4).
- **Throws:** `RoomNotFoundException`. `RunNotAllowedException("not_in_room")` for an unknown session. `RoomServiceUnavailableException` when sync-service does not answer (fail closed).

### 4.10 `call_llm_with_consent` (`client.py:388`, ai-ml-service)

- **Pre:** `consent` is true (else `ConsentMissingError`, FR12.2) and `ai_enabled` is true (else `AIDisabledError`, FR35.3).
- **Post:** before the call is sent, it is reserved against the monthly cap with `UsageTracker.reserve_call`. This gives `COST_CAP_REACHED` when the projected spend is over `MONTHLY_BUDGET_USD` (NFR7.2). The call is then made through `LLMClient`, and the token usage is committed.

## 5. Sequence diagrams

### 5.1 Join a room

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant RP as RoomPage.tsx
    participant AW as awarenessWs.ts
    participant CH as ControlHandler
    participant RS as RoomService
    participant P as JpaRoom<br/>Persistence
    participant DH as DocumentHandler
    U->>RP: open /room/{id}, enter display name
    RP->>AW: connectAwarenessWs(...)
    AW->>CH: WSS /ws/rooms/{id}?session_id=...
    CH->>CH: afterConnectionEstablished: check path, room id, UUID v4, room exists, not closed
    RP->>AW: join(name, readOwnerToken(roomId))
    AW->>CH: {"type":"join","display_name","owner_token"?}
    CH->>RS: join(roomId, sessionId, name, ownerToken, true)
    alt refused (ROOM_FULL, NAME_TAKEN, USER_BLOCKED, HOST_NOT_PRESENT, ...)
        RS-->>CH: JoinOutcome.refused(reason)
        CH-->>AW: join-refused {reason, message}
        CH->>CH: close socket (kept open only for APPROVAL_PENDING)
    else joined
        RS->>P: addMember(roomId, member)
        P-->>RS: committed
        RS-->>CH: JoinOutcome.joined(member)
        CH->>CH: hostDepartures.hostReturned(roomId, member)
        CH-->>AW: joined {member_id, role, mode, preset, ai_enabled, language, permissions}
        CH-->>AW: roster (to every joined control socket)
        AW->>DH: WSS /ws/rooms/{id}/docs/{doc_id}
        DH-->>AW: Yjs sync step 1/2 and awareness from peers
    end
```

*Figure 7. Join. Code: `ControlHandler.afterConnectionEstablished` (`ControlHandler.java:121`), `ControlHandler.handleJoin` (`ControlHandler.java:312`), `RoomService.join` (`RoomService.java:88`); client `connectAwarenessWs` (`awarenessWs.ts:492`), `sendJoin` (`awarenessWs.ts:741`).*

### 5.2 Edit relay

```mermaid
sequenceDiagram
    autonumber
    actor A as Editor (browser A)
    participant YA as Yjs doc A + MonacoBinding
    participant DH as DocumentHandler
    participant RS as RoomService
    participant MS as ModuleService
    participant CH as Control sockets
    participant YB as Yjs doc B (other members)
    A->>YA: type in Monaco
    YA->>DH: binary frame [0,2,update] on /docs/{doc_id}
    DH->>DH: size <= 1 MiB? isDocumentChange(bytes)
    DH->>RS: findMemberBySession(roomId, sessionId)
    alt Open mode
        DH->>MS: canEdit(roomId, docId, member)
    else Pair mode
        DH->>DH: member.isCanEdit()
    end
    alt not allowed
        DH-->>CH: edit-rejected {doc_id, reason} to the sender only
    else allowed
        opt Open mode live update (US-53)
            DH-->>YB: text frame doc-update-author {member_id}
        end
        DH-->>YB: same binary frame, only sockets with the same doc_id
        YB->>YB: Y.applyUpdate, Monaco shows the change
        opt Open mode
            DH->>MS: markDirty(roomId, docId)
            DH-->>CH: module-updated (dirty dot, FR24.2)
        end
    end
```

*Figure 8. Edit relay. Code: `DocumentHandler.handleBinaryMessage` (`DocumentHandler.java:321`), `ModuleService.canEdit` (`ModuleService.java:597`), `ModuleService.markDirty` (`ModuleService.java:677`).*

### 5.3 Module request and Host approval (Open mode)

```mermaid
sequenceDiagram
    autonumber
    actor P as Participant
    actor H as Host
    participant WA as workspaceApi.ts
    participant MC as ModuleController
    participant MS as ModuleService
    participant DB as JpaRoom<br/>Persistence
    participant CH as ControlHandler
    P->>WA: requestModule(name)
    WA->>MC: POST /v1/rooms/{id}/modules (X-Session-Id, no owner token)
    MC->>MC: room Open? member found? not Observer?
    MC->>MS: createModule(roomId, memberId, name, pending=true)
    MS->>MS: ModuleFileNameValidator.validate, name unique
    MS->>DB: saveModules(upsert pending module)
    MC->>CH: broadcastModuleUpdated(pending=true)
    MC-->>WA: 202 Accepted {module}
    CH-->>H: module-updated (Host sees the request)
    H->>WA: approveModule(moduleId, owner_member_id?)
    WA->>MC: POST /v1/rooms/{id}/modules/{moduleId}/approve (X-Session-Id, X-Owner-Token)
    MC->>MC: caller is HOST and OwnerTokens.matches?
    MC->>MS: approve(roomId, moduleId, host, token, newOwnerId)
    alt approved modules == max-modules-per-room
        MS-->>MC: LIMIT_REACHED
        MC-->>WA: 409 LIMIT_REACHED
    else
        MS->>DB: saveModules(pending=false, owner set)
        MS-->>MC: module
        MC->>CH: broadcastModuleUpdated(pending=false)
        MC-->>WA: 200 {module}
        CH-->>P: module-updated (now owner, can edit and save)
    end
```

*Figure 9. Module request and approval (US-40, FR21.1, FR21.2). Code: `ModuleController.createModule` (`ModuleController.java:137`), `ModuleController.approveModule` (`ModuleController.java:209`), `ModuleService.createModule` (`ModuleService.java:104`), `ModuleService.approve` (`ModuleService.java:169`); client `requestModule` (`workspaceApi.ts:202`), `approveModule` (`workspaceApi.ts:212`).*

### 5.4 Code run (Open mode, saved versions) with optional analysis

```mermaid
sequenceDiagram
    autonumber
    actor R as Runner
    participant RC as runCode.ts
    participant RUN as RunController
    participant PL as PermissionLookup
    participant SV as SavedVersion<br/>Reader
    participant SYNC as sync-service /internal
    participant Q as RunQueueGate
    participant DR as DockerRunner
    participant BC as RoomBroadcast<br/>Service
    R->>RC: Run (entry file or one module)
    RC->>RUN: POST /v1/runs {request_id, room_id, session_id, language, stdin, source:{kind:"saved"}}
    RUN->>RUN: validate body, language, source
    RUN->>PL: lookup(roomId, sessionId)
    PL->>SYNC: GET /internal/rooms/{id}/sessions/{sid}
    SYNC-->>PL: role, mode, language, can_run, ai_enabled
    alt can_run is false
        RUN-->>RC: 403 RUN_NOT_ALLOWED {reason}
    else allowed
        RUN->>SV: readSnapshot(roomId, source)
        SV->>SYNC: POST /internal/rooms/{id}/snapshot
        SYNC-->>SV: saved module versions (FR25.1)
        RUN->>Q: run(requestId, execute(spec))
        alt no free slot
            Q-->>RC: 503 QUEUE_FULL + Retry-After
        else slot free
            Q->>DR: execute(RunSpec)
            DR->>DR: compile + run containers (--network none, limits)
            DR-->>RUN: ExecutionResult
            RUN->>RUN: buildResponse (runner, saved versions, failure module: FR26, FR28)
            RUN->>BC: broadcast(roomId, sessionId, response)
            BC->>SYNC: POST /internal/rooms/{id}/messages (runner only in Open mode)
            SYNC-->>R: run-result on control socket, run record stored (FR29)
            RUN-->>RC: 200 RunResponse
        end
    end
```

*Figure 10a. Code run in Open mode (saved versions). Every call from `PermissionLookup` and `SavedVersionReader` to sync-service carries `X-Internal-Token`.*

```mermaid
sequenceDiagram
    autonumber
    actor R as Runner
    participant RUN as RunController
    participant AS as AnalysisService
    participant PL as PermissionLookup
    participant AI as ai-ml-service
    participant BC as RoomBroadcast<br/>Service
    participant SYNC as sync-service /internal
    opt request named an analysis task (NFR9: after the result)
        RUN->>AS: performAnalysisWithFreshSwitchAsync(...)
        AS->>PL: lookup again: same member, ai_enabled?
        AS->>AI: POST /v1/analyses/{task}
        AI-->>AS: result, or ai_step skipped
        AS->>BC: broadcastAnalysisResult (same audience)
        BC->>SYNC: POST /internal/rooms/{id}/messages
    end
    opt Share to room (FR27)
        R->>RUN: POST /v1/runs/{request_id}/share {session_id}
        RUN->>BC: broadcast to the whole room
        BC->>SYNC: POST /internal/rooms/{id}/messages
    end
```

*Figure 10b. Analysis after the run, and sharing a result. Code for Figures 10a and 10b: `RunController.run` (`RunController.java:111`), `RunController.shareRun` (`RunController.java:261`), `HttpPermissionLookupService.lookup` (`HttpPermissionLookupService.java:73`), `HttpSavedVersionReader.readSnapshot` (`HttpSavedVersionReader.java:78`), `RunQueueGate.run` (`RunQueueGate.java:59`), `DockerRunner.execute` (`DockerRunner.java:222`), `RoomBroadcastService.broadcast` (`RoomBroadcastService.java:72`), `AnalysisService.performAnalysisWithFreshSwitchAsync` (`AnalysisService.java:122`), `InternalMessageController.broadcast` (`InternalMessageController.java:292`); client `executeRun` (`runCode.ts:459`). In Pair mode the source is `{kind:"inline"}`, there is no snapshot read, and the result goes to the whole room (FR4.5).*

## 6. State diagram: module lifecycle

```mermaid
stateDiagram-v2
    [*] --> Pending : participant requests (createModule, pending=true)
    [*] --> Active : Host creates directly (pending=false)
    Pending --> Active : Host approves (approve)
    Pending --> [*] : Host declines, or requester removed
    state Active {
        [*] --> Clean
        Clean --> Dirty : accepted edit frame (markDirty)
        Dirty --> Clean : owner or writer saves (saveModule, version + 1)
    }
    Active --> Active : rename, transfer, grant/revoke writer, runnable, entry
    Active --> [*] : owner deletes (deleteModule) or room ends
```

*Figure 11. Module states. When a module's owner is removed, the module goes to the Host in the same transaction (FR21.5). This happens in `ModuleService.removeMemberAndReassignModules` (`ModuleService.java:395`).*

## 7. Mapping to code: error codes

The services signal errors with exceptions. At the controller boundary, each one is mapped to a single error code.

| Code | HTTP | Raised by | Mapped in |
|---|---|---|---|
| `NOT_OWNER` | 403 | `SecurityException("NOT_OWNER")` in `ModuleService`, `HostGuard` | `ModuleController`, `HostGuard.requireHost` |
| `NOT_MODULE_WRITER` | 403 | `ModuleService.saveModule` | `ModuleController.saveModule` (`ModuleController.java:718`) |
| `LIMIT_REACHED` | 409 | `ModuleService.createModule`, `ModuleService.approve`, `ModuleService.saveModule` | `ModuleController` |
| `ROOM_FULL`, `NAME_TAKEN`, `USER_BLOCKED`, `HOST_NOT_PRESENT` | WS `join-refused` | `RoomService.join` | `ControlHandler.handleJoin` |
| `PERSISTENCE_UNAVAILABLE` | 503 | `JpaRoomPersistence` | `PersistenceErrorAdvice` |
| `RUN_NOT_ALLOWED` | 403 | `RunNotAllowedException` | `GlobalExceptionHandler` |
| `QUEUE_FULL` | 503 | `QueueFullException` | `QueueFullExceptionHandler` |
| `RUN_BUDGET_EXCEEDED` | 429 | `RunBudgetExceededException` | `RunBudgetExceededExceptionHandler` |
| `ROOM_SERVICE_UNAVAILABLE` | 503 | `RoomServiceUnavailableException` | `GlobalExceptionHandler` |
| `MODULE_NOT_RUNNABLE`, `MODULE_NOT_SAVED`, `NO_ENTRY_FILE` | 422 | the snapshot read | `GlobalExceptionHandler` |
| `REQUEST_TOO_LARGE` / 413 | 413 | `RequestBodySizeLimitFilter` | the filter itself |

The full list, with response bodies, is in `docs/api-contracts.md` (section V2.12, "All HTTP error codes in one place").

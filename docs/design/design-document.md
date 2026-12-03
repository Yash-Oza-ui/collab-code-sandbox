# Design Document: CollabCode (collaborative code sandbox)

IT314 Software Engineering, Group 32.

| Item | Value |
|---|---|
| Project | CollabCode, repository `Yash-Oza-ui/collab-code-sandbox` |
| Prepared by | Femina Rathod, Group 32 |
| Code described | `main` at commit `096682f` (3 December 2026) |
| Related documents | System Design (`docs/design/system-design.md`), Object Design (`docs/design/object-design.md`) |

This document collects the UML diagrams of our project in one place: class diagrams, sequence diagrams, activity diagrams and state diagrams. Many of them also appear in the System Design and Object Design documents, where they are explained in more detail. The activity diagrams and the Host-departure state diagram are new here. Every diagram was drawn from the code at the commit above, and the caption of each new diagram names the code it comes from.

## 1. Class diagrams

The class diagrams show the main classes of each service. We left out getters, setters and small helper classes so the diagrams stay readable.

### 1.1 Rooms and members (sync-service)

A `Room` holds its members, its mode (Pair or Open) and the Host settings. `RoomService` applies every change to a room, and `RoomStore` keeps the rooms in memory.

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

*Figure 1. Room model of sync-service (`room` package).*

### 1.2 Open mode workspace (sync-service)

In Open mode a room has modules. Each module has one owner and a set of writers. `ModuleService` checks the rules (one owner, one entry file, the module limit, unique names) before it changes anything.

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

### 1.3 Running code (execution-service)

`RunController` handles one run from start to end. It asks sync-service for permission, reads the saved versions, waits for a free slot in `RunQueueGate` and calls the `CodeRunner`, which is `DockerRunner` in production.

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

*Figure 3. The run use case in execution-service: `RunController` and the classes it uses.*

### 1.4 AI analyses (ai-ml-service)

ai-ml-service is written in Python. Its main parts are the analysis routes, the LLM client, the usage counters, the rate limiter, the cache and the slowdown store.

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

*Figure 4. ai-ml-service classes and the two main functions. `MeasurementRunner` is defined at `internal_runner.py:286`, `HttpInternalRunClient` at `internal_runner.py:514`, `LLMClient` at `client.py:131`, `UsageTracker` at `counters.py:192`, `RoomRateLimiter` at `limiter.py:17`, `AnalysisCache` at `cache.py:710` and `SlowdownStore` at `slowdown.py:163`.*

## 2. Sequence diagrams

The sequence diagrams show the order of calls for the three most important use cases: joining a room, getting a module approved and running code.

### 2.1 Joining a room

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

*Figure 5. Join. Code: `ControlHandler.afterConnectionEstablished` (`ControlHandler.java:121`), `ControlHandler.handleJoin` (`ControlHandler.java:312`), `RoomService.join` (`RoomService.java:88`); client `connectAwarenessWs` (`awarenessWs.ts:492`), `sendJoin` (`awarenessWs.ts:741`).*

### 2.2 Requesting a module and getting it approved (Open mode)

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

*Figure 6. Module request and approval (US-40, FR21.1, FR21.2). Code: `ModuleController.createModule` (`ModuleController.java:137`), `ModuleController.approveModule` (`ModuleController.java:209`), `ModuleService.createModule` (`ModuleService.java:104`), `ModuleService.approve` (`ModuleService.java:169`); client `requestModule` (`workspaceApi.ts:202`), `approveModule` (`workspaceApi.ts:212`).*

### 2.3 Running code (Open mode)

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

*Figure 7. Code run in Open mode (saved versions). Every call from `PermissionLookup` and `SavedVersionReader` to sync-service carries `X-Internal-Token`.*

## 3. Activity diagrams

The activity diagrams show the decisions the server makes, in the same order as the code makes them.

### 3.1 Joining a room

When a browser sends `join` on the control socket, `RoomService.join` checks the request step by step. The first check that fails decides the refusal reason.

```mermaid
flowchart TD
    S([join message received]) --> A{Room exists<br/>and is open?}
    A -- no --> R1[Refuse: ROOM_CLOSED]
    A -- yes --> B{Session is blocked?}
    B -- yes --> R2[Refuse: USER_BLOCKED]
    B -- no --> C{Session already<br/>a member?}
    C -- yes --> J1([Join again with the same Member])
    C -- no --> D{Pair mode, Host required<br/>and Host not present?}
    D -- yes --> R3[Refuse: HOST_NOT_PRESENT]
    D -- no --> E{Display name already<br/>used in the room?}
    E -- yes --> R4[Refuse: NAME_TAKEN]
    E -- no --> F{Room full and<br/>no owner token?}
    F -- yes --> R5[Refuse: ROOM_FULL]
    F -- no --> G{Room needs<br/>Host approval?}
    G -- yes --> R6[Refuse: APPROVAL_PENDING]
    G -- no --> H[Create Member:<br/>HOST if owner token matches,<br/>else PARTICIPANT]
    H --> I[Write member to PostgreSQL]
    I --> K[Add member to the room in memory]
    K --> J2([Send joined and the new roster])
```

*Figure 8. Activity of a join request. Code: `RoomService.join` (`RoomService.java:88`), `ControlHandler.handleJoin` (`ControlHandler.java:312`).*

### 3.2 Handling an edit frame

Every binary frame on a document socket goes through `DocumentHandler.handleBinaryMessage`. The handler only reads the first bytes of a frame. It never parses or stores the document.

```mermaid
flowchart TD
    S([Binary frame from a browser]) --> A{Frame larger<br/>than 1 MiB?}
    A -- yes --> X[Close the socket with 1009]
    A -- no --> B{Is it a document change?<br/>first two bytes}
    B -- no --> D{Awareness frame?}
    D -- yes --> E[Clean the awareness data<br/>and echo it to the sender]
    D -- no --> F
    E --> F[Forward to the other sockets<br/>of the same room and document]
    B -- yes --> C{May the sender edit?<br/>Pair: member canEdit<br/>Open: ModuleService.canEdit}
    C -- no --> G[Drop the frame and send<br/>edit-rejected to the sender]
    C -- yes --> F
```

*Figure 9. Activity of the edit check. Code: `DocumentHandler.handleBinaryMessage` (`DocumentHandler.java:321`), `DocumentHandler.isDocumentChange` (`DocumentHandler.java:473`), `ModuleService.canEdit` (`ModuleService.java:597`).*

### 3.3 Saving a module (Open mode)

```mermaid
flowchart TD
    S([Save request]) --> A{Room is in<br/>Open mode?}
    A -- no --> R0[Error]
    A -- yes --> B{Module exists?}
    B -- no --> R1[MODULE_NOT_FOUND]
    B -- yes --> C{Module still<br/>pending approval?}
    C -- yes --> R2[MODULE_PENDING]
    C -- no --> D{Caller is a writer<br/>and not an Observer?}
    D -- no --> R3[NOT_MODULE_WRITER]
    D -- yes --> E{Text larger than<br/>max module size?}
    E -- yes --> R4[LIMIT_REACHED,<br/>old saved version kept]
    E -- no --> F[Write the new version<br/>to PostgreSQL]
    F --> G[Update memory:<br/>version + 1, saved text, saved by, saved at]
    G --> H([Return the saved module])
```

*Figure 10. Activity of saving a module. Code: `ModuleService.saveModule` (`ModuleService.java:637`).*

### 3.4 Running code

This diagram shows a run request from the moment it reaches execution-service until the result is sent back.

```mermaid
flowchart TD
    A["Client: POST /v1/runs"] --> B{"Body valid?<br/>size, fields, language"}
    B -- no --> X1["422 / 413 error"]
    B -- yes --> C["Permission lookup<br/>GET /internal/rooms/{id}/sessions/{sid}"]
    C --> D{"can_run?"}
    D -- no --> X2["403 RUN_NOT_ALLOWED<br/>reason observer / run_revoked / host_only"]
    D -- yes --> E{"source kind"}
    E -- "inline (Pair)" --> F["RunSpec from request files"]
    E -- "saved (Open)" --> G["POST /internal/rooms/{id}/snapshot<br/>saved versions only (FR25.1)"]
    G --> F
    F --> H{"Queue slot free?<br/>RunQueueGate"}
    H -- no --> X3["503 QUEUE_FULL + Retry-After"]
    H -- yes --> I["DockerRunner: new container,<br/>limits, run, destroy"]
    I --> J["Build RunResponse, store in RunResultStore"]
    J --> K["POST /internal/rooms/{id}/messages<br/>audience: room (Pair) or runner (Open)"]
    K --> L["HTTP 200 to the runner"]
    J -. "only if a task was asked" .-> M["Async analysis on executor<br/>re-check AI switch, call ai-ml-service"]
    M -. later .-> N["analysis-result to the same audience"]
```

*Figure 11. Control flow of one run (the order of checks comes from `docs/api-contracts.md`, "Order of checks on POST /v1/runs").*

## 4. State diagrams

### 4.1 Room lifecycle

```mermaid
stateDiagram-v2
    [*] --> Open : POST /v1/rooms (RoomController.createRoom)
    Open --> HostAway : Host's last control socket closes<br/>(HostDepartureManager.hostDisconnected)
    HostAway --> Open : Host rejoins<br/>(hostReturned) or Host role transferred
    HostAway --> Closed : deadline passed<br/>(checkExpiredDepartures -> closeRoom)
    Open --> Open : regenerate link (new room id, block list cleared)
    Closed --> [*] : tombstone kept; new connections get 4410
    note right of Closed
        RoomCleanupCoordinator.endRoom:
        one transaction deletes members, modules,
        runs, saved tests and audit entries,
        closes sockets with 4410 and notifies
        execution-service (US-56, FR32)
    end note
```

*Figure 12. Room lifecycle.*

### 4.2 Module states (Open mode)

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

*Figure 13. Module states. When a module's owner is removed, the module goes to the Host in the same transaction (FR21.5). This happens in `ModuleService.removeMemberAndReassignModules` (`ModuleService.java:395`).*

### 4.3 Host departure timer

When the Host's last connection closes, sync-service does not close the room at once. It starts a timer (30 s by default, `app.room.limits.host-leaves-timeout-ms`). After a restart every open room gets the longer of this timeout and the restart grace (120 s by default, `app.room.restart-grace-ms`), so a Host who is still reconnecting does not lose the room. A scheduled check runs every second.

```mermaid
stateDiagram-v2
    [*] --> HostConnected
    HostConnected --> DeparturePending : last Host connection closed
    [*] --> DeparturePending : sync-service restarted
    DeparturePending --> HostConnected : Host joins again
    DeparturePending --> HostConnected : Host role transferred
    DeparturePending --> DeparturePending : deadline passed but database unavailable, retry
    DeparturePending --> Closed : deadline passed and still no Host
    Closed --> [*]
```

*Figure 14. States of the Host departure timer. Code: `HostDepartureManager.hostDisconnected` (`HostDepartureManager.java:60`), `HostDepartureManager.scheduleAfterRestart` (`HostDepartureManager.java:78`), `HostDepartureManager.hostReturned` (`HostDepartureManager.java:84`), `HostDepartureManager.checkExpiredDepartures` (`HostDepartureManager.java:95`).*

# System Design: CollabCode (collaborative code sandbox)

IT314 Software Engineering, Group 32. This document covers all the sprints we implemented, taken together (Sprint 2 to Sprint 6 of `docs/IT314_Group32_Backlog_v2_Final.md`, section 9).

| Item | Value |
|---|---|
| Project | CollabCode, repository `Yash-Oza-ui/collab-code-sandbox` |
| Prepared by | Femina Rathod, Group 32 |
| Code described | `main` at commit `096682f` (3 December 2026) |
| Live client | `https://collab-code-sandbox.vercel.app/` |
| Requirement sources | `docs/IT314_Group32_Requirements_v2_Final.md` (FR, NFR, DR, CR ids), `docs/IT314_Group32_Backlog_v2_Final.md` (US and T ids) |
| Companion document | `docs/design/object-design.md` (classes, interfaces, patterns, sequence diagrams) |

We read every class, method and line number below from the code at that commit. File references are written as `File.java:line`. When something is not in the repository (for example the TLS set-up on the server), the text says so.

## 1. Purpose and scope

CollabCode is a code editor that runs in the browser. Several people can edit the same code live and run it in an isolated Docker container. Each room has one of two modes, which is fixed when the room is created (FR17, `docs/decisions/two-room-modes.md`):

- **Pair mode**: one shared file. The Host decides who may edit it (FR18, FR19.1 to FR19.3).
- **Open mode**: a workspace of modules. Each module has one owner and can have extra writers. Runs use the last saved version of each module (FR20 to FR28).

On top of this, the system offers optional AI analyses of a run (time complexity, slowdown detection, failing inputs and C/C++ crash explanation, FR36 to FR40), GitHub sign-in and public file import (FR10), an audit log (FR34) and room limits (NFR15).

This document describes the architecture: the design goals, subsystems, deployment, stored data, access control, control flow and boundary conditions. The object-level design is in the companion document.

## 2. Design goals

The design goals come from the non-functional and domain requirements. For each goal, the table says where the code meets it.

| # | Design goal | Requirements | How the design meets it |
|---|---|---|---|
| G1 | Low edit latency | NFR1, NFR2, CR13 | sync-service passes Yjs binary frames on without parsing the document. The permission check on each frame reads only the first two bytes (`DocumentHandler.isDocumentChange` (`DocumentHandler.java:473`)) and a member lookup kept in memory. The relay path never touches the database (`docs/decisions/persistence.md`, D1). |
| G2 | Conflict-free merging | FR2, FR11.2 | The client holds Yjs CRDT documents (a CRDT is a data structure that merges edits from many people without conflicts). The server only forwards updates. There is one Yjs document per Pair room (`main`) or per module (`doc_id = module_id`). |
| G3 | Server-side enforcement of rights | NFR13, FR9.4, FR18, FR22.2, FR41.4 | Edit rights are checked on every document frame (`DocumentHandler.handleBinaryMessage` (`DocumentHandler.java:321`)). Host actions need the owner token. Run permission is asked from sync-service on every run (`docs/api-contracts.md` V2.11). |
| G4 | Safe execution of untrusted code | NFR3.1 to NFR3.4, NFR4.1 to NFR4.5, FR5.1, FR5.2, DR2 | execution-service starts a new Docker container for every run. The container has no network and has limits on memory, PIDs, time and output (section 7.3). |
| G5 | Responsiveness under load | FR16, NFR14 | execution-service has a bounded run queue (`QUEUE_FULL`) and a per-request run budget for repeated runs. |
| G6 | AI never blocks or leaks | NFR9, NFR5.1, FR12, FR35, NFR7.2, NFR8.2 | We return and broadcast the run result first. The AI analysis runs afterwards, asynchronously. AI steps need user consent and the Host AI switch. A monthly cap and an hourly room limit stop paid calls. |
| G7 | Configurable limits per host | DR3, NFR15 | Every limit is a Spring property or an environment variable (`docs/host-config.md`), for example `app.room.limits.max-members-per-room`. |
| G8 | Rooms survive a redeploy | FR9.5, FR21.3, FR25.1, FR34 | sync-service owns a write-through PostgreSQL store (each change is written to the database, then to memory). State is loaded again at start-up (section 6). |
| G9 | Privacy and secrets | NFR10, NFR8.2, NFR16 | No secret is kept in git (gitleaks runs in CI). We store only hashes of session ids and owner tokens. Room ids have 128 random bits (`RoomIds.generate` (`RoomIds.java:22`)). |
| G10 | Maintainability | NFR11 | Four parts (the client and the three services), each built separately, with written contracts (`docs/api-contracts.md`, `docs/ai-ml-contract.md`). Every change goes through a reviewed pull request with a green CI build. |

We made these trade-offs on purpose:

- **Latency over parsing (CR13).** The relay does not parse Yjs content. Because of this, the live document of a module can grow past the saved-size limit between saves. The limit is checked when saving (`docs/us63-limit-rationale.md`).
- **One sync-service instance.** The WebSocket registry and the memory cache live in one process. The database is a safety net for restarts. It is not a design for running several instances (`docs/decisions/persistence.md`, limitation 5).
- **Saved-version runs in Open mode (FR25.1).** A half-typed line cannot break a run. The cost is that users have to press Save before Run.

## 3. Architecture overview

The system has three back-end services (sync-service, execution-service and ai-ml-service) and a thin browser client that talks to them directly. There is no API gateway (`docs/api-contracts.md`, section 1). We use these architectural styles:

- **Client/server** between the browser and the services (REST over HTTPS, WebSocket over WSS).
- **Publish/subscribe relay** inside sync-service. A room is a topic, and each connected socket is a subscriber (`RoomRegistry`).
- **Service-oriented decomposition.** Each service owns its own data and is reached only through its API.
- **Sandbox.** User code runs in short-lived Docker containers. execution-service starts them through the host Docker socket.

```mermaid
flowchart TB
    subgraph Browser["Browser (React + Monaco + Yjs)"]
        UI["client/src<br/>RoomPage, CreateRoomScreen"]
        WS["awarenessWs.ts<br/>control + document sockets"]
    end
    subgraph Backend["Azure VM, Docker Compose"]
        SYNC["sync-service :8081<br/>Spring Boot<br/>rooms, roles, modules,<br/>relay, audit, GitHub"]
        DB[("PostgreSQL 16<br/>schema sync")]
        EXEC["execution-service :8082<br/>Spring Boot<br/>run API, queue, budget"]
        AI["ai-ml-service :8000<br/>FastAPI<br/>analyses, LLM, cost cap"]
        SBX["Sandbox containers<br/>collab-sandbox-*"]
    end
    GH["GitHub OAuth + REST API"]
    LLM["External LLM API"]
    UI -- "REST /v1/rooms, /v1/rooms/{id}/..." --> SYNC
    WS -- "WSS /ws/rooms/{id} (JSON)<br/>/ws/rooms/{id}/docs/{doc} (Yjs binary)" --> SYNC
    UI -- "REST /v1/runs, /v1/analyses" --> EXEC
    SYNC -- "JPA / JDBC" --> DB
    SYNC -- "OAuth, public file fetch" --> GH
    EXEC -- "/internal/rooms/{id}/sessions, /snapshot, /messages<br/>X-Internal-Token" --> SYNC
    SYNC -- "/internal/rooms/{id}/ended" --> EXEC
    EXEC -- "docker run (Docker socket)" --> SBX
    EXEC -- "analysis requests" --> AI
    AI -- "/internal runs (measurement,<br/>test batch, sanitizer)" --> EXEC
    AI -- "only with consent + AI switch on" --> LLM
```

*Figure 1. Component view of the deployed system.*

## 4. Subsystem decomposition

### 4.1 Subsystems and their responsibilities

| Subsystem | Folder / package | Responsibility | Main requirements |
|---|---|---|---|
| Web client | `client/src` | Create and join rooms, Monaco editor bound to Yjs, presence, Host controls, module workspace, run panel and output, insights, GitHub import, zip export | FR1, FR3, FR11, FR14, FR24.2, FR33, NFR12 |
| Room management | `sync-service` `room` | Room, member and role model, join rules, Host transfer, removal and block list, Host-departure timer, room end | FR1, FR9, FR17, FR31, FR32, FR42, NFR15 |
| Real-time relay | `sync-service` `handler`, `config.WebSocketConfig` | Control socket (JSON messages) and document socket (Yjs frames), with the edit-permission check | FR2, FR3, FR18, FR22.2, NFR1, NFR13 |
| Workspace | `sync-service` `module` | Modules, ownership, writers, save, runnable flag, entry file, snapshot for runs | FR20 to FR25, FR28, DR4 |
| Room REST API | `sync-service` `controller` | Host and member operations over HTTP (`/v1/...`) | FR9, FR19, FR21.1 to FR21.5, FR22.1, FR34, FR35.1, FR41 |
| Internal API | `sync-service` `internal` | Permission lookup, saved-version snapshot, result delivery and run history, for execution-service | FR4.5, FR26, FR27, FR29, FR41.4 |
| Audit | `sync-service` `audit` | Audit log of role and permission changes | FR34 |
| Run records | `sync-service` `run` | Run history, retention sweep, saved test cases | FR15, FR29, FR38.2 |
| Persistence | `sync-service` `persistence` | Write-through PostgreSQL store, restore at start-up | FR9.5, FR32, FR34 (durability of the above) |
| GitHub platform | `sync-service` `platform.github` | OAuth sign-in and public file import, outside the sandbox | FR10.1, FR10.2, CR05 |
| Execution | `execution-service` | Run API, request validation, permission lookup, snapshot read, queue, budget, Docker runner, result broadcast, share, analysis trigger | FR4, FR5, FR6, FR16, FR26 to FR28, NFR3, NFR4, NFR14 |
| AI/ML | `ai-ml-service/app` | Analyses (Task 1 to Task 4), cache, rate limit, counters, cost cap, LLM client | FR36 to FR40, NFR5, NFR7, NFR8 |
| Data store | PostgreSQL 16 (`postgres` service) | Rooms, members, modules, writers, run records, saved tests, audit entries | see section 6 |

We decided in `docs/decisions/platform-home.md` (T-05) to place the platform features (room state, block list, GitHub import, retention) in sync-service, and AI consent and the cost cap in ai-ml-service.

### 4.2 Layers inside sync-service

sync-service is the largest subsystem. Its packages form layers, and each layer calls only the layers below it.

```mermaid
flowchart TB
    subgraph L1["Interface layer"]
        H["handler<br/>ControlHandler, DocumentHandler"]
        C["controller<br/>RoomController, ModuleController,<br/>MemberController, MembershipController,<br/>HostTransferController, RunPermissionController,<br/>EditRequestController, AiSwitchController,<br/>AuditLogController, SavedTestCaseController, HostGuard"]
        I["internal<br/>InternalMessageController"]
        G["platform.github<br/>GitHubAuthController, GitHubImportController"]
    end
    subgraph L2["Application / domain layer"]
        RS["room<br/>RoomService, HostDepartureManager,<br/>RoomCleanupCoordinator, RoomEndedNotifier,<br/>Room, Member, RoomMessages"]
        MS["module<br/>ModuleService, ModuleRecord,<br/>ModuleFileNameValidator"]
        AU["audit<br/>AuditLogService"]
        RR["run<br/>RunRecordStore, SavedTestCaseStore,<br/>RunHistoryRetentionSweep"]
    end
    subgraph L3["State and storage layer"]
        ST["room.RoomStore, room.RoomRegistry<br/>(in-memory read model, socket registry)"]
        P["persistence<br/>RoomPersistence (port),<br/>JpaRoomPersistence (adapter), RoomStateLoader"]
        RP["persistence.repository + entity<br/>8 Spring Data JPA repositories"]
    end
    H --> RS
    H --> MS
    C --> RS
    C --> MS
    C --> AU
    I --> RS
    I --> MS
    I --> RR
    G --> MS
    RS --> ST
    MS --> ST
    RS --> P
    MS --> P
    AU --> P
    RR --> P
    P --> RP
```

*Figure 2. Layers of sync-service.*

`handler.RelayHandler` (the single-socket relay from Sprint 1) is still in the source tree. It is not registered in `WebSocketConfig.registerWebSocketHandlers` (`WebSocketConfig.java:113`), so it is not used at run time.

### 4.3 Service interfaces

| Interface | Provider | Consumer | Protocol and path | Authentication |
|---|---|---|---|---|
| Room REST API | sync-service | client | HTTPS `POST /v1/rooms`, `/v1/rooms/{roomId}/...` (modules, members, edit requests, run policy, AI switch, audit log, saved tests, import) | `X-Session-Id` header. Host actions also need `X-Owner-Token` |
| Control socket | sync-service | client | WSS `/ws/rooms/{room_id}?session_id=...`, JSON text frames (`join`, `joined`, `join-refused`, `roster`, `module-updated`, `edit-rejected`, `run-result`, `analysis-result`, `audit-entry`, ...) | Session id in the query. The Origin must equal `CLIENT_ORIGIN` |
| Document socket | sync-service | client | WSS `/ws/rooms/{room_id}/docs/{doc_id}?session_id=...`, Yjs binary frames (max 1 MiB) | The client must have joined on the control socket first (otherwise close `4406`) |
| GitHub auth | sync-service | client | `/v1/auth/github/login`, `/callback`, `/session`, `/logout` | HttpOnly `SESSION` cookie |
| Run API | execution-service | client | HTTPS `POST /v1/runs`, `POST /v1/runs/{requestId}/share`, `POST /v1/analyses` | Session id in the body, checked through the permission lookup |
| Internal room API | sync-service | execution-service | `GET /internal/rooms/{id}/sessions/{sid}`, `POST /internal/rooms/{id}/snapshot`, `POST /internal/rooms/{id}/messages`, `GET`/`DELETE /internal/rooms/{id}/runs`, `GET /internal/rooms/{id}/modules` | `X-Internal-Token` = `INTERNAL_API_TOKEN` |
| Room-ended notice | execution-service | sync-service | `POST /internal/rooms/{roomId}/ended` (`RoomEndedNotifier.notifyOnce` (`RoomEndedNotifier.java:95`)) | `X-Internal-Token` |
| AI/ML API | ai-ml-service | execution-service | HTTP `POST /v1/analyses/{complexity,slowdown,failing-input,crash-explanation}`, `DELETE /v1/rooms/{room_id}/state`; base `AI_ML_SERVICE_URL` | None checked on these paths (see section 7.3, item K5) |
| Internal runs | execution-service | ai-ml-service | HTTP `POST /internal/runs` with `purpose` = `measurement`, `test_batch` or `sanitizer`; base `EXECUTION_SERVICE_URL` | `X-Internal-Token`, compared in constant time (`InternalRunController.isValidToken` (`InternalRunController.java:454`)) |

The full request and response shapes are in `docs/api-contracts.md` (T-06, T-17) and `docs/ai-ml-contract.md` (T-07, T-18).

### 4.4 execution-service and ai-ml-service

**execution-service** (Spring Boot 3.3.4, Java 21, package `com.collabcode.execution`) is split into packages by responsibility:

| Package | Classes | Responsibility |
|---|---|---|
| `controller` | `RunController`, `AnalysisController`, `InternalRunController`, `RoomEndedController`, `GlobalExceptionHandler`, `QueueFullExceptionHandler`, `RunBudgetExceededExceptionHandler` | Public run API (`/v1/runs`, `/v1/runs/{id}/share`, `/v1/analyses`), internal runs for ai-ml-service (`/internal/runs`), clean-up when a room ends, error mapping |
| `permission`, `snapshot`, `lookup` | `PermissionLookupService`, `SavedVersionReader`, `WorkspaceModuleLookup` and their `Http*` / `Stub*` implementations | Ask sync-service who the caller is, read saved versions and read module owners. Answers are never cached |
| `queue`, `budget` | `RunQueueGate`, `QueueHealthIndicator`, `RunBudget`, `RunBudgetFactory` | At most `max-queue-length` runs at once (FR16). A per-request run count and time budget for repeated runs (NFR14) |
| `runner` | `CodeRunner`, `BatchRunner`, `DockerRunner`, `FakeCodeRunner`, `ExecutionResult` | Compile and run code in Docker containers. Run a batch of tests in one container (FR38.4) |
| `failure` | `FailureAttributor`, `FailureParser` | Name the failing module, its owner and its last saver (FR28) |
| `broadcast`, `store` | `RoomBroadcastService`, `RunResultStore`, `StoredRun` | Deliver results through sync-service. Keep results for Share (FR27) |
| `analysis` | `AnalysisService`, `FallbackMessageMapper`, `AnalysisResultMessage` | Call ai-ml-service asynchronously after the run (NFR9). Turn failures into fallback messages (FR40.5) |
| `config`, `model`, `exception`, `util` | `ExecutionLimitsProperties`, `ExecutionLanguageProperties`, `RequestBodySizeLimitFilter`, `CorsConfig`, `RunRequest`, `RunSpec`, `RunSource` and subclasses, `InputHasher`, ... | Limits (DR3), 1 MiB body limit, CORS, request and result types |

**ai-ml-service** (Python, FastAPI 0.115, entry point `app/main.py`) holds the AI/ML tasks described in `docs/ai-ml-service.md`:

| Module | Responsibility | Requirements |
|---|---|---|
| `app/routers/analyses.py`, `app/failing_input.py`, `app/routers/explain.py` | HTTP routes `/v1/analyses/complexity`, `/slowdown`, `/failing-input`, `/crash-explanation`, plus usage and room-state clean-up | FR36 to FR39 |
| `app/complexity.py`, `app/verification.py`, `app/rules/patterns.py` | Fit the growth rate on input sizes n, 2n and 4n. Verify a suggested fix. Apply slow-pattern rules before AI | FR36.1 to FR36.4 |
| `app/slowdown.py`, `app/diff.py` | Median and MAD (median absolute deviation) baseline per input hash. Hashes of changed lines | FR37.1 to FR37.4 |
| `app/failing_input.py`, `app/minimizer.py` | Edge-case inputs, test batches through execution-service, input minimisation | FR38.1 to FR38.5 |
| `app/sanitizer.py`, `app/section.py`, `app/llm/explainer.py` | Parse sanitizer reports. Send only the relevant section of code | FR39.2, FR39.3, FR40.2 |
| `app/chain.py` | Cheapest method first: cache, rules, local model hook, paid model | FR40.3 |
| `app/cache.py`, `app/limiter.py`, `app/counters.py`, `app/llm/client.py` | Cache keyed by a hash of the normalised code. Hourly room limit. Usage counters and monthly cost cap. The single LLM gate `call_llm_with_consent` | NFR5.2, NFR5.3, FR40.1, NFR7.1, NFR7.2, FR12.2, FR35.3 |
| `app/internal_runner.py` | Client for execution-service `/internal/runs` (measurement, sanitizer) | FR36.1, FR39.1 |

Only execution-service calls ai-ml-service. The browser and sync-service never do. ai-ml-service calls back into execution-service for every sandbox run it needs. So it never starts containers itself and never has Docker access.

## 5. Hardware/software mapping (deployment)

```mermaid
flowchart TB
    subgraph User["User's computer"]
        BR["Browser<br/>Chrome / Edge / Firefox (NFR12)"]
    end
    subgraph Vercel["Vercel (static hosting)"]
        SPA["client build (Vite)<br/>vercel.json: rewrite all paths to /index.html"]
    end
    subgraph VM["Azure virtual machine"]
        TLS["TLS endpoints :8443 and :9443<br/>(set up on the VM, not in the repository)"]
        subgraph Compose["docker compose (tests/integration/up.sh)"]
            S["sync-service<br/>eclipse-temurin:21-jre-alpine<br/>:8081"]
            E["execution-service<br/>eclipse-temurin:21-jre-alpine + docker-cli<br/>:8082"]
            A["ai-ml-service<br/>python:3.11-slim, uvicorn<br/>:8000"]
            PG[("postgres:16.4-alpine<br/>volume sync-db-data<br/>no published port")]
        end
        DS["Host Docker engine<br/>/var/run/docker.sock"]
        SB["Sandbox containers<br/>one per run"]
    end
    BR -- "HTTPS (page load)" --> SPA
    BR -- "HTTPS + WSS :8443" --> TLS
    BR -- "HTTPS :9443" --> TLS
    TLS --> S
    TLS --> E
    S --> PG
    E -- "mounted socket" --> DS
    DS --> SB
    E <--> A
    S <--> E
```

*Figure 3. Deployment view.*

| Node | What runs there | Source of truth |
|---|---|---|
| Vercel | The static client build. `client/vercel.json` rewrites every path to `/index.html`, so `/room/{id}` links work. | `client/vercel.json`. No workflow in the repository deploys to Vercel. Vercel builds from the Git repository through its own integration. |
| Azure VM | The `docker compose` stack: `postgres`, `sync-service`, `execution-service`, `ai-ml-service`. | `docker-compose.yml`, `tests/integration/up.sh` |
| Sandbox containers | One short-lived container per run. execution-service creates it through the mounted host Docker socket, from the images in `execution-service/runtime-images/{c,cpp,java,javascript,python}`. | `docker-compose.yml` (volume `/var/run/docker.sock`), section 7.3 |
| PostgreSQL | Reachable only on the compose network. Data is kept in the named volume `sync-db-data`. | `docker-compose.yml` |

**Continuous deployment.** `.github/workflows/deploy-vm.yml` runs on every push to `main`. It connects to the VM over SSH (`appleboy/ssh-action@v1.2.0`, with host, user and key taken from repository secrets) and resets `~/collab-code-sandbox` to `origin/main`. It writes the GitHub OAuth values into the VM's `.env`, but only when those secrets are set. Then it runs `bash tests/integration/up.sh`, which rebuilds and restarts the containers. When `up.sh` retries, it uses `docker compose down --remove-orphans` without `-v`, so the database volume survives a redeploy.

**How the client finds the backend.** The client reads three build-time variables in `client/src/config.ts` (`getClientConfig`, line 25): `VITE_SYNC_WS_URL`, `VITE_PLATFORM_API_URL` and `VITE_EXECUTION_API_URL`. Their defaults are `ws://localhost:8081/ws/rooms`, `http://localhost:8081` and `http://localhost:8082`. In the live build they point at the VM's Azure DNS name. sync-service REST and WebSocket use port **8443** (`https://...:8443`, `wss://...:8443/ws/rooms`), and execution-service uses port **9443**. We read these values from the published client bundle, because they are set in Vercel's project settings and are not committed. TLS termination on 8443 and 9443 is configured on the VM itself. Nothing in the repository sets it up, so we do not describe its exact software here.

**Continuous integration.** `.github/workflows/ci.yml` runs on every pull request and every push to `main`. It runs the client build and tests (Node 20), the ai-ml-service tests (Python 3.11), `mvn -B verify` for both Spring services (Temurin 21), pre-commit and gitleaks. It also has an integration job that starts the stack with a random `POSTGRES_PASSWORD` and runs `tests/integration/run-all.sh` (NFR10, NFR11).

## 6. Persistent data management

### 6.1 What is stored where

| Data | Owner | Store | Lifetime |
|---|---|---|---|
| Rooms, members, roles, rights, block list, room switches (AI, Host-only run) | sync-service | PostgreSQL schema `sync` + memory (write-through) | Until the room ends. After that a tombstone row (a small "this room is closed" record) remains (`closed_at`, `close_reason`), so old links get close code `4410` |
| Modules, owners, writers, entry/runnable flags, latest saved text | sync-service | PostgreSQL + memory | Until the module is deleted or the room ends |
| Run records (runner, time, language, files, saved versions, input hash, time, memory) | sync-service | PostgreSQL + memory | Until the FR15 sweep (default 86 400 s, provisional) or room end |
| Saved test cases, audit entries | sync-service | PostgreSQL + memory | Until the room ends. The audit log is trimmed to `app.audit-log.max-entries` (100) |
| Live Yjs documents | clients | browser memory only | Never stored on the server (CR13) |
| Run output and shareable results, run queue | execution-service | memory (`RunResultStore`) | Process lifetime / room end |
| AI cache, counters, rate limiter, slowdown history | ai-ml-service | memory | Process lifetime (FR37.4, FR40.1) |
| Session id, owner token, AI consent | client | browser `localStorage` (`collab_session_id`, `collab_owner_token:{roomId}`) | Browser |
| GitHub sign-in session | sync-service | memory (`GitHubSessionStore`) | Until its TTL runs out. Lost on restart |

The database was added in PR #279 (`docs/decisions/persistence.md`). There is one PostgreSQL 16 database, and it is used **only by sync-service**. execution-service and ai-ml-service have no database and no database credentials.

### 6.2 Schema

Flyway creates the schema from `sync-service/src/main/resources/db/migration/V1__initial_schema.sql` (8 tables in schema `sync`). Hibernate runs with `ddl-auto=validate`, so only Flyway changes the schema.

```mermaid
erDiagram
    ROOM ||--o{ ROOM_MEMBER : "has members"
    ROOM ||--o{ MODULE : "has modules (Open)"
    ROOM ||--o{ RUN_RECORD : "has runs"
    ROOM ||--o{ SAVED_TEST_CASE : "has"
    ROOM ||--o{ AUDIT_ENTRY : "logs"
    ROOM_MEMBER ||--o{ MODULE : "owns"
    MODULE ||--o{ MODULE_WRITER : "grants"
    ROOM_MEMBER ||--o{ MODULE_WRITER : "may write"
    ROOM_MEMBER ||--o{ SAVED_TEST_CASE : "saved"
    RUN_RECORD ||--o{ RUN_SAVED_VERSION : "used"
    ROOM {
        bigint id PK
        varchar room_id UK
        varchar mode
        boolean ai_enabled
        timestamptz closed_at
    }
    ROOM_MEMBER {
        bigint room_pk PK
        varchar member_id PK
        varchar session_id_hash
        varchar role
        boolean can_edit
        boolean can_run
        boolean blocked
    }
    MODULE {
        bigint room_pk PK
        varchar module_id PK
        text name
        varchar owner_member_id FK
        boolean pending
        boolean is_entry
        int saved_version
    }
    MODULE_WRITER {
        bigint room_pk PK
        varchar module_id PK
        varchar member_id PK
    }
    RUN_RECORD {
        bigint id PK
        bigint room_pk FK
        varchar runner_member_id
        timestamptz ran_at
        double execution_time_ms
    }
    RUN_SAVED_VERSION {
        bigint run_id PK
        smallint ordinal PK
        varchar module_id
        int version
    }
    SAVED_TEST_CASE {
        uuid id PK
        bigint room_pk FK
        varchar member_id FK
        varchar failure_type
    }
    AUDIT_ENTRY {
        bigint id PK
        bigint room_pk FK
        varchar action
    }
```

*Figure 4. Persistent data model (main columns only, the full definition is in `V1__initial_schema.sql`).*

The database itself enforces these rules (constraint names are from `V1__initial_schema.sql`):

- One active member per session (`ux_room_member_active_session`).
- Display names are unique per room, compared on an NFKC lower-case key (`ux_room_member_active_name`, FR42).
- An Observer can neither edit nor run (`room_member_observer_rights`, FR9.4).
- A room has at most one entry file (`ux_module_one_entry`, FR20.3).
- Module names are unique per room (`module_room_name_key`, DR4).
- A closed room keeps no owner hash (`room_open_or_tombstone`).

### 6.3 Write-through rule

Every sync-service method that changes state is `synchronized`. Inside the lock it (1) validates the change against memory, (2) writes it to PostgreSQL in one transaction through the `RoomPersistence` port, and (3) only after the commit, applies the same change to memory. Each transaction first locks the room row (`RoomRepository.findByRoomIdForUpdate`, `PESSIMISTIC_WRITE`), so a write cannot overlap with a room end. All reads come from memory, including the edit check on each frame, so the database adds no latency to editing (G1). If the database refuses a write, the request fails with HTTP 503 `PERSISTENCE_UNAVAILABLE` (`PersistenceErrorAdvice`), or with WebSocket close `1011` at join, and memory stays unchanged. Run records and audit entries are best effort. If their insert fails, they are kept in memory only.

## 7. Access control and security

### 7.1 Identity

The product has no user accounts (GitHub login is optional, FR10.1). Identity is built from three values:

| Value | Created by | Used for | Stored on the server as |
|---|---|---|---|
| `session_id` (UUID v4) | The client, once per browser (`localStorage` key `collab_session_id`) | Who the caller is in a room (FR42). Block list (FR9.6) | SHA-256 hash (`SessionIds.hash`) |
| `owner_token` (256 random bits) | sync-service at room creation (`OwnerTokens.generate` (`OwnerTokens.java:25`)). Returned once in `CreateRoomResponse`. Issued again to the new Host on transfer | Proves who the Host is (FR9.5). Sent as `X-Owner-Token` or in the `join` frame, never in a URL | SHA-256 hash, compared in constant time (`OwnerTokens.matches` (`OwnerTokens.java:48`)) |
| `member_id` | sync-service at join (`MemberIds.generate`) | Public id of a person inside a room (roster, attribution) | Plain value |

### 7.2 Access matrix

The rows are operations. The columns are the three roles of `room.Role` (`HOST`, `PARTICIPANT`, `OBSERVER`). The table shows how the server behaves. Its source is the requirement table in section 2.2 of the Requirements document.

| Operation | Host | Participant | Observer | Enforced in |
|---|---|---|---|---|
| Join a room (live read of every document) | yes | yes (unless blocked, the room is full, the Host is not present in Pair mode, or the name is taken) | yes | `RoomService.join` (`RoomService.java:88`) |
| Edit the Pair file | yes | only with edit access (`canEdit`) | no | `DocumentHandler.handleBinaryMessage` (`DocumentHandler.java:321`), `RoomService.computeCanEdit` (`RoomService.java:414`) |
| Edit an Open module | only as owner or writer | only as owner or writer | no | `ModuleService.canEdit` (`ModuleService.java:597`), `ModuleRecord.canEdit` (`ModuleRecord.java:146`) |
| Save a module | owner or writer | owner or writer | no | `ModuleService.saveModule` (`ModuleService.java:637`) |
| Request a module / edit access | (approves) | yes | no | `ModuleController.createModule` (`ModuleController.java:137`), `ControlHandler.handleRequestEditAccess` (`ControlHandler.java:269`) |
| Approve or decline module / edit requests | yes | no | no | `ModuleService.approve` (`ModuleService.java:169`), `EditRequestController.approve` (`EditRequestController.java:71`) |
| Grant or revoke module write access | yes | as module owner | no | `ModuleService.grantWriteAccessResult` (`ModuleService.java:471`) |
| Rename, delete, transfer a module, mark runnable | as owner | as owner | no | `ModuleService.requireOwnedApprovedModule` (`ModuleService.java:763`) |
| Set the entry file | yes | no | no | `ModuleService.setEntry` (`ModuleService.java:786`) |
| Run code | yes | yes, unless Run was taken away or Host-only is on | no | `Room.runDeniedReason` (`Room.java:157`), read by execution-service through `/internal/rooms/{id}/sessions/{sid}` |
| Remove, re-admit, regenerate link, transfer Host, change role, restrict Run, AI switch | yes | no | no | `HostGuard.requireHost` (`HostGuard.java:54`) |
| Read the audit log | yes | yes | yes | `AuditLogController.getAuditLog` (`AuditLogController.java:45`) |

A refused document frame is never forwarded. The sender gets an `edit-rejected` message on its control socket, with reason `observer`, `not_module_writer` or `no_edit_access` (`DocumentHandler.sendEditRejected` (`DocumentHandler.java:494`)). The server rewrites awareness frames, so nobody can fake the name and member id shown with a cursor (`DocumentHandler.sanitizeAwarenessFrame` (`DocumentHandler.java:590`)).

### 7.3 Service-to-service and sandbox security

**Between services.** Internal endpoints use a shared secret header, `X-Internal-Token`. Its value is the environment variable `INTERNAL_API_TOKEN`, which is never committed (NFR10). sync-service checks it on every `/internal/**` call and otherwise answers 401 `UNAUTHORIZED` (`InternalMessageController`). execution-service checks it on `/internal/runs` and `/internal/rooms/{id}/ended` with a constant-time comparison (`MessageDigest.isEqual`). execution-service keeps no permission state of its own. For every run, analysis and share it asks sync-service (`HttpPermissionLookupService.lookup` (`HttpPermissionLookupService.java:73`)), and it fails closed (refuses) if sync-service does not answer.

**Sandbox (NFR3, NFR4, FR5).** `DockerRunner.buildIsolatedContainerProcess` (`DockerRunner.java:127`) starts every run as a new container with these settings:

| Flag | Requirement |
|---|---|
| `--network none` | NFR3.1 (no network) |
| `--user 1001:1001` (for Python, a root supervisor `runner.py` drops the child process to UID 1001), `--cap-drop=ALL`, `--security-opt=no-new-privileges` | NFR3.2 (non-root) |
| `--read-only`, code bind-mounted `readonly` at `/sandbox/code`, `--tmpfs /tmp:rw,noexec,nosuid,size=16m` | NFR3.3, NFR3.4 |
| `--memory N m --memory-swap N m` (N = 128, or 512 for sanitizer runs, DR5) | NFR4.2 |
| `--pids-limit 64` | NFR4.3 |
| Output is cut at `max-output-bytes` (1 MiB), counting stdout and stderr together | NFR4.4 |
| A separate compile container with a 10 s timeout for C, C++ and Java | NFR4.5 |
| The container is removed (`docker rm -f`) and the workspace is deleted after the run (`cleanupAfterExecution`) | FR5.2 |

Images: `collab-sandbox-cpp:0.1.0`, `collab-sandbox-c:0.1.0`, `collab-sandbox-java:0.1.0`, `collab-sandbox-javascript:0.1.0`, `collab-sandbox-python:0.2.0` (`execution-service/runtime-images/*/Dockerfile`). All of them run as user `sandbox`, UID 1001. `RequestBodySizeLimitFilter` limits the request body to 1 MiB before any JSON is parsed.

**Limitations and future work.** We found these points while writing this document, by reading the code at `096682f`. We record them here so the team can decide what to do about them. They are not fixed in this change.

| Id | What is missing today, and what would fix it | Evidence |
|---|---|---|
| K1 | No CPU limit (`--cpus`) is set on any container. No requirement asks for one, but one run can use all CPU cores of the VM. Adding a CPU limit to the run container would fix this. | `DockerRunner.java:127-197` |
| K2 | The 5 s wall-time limit (NFR4.1) is enforced inside the container only for Python (`runner.py`). For C, C++, Java and JavaScript, the run is stopped only after `wall-time-seconds + 30 s` of startup grace has passed. Peak memory is reported as 0 for these languages, because only the Python image writes metrics (FR6). Adding the same in-container time limit and metrics to the other images would fix this. | `DockerRunner.java:431-434`, `CONTAINER_STARTUP_GRACE_SECONDS` |
| K3 | The compile container does not pass `--cap-drop=ALL` or `--security-opt=no-new-privileges`. It already runs without network, as UID 1001 and read-only. Adding the two missing flags would fix this. | `DockerRunner.java:291-305` |
| K4 | `RunSpec.sanitizers` is accepted but not used. Sanitizer builds always use `-fsanitize=address,undefined`. Passing the requested sanitizers to the compile command would fix this. | `DockerRunner.buildCompileCommand` (`DockerRunner.java:876`) |
| K5 | Calls from execution-service to ai-ml-service `/v1/analyses/*` carry no `X-Internal-Token`, and ai-ml-service does not check the token on `DELETE /v1/rooms/{room_id}/state`. Also, `docker-compose.yml` publishes port 8000 on the host. Sending and checking the token on these paths, and not publishing that port, would fix this. | `AnalysisService.performAnalysis` (`AnalysisService.java:148`), `app/routers/analyses.py:994` |
| K6 | `RunQueueGate` is a cap on runs in flight (`Semaphore.tryAcquire`), not a waiting queue. A run beyond the cap is refused at once with 503 `QUEUE_FULL`. This matches FR16's "busy, try again". If runs should wait for a free slot instead, a real waiting queue could be added later. | `RunQueueGate.run` (`RunQueueGate.java:59`) |

### 7.4 Other controls

- **Origin checks.** Both WebSocket paths accept only `CLIENT_ORIGIN` (`WebSocketConfig.java:113`). For the sync-service REST API, CORS on `/v1/**` is limited to the same origin (`RoomCorsConfig`).
- **Unguessable room links (NFR16).** `RoomIds.generate` uses 128 bits from `SecureRandom`.
- **Block list (FR9.6, CR04).** A removed session is blocked at join with `USER_BLOCKED`, so automatic reconnect cannot get around the block. Regenerating the link moves the room to a new id and clears the list (US-28).
- **GitHub import (CR05).** It runs in sync-service, never in a sandbox. Only public repositories are allowed, with the scopes `read:user user:email`. URL parsing is strict (`GitHubRepoCoordinates.parse`), redirects are not followed (`GitHubApiClient`), and there is a rate limit per room (`GitHubImportRateLimiter`).
- **Secrets (NFR10).** `INTERNAL_API_TOKEN`, `POSTGRES_PASSWORD`, the GitHub client secret and the LLM keys come only from the git-ignored `.env` file. gitleaks runs in CI and as a pre-commit hook.
- **Logs (NFR8.2).** No SQL or bind values are logged. The PostgreSQL server runs with `log_error_verbosity=terse` and `log_min_error_statement=panic` (`docker-compose.yml`).

## 8. Global software control

On the server side the system is **event-driven**. There is no central controller:

- **WebSocket events.** For each socket, Spring calls `afterConnectionEstablished`, `handleTextMessage`, `handleBinaryMessage` and `afterConnectionClosed` on `ControlHandler` and `DocumentHandler`. The control socket expects a `join` frame first (`ControlHandler.handleJoin` (`ControlHandler.java:312`)). After that it accepts `request-edit-access`.
- **REST requests.** Each controller method is a short transaction. It validates the input, calls a `synchronized` service method and broadcasts the result over the control sockets (for example `ControlHandler.broadcastModuleUpdated` (`ControlHandler.java:439`)).
- **Concurrency.** `RoomService`, `ModuleService`, `HostDepartureManager` and `RoomCleanupCoordinator` apply changes one at a time through `synchronized` methods. Shared maps are `ConcurrentHashMap`. Sends to one socket are synchronised on that socket.
- **Timers (`@Scheduled`, enabled by `@EnableScheduling` on `SyncServiceApplication`).** `HostDepartureManager.checkExpiredDepartures` (`HostDepartureManager.java:95`) runs every `host-leaves-check-interval-ms` (1 s). `RunHistoryRetentionSweep.sweep` (`RunHistoryRetentionSweep.java:38`) runs every 60 s. `RoomEndedNotifier.retryPending` (`RoomEndedNotifier.java:67`) runs every 500 ms. `GitHubSessionStore.evictExpired` runs every 60 s.
- **Asynchronous AI (NFR9).** `RunController.run` (`RunController.java:111`) first returns and broadcasts the run result. Only then, and only if the request named a `task`, `triggerAsyncAnalysis` hands the work to `AnalysisService.performAnalysisWithFreshSwitchAsync` (`AnalysisService.java:122`). This method runs on its own thread pool. It asks sync-service again whether the Host AI switch is still on (fail closed), calls ai-ml-service, and sends one `analysis-result` (or a fallback message) to the same audience as the run result (CR08). ai-ml-service itself uses `async` FastAPI handlers and `httpx.AsyncClient`.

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

*Figure 5. Control flow of one run (the order of checks comes from `docs/api-contracts.md`, "Order of checks on POST /v1/runs").*

## 9. Boundary conditions

### 9.1 Start-up

1. `postgres` starts. Compose starts `sync-service` only after the `pg_isready` health check passes (`depends_on: condition: service_healthy`).
2. Flyway creates or validates schema `sync`. If PostgreSQL cannot be reached, sync-service does not start.
3. `RoomStateLoader.afterSingletonsInstantiated` (`RoomStateLoader.java:54`) loads tombstones and open rooms (members, modules, writers, runs, saved tests, audit entries) into memory. It gives every open room a Host-departure deadline of `max(host-leaves timeout, APP_ROOM_RESTART_GRACE_MS)` (default 120 s). It also queues again every room-ended notice that was still pending.
4. execution-service and ai-ml-service start with empty memory.

### 9.2 Shutdown and redeploy

A redeploy (`deploy-vm.yml`) restarts every container. Open rooms, owners, modules and saved versions survive in PostgreSQL. Some things are lost, on purpose or by design (`docs/decisions/persistence.md`, section 11):

- live Pair text, if every browser in the room reloads while sync-service is down (there is no server copy, CR13)
- GitHub sign-in sessions
- private run results kept in execution-service memory
- ai-ml-service counters

Clients reconnect automatically with exponential backoff capped at 30 s (`awarenessWs.ts` `scheduleReconnect`, FR11.1). They then resync their Yjs state from the peers (FR11.2).

### 9.3 Room lifecycle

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

*Figure 6. Room lifecycle.*

### 9.4 Failure handling

| Failure | Behaviour | Where |
|---|---|---|
| PostgreSQL down during a change | 503 `PERSISTENCE_UNAVAILABLE`, or close `1011` at join. Memory stays unchanged | `PersistenceErrorAdvice`, `ControlHandler.handleJoin` (`ControlHandler.java:312`) |
| PostgreSQL down during room end | The room stays open. The departure deadline is tried again at the next check | `HostDepartureManager.closeRoom` (`HostDepartureManager.java:119`) |
| sync-service unreachable from execution-service | The run is refused with 503 `ROOM_SERVICE_UNAVAILABLE`. No run happens without a permission answer (fail closed) | `HttpPermissionLookupService.lookup` (`HttpPermissionLookupService.java:73`) |
| execution-service unreachable for the room-ended notice | Retried up to 3 times with exponential backoff, and again after a restart (`remote_cleanup_pending`) | `RoomEndedNotifier.retryPending` (`RoomEndedNotifier.java:67`) |
| Run queue full | 503 `QUEUE_FULL` with `Retry-After` (FR16) | `RunQueueGate.run` (`RunQueueGate.java:59`), `QueueFullExceptionHandler` |
| Run over time or memory | The result is marked `timed_out` / `oom_killed` (NFR4.1, NFR4.2). See K2 for languages other than Python | `DockerRunner.execute` (`DockerRunner.java:222`) |
| AI off, consent missing, cap reached, provider down | `analysis-result` with a fallback message. The run result has already been delivered (FR40.5, NFR7.2) | `FallbackMessageMapper.getFallbackMessage` (`FallbackMessageMapper.java:65`) |
| Document frame over 1 MiB | The socket is closed with `1009` | `DocumentHandler.handleBinaryMessage` (`DocumentHandler.java:321`) |
| Room full, name taken, blocked, Host not present | `join-refused` with `ROOM_FULL`, `NAME_TAKEN`, `USER_BLOCKED` or `HOST_NOT_PRESENT` | `RoomService.join` (`RoomService.java:88`) |

## 10. Traceability: sprints to subsystems

| Sprint (Backlog section 9.3) | Stories | Subsystems built or changed |
|---|---|---|
| Sprint 2 | T-17, T-19, T-20, T-10, US-01, US-02, US-05, US-08, US-09, US-11, US-27, US-17, US-22, US-25 | Contracts; room/role model and owner token (sync-service `room`, `controller`); one RunSpec and Docker runner (execution-service); consent and request control (ai-ml-service) |
| Sprint 3 | US-13, US-16, US-12, US-14, US-10, US-52, US-50, US-64, US-73, US-60, US-34, US-35, US-61, US-04, US-03, US-62, US-54, US-28 | Execution limits, budget, sanitizer run; edit check on the document socket; run permission; Host transfer; block list |
| Sprint 4 | US-71, US-65, US-66, US-70, US-74, US-78, US-36, US-37, US-38, US-39, US-40, US-44, US-43, US-46, US-30, US-55, US-56, US-06 | Test batch runner; AI analyses; Pair edit access and presets; Open workspace (`module`); retention sweep; Host departure and room end |
| Sprint 5 | US-45, US-47, US-48, US-49, US-51, US-42, US-41, US-57, US-58, US-59, US-63, US-69, US-72, T-21 | Save, saved-version runs, share, failure attribution, audit log, AI switch, room limits |
| Sprint 6 | US-53, US-29, US-31, US-07, T-26 | Line authors (`doc-update-author`), GitHub sign-in and import, final-host load test, browser support; persistence (PR #279) |

The requirements that are not complete are listed in the separate "not implemented" deliverable. Two points are visible in the code itself:

- The configuration keys `app.room.limits.aggregate-run-budget-ms` and `max-runs-per-session` are bound in `RoomLimitsProperties` but are not read anywhere (`docs/host-config.md` marks them as not started).
- No endpoint switches join approval on (FR9.3). No controller ever calls `Room.setRequiresApproval`.

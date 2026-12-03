# Persistent database for sync-service

| Field | Value |
|---|---|
| Author | Femina Rathod (Category D) |
| Assigned by | Yash Oza (group leader) |
| Date | 3 December 2026 |
| Status | **Accepted** (decisions D1–D12 approved on 3 December 2026); implemented in this change |
| Requirement sources | `docs/IT314_Group32_Requirements_v2_Final.md`, `docs/IT314_Group32_Backlog_v2_Final.md` |
| Builds on | `platform-home.md` (T-05, section 5 asks for this record), `two-room-modes.md` (T-23), `us56-room-cleanup.md`, `history-retention.md`, `t21-yjs-gc.md`, `us53-line-authors.md` |

## 1. Context

The product has no user accounts. A person is a browser `session_id` and, inside a room, a server-issued `member_id`. A room is a session-scoped workspace: its code and run records are deleted when it ends (FR32), it closes after the Host leaves (FR31.2), and run history expires after a provisional 24 hours (FR15). Nothing in the requirements asks for data to outlive its room.

The real need is narrower: **a live room must survive a restart or redeploy of sync-service.** Every push to `main` redeploys the VM (`deploy-vm.yml`). Before this change a redeploy lost every open room: the owner-token match (FR9.5), modules and owners (FR21.3), saved versions (so Open-mode runs failed, FR25.1), the block list (FR9.6, CR04), the audit log (FR34), run records (FR29) and saved test cases (FR38.2).

## 2. Decision

One PostgreSQL 16 database, used **only by sync-service**, schema `sync`, eight tables. The existing in-memory objects stay and act as a **write-through cache**. execution-service and ai-ml-service get no database and no credentials.

| # | Decision | Chosen |
|---|---|---|
| D1 | Architecture | PostgreSQL owned by sync-service; memory is a write-through cache, so the relay's per-frame permission check never touches the database (CR13, NFR1). |
| D2 | Technology | Spring Data JPA (Hibernate 6.4) + Flyway 9 + pgjdbc, versions from the Spring Boot 3.2.5 BOM. `ddl-auto=validate`: only Flyway changes the schema. |
| D3 | Saved versions | Only the latest saved text of a module is stored. Run records still keep the version numbers they used. |
| D4 | Session id at rest | SHA-256 hash only, like the owner token (T-10). |
| D5 | ai-ml monthly spend | **Not implemented here.** Option (b) (a SQLite file in ai-ml-service) needs the agreement of the ai-ml owners (Category C). Until then ai-ml-service keeps everything in memory (limitation 4). |
| D6 | Host-leaves timer after a restart | Every restored open room gets its first deadline after `max(host-leaves timeout, APP_ROOM_RESTART_GRACE_MS)`; default grace 120 s. |
| D7 | Tests | All sync-service Spring tests run against a real PostgreSQL 16 server. **Deviation:** an embedded PostgreSQL started from Maven-downloaded binaries (`io.zonky.test:embedded-postgres`) is used instead of Testcontainers, because `mvn clean test` must also run where Docker is not available. It is the real PostgreSQL server, same major version. |
| D8 | Deployment | `POSTGRES_PASSWORD` only from `.env`; `up.sh` retry without `-v`; CI generates a random password. The VM `.env` needs the password **before merge** (section 9). |
| D9 | Database down | New error code `PERSISTENCE_UNAVAILABLE`, HTTP 503, and WebSocket close `1011` at join (additive rows in `docs/api-contracts.md`). |
| D10 | Closed-room tombstones | Kept (room id, closed time, reason), so old links still get close code 4410. |
| D11 | Rooms whose Host never joined | Unchanged behaviour (they are not closed by the departure timer). |
| D12 | FR15 period | Stays provisional at 24 h; not decided here. |

## 3. Architecture

### 3.1 Ownership

| Data | Only writer | Store | Read by others through |
|---|---|---|---|
| Rooms, members, roles, permissions, block list, room switches | sync-service | PostgreSQL + memory | existing internal session lookup |
| Modules, owners, writers, entry/runnable, latest saved version | sync-service | PostgreSQL + memory | existing internal snapshot and modules endpoints |
| Run records | sync-service (delivered by execution-service through the existing internal messages endpoint) | PostgreSQL + memory | existing internal runs endpoint |
| Saved test cases, audit log | sync-service | PostgreSQL + memory | existing REST endpoints |
| Shareable run results, queue | execution-service | memory (unchanged) | – |
| AI cache, counters, rate limiter, slowdown history | ai-ml-service | memory (unchanged, FR37.4, FR40.1) | – |
| Session id, owner token, consent, theme | client | browser (unchanged) | – |

### 3.2 How a change is written

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Service method (holds its lock)
    participant DB as PostgreSQL
    participant M as Memory
    C->>S: request (REST or WebSocket)
    S->>M: 1. validate against memory (unchanged rules)
    S->>DB: 2. write the change, ONE transaction
    alt commit succeeded
        S->>M: 3. apply the same change to memory
        S-->>C: success, broadcasts as before
    else database refused or unreachable
        S-->>C: 503 PERSISTENCE_UNAVAILABLE, or close 1011 at join
        Note over M: memory unchanged
    end
```

- The service methods were already `synchronized`; validation, the database write and the memory change all happen inside that lock, so two requests cannot both pass the memory check and then race in the database (`PersistenceConcurrencyTest`).
- Every write transaction first locks the room's row (`SELECT ... FOR UPDATE` through `RoomRepository.findByRoomIdForUpdate`). Writers of one room run under different Java locks (joins, audit, run delivery, saved tests), so this row lock is what stops a write from overlapping a room end: a write that waited sees the tombstone and is refused, and a room end that waited deletes what the write added (`RoomLifecyclePersistenceTest.writeWaitingForRoomEndIsRefused`).
- **One transaction per user action**, including the multi-row ones: member removal with module reassignment and pending-request deletion (US-42, US-40), Host transfer (US-54), entry-file change, link regeneration (US-28), room end (US-56).
- All database code is in `persistence/JpaRoomPersistence` behind the `RoomPersistence` interface. Services default to `NoOpRoomPersistence`, so unit tests that build services with `new` still test the in-memory rules alone; Spring always injects the JPA implementation.
- Reads (join, every edit frame's permission check, snapshots for runs, history, saved tests, audit log) come from memory, so latency is unchanged.

### 3.3 Start-up

`RoomStateLoader` runs once the Spring context is ready (before traffic is served):

1. Load every closed room as a tombstone (4410 for old links).
2. Load every open room with its members (active, removed, blocked), modules, writers, run records, saved tests and audit entries.
3. Give each open room a Host-departure deadline of `max(timeout, restart grace)` (D6). A Host who rejoins in time cancels it as usual.
4. Queue the remote room-ended notification again for every closed room whose `remote_cleanup_pending` is still true. **This closes the gap noted in `us56-room-cleanup.md`** (retry state lost on restart). The flag is cleared after execution-service acknowledges.

The log line at start-up contains counts only.

If PostgreSQL is not reachable at start-up, sync-service does not start (Flyway fails); compose starts sync-service only after the database health check passes.

### 3.4 What is best effort (kept in memory if the database fails)

| Write | Why it does not fail the request |
|---|---|
| Run record | The run already happened; result delivery must not fail because of storage. A record that could not be stored is lost only if sync-service restarts. |
| Audit entry | The permission change it records has already been committed. The entry is written in its own transaction right after; if it fails, it is kept in memory with a temporary id. |
| Retention sweep delete | Memory is swept anyway; the next sweep deletes the stored rows. |
| Remote clean-up acknowledgement | The flag stays true, so the next start-up only resends an idempotent notification. |

### 3.5 Room end

`RoomCleanupCoordinator.endRoom` first runs one transaction that deletes the room's saved tests, run records (their saved-version lines cascade), audit entries, modules (writers cascade) and members, and turns the room row into a tombstone (`closed_at`, `close_reason`, owner hash removed, switches off, `remote_cleanup_pending = true`). Only then is memory cleared and sockets closed with 4410. If the transaction fails, the room stays open everywhere; the Host-departure timer keeps its deadline and tries again on the next check (`HostDepartureManagerTest.databaseFailureKeepsRoomOpenAndDeadlineIsRetried`).

### 3.6 Logging (NFR8.2)

- No SQL or bind-value logging (`show-sql=false`, Hibernate SQL and bind loggers at WARN, `SqlExceptionHelper` OFF, because it prints PostgreSQL's DETAIL line with row values).
- A failed operation is logged as `Persistence operation <name> failed (constraint=<name>)`, `(sqlstate=<code>)` or a fixed message of our own. `PersistenceUnavailableException` carries no cause.
- The PostgreSQL server runs with `log_error_verbosity=terse` and `log_min_error_statement=panic`, so its own log never prints the failing row or statement. The test database uses the same settings.
- `PersistenceFailureTest.joinNotAppliedWhenDatabaseRefuses` checks that neither log contains the display name or the session id.

## 4. ER diagram

```mermaid
erDiagram
    ROOM ||--o{ ROOM_MEMBER : "has members"
    ROOM ||--o{ MODULE : "has modules (Open)"
    ROOM ||--o{ RUN_RECORD : "has runs"
    ROOM ||--o{ SAVED_TEST_CASE : "has"
    ROOM ||--o{ AUDIT_ENTRY : "logs"
    ROOM_MEMBER ||--o{ MODULE : "owns"
    ROOM_MEMBER |o--o{ MODULE : "last saved"
    MODULE ||--o{ MODULE_WRITER : "grants"
    ROOM_MEMBER ||--o{ MODULE_WRITER : "may write"
    ROOM_MEMBER ||--o{ SAVED_TEST_CASE : "saved"
    RUN_RECORD ||--o{ RUN_SAVED_VERSION : "used"

    ROOM {
        bigint id PK
        varchar room_id UK
        varchar mode
        varchar preset
        varchar language
        varchar owner_token_hash
        boolean ai_enabled
        boolean requires_approval
        boolean host_only_run
        timestamptz created_at
        timestamptz closed_at
        varchar close_reason
        boolean remote_cleanup_pending
    }
    ROOM_MEMBER {
        bigint room_pk PK,FK
        varchar member_id PK
        varchar session_id_hash
        varchar display_name
        text display_name_key
        varchar role
        boolean can_edit
        boolean can_run
        timestamptz removed_at
        boolean blocked
    }
    MODULE {
        bigint room_pk PK,FK
        varchar module_id PK
        text name
        varchar owner_member_id FK
        boolean pending
        boolean runnable
        boolean is_entry
        int saved_version
        text saved_text
        varchar saved_by_member_id FK
        timestamptz saved_at
    }
    MODULE_WRITER {
        bigint room_pk PK,FK
        varchar module_id PK,FK
        varchar member_id PK,FK
    }
    RUN_RECORD {
        bigint id PK
        bigint room_pk FK
        varchar runner_member_id
        varchar runner_display_name
        timestamptz ran_at
        varchar language
        text_array files
        varchar input_hash
        double execution_time_ms
        double peak_memory_mb
    }
    RUN_SAVED_VERSION {
        bigint run_id PK,FK
        smallint ordinal PK
        varchar module_id
        text name
        int version
        varchar saved_by_member_id
        varchar saved_by_display_name
        timestamptz saved_at
    }
    SAVED_TEST_CASE {
        uuid id PK
        bigint room_pk FK
        varchar member_id FK
        text input
        varchar failure_type
        varchar language
        text expected_output
        timestamptz created_at
    }
    AUDIT_ENTRY {
        bigint id PK
        bigint room_pk FK
        timestamptz occurred_at
        varchar action
        varchar actor_member_id
        varchar actor_display_name
        varchar target_member_id
        varchar target_display_name
        varchar property
        jsonb old_value
        jsonb new_value
        text details
    }
```

Foreign keys inside a room are composite (`room_pk, ...`), so a row can never point at a member or module of another room.

## 5. Tables

The full definition, with every constraint, is `sync-service/src/main/resources/db/migration/V1__initial_schema.sql`.

| Table | Purpose | Key rules | Rows live until |
|---|---|---|---|
| `room` | Settings and lifecycle; tombstone after the end | `room_room_id_key` (unique id), `room_room_id_format`, `room_mode_fields` (Pair: preset, no language; Open: the reverse, FR17, FR19.2), `room_language_value` (DR1), `room_owner_token_hash_format` (64 hex), `room_open_or_tombstone` (an open room has an owner hash; a tombstone has none) | forever, as a tombstone (D10) |
| `room_member` | One person in one room: role, rights, removal and block | PK `(room_pk, member_id)`; `ux_room_member_active_session` (one active member per session), `ux_room_member_active_name` (FR42, on the NFKC + lower-case key the code uses), `ux_room_member_blocked_session`, `room_member_observer_rights` (an Observer cannot edit or run), `room_member_block_needs_removal` | room end. A removed member keeps its row, so module and audit attribution still work |
| `module` | Open-mode module, pending requests included, with the latest saved version | PK `(room_pk, module_id)`; `module_module_id_key` (an id is never reused); `module_room_name_key` (DR4); `ux_module_one_entry`; `module_pending_not_entry`; `module_saved_fields` (all saved fields or none); `module_owner_fk`, `module_saved_by_fk` to `room_member` | module delete or room end |
| `module_writer` | Write access, M:N | cascades from `module`; `module_writer_member_fk` | revoke, module delete, room end |
| `run_record` | FR29 run record | `run_record_input_hash_format`; indexes for room history, input-hash filter and the retention sweep | FR15 sweep or room end |
| `run_saved_version` | Saved versions one run used (FR26) | PK `(run_id, ordinal)`; cascades from `run_record` | with its run |
| `saved_test_case` | FR38.2 saved minimised input, private to its member | same length, failure-type and language limits as the controller; `saved_test_case_member_fk` | room end |
| `audit_entry` | FR34 audit log | values stored as JSON, so a boolean stays a boolean; trimmed to `APP_AUDIT_LOG_MAX_ENTRIES` per room | trimmed or room end |

Choices worth knowing:

- **Foreign keys to `room_member` are `DEFERRABLE INITIALLY DEFERRED`.** When a room row is deleted, PostgreSQL runs the room → member and room → module cascades as separate steps, and an immediate check could see a member gone while a module that names it is not yet gone (`SchemaConstraintsTest.roomCascade` found this). Members are never deleted on their own (removal sets `removed_at`), so nothing else changes; the check still runs at commit.
- **Run records and audit entries store names as snapshots, not FKs.** They are historical facts; a module can be deleted later while its run history must still name it.
- **Not stored:** live Yjs documents (CR13), earlier saved texts (D3), the module "dirty" dot (set on the relay path; it reappears on the next edit), pending Pair edit requests (cleared on disconnect anyway), departure deadlines (recomputed, D6), plain session ids and owner tokens (D4, T-10), GitHub tokens (memory only), AI consent (client), run output and shareable results (execution-service memory).
- **No cascade is blind:** deleting a member that a module, writer row or saved test still names is refused by the database (`SchemaConstraintsTest.cascadesAndNoAction`).

## 6. Requirement-to-database traceability

"Test" names are JUnit tests in `sync-service/src/test/java/com/collabcode/syncservice/`; all were run (section 8). Integration scripts in `tests/integration/` were **not** run (no Docker where this was built).

| Requirement | Table / column / constraint | Write path | Test |
|---|---|---|---|
| FR1, FR17, FR19.2 | `room.mode`, `preset`, `language`, `room_mode_fields` | `RoomStore.put` | `SchemaConstraintsTest.roomModeFields`, `RestartIntegrationTest.stateSurvivesRestart` |
| NFR16 | `room_room_id_key`, `room_room_id_format` | create, regenerate | `SchemaConstraintsTest.roomIdRules` |
| FR9.5, T-10 | `room.owner_token_hash` | create, transfer | `RestartIntegrationTest` (owner token still matches; Host keeps Host rights after restart) |
| FR9.3, FR35.1, FR41.3 | `room.requires_approval`, `ai_enabled`, `host_only_run` | Host switches (AI, Host-only run). No endpoint changes join approval yet, so it keeps its create-time value. | `RestartIntegrationTest` (AI off and Host-only run survive) |
| FR14, FR42 | `room_member.display_name(_key)`, `ux_room_member_active_name`, `ux_room_member_active_session` | join | `SchemaConstraintsTest.uniqueActiveNames`, `.sessionRules`; `PersistenceConcurrencyTest`; `RestartIntegrationTest` (same session → same `member_id`) |
| FR9.4, FR41.1, FR41.2, FR19.1 | `room_member.role`, `can_edit`, `can_run`, `room_member_observer_rights` | role and permission changes | `SchemaConstraintsTest.memberChecks`; `RestartIntegrationTest` (Observer and run revoke survive) |
| FR9.6, CR04 | `room_member.removed_at`, `blocked`, `ux_room_member_blocked_session` | remove, re-admit, regenerate | `RestartIntegrationTest` (USER_BLOCKED after restart); `RoomLifecyclePersistenceTest.regenerateLinkMovesStoredRoom` (new link clears the block list) |
| FR31.1 | `room.owner_token_hash`, `room_member.role` (one transaction) | Host transfer | `RoomLifecyclePersistenceTest.hostTransferIsStored`; `RestartIntegrationTest` (transfer after a restart to a member who has not reconnected) |
| FR31.2 | `room.closed_at` (deadline in memory, D6) | departure check | `HostDepartureManagerTest.afterRestartRoomGetsLongerOfTimeoutAndRestartGrace`, `.hostRejoiningAfterRestartCancelsRestartDeadline`, `.databaseFailureKeepsRoomOpenAndDeadlineIsRetried` |
| FR20.1, DR4 | `module`, `module_room_name_key` | create, rename | `SchemaConstraintsTest.moduleRules`; `PersistenceFailureTest.restChangeReturns503` |
| FR20.3 | `module.is_entry`, `ux_module_one_entry`, `module_pending_not_entry` | set entry (one transaction) | `SchemaConstraintsTest.moduleRules`; `RestartIntegrationTest` |
| FR21.1–FR21.3 | `module.pending`, `owner_member_id`, `module_owner_fk` | request, approve, decline | `SchemaConstraintsTest.moduleOwnerForeignKey`; `RestartIntegrationTest` |
| FR21.4 | `module`, `module_writer` (cascade) | rename, delete, transfer | `SchemaConstraintsTest.cascadesAndNoAction`; `RestartIntegrationTest` (rename survives) |
| FR21.5 | `module.owner_member_id` (one transaction with the removal) | member removal | `RestartIntegrationTest`; `MembershipControllerTest.us42_removalTransfersOwnedModulesAndRevokesWriters` |
| FR22.1, FR22.2 | `module_writer` | grant, revoke | `RestartIntegrationTest` (writer survives the restart) |
| FR24.1, FR25.1, FR28 | `module.saved_version`, `saved_text`, `saved_by_member_id`, `saved_at`, `module_saved_fields` | save | `SchemaConstraintsTest.savedVersionRules`; `RestartIntegrationTest` (snapshot after restart uses saved text; last saver still named after removal); `PersistenceConcurrencyTest` |
| FR26, FR29 | `run_record`, `run_saved_version` | result delivery | `SchemaConstraintsTest.runRecordRules`; `RestartIntegrationTest` |
| FR15 | `run_record.ran_at`, `ix_run_record_ran_at` | retention sweep | `RoomLifecyclePersistenceTest.retentionDeletesStoredRows` |
| FR32 | all room tables; tombstone | room end (one transaction, room row locked); internal run purge | `RestartIntegrationTest` (every child row count is 0 after the end); `SchemaConstraintsTest.roomCascade`; `RoomLifecyclePersistenceTest.writeWaitingForRoomEndIsRefused`, `.internalRunPurgeDeletesStoredRows` |
| FR34 | `audit_entry` | every audited change | `RestartIntegrationTest` (ids, order and value types survive); `PersistenceConcurrencyTest` |
| FR38.2 | `saved_test_case` | Save as Test Case | `SchemaConstraintsTest.savedTestRules`; `RestartIntegrationTest` (order and owner survive) |
| US-56 | `room.remote_cleanup_pending` | room end; cleared on acknowledgement | `RestartIntegrationTest` (flag still true after restart) |
| NFR8.2 | logging settings (section 3.6) | – | `PersistenceFailureTest.joinNotAppliedWhenDatabaseRefuses`, `.restChangeReturns503` |
| NFR10 | password only from env; hashes for session id and owner token | – | gitleaks pre-commit; `RestartIntegrationTest` (`getSessionId()` is null after restart) |
| D9 | 503 envelope; close 1011 | – | `PersistenceFailureTest.restChangeReturns503`, `.webSocketJoinClosesWith1011` |

Requirements that need no persistence (live CRDT sync, execution limits, AI analyses, consent, GitHub tokens, export) are listed with reasons in the Phase 1 proposal, section 8.1; nothing in this change touches them.

## 7. Setup and migrations

### 7.1 With Docker (normal way)

1. `cp .env.example .env` (or edit your existing `.env`).
2. Add a password line to `.env`, for example the output of `openssl rand -hex 24`:
   `POSTGRES_PASSWORD=<long random value>`
3. `bash tests/integration/up.sh` (or `docker compose --profile sync-service up -d --build`). The `postgres` service is in the `sync-service` profile, so it starts with sync-service; sync-service waits until its health check passes. Flyway creates schema `sync` on the first start.

Notes:

- **Every `docker compose` command needs `POSTGRES_PASSWORD` in `.env`**, even when you only start another service, because compose checks required variables for the whole file.
- The data lives in the named volume `sync-db-data`. `docker compose down` keeps it; **`docker compose down -v` deletes every stored room**.
- The database has **no published port**; only sync-service reaches it on the compose network. To look inside: `docker compose exec postgres psql -U collab_sync -d collab`.
- **No backups, on purpose:** FR32 deletes a room's code when the room ends, and a backup would keep it. Deleted rows also stay in PostgreSQL's data files until VACUUM reuses the space (limitation 6).

### 7.2 Without Docker (sync-service from your IDE)

Start a local PostgreSQL 16, create database `collab` and a login role, then set `SPRING_DATASOURCE_URL` (default `jdbc:postgresql://localhost:5432/collab`), `POSTGRES_USER` and `POSTGRES_PASSWORD` before starting sync-service.

### 7.3 Tests

`cd sync-service && mvn clean test`. Nothing to install: the test harness (`persistence/EmbeddedPostgresTestDatabase`) downloads PostgreSQL 16.4 binaries through Maven (Linux, Windows, Intel and Apple Silicon Mac) and gives every Spring test context its own fresh database, migrated by Flyway. Three older test classes whose fixtures put rooms straight into memory (`RelayIntegrationTest`, `InternalEndpointsIntegrationTest`, `SnapshotEndpointIntegrationTest`) opt out with `@Import(InMemoryOnlyPersistence.class)`; every other Spring test runs against the database.

### 7.4 Changing the schema

- Add a new file `V2__<what>.sql`, `V3__...` in `sync-service/src/main/resources/db/migration/`. **Never edit a migration that has been merged**: Flyway checks the checksum of applied migrations and sync-service would refuse to start on the VM.
- Update the entity in `persistence/entity/` in the same change; `ddl-auto=validate` makes start-up fail if they do not match.
- Name every constraint (the log names constraints, not values).

## 8. Environment variables

| Variable | Used by | Default | Notes |
|---|---|---|---|
| `POSTGRES_PASSWORD` | postgres, sync-service | **none** | Required; compose stops with an error if it is missing. Never commit it. |
| `POSTGRES_USER` | postgres, sync-service | `collab_sync` | |
| `POSTGRES_DB` | postgres, sync-service URL | `collab` | |
| `SPRING_DATASOURCE_URL` | sync-service | `jdbc:postgresql://localhost:5432/collab` (compose sets `jdbc:postgresql://postgres:5432/${POSTGRES_DB}`) | |
| `APP_ROOM_RESTART_GRACE_MS` | sync-service | `120000` | D6 |

## 9. Before this is merged (deployment)

1. **Yash:** add `POSTGRES_PASSWORD=<long random value>` to `~/collab-code-sandbox/.env` on the VM. Without it the first automatic deploy fails, because compose refuses to start.
2. `tests/integration/up.sh` no longer runs `down -v` on its retry (it would have deleted the database on the VM).
3. CI (`ci.yml` integration job, `task3-evaluation-evidence.yml`) appends a random password to its `.env`.
4. Run the full integration suite (`bash tests/integration/run-all.sh`) on a machine with Docker; it was not run while building this change.

## 10. Deviations from the Phase 1 proposal

| Proposal | Implemented | Why |
|---|---|---|
| Testcontainers for DB tests (D7) | Embedded PostgreSQL 16.4 from Maven | Runs without Docker; still the real server and SQL. |
| Run history, saved tests and audit log read from PostgreSQL directly | Read from memory, written through | One read model for every kind of state; memory is loaded from the database at start-up, so after a restart the result is the same, and reads stay as fast as before. |
| Audit entry in the same transaction as the change | Its own transaction right after, best effort | A failed audit insert must not undo a permission change the Host made. |
| Foreign keys to `room_member` checked immediately | Checked at commit | See section 5 (cascade order). |
| Regenerate link: change `room.room_id`, clear the block list | Same; memory now also moves saved tests to the new room id | A fix found while wiring the database: before, saved tests stayed under the old id in memory, while the database keeps them with the room row. |

Small API-visible changes (already listed in `docs/api-contracts.md`, "Persistence" section): audit ids are `aud_<number>`, and a run record's `ran_at` read back after a restart is in normalised UTC form (for example `2026-12-03T10:00:00Z` for an input of `2026-12-03T10:00:00.000Z`).

## 11. Limitations

1. If every browser in a Pair room reloads while sync-service is down, unsaved Pair text is lost (no server copy, CR13). Open-mode saved versions survive.
2. A private run result cannot be shared after an execution-service restart (it stays in execution-service memory).
3. GitHub login is lost on a sync-service restart (tokens are memory only).
4. ai-ml-service counters, rate limits, cache and slowdown history reset when ai-ml-service restarts (D5 not implemented).
5. One sync-service instance only (as before: the WebSocket registry is in memory). The database constraints are a safety net, not a multi-instance design.
6. Deleted code stays in PostgreSQL data files until VACUUM reuses the space; no backups are taken.
7. A run record or audit entry that could not be stored while the database was down is kept only in memory and is not retried; it is lost at the next restart (section 3.4).
8. The module "dirty" dot is not restored after a restart; it reappears on the next edit.

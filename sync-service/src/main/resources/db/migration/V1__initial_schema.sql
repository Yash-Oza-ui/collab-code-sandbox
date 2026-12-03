-- sync-service persistent store, version 1 (docs/decisions/persistence.md).
--
-- Flyway creates the schema named by spring.flyway.schemas (sync) before this
-- script runs. Every table here is owned and written only by sync-service.
--
-- Deletion policy: ON DELETE CASCADE only where the child has no meaning
-- without its parent (room -> its rows for FR32, module -> its writer grants
-- for FR21.4, run_record -> its saved-version lines). Every reference to
-- room_member uses the default NO ACTION, so attribution can never dangle.
--
-- Privacy: no plaintext session id or owner token (hashes only, T-10), no
-- stdin, no run output. Code is stored only as a module's latest saved
-- version (FR24.1, FR25.1) and a saved test input (FR38.2), and both are
-- deleted when the room ends (FR32).

-- 1. room: one row per room ever created; a closed room keeps only a tombstone
--    so a later connection to the old link gets close code 4410.
CREATE TABLE sync.room (
    id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    room_id                VARCHAR(64)  NOT NULL,
    mode                   VARCHAR(4)   NOT NULL,
    preset                 VARCHAR(16),
    language               VARCHAR(10),
    owner_token_hash       VARCHAR(64),
    ai_enabled             BOOLEAN      NOT NULL,
    requires_approval      BOOLEAN      NOT NULL DEFAULT FALSE,
    host_only_run          BOOLEAN      NOT NULL DEFAULT FALSE,
    created_at             TIMESTAMPTZ  NOT NULL DEFAULT now(),
    closed_at              TIMESTAMPTZ,
    close_reason           VARCHAR(7),
    remote_cleanup_pending BOOLEAN      NOT NULL DEFAULT FALSE,
    CONSTRAINT room_room_id_key UNIQUE (room_id),
    -- NFR16, contract section 3.2: 1 to 64 characters from A-Z a-z 0-9 _ -
    CONSTRAINT room_room_id_format CHECK (room_id ~ '^[A-Za-z0-9_-]{1,64}$'),
    CONSTRAINT room_mode_value CHECK (mode IN ('pair', 'open')),                         -- FR17
    CONSTRAINT room_preset_value CHECK (preset IN ('teach_interview', 'debug_together')), -- FR19.2
    CONSTRAINT room_language_value CHECK (language IN ('cpp', 'python', 'c', 'java', 'javascript')), -- DR1
    CONSTRAINT room_owner_token_hash_format CHECK (owner_token_hash ~ '^[0-9a-f]{64}$'),  -- T-10
    CONSTRAINT room_close_reason_value CHECK (close_reason IN ('closed', 'deleted')),
    -- V2.1 body rules: a Pair room has a preset and no language, an Open room the reverse.
    CONSTRAINT room_mode_fields CHECK (
        (mode = 'pair' AND preset IS NOT NULL AND language IS NULL) OR
        (mode = 'open' AND preset IS NULL AND language IS NOT NULL)),
    -- An open room has an owner token hash; a closed room is a tombstone without one.
    CONSTRAINT room_open_or_tombstone CHECK (
        (closed_at IS NULL AND close_reason IS NULL AND owner_token_hash IS NOT NULL
            AND NOT remote_cleanup_pending) OR
        (closed_at IS NOT NULL AND close_reason IS NOT NULL AND owner_token_hash IS NULL))
);

-- Start-up load of open rooms.
CREATE INDEX ix_room_open ON sync.room (id) WHERE closed_at IS NULL;
-- Start-up re-queue of room-ended notifications that were never delivered (US-56).
CREATE INDEX ix_room_cleanup_pending ON sync.room (id) WHERE remote_cleanup_pending;

-- 2. room_member: every person who joined the room. A removed member keeps
--    its row so run, module and audit attribution survive (FR21.5, FR28).
CREATE TABLE sync.room_member (
    room_pk          BIGINT      NOT NULL,
    member_id        VARCHAR(32) NOT NULL,
    session_id_hash  VARCHAR(64) NOT NULL,
    display_name     VARCHAR(50) NOT NULL,
    display_name_key TEXT        NOT NULL,
    role             VARCHAR(11) NOT NULL,
    can_edit         BOOLEAN     NOT NULL,
    can_run          BOOLEAN     NOT NULL,
    removed_at       TIMESTAMPTZ,
    blocked          BOOLEAN     NOT NULL DEFAULT FALSE,
    CONSTRAINT room_member_pkey PRIMARY KEY (room_pk, member_id),
    CONSTRAINT room_member_room_fk FOREIGN KEY (room_pk)
        REFERENCES sync.room (id) ON DELETE CASCADE,
    CONSTRAINT room_member_session_hash_format CHECK (session_id_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT room_member_display_name_length CHECK (char_length(display_name) BETWEEN 1 AND 50), -- FR14
    CONSTRAINT room_member_role_value CHECK (role IN ('host', 'participant', 'observer')),         -- FR9.4
    -- An Observer can neither edit nor run (FR9.4, FR41.1).
    CONSTRAINT room_member_observer_rights CHECK (role <> 'observer' OR (NOT can_edit AND NOT can_run)),
    -- Only a removed member can be on the block list (FR9.6).
    CONSTRAINT room_member_block_needs_removal CHECK (NOT blocked OR removed_at IS NOT NULL)
);

-- One active member per browser session in a room (FR42: a person is a session).
CREATE UNIQUE INDEX ux_room_member_active_session
    ON sync.room_member (room_pk, session_id_hash) WHERE removed_at IS NULL;
-- Display names are unique among the active members of a room (FR42).
CREATE UNIQUE INDEX ux_room_member_active_name
    ON sync.room_member (room_pk, display_name_key) WHERE removed_at IS NULL;
-- A session is blocked at most once per room (FR9.6, CR04).
CREATE UNIQUE INDEX ux_room_member_blocked_session
    ON sync.room_member (room_pk, session_id_hash) WHERE blocked;

-- 3. module: Open-mode modules, pending requests included, with the latest
--    saved version inline (only the latest saved text is ever read).
CREATE TABLE sync.module (
    room_pk            BIGINT      NOT NULL,
    module_id          VARCHAR(64) NOT NULL,
    name               TEXT        NOT NULL,
    owner_member_id    VARCHAR(32) NOT NULL,
    pending            BOOLEAN     NOT NULL,
    runnable           BOOLEAN     NOT NULL DEFAULT TRUE,
    is_entry           BOOLEAN     NOT NULL DEFAULT FALSE,
    saved_version      INTEGER     NOT NULL DEFAULT 0,
    saved_text         TEXT,
    saved_by_member_id VARCHAR(32),
    saved_at           TIMESTAMPTZ,
    CONSTRAINT module_pkey PRIMARY KEY (room_pk, module_id),
    -- A module id is never reused, in any room (T-17 decision 7).
    CONSTRAINT module_module_id_key UNIQUE (module_id),
    -- File names are unique in a workspace (T-17 decision 7, DR4).
    CONSTRAINT module_room_name_key UNIQUE (room_pk, name),
    CONSTRAINT module_room_fk FOREIGN KEY (room_pk)
        REFERENCES sync.room (id) ON DELETE CASCADE,
    -- Exactly one owner, who is a member of the same room (FR21.3).
    -- Foreign keys to room_member are checked at commit (DEFERRABLE INITIALLY
    -- DEFERRED): when a room row is deleted, PostgreSQL runs the room -> member and
    -- room -> module cascades as separate steps, and an immediate check could see a
    -- member row gone while a module row that names it is not yet gone. Members are
    -- never deleted on their own (removal sets removed_at), so this changes nothing else.
    CONSTRAINT module_owner_fk FOREIGN KEY (room_pk, owner_member_id)
        REFERENCES sync.room_member (room_pk, member_id) DEFERRABLE INITIALLY DEFERRED,
    CONSTRAINT module_saved_by_fk FOREIGN KEY (room_pk, saved_by_member_id)
        REFERENCES sync.room_member (room_pk, member_id) DEFERRABLE INITIALLY DEFERRED,
    CONSTRAINT module_name_not_empty CHECK (char_length(name) >= 1),
    CONSTRAINT module_saved_version_not_negative CHECK (saved_version >= 0),
    CONSTRAINT module_pending_not_entry CHECK (NOT (pending AND is_entry)),
    -- Either never saved, or every saved field is present (FR24.1, FR26, FR28).
    CONSTRAINT module_saved_fields CHECK (
        (saved_version = 0 AND saved_text IS NULL AND saved_by_member_id IS NULL AND saved_at IS NULL) OR
        (saved_version > 0 AND saved_text IS NOT NULL AND saved_by_member_id IS NOT NULL
            AND saved_at IS NOT NULL))
);

-- At most one entry file per workspace (FR20.3).
CREATE UNIQUE INDEX ux_module_one_entry ON sync.module (room_pk) WHERE is_entry;
CREATE INDEX ix_module_owner ON sync.module (room_pk, owner_member_id);
CREATE INDEX ix_module_saved_by ON sync.module (room_pk, saved_by_member_id);

-- 4. module_writer: write access, M:N between module and member (FR22.1).
CREATE TABLE sync.module_writer (
    room_pk   BIGINT      NOT NULL,
    module_id VARCHAR(64) NOT NULL,
    member_id VARCHAR(32) NOT NULL,
    CONSTRAINT module_writer_pkey PRIMARY KEY (room_pk, module_id, member_id),
    CONSTRAINT module_writer_module_fk FOREIGN KEY (room_pk, module_id)
        REFERENCES sync.module (room_pk, module_id) ON DELETE CASCADE,
    CONSTRAINT module_writer_member_fk FOREIGN KEY (room_pk, member_id)
        REFERENCES sync.room_member (room_pk, member_id) DEFERRABLE INITIALLY DEFERRED -- see module_owner_fk
);

CREATE INDEX ix_module_writer_member ON sync.module_writer (room_pk, member_id);

-- 5. run_record: one row per delivered run-result (FR29, US-52). A historical
--    snapshot: runner and module fields are copied, not referenced, so a run
--    keeps naming a module that was later deleted (FR26).
CREATE TABLE sync.run_record (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    room_pk             BIGINT           NOT NULL,
    runner_member_id    VARCHAR(32),
    runner_display_name VARCHAR(50)      NOT NULL,
    ran_at              TIMESTAMPTZ      NOT NULL,
    language            VARCHAR(10)      NOT NULL,
    files               TEXT[]           NOT NULL,
    input_hash          VARCHAR(64)      NOT NULL,
    execution_time_ms   DOUBLE PRECISION NOT NULL,
    peak_memory_mb      DOUBLE PRECISION NOT NULL,
    CONSTRAINT run_record_room_fk FOREIGN KEY (room_pk)
        REFERENCES sync.room (id) ON DELETE CASCADE,
    -- Lower-case SHA-256 hex, as execution-service InputHasher writes it.
    CONSTRAINT run_record_input_hash_format CHECK (input_hash ~ '^[0-9a-f]{64}$')
);

-- Newest-first history of a room, optionally for one input hash (US-52, US-68).
CREATE INDEX ix_run_record_room_hash_time ON sync.run_record (room_pk, input_hash, ran_at DESC, id DESC);
CREATE INDEX ix_run_record_room_time ON sync.run_record (room_pk, ran_at DESC, id DESC);
-- Retention sweep (FR15, US-30).
CREATE INDEX ix_run_record_ran_at ON sync.run_record (ran_at);

-- 6. run_saved_version: the saved module versions one Open-mode run used (FR26, FR29).
CREATE TABLE sync.run_saved_version (
    run_id                BIGINT      NOT NULL,
    ordinal               SMALLINT    NOT NULL,
    module_id             VARCHAR(64) NOT NULL,
    name                  TEXT        NOT NULL,
    version               INTEGER     NOT NULL,
    saved_by_member_id    VARCHAR(32),
    saved_by_display_name VARCHAR(50),
    saved_at              TIMESTAMPTZ,
    CONSTRAINT run_saved_version_pkey PRIMARY KEY (run_id, ordinal),
    CONSTRAINT run_saved_version_run_fk FOREIGN KEY (run_id)
        REFERENCES sync.run_record (id) ON DELETE CASCADE,
    CONSTRAINT run_saved_version_ordinal_not_negative CHECK (ordinal >= 0),
    CONSTRAINT run_saved_version_version_not_negative CHECK (version >= 0)
);

-- 7. saved_test_case: member-private saved minimised inputs (FR38.2, US-72).
CREATE TABLE sync.saved_test_case (
    id              UUID        PRIMARY KEY,
    room_pk         BIGINT      NOT NULL,
    member_id       VARCHAR(32) NOT NULL,
    input           TEXT        NOT NULL,
    failure_type    VARCHAR(12) NOT NULL,
    language        VARCHAR(10) NOT NULL,
    expected_output TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT saved_test_case_room_fk FOREIGN KEY (room_pk)
        REFERENCES sync.room (id) ON DELETE CASCADE,
    CONSTRAINT saved_test_case_member_fk FOREIGN KEY (room_pk, member_id)
        REFERENCES sync.room_member (room_pk, member_id) DEFERRABLE INITIALLY DEFERRED, -- see module_owner_fk
    -- The same limits SavedTestCaseController checks.
    CONSTRAINT saved_test_case_input_length CHECK (char_length(input) <= 4096),
    CONSTRAINT saved_test_case_expected_length CHECK (char_length(expected_output) <= 8192),
    CONSTRAINT saved_test_case_failure_type_value CHECK (failure_type IN ('wrong_output', 'crash', 'timeout')),
    CONSTRAINT saved_test_case_language_value CHECK (language IN ('cpp', 'python', 'c', 'java', 'javascript'))
);

CREATE INDEX ix_saved_test_case_member ON sync.saved_test_case (room_pk, member_id, created_at);

-- 8. audit_entry: immutable log of role and permission changes (FR34, US-58).
--    Names are copied at the time of the change, so the entry never changes.
CREATE TABLE sync.audit_entry (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    room_pk             BIGINT      NOT NULL,
    occurred_at         TIMESTAMPTZ NOT NULL,
    action              VARCHAR(40) NOT NULL,
    actor_member_id     VARCHAR(32),
    actor_display_name  VARCHAR(50) NOT NULL,
    target_member_id    VARCHAR(32),
    target_display_name VARCHAR(50),
    property            VARCHAR(40),
    old_value           JSONB,
    new_value           JSONB,
    details             TEXT,
    CONSTRAINT audit_entry_room_fk FOREIGN KEY (room_pk)
        REFERENCES sync.room (id) ON DELETE CASCADE
);

CREATE INDEX ix_audit_entry_room ON sync.audit_entry (room_pk, id DESC);

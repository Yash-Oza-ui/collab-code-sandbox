package com.collabcode.syncservice.persistence;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The V1 migration against a real PostgreSQL 16 server: every rule the design
 * puts in the database (docs/decisions/persistence.md, section "Tables") is
 * enforced by the database itself, independently of the Java checks.
 */
class SchemaConstraintsTest {

    private static final String HASH_A = "a".repeat(64);
    private static final String HASH_B = "b".repeat(64);

    private String url;

    @BeforeEach
    void migrateFreshDatabase() {
        url = EmbeddedPostgresTestDatabase.newDatabaseUrl();
        Flyway.configure().dataSource(url, "postgres", "").schemas("sync").defaultSchema("sync").load().migrate();
    }

    private Connection connect() throws SQLException {
        return DriverManager.getConnection(url, "postgres", "");
    }

    private void sql(String statement) throws SQLException {
        try (Connection c = connect(); Statement s = c.createStatement()) {
            s.execute(statement);
        }
    }

    private long count(String query) throws SQLException {
        try (Connection c = connect(); Statement s = c.createStatement(); ResultSet rs = s.executeQuery(query)) {
            rs.next();
            return rs.getLong(1);
        }
    }

    /** Assert that the statement fails because of the named constraint or index. */
    private void assertViolates(String statement, String constraint) {
        assertThatThrownBy(() -> sql(statement))
                .isInstanceOf(SQLException.class)
                .hasMessageContaining(constraint);
    }

    private void openRoom(String roomId) throws SQLException {
        sql("INSERT INTO sync.room (room_id, mode, language, owner_token_hash, ai_enabled) "
                + "VALUES ('" + roomId + "', 'open', 'python', '" + HASH_A + "', true)");
    }

    private long pk(String roomId) throws SQLException {
        return count("SELECT id FROM sync.room WHERE room_id = '" + roomId + "'");
    }

    private void member(long roomPk, String memberId, String sessionHash, String name, String role)
            throws SQLException {
        boolean observer = role.equals("observer");
        sql("INSERT INTO sync.room_member (room_pk, member_id, session_id_hash, display_name, display_name_key, "
                + "role, can_edit, can_run) VALUES (" + roomPk + ", '" + memberId + "', '" + sessionHash + "', '"
                + name + "', '" + name.toLowerCase() + "', '" + role + "', false, " + !observer + ")");
    }

    @Test
    @DisplayName("Flyway creates the eight tables in schema sync and records version 1")
    void migrationCreatesSchema() throws SQLException {
        assertThat(count("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'sync' "
                + "AND table_name IN ('room','room_member','module','module_writer','run_record',"
                + "'run_saved_version','saved_test_case','audit_entry')")).isEqualTo(8);
        assertThat(count("SELECT count(*) FROM sync.flyway_schema_history WHERE version = '1' AND success"))
                .isEqualTo(1);
    }

    @Test
    @DisplayName("FR17/FR19.2: a Pair room needs a preset and no language; an Open room the reverse")
    void roomModeFields() {
        assertViolates("INSERT INTO sync.room (room_id, mode, preset, language, owner_token_hash, ai_enabled) "
                + "VALUES ('r1', 'pair', 'debug_together', 'python', '" + HASH_A + "', true)", "room_mode_fields");
        assertViolates("INSERT INTO sync.room (room_id, mode, preset, owner_token_hash, ai_enabled) "
                + "VALUES ('r2', 'open', 'debug_together', '" + HASH_A + "', true)", "room_mode_fields");
        assertViolates("INSERT INTO sync.room (room_id, mode, language, owner_token_hash, ai_enabled) "
                + "VALUES ('r3', 'open', 'ruby', '" + HASH_A + "', true)", "room_language_value");
    }

    @Test
    @DisplayName("NFR16: room id is unique and limited to the contract alphabet")
    void roomIdRules() throws SQLException {
        openRoom("Room_1-x");
        assertViolates("INSERT INTO sync.room (room_id, mode, language, owner_token_hash, ai_enabled) "
                + "VALUES ('Room_1-x', 'open', 'c', '" + HASH_A + "', true)", "room_room_id_key");
        assertViolates("INSERT INTO sync.room (room_id, mode, language, owner_token_hash, ai_enabled) "
                + "VALUES ('bad id!', 'open', 'c', '" + HASH_A + "', true)", "room_room_id_format");
    }

    @Test
    @DisplayName("T-10/US-56: an open room has an owner-token hash; a tombstone has none")
    void openOrTombstone() throws SQLException {
        assertViolates("INSERT INTO sync.room (room_id, mode, language, ai_enabled) "
                + "VALUES ('r4', 'open', 'c', true)", "room_open_or_tombstone");
        openRoom("r5");
        assertViolates("UPDATE sync.room SET owner_token_hash = 'NOT-HEX' WHERE room_id = 'r5'",
                "room_owner_token_hash_format");
        assertViolates("UPDATE sync.room SET closed_at = now(), close_reason = 'closed' WHERE room_id = 'r5'",
                "room_open_or_tombstone");
        sql("UPDATE sync.room SET closed_at = now(), close_reason = 'closed', owner_token_hash = NULL, "
                + "remote_cleanup_pending = true WHERE room_id = 'r5'");
        // A tombstone keeps no owner hash (FR32).
        assertViolates("UPDATE sync.room SET owner_token_hash = '" + HASH_A + "' WHERE room_id = 'r5'",
                "room_open_or_tombstone");
    }

    @Test
    @DisplayName("FR42: active display names are unique per room (case-insensitive key); a removed member frees the name")
    void uniqueActiveNames() throws SQLException {
        openRoom("r6");
        long room = pk("r6");
        member(room, "m_1", HASH_A, "Ada", "host");
        assertViolates("INSERT INTO sync.room_member (room_pk, member_id, session_id_hash, display_name, "
                + "display_name_key, role, can_edit, can_run) VALUES (" + room + ", 'm_2', '" + HASH_B
                + "', 'ADA', 'ada', 'participant', false, true)", "ux_room_member_active_name");
        sql("UPDATE sync.room_member SET removed_at = now(), blocked = true WHERE member_id = 'm_1'");
        member(room, "m_2", HASH_B, "Ada", "participant");
        assertThat(count("SELECT count(*) FROM sync.room_member WHERE room_pk = " + room)).isEqualTo(2);
    }

    @Test
    @DisplayName("FR42/FR9.6: one active member per session; a session is blocked at most once")
    void sessionRules() throws SQLException {
        openRoom("r7");
        long room = pk("r7");
        member(room, "m_1", HASH_A, "Ada", "host");
        assertViolates("INSERT INTO sync.room_member (room_pk, member_id, session_id_hash, display_name, "
                + "display_name_key, role, can_edit, can_run) VALUES (" + room + ", 'm_2', '" + HASH_A
                + "', 'Bob', 'bob', 'participant', false, true)", "ux_room_member_active_session");
        sql("UPDATE sync.room_member SET removed_at = now(), blocked = true WHERE member_id = 'm_1'");
        member(room, "m_2", HASH_A, "Ada", "participant");
        assertViolates("UPDATE sync.room_member SET removed_at = now(), blocked = true WHERE member_id = 'm_2'",
                "ux_room_member_blocked_session");
    }

    @Test
    @DisplayName("FR9.4/FR41.1: an Observer cannot edit or run; only a removed member can be blocked; hash is hex")
    void memberChecks() throws SQLException {
        openRoom("r8");
        long room = pk("r8");
        assertViolates("INSERT INTO sync.room_member (room_pk, member_id, session_id_hash, display_name, "
                + "display_name_key, role, can_edit, can_run) VALUES (" + room + ", 'm_1', '" + HASH_A
                + "', 'Obs', 'obs', 'observer', false, true)", "room_member_observer_rights");
        assertViolates("INSERT INTO sync.room_member (room_pk, member_id, session_id_hash, display_name, "
                + "display_name_key, role, can_edit, can_run, blocked) VALUES (" + room + ", 'm_1', '" + HASH_A
                + "', 'Obs', 'obs', 'participant', false, true, true)", "room_member_block_needs_removal");
        assertViolates("INSERT INTO sync.room_member (room_pk, member_id, session_id_hash, display_name, "
                + "display_name_key, role, can_edit, can_run) VALUES (" + room
                + ", 'm_1', 'plain-session-id', 'Obs', 'obs', 'participant', false, true)",
                "room_member_session_hash_format");
    }

    @Test
    @DisplayName("FR21.3: a module owner must be a member of the same room")
    void moduleOwnerForeignKey() throws SQLException {
        openRoom("r9");
        long room = pk("r9");
        assertViolates("INSERT INTO sync.module (room_pk, module_id, name, owner_member_id, pending) VALUES ("
                + room + ", 'mod_1', 'a.py', 'm_nobody', false)", "module_owner_fk");
    }

    @Test
    @DisplayName("DR4/FR20.3: names unique per workspace, one entry file, a pending request is never the entry")
    void moduleRules() throws SQLException {
        openRoom("r10");
        long room = pk("r10");
        member(room, "m_1", HASH_A, "Ada", "host");
        sql("INSERT INTO sync.module (room_pk, module_id, name, owner_member_id, pending, is_entry) VALUES ("
                + room + ", 'mod_1', 'a.py', 'm_1', false, true)");
        assertViolates("INSERT INTO sync.module (room_pk, module_id, name, owner_member_id, pending) VALUES ("
                + room + ", 'mod_2', 'a.py', 'm_1', false)", "module_room_name_key");
        assertViolates("INSERT INTO sync.module (room_pk, module_id, name, owner_member_id, pending, is_entry) "
                + "VALUES (" + room + ", 'mod_3', 'b.py', 'm_1', false, true)", "ux_module_one_entry");
        assertViolates("INSERT INTO sync.module (room_pk, module_id, name, owner_member_id, pending, is_entry) "
                + "VALUES (" + room + ", 'mod_4', 'c.py', 'm_1', true, false); "
                + "UPDATE sync.module SET is_entry = false WHERE module_id = 'mod_1'; "
                + "UPDATE sync.module SET is_entry = true WHERE module_id = 'mod_4'", "module_pending_not_entry");
    }

    @Test
    @DisplayName("FR24.1/FR28: a saved version has text, saver and time; the saver must be a room member")
    void savedVersionRules() throws SQLException {
        openRoom("r11");
        long room = pk("r11");
        member(room, "m_1", HASH_A, "Ada", "host");
        sql("INSERT INTO sync.module (room_pk, module_id, name, owner_member_id, pending) VALUES ("
                + room + ", 'mod_1', 'a.py', 'm_1', false)");
        assertViolates("UPDATE sync.module SET saved_version = 1 WHERE module_id = 'mod_1'", "module_saved_fields");
        assertViolates("UPDATE sync.module SET saved_version = 1, saved_text = 'x', saved_at = now(), "
                + "saved_by_member_id = 'm_ghost' WHERE module_id = 'mod_1'", "module_saved_by_fk");
        sql("UPDATE sync.module SET saved_version = 1, saved_text = 'x', saved_at = now(), "
                + "saved_by_member_id = 'm_1' WHERE module_id = 'mod_1'");
    }

    @Test
    @DisplayName("FR21.4/FR28: deleting a module deletes its writer rows; a member referenced by a module cannot be deleted")
    void cascadesAndNoAction() throws SQLException {
        openRoom("r12");
        long room = pk("r12");
        member(room, "m_1", HASH_A, "Ada", "host");
        member(room, "m_2", HASH_B, "Bob", "participant");
        sql("INSERT INTO sync.module (room_pk, module_id, name, owner_member_id, pending) VALUES ("
                + room + ", 'mod_1', 'a.py', 'm_1', false)");
        sql("INSERT INTO sync.module_writer (room_pk, module_id, member_id) VALUES (" + room + ", 'mod_1', 'm_2')");
        assertViolates("DELETE FROM sync.room_member WHERE member_id = 'm_1'", "module_owner_fk");
        assertViolates("DELETE FROM sync.room_member WHERE member_id = 'm_2'", "module_writer_member_fk");
        sql("DELETE FROM sync.module WHERE module_id = 'mod_1'");
        assertThat(count("SELECT count(*) FROM sync.module_writer")).isZero();
    }

    @Test
    @DisplayName("FR29: run input hash is lower-case SHA-256 hex; saved-version lines go with their run")
    void runRecordRules() throws SQLException {
        openRoom("r13");
        long room = pk("r13");
        assertViolates("INSERT INTO sync.run_record (room_pk, runner_display_name, ran_at, language, files, "
                + "input_hash, execution_time_ms, peak_memory_mb) VALUES (" + room
                + ", 'Ada', now(), 'python', '{}', 'ABC', 1, 1)", "run_record_input_hash_format");
        sql("INSERT INTO sync.run_record (room_pk, runner_display_name, ran_at, language, files, input_hash, "
                + "execution_time_ms, peak_memory_mb) VALUES (" + room + ", 'Ada', now(), 'python', "
                + "'{main.py}', '" + HASH_A + "', 1, 1)");
        long run = count("SELECT id FROM sync.run_record");
        sql("INSERT INTO sync.run_saved_version (run_id, ordinal, module_id, name, version) VALUES ("
                + run + ", 0, 'mod_1', 'main.py', 3)");
        sql("DELETE FROM sync.run_record WHERE id = " + run);
        assertThat(count("SELECT count(*) FROM sync.run_saved_version")).isZero();
    }

    @Test
    @DisplayName("FR38.2: saved test failure type, language and the controller's length limits")
    void savedTestRules() throws SQLException {
        openRoom("r14");
        long room = pk("r14");
        member(room, "m_1", HASH_A, "Ada", "host");
        assertViolates("INSERT INTO sync.saved_test_case (id, room_pk, member_id, input, failure_type, language) "
                + "VALUES (gen_random_uuid(), " + room + ", 'm_1', '1', 'slow', 'python')",
                "saved_test_case_failure_type_value");
        assertViolates("INSERT INTO sync.saved_test_case (id, room_pk, member_id, input, failure_type, language) "
                + "VALUES (gen_random_uuid(), " + room + ", 'm_1', repeat('x', 4097), 'crash', 'python')",
                "saved_test_case_input_length");
        assertViolates("INSERT INTO sync.saved_test_case (id, room_pk, member_id, input, failure_type, language) "
                + "VALUES (gen_random_uuid(), " + room + ", 'm_ghost', '1', 'crash', 'python')",
                "saved_test_case_member_fk");
    }

    @Test
    @DisplayName("FR32: deleting a room row cascades to every child table")
    void roomCascade() throws SQLException {
        openRoom("r15");
        long room = pk("r15");
        member(room, "m_1", HASH_A, "Ada", "host");
        sql("INSERT INTO sync.module (room_pk, module_id, name, owner_member_id, pending) VALUES ("
                + room + ", 'mod_1', 'a.py', 'm_1', false)");
        sql("INSERT INTO sync.module_writer (room_pk, module_id, member_id) VALUES (" + room + ", 'mod_1', 'm_1')");
        sql("INSERT INTO sync.audit_entry (room_pk, occurred_at, action, actor_display_name, old_value, new_value) "
                + "VALUES (" + room + ", now(), 'role_change', 'Ada', '\"participant\"', '\"observer\"')");
        sql("INSERT INTO sync.saved_test_case (id, room_pk, member_id, input, failure_type, language) "
                + "VALUES (gen_random_uuid(), " + room + ", 'm_1', '1', 'crash', 'python')");
        sql("DELETE FROM sync.room WHERE id = " + room);
        for (String table : new String[]{"room_member", "module", "module_writer", "audit_entry",
                "saved_test_case", "run_record"}) {
            assertThat(count("SELECT count(*) FROM sync." + table)).as(table).isZero();
        }
    }
}

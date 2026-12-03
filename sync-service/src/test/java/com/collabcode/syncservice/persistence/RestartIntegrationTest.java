package com.collabcode.syncservice.persistence;

import com.collabcode.syncservice.SyncServiceApplication;
import com.collabcode.syncservice.audit.AuditLogService;
import com.collabcode.syncservice.module.ModuleRecord;
import com.collabcode.syncservice.module.ModuleService;
import com.collabcode.syncservice.room.JoinOutcome;
import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.OwnerTokens;
import com.collabcode.syncservice.room.Role;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.room.RoomCleanupCoordinator;
import com.collabcode.syncservice.room.RoomIds;
import com.collabcode.syncservice.room.RoomMode;
import com.collabcode.syncservice.room.RoomService;
import com.collabcode.syncservice.room.RoomStore;
import com.collabcode.syncservice.run.RunRecord;
import com.collabcode.syncservice.run.RunRecordStore;
import com.collabcode.syncservice.run.SavedTestCaseStore;
import com.collabcode.syncservice.run.SavedVersionSummary;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * A real restart: the whole application is started, used, stopped, and started
 * again against the same PostgreSQL database. Every piece of room state the
 * design persists must come back through the start-up load (RoomStateLoader),
 * and a room end must leave only the tombstone (FR32).
 */
class RestartIntegrationTest {

    private static final String S_HOST = "11111111-1111-4111-8111-111111111111";
    private static final String S_ADA = "22222222-2222-4222-8222-222222222222";
    private static final String S_BOB = "33333333-3333-4333-8333-333333333333";
    private static final String S_CY = "44444444-4444-4444-8444-444444444444";
    private static final String S_DEE = "55555555-5555-4555-8555-555555555555";
    private static final String S_EVE = "66666666-6666-4666-8666-666666666666";
    private static final String INPUT_HASH = "0123456789abcdef".repeat(4);

    private static ConfigurableApplicationContext start(String databaseUrl) {
        return new SpringApplicationBuilder(SyncServiceApplication.class)
                .properties(
                        EmbeddedPostgresTestDatabase.REUSE_DATABASE_PROPERTY + "=" + databaseUrl,
                        "server.port=0",
                        "INTERNAL_API_TOKEN=restart-test-token",
                        // Ten years, so the scheduled sweep keeps the fixed-date run below.
                        "app.run-history.retention-seconds=315360000",
                        // Nothing listens here, so room-ended notifications stay pending.
                        "app.room-cleanup.execution-url=http://localhost:1",
                        "app.room-cleanup.retry-delay-ms=3600000")
                .run();
    }

    private static Member join(RoomService rooms, String roomId, String session, String name, String token) {
        JoinOutcome outcome = rooms.join(roomId, session, name, token);
        assertThat(outcome.isJoined()).as("join " + name).isTrue();
        return outcome.getMember();
    }

    @Test
    @DisplayName("Rooms, members, block list, modules, runs, saved tests and audit log survive a restart; room end leaves only a tombstone")
    void stateSurvivesRestart() throws Exception {
        String databaseUrl = EmbeddedPostgresTestDatabase.newDatabaseUrl();
        String ownerToken = OwnerTokens.generate();
        String roomId = RoomIds.generate();
        String closedRoomId = RoomIds.generate();

        String hostId;
        String adaId;
        String bobId;
        String cyId;
        String eveId;
        String mainId;
        String helperId;
        String pendingId;
        String auditId;
        String secondAuditId;
        List<String> savedTestIds;

        // ----- first run -----
        try (ConfigurableApplicationContext ctx = start(databaseUrl)) {
            RoomStore store = ctx.getBean(RoomStore.class);
            RoomService rooms = ctx.getBean(RoomService.class);
            ModuleService modules = ctx.getBean(ModuleService.class);
            RunRecordStore runs = ctx.getBean(RunRecordStore.class);
            SavedTestCaseStore tests = ctx.getBean(SavedTestCaseStore.class);
            AuditLogService audit = ctx.getBean(AuditLogService.class);

            store.put(new Room(roomId, RoomMode.OPEN, null, "python", OwnerTokens.hash(ownerToken)));
            Member host = join(rooms, roomId, S_HOST, "Hana", ownerToken);
            Member ada = join(rooms, roomId, S_ADA, "Ada", null);
            Member bob = join(rooms, roomId, S_BOB, "Bob", null);
            Member cy = join(rooms, roomId, S_CY, "Cy", null);
            // Eve does not reconnect after the restart.
            eveId = join(rooms, roomId, S_EVE, "Eve", null).getMemberId();
            hostId = host.getMemberId();
            adaId = ada.getMemberId();
            bobId = bob.getMemberId();
            cyId = cy.getMemberId();
            assertThat(host.getRole()).isEqualTo(Role.HOST);

            rooms.changeRole(roomId, cyId, Role.OBSERVER);
            rooms.setMemberRunAllowed(roomId, bobId, false);
            rooms.setAiEnabled(roomId, false);
            rooms.setHostOnlyRun(roomId, true);

            ModuleRecord main = modules.createModule(roomId, adaId, "main.py", false);
            mainId = main.moduleId();
            modules.saveModule(roomId, mainId, ada, "print('v1')\n");
            modules.saveModule(roomId, mainId, ada, "print('v2')\n");
            modules.setEntry(roomId, mainId, host, ownerToken, true);
            modules.grantWriteAccess(roomId, mainId, ada, null, bobId);

            ModuleRecord helper = modules.requestCreate(roomId, bob, "helper.py");
            helperId = helper.moduleId();
            modules.approve(roomId, helperId, host, ownerToken);
            modules.saveModule(roomId, helperId, bob, "def f():\n    return 1\n");
            modules.setRunnable(roomId, helperId, bob, false);
            modules.renameModule(roomId, helperId, bob, "util.py");

            pendingId = modules.requestCreate(roomId, ada, "later.py").moduleId();

            runs.record(new RunRecord(roomId, adaId, "Ada", "2026-12-03T10:00:00.000Z", "python",
                    List.of("main.py"),
                    List.of(new SavedVersionSummary(mainId, "main.py", 2,
                            new SavedVersionSummary.SavedBySummary(adaId, "Ada"), "2026-12-03T09:59:00Z")),
                    INPUT_HASH, 12.5, 3.25));

            savedTestIds = List.of(
                    tests.save(roomId, bobId, "1 2", "crash", "python", null).id(),
                    tests.save(roomId, bobId, "3", "wrong_output", "python", "4").id());

            auditId = audit.record(roomId, "role_change", host, cy, null, null, "role",
                    "participant", "observer", null).id();
            secondAuditId = audit.record(roomId, "run_permission", host, bob, null, null, "can_run",
                    true, false, null).id();

            // US-42: removing Ada moves her module to the Host, deletes her pending
            // request and blocks her session, in one transaction.
            ModuleService.MemberRemovalResult removal = modules.removeMemberAndReassignModules(
                    roomId, adaId, changes -> rooms.removeMember(roomId, adaId, changes));
            assertThat(removal.removed()).isNotNull();

            // A second room that ends before the restart.
            store.put(new Room(closedRoomId, RoomMode.PAIR, "debug_together", null, OwnerTokens.hash("t2")));
            join(rooms, closedRoomId, S_HOST, "Hana", "t2");
            assertThat(ctx.getBean(RoomCleanupCoordinator.class).endRoom(closedRoomId, "closed")).isTrue();
        }

        // ----- after the restart -----
        try (ConfigurableApplicationContext ctx = start(databaseUrl)) {
            RoomStore store = ctx.getBean(RoomStore.class);
            RoomService rooms = ctx.getBean(RoomService.class);
            ModuleService modules = ctx.getBean(ModuleService.class);
            RunRecordStore runs = ctx.getBean(RunRecordStore.class);
            SavedTestCaseStore tests = ctx.getBean(SavedTestCaseStore.class);
            JdbcTemplate jdbc = ctx.getBean(JdbcTemplate.class);

            Room room = store.get(roomId);
            assertThat(room).isNotNull();
            assertThat(room.isClosed()).isFalse();
            assertThat(room.getMode()).isEqualTo(RoomMode.OPEN);
            assertThat(room.getLanguage()).isEqualTo("python");
            assertThat(room.isAiEnabled()).isFalse();
            assertThat(room.isHostOnlyRun()).isTrue();
            assertThat(OwnerTokens.matches(ownerToken, room.getOwnerTokenHash())).isTrue(); // FR9.5

            // Members: Ada was removed; roles and permissions are kept.
            assertThat(room.getMembers().keySet()).containsExactlyInAnyOrder(hostId, bobId, cyId, eveId);
            assertThat(room.getMembers().get(cyId).getRole()).isEqualTo(Role.OBSERVER);
            assertThat(room.getMembers().get(cyId).isCanRun()).isFalse();
            assertThat(room.getMembers().get(bobId).isCanRun()).isFalse();
            assertThat(room.getMembers().get(bobId).getSessionId()).isNull(); // only the hash is stored (D4)

            // The same session reconnects as the same member (FR42) and the Host keeps Host rights.
            assertThat(rooms.join(roomId, S_BOB, "Bob", null).getMember().getMemberId()).isEqualTo(bobId);
            assertThat(rooms.findMemberBySession(roomId, S_BOB).getMemberId()).isEqualTo(bobId);
            Member host = rooms.join(roomId, S_HOST, "Hana", ownerToken).getMember();
            assertThat(host.getMemberId()).isEqualTo(hostId);
            assertThat(host.getRole()).isEqualTo(Role.HOST);

            // The block list survives (FR9.6, CR04): any name, same session, is refused.
            JoinOutcome blocked = rooms.join(roomId, S_ADA, "Somebody Else", null);
            assertThat(blocked.isJoined()).isFalse();
            assertThat(blocked.getRefusedReason()).isEqualTo("USER_BLOCKED");
            assertThat(rooms.listBlocked(roomId)).extracting(Room.BlockedSession::memberId).containsExactly(adaId);

            // Modules: Ada's module now belongs to the Host (FR21.5) and still names Ada as last saver (FR28).
            ModuleRecord main = modules.find(roomId, mainId);
            assertThat(main.ownerMemberId()).isEqualTo(hostId);
            assertThat(main.writers()).containsExactly(bobId);
            assertThat(main.isEntry()).isTrue();
            assertThat(main.version()).isEqualTo(2);
            assertThat(main.savedText()).isEqualTo("print('v2')\n");
            assertThat(main.savedByMemberId()).isEqualTo(adaId);
            assertThat(main.savedByDisplayName()).isEqualTo("Ada");
            assertThat(main.dirty()).isFalse();
            ModuleRecord util = modules.find(roomId, helperId);
            assertThat(util.name()).isEqualTo("util.py");
            assertThat(util.ownerMemberId()).isEqualTo(bobId);
            assertThat(util.runnable()).isFalse();
            assertThat(util.pending()).isFalse();
            assertThat(util.savedByDisplayName()).isEqualTo("Bob");
            assertThat(modules.find(roomId, pendingId)).isNull(); // deleted with Ada's removal (US-40)

            // FR25.1: a run after the restart uses the saved versions.
            ModuleService.SnapshotReadResult snapshot = modules.readEntrySnapshot(roomId, "all");
            assertThat(snapshot.entryName()).isEqualTo("main.py");
            assertThat(snapshot.modules()).extracting(ModuleService.SnapshotModuleData::content)
                    .containsExactly("print('v2')\n", "def f():\n    return 1\n");

            // FR29 run record with its saved-version line.
            List<RunRecord> history = runs.findByRoom(roomId);
            assertThat(history).hasSize(1);
            RunRecord run = history.get(0);
            assertThat(run.getRunnerDisplayName()).isEqualTo("Ada");
            assertThat(run.getRunnerMemberId()).isEqualTo(adaId);
            assertThat(run.getRanAt()).isEqualTo("2026-12-03T10:00:00Z");
            assertThat(run.getFiles()).containsExactly("main.py");
            assertThat(run.getInputHash()).isEqualTo(INPUT_HASH);
            assertThat(run.getExecutionTimeMs()).isEqualTo(12.5);
            assertThat(run.getPeakMemoryMb()).isEqualTo(3.25);
            assertThat(run.getSavedVersions()).hasSize(1);
            assertThat(run.getSavedVersions().get(0).getVersion()).isEqualTo(2);
            assertThat(run.getSavedVersions().get(0).getSavedBy().getDisplayName()).isEqualTo("Ada");
            assertThat(runs.findByRoomAndInputHash(roomId, INPUT_HASH)).hasSize(1); // input-hash filter (US-68)

            // FR38.2: saved tests, in save order, still private to Bob.
            assertThat(tests.list(roomId, bobId)).extracting(SavedTestCaseStore.SavedTestCase::id)
                    .containsExactlyElementsOf(savedTestIds);
            assertThat(tests.list(roomId, bobId).get(1).expectedOutput()).isEqualTo("4");

            // FR34 audit log with the stored ids, newest first as before the restart.
            assertThat(room.getAuditLog()).extracting(Room.AuditLogEntry::id)
                    .containsExactly(secondAuditId, auditId);
            assertThat(room.getAuditLog().get(0).newValue()).isEqualTo(false); // still a boolean
            Room.AuditLogEntry entry = room.getAuditLog().get(1);
            assertThat(entry.id()).isEqualTo(auditId).startsWith("aud_");
            assertThat(entry.oldValue()).isEqualTo("participant");
            assertThat(entry.newValue()).isEqualTo("observer");
            assertThat(entry.targetMemberId()).isEqualTo(cyId);

            // The room that ended before the restart is still a closed tombstone (4410),
            // and its remote notification is still owed (US-56).
            Room closed = store.get(closedRoomId);
            assertThat(closed).isNotNull();
            assertThat(closed.isClosed()).isTrue();
            assertThat(closed.getMembers()).isEmpty();
            assertThat(closed.getOwnerTokenHash()).isNull();
            assertThat(jdbc.queryForObject("SELECT remote_cleanup_pending FROM sync.room WHERE room_id = ?",
                    Boolean.class, closedRoomId)).isTrue();

            // New work after the restart is stored too.
            join(rooms, roomId, S_DEE, "Dee", null);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM sync.room_member m JOIN sync.room r "
                    + "ON r.id = m.room_pk WHERE r.room_id = ? AND m.removed_at IS NULL", Long.class, roomId))
                    .isEqualTo(5L);

            // US-54 after a restart, to a member who has not reconnected (its session id
            // is known only as a hash): the transfer succeeds and is stored.
            String port = ctx.getEnvironment().getProperty("local.server.port");
            HttpResponse<String> transfer = HttpClient.newHttpClient().send(HttpRequest.newBuilder()
                    .uri(URI.create("http://localhost:" + port + "/v1/rooms/" + roomId + "/members/" + eveId
                            + "/make-host"))
                    .header("X-Session-Id", S_HOST)
                    .header("X-Owner-Token", ownerToken)
                    .POST(HttpRequest.BodyPublishers.noBody())
                    .build(), HttpResponse.BodyHandlers.ofString());
            assertThat(transfer.statusCode()).as(transfer.body()).isEqualTo(200);
            assertThat(jdbc.queryForObject("SELECT m.role FROM sync.room_member m JOIN sync.room r "
                    + "ON r.id = m.room_pk WHERE r.room_id = ? AND m.member_id = ?", String.class, roomId, eveId))
                    .isEqualTo("host");

            // FR32: ending the room deletes every member, module, writer, run, saved test and audit row.
            Long roomPk = jdbc.queryForObject("SELECT id FROM sync.room WHERE room_id = ?", Long.class, roomId);
            assertThat(ctx.getBean(RoomCleanupCoordinator.class).endRoom(roomId, "deleted")).isTrue();
            for (String table : Set.of("room_member", "module", "module_writer", "run_record",
                    "saved_test_case", "audit_entry")) {
                assertThat(jdbc.queryForObject("SELECT count(*) FROM sync." + table + " WHERE room_pk = ?",
                        Long.class, roomPk)).as(table).isZero();
            }
            assertThat(jdbc.queryForObject("SELECT count(*) FROM sync.run_saved_version", Long.class)).isZero();
            assertThat(jdbc.queryForObject("SELECT owner_token_hash IS NULL AND closed_at IS NOT NULL "
                    + "AND close_reason = 'deleted' FROM sync.room WHERE id = ?", Boolean.class, roomPk)).isTrue();
            assertThat(store.get(roomId).isClosed()).isTrue();
        }
    }
}

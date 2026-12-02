package com.collabcode.syncservice.persistence;

import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.OwnerTokens;
import com.collabcode.syncservice.room.Room;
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
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.sql.DataSource;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.sql.Connection;
import java.sql.Statement;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Room operations that change several stored rows: Host transfer (US-54, FR31.1),
 * regenerate link (US-28, FR9.6) and run-history retention (US-30, FR15).
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"CLIENT_ORIGIN=*", "INTERNAL_API_TOKEN=room-lifecycle-test",
                // Ten years, so the scheduled sweep never removes the fixed-date runs
                // below; the test calls the sweep itself.
                "app.run-history.retention-seconds=315360000"})
class RoomLifecyclePersistenceTest {

    private static final String INPUT_HASH = "ab".repeat(32);

    @Autowired
    RoomStore roomStore;

    @Autowired
    RoomService roomService;

    @Autowired
    RunRecordStore runs;

    @Autowired
    SavedTestCaseStore savedTests;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    DataSource dataSource;

    @LocalServerPort
    int port;

    private Member openRoomWithHost(String roomId) {
        String ownerToken = OwnerTokens.generate();
        roomStore.put(new Room(roomId, RoomMode.OPEN, null, "python", OwnerTokens.hash(ownerToken)));
        return roomService.join(roomId, UUID.randomUUID().toString(), "Hana", ownerToken).getMember();
    }

    private RunRecord run(String roomId, Member runner, String ranAt) {
        return new RunRecord(roomId, runner.getMemberId(), runner.getDisplayName(), ranAt, "python",
                List.of("main.py"), List.of(new SavedVersionSummary("mod_x", "main.py", 1,
                        new SavedVersionSummary.SavedBySummary(runner.getMemberId(), runner.getDisplayName()),
                        ranAt)), INPUT_HASH, 1.0, 1.0);
    }

    private long count(String sql, Object... args) {
        return jdbc.queryForObject(sql, Long.class, args);
    }

    @Test
    @DisplayName("Host transfer: new owner-token hash and both roles are stored together")
    void hostTransferIsStored() {
        String roomId = RoomIds.generate();
        Member host = openRoomWithHost(roomId);
        String guestId = roomService.join(roomId, UUID.randomUUID().toString(), "Bob", null)
                .getMember().getMemberId();
        String newHash = OwnerTokens.hash(OwnerTokens.generate());

        roomService.transferHost(roomId, guestId, newHash);

        long pk = count("SELECT id FROM sync.room WHERE room_id = ?", roomId);
        assertThat(jdbc.queryForObject("SELECT owner_token_hash FROM sync.room WHERE id = ?", String.class, pk))
                .isEqualTo(newHash);
        assertThat(jdbc.queryForObject("SELECT role FROM sync.room_member WHERE room_pk = ? AND member_id = ?",
                String.class, pk, guestId)).isEqualTo("host");
        assertThat(jdbc.queryForObject("SELECT role FROM sync.room_member WHERE room_pk = ? AND member_id = ?",
                String.class, pk, host.getMemberId())).isEqualTo("participant");
    }

    @Test
    @DisplayName("Regenerate link: the stored room takes the new id, clears the block list, keeps members, runs and saved tests")
    void regenerateLinkMovesStoredRoom() {
        String oldId = RoomIds.generate();
        Member host = openRoomWithHost(oldId);
        runs.record(run(oldId, host, "2026-12-03T10:00:00Z"));
        savedTests.save(oldId, host.getMemberId(), "1", "crash", "python", null);
        String removedSession = UUID.randomUUID().toString();
        String bobId = roomService.join(oldId, removedSession, "Bob", null).getMember().getMemberId();
        roomService.removeMember(oldId, bobId);
        long pk = count("SELECT id FROM sync.room WHERE room_id = ?", oldId);
        assertThat(count("SELECT count(*) FROM sync.room_member WHERE room_pk = ? AND blocked", pk)).isEqualTo(1L);

        String newId = roomService.regenerateLink(oldId).getRoomId();

        assertThat(count("SELECT count(*) FROM sync.room WHERE room_id = ?", oldId)).isZero();
        assertThat(count("SELECT id FROM sync.room WHERE room_id = ?", newId)).isEqualTo(pk);
        // The removed member keeps its row (attribution) but a new link clears the block list (V2.18).
        assertThat(count("SELECT count(*) FROM sync.room_member WHERE room_pk = ?", pk)).isEqualTo(2L);
        assertThat(count("SELECT count(*) FROM sync.room_member WHERE room_pk = ? AND blocked", pk)).isZero();
        assertThat(roomService.join(newId, removedSession, "Bob", null).isJoined()).isTrue();
        assertThat(count("SELECT count(*) FROM sync.run_record WHERE room_pk = ?", pk)).isEqualTo(1L);
        assertThat(count("SELECT count(*) FROM sync.saved_test_case WHERE room_pk = ?", pk)).isEqualTo(1L);
        // Memory follows the database.
        assertThat(runs.findByRoom(newId)).hasSize(1);
        assertThat(runs.findByRoom(oldId)).isEmpty();
        assertThat(savedTests.list(newId, host.getMemberId())).hasSize(1);
        assertThat(savedTests.list(oldId, host.getMemberId())).isEmpty();
    }

    @Test
    @DisplayName("Retention sweep deletes old stored run records with their saved-version lines")
    void retentionDeletesStoredRows() {
        String roomId = RoomIds.generate();
        Member host = openRoomWithHost(roomId);
        runs.record(run(roomId, host, "2026-01-01T00:00:00Z"));
        runs.record(run(roomId, host, "2026-12-01T00:00:00Z"));
        long pk = count("SELECT id FROM sync.room WHERE room_id = ?", roomId);
        assertThat(count("SELECT count(*) FROM sync.run_record WHERE room_pk = ?", pk)).isEqualTo(2L);

        runs.deleteOlderThan(Instant.parse("2026-06-01T00:00:00Z"));

        assertThat(count("SELECT count(*) FROM sync.run_record WHERE room_pk = ?", pk)).isEqualTo(1L);
        assertThat(count("SELECT count(*) FROM sync.run_saved_version v JOIN sync.run_record r "
                + "ON r.id = v.run_id WHERE r.room_pk = ?", pk)).isEqualTo(1L);
        assertThat(count("SELECT count(*) FROM sync.run_saved_version v WHERE NOT EXISTS "
                + "(SELECT 1 FROM sync.run_record r WHERE r.id = v.run_id)")).isZero();
        assertThat(runs.findByRoom(roomId)).extracting(RunRecord::getRanAt)
                .containsExactly("2026-12-01T00:00:00Z");
    }

    @Test
    @DisplayName("Internal run purge (FR32) deletes the stored rows too, so a restart cannot bring them back")
    void internalRunPurgeDeletesStoredRows() throws Exception {
        String roomId = RoomIds.generate();
        Member host = openRoomWithHost(roomId);
        runs.record(run(roomId, host, "2026-12-01T00:00:00Z"));
        long pk = count("SELECT id FROM sync.room WHERE room_id = ?", roomId);

        HttpResponse<String> res = HttpClient.newHttpClient().send(HttpRequest.newBuilder()
                .uri(URI.create("http://localhost:" + port + "/internal/rooms/" + roomId + "/runs"))
                .header("X-Internal-Token", "room-lifecycle-test")
                .DELETE()
                .build(), HttpResponse.BodyHandlers.ofString());

        assertThat(res.statusCode()).isEqualTo(200);
        assertThat(res.body()).contains("\"deleted\":1");
        assertThat(count("SELECT count(*) FROM sync.run_record WHERE room_pk = ?", pk)).isZero();
        assertThat(runs.findByRoom(roomId)).isEmpty();
    }

    @Test
    @DisplayName("A write that waits for a room end sees the tombstone and is refused (no rows survive FR32)")
    void writeWaitingForRoomEndIsRefused() throws Exception {
        String roomId = RoomIds.generate();
        openRoomWithHost(roomId);
        long pk = count("SELECT id FROM sync.room WHERE room_id = ?", roomId);

        try (Connection ending = dataSource.getConnection()) {
            ending.setAutoCommit(false);
            try (Statement st = ending.createStatement()) {
                // Plays the room end: lock the room row, then delete and tombstone.
                st.execute("SELECT id FROM sync.room WHERE id = " + pk + " FOR UPDATE");
                CompletableFuture<Object> join = CompletableFuture.supplyAsync(() ->
                        roomService.join(roomId, UUID.randomUUID().toString(), "Late", null));
                Thread.sleep(500);
                assertThat(join).as("the join waits for the room lock").isNotDone();

                st.execute("DELETE FROM sync.room_member WHERE room_pk = " + pk);
                st.execute("UPDATE sync.room SET closed_at = now(), close_reason = 'closed', "
                        + "owner_token_hash = NULL, remote_cleanup_pending = true WHERE id = " + pk);
                ending.commit();

                assertThatThrownBy(() -> join.get(10, TimeUnit.SECONDS))
                        .isInstanceOf(ExecutionException.class)
                        .hasCauseInstanceOf(PersistenceUnavailableException.class);
            }
        }
        assertThat(count("SELECT count(*) FROM sync.room_member WHERE room_pk = ?", pk)).isZero();
        assertThat(roomStore.get(roomId).getMembers()).hasSize(1); // only the Host, from before
    }
}

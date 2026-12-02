package com.collabcode.syncservice.persistence;

import com.collabcode.syncservice.audit.AuditLogService;
import com.collabcode.syncservice.module.ModuleRecord;
import com.collabcode.syncservice.module.ModuleService;
import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.OwnerTokens;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.room.RoomIds;
import com.collabcode.syncservice.room.RoomMode;
import com.collabcode.syncservice.room.RoomService;
import com.collabcode.syncservice.room.RoomStore;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Parallel requests must leave memory and the database in the same state: the
 * services validate and write while holding their locks, so two requests cannot
 * both pass the in-memory check and then race in the database.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"CLIENT_ORIGIN=*", "INTERNAL_API_TOKEN=persistence-concurrency-test"})
class PersistenceConcurrencyTest {

    private static final int THREADS = 12;

    @Autowired
    RoomStore roomStore;

    @Autowired
    RoomService roomService;

    @Autowired
    ModuleService moduleService;

    @Autowired
    AuditLogService auditLog;

    @Autowired
    JdbcTemplate jdbc;

    private static <T> List<T> runTogether(int count, java.util.function.IntFunction<Callable<T>> task)
            throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(count);
        CountDownLatch start = new CountDownLatch(1);
        try {
            List<Future<T>> futures = new ArrayList<>();
            for (int i = 0; i < count; i++) {
                Callable<T> call = task.apply(i);
                futures.add(pool.submit(() -> {
                    start.await();
                    return call.call();
                }));
            }
            start.countDown();
            List<T> results = new ArrayList<>();
            for (Future<T> f : futures) {
                results.add(f.get(60, TimeUnit.SECONDS));
            }
            return results;
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    @DisplayName("Parallel joins, saves and audit entries: memory and database agree")
    void parallelWritesStayConsistent() throws Exception {
        String roomId = RoomIds.generate();
        String ownerToken = OwnerTokens.generate();
        roomStore.put(new Room(roomId, RoomMode.OPEN, null, "python", OwnerTokens.hash(ownerToken)));
        Member host = roomService.join(roomId, UUID.randomUUID().toString(), "Hana", ownerToken).getMember();

        // Joins: half of the threads use the same name in different letter case, so
        // exactly one of each pair may win (FR42 unique names).
        List<Boolean> joined = runTogether(THREADS, i -> () -> roomService.join(roomId,
                UUID.randomUUID().toString(), (i % 2 == 0 ? "Guest" : "GUEST") + (i / 2), null).isJoined());
        assertThat(joined.stream().filter(Boolean::booleanValue).count()).isEqualTo(THREADS / 2);
        Room room = roomStore.get(roomId);
        Long activeInDb = jdbc.queryForObject("SELECT count(*) FROM sync.room_member m JOIN sync.room r "
                + "ON r.id = m.room_pk WHERE r.room_id = ? AND m.removed_at IS NULL", Long.class, roomId);
        assertThat(activeInDb).isEqualTo((long) room.getMembers().size()).isEqualTo(1L + THREADS / 2);

        // Saves: every save gets its own version number; the last one is stored.
        ModuleRecord module = moduleService.createModule(roomId, host.getMemberId(), "main.py", false);
        runTogether(THREADS, i -> () -> moduleService.saveModule(roomId, module.moduleId(), host,
                "print(" + i + ")\n"));
        assertThat(module.version()).isEqualTo(THREADS);
        assertThat(jdbc.queryForObject("SELECT saved_version FROM sync.module WHERE module_id = ?",
                Integer.class, module.moduleId())).isEqualTo(THREADS);
        assertThat(jdbc.queryForObject("SELECT saved_text FROM sync.module WHERE module_id = ?",
                String.class, module.moduleId())).isEqualTo(module.savedText());

        // Audit entries: the in-memory order (newest first, as the API lists it) is
        // the stored order, newest id first.
        runTogether(THREADS, i -> () -> auditLog.record(roomId, "run_permission", host, null, null, null,
                "can_run", i % 2 == 0, i % 2 != 0, null));
        List<String> memoryIds = room.getAuditLog().stream().map(Room.AuditLogEntry::id).toList();
        List<String> storedIds = jdbc.queryForList("SELECT a.id FROM sync.audit_entry a JOIN sync.room r "
                        + "ON r.id = a.room_pk WHERE r.room_id = ? ORDER BY a.id DESC", Long.class, roomId)
                .stream().map(JpaRoomPersistence::auditId).toList();
        assertThat(memoryIds).hasSize(THREADS).containsExactlyElementsOf(storedIds);
        // A boolean stays a boolean in the stored JSON.
        assertThat(jdbc.queryForList("SELECT jsonb_typeof(new_value) FROM sync.audit_entry a JOIN sync.room r "
                + "ON r.id = a.room_pk WHERE r.room_id = ?", String.class, roomId)).containsOnly("boolean");
    }
}

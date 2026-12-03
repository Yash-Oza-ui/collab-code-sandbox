package com.collabcode.syncservice.run;

import com.collabcode.syncservice.persistence.NoOpRoomPersistence;
import com.collabcode.syncservice.persistence.RoomPersistence;
import com.fasterxml.jackson.annotation.JsonProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BooleanSupplier;

/**
 * Room-owned, member-private saved tests. Never stores submitted program code.
 *
 * <p>Write-through (docs/decisions/persistence.md): a new saved test is inserted
 * into {@code saved_test_case} under the same lock as the limit check and room
 * deletion, then kept here as the read copy.
 */
@Component
public class SavedTestCaseStore {
    public record SavedTestCase(String id, String input,
                                @JsonProperty("failure_type") String failureType,
                                String language,
                                @JsonProperty("expected_output") String expectedOutput) { }

    private final Map<String, Map<String, List<SavedTestCase>>> byRoom = new ConcurrentHashMap<>();
    private static final int MAX_PER_MEMBER = 100;
    private RoomPersistence persistence = NoOpRoomPersistence.INSTANCE;
    // Saves are ordered by created_at in the database; this keeps each new value later
    // than the previous one even when the clock does not move between two saves.
    private Instant lastCreatedAt = Instant.EPOCH;

    @Autowired(required = false)
    public void setPersistence(RoomPersistence persistence) {
        this.persistence = persistence;
    }

    public SavedTestCase save(String roomId, String memberId, String input,
                              String failureType, String language, String expectedOutput) {
        return save(roomId, memberId, input, failureType, language, expectedOutput, () -> true);
    }

    /** Atomic admission guard runs under the same lock as deletion. */
    public SavedTestCase save(String roomId, String memberId, String input,
                              String failureType, String language, String expectedOutput,
                              BooleanSupplier stillAuthorised) {
        SavedTestCase value = new SavedTestCase(UUID.randomUUID().toString(),
                input, failureType, language, expectedOutput);
        // Synchronization serializes saves/deletions within the JVM to avoid
        // reviving a room's records across a concurrent room deletion.
        synchronized (byRoom) {
            if (!stillAuthorised.getAsBoolean()) {
                throw new IllegalStateException("ROOM_UNAVAILABLE");
            }
            List<SavedTestCase> current = byRoom.getOrDefault(roomId, Map.of()).getOrDefault(memberId, List.of());
            if (current.size() >= MAX_PER_MEMBER) {
                throw new IllegalStateException("SAVED_TEST_LIMIT");
            }
            Instant now = Instant.now();
            Instant createdAt = now.isAfter(lastCreatedAt) ? now : lastCreatedAt.plusNanos(1_000);
            // Stored first: if this throws PersistenceUnavailableException nothing is kept.
            persistence.insertSavedTest(roomId, memberId, value, createdAt);
            lastCreatedAt = createdAt;
            byRoom.computeIfAbsent(roomId, unused -> new ConcurrentHashMap<>())
                    .computeIfAbsent(memberId, unused -> new ArrayList<>())
                    .add(value);
        }
        return value;
    }

    /** Start-up load only: keep a saved test read back from the database (oldest first). */
    public void restore(String roomId, String memberId, SavedTestCase value, Instant createdAt) {
        synchronized (byRoom) {
            byRoom.computeIfAbsent(roomId, unused -> new ConcurrentHashMap<>())
                    .computeIfAbsent(memberId, unused -> new ArrayList<>())
                    .add(value);
            if (createdAt.isAfter(lastCreatedAt)) {
                lastCreatedAt = createdAt;
            }
        }
    }

    public List<SavedTestCase> list(String roomId, String memberId) {
        synchronized (byRoom) {
            Map<String, List<SavedTestCase>> entries = byRoom.get(roomId);
            if (entries == null) return List.of();
            return List.copyOf(entries.getOrDefault(memberId, List.of()));
        }
    }

    /** Memory only: the room-end transaction has already deleted the stored rows. */
    public void deleteByRoom(String roomId) {
        synchronized (byRoom) {
            byRoom.remove(roomId);
        }
    }

    /**
     * Regenerate link (US-28): members keep their member_ids, so their saved tests
     * move to the new room id. Memory only: the stored rows belong to the room row.
     */
    public void moveRoom(String oldRoomId, String newRoomId) {
        if (oldRoomId == null || newRoomId == null || oldRoomId.equals(newRoomId)) {
            return;
        }
        synchronized (byRoom) {
            Map<String, List<SavedTestCase>> entries = byRoom.remove(oldRoomId);
            if (entries != null) {
                byRoom.put(newRoomId, entries);
            }
        }
    }
}

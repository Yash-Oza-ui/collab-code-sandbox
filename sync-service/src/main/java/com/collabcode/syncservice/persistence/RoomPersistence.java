package com.collabcode.syncservice.persistence;

import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.run.RunRecord;
import com.collabcode.syncservice.run.SavedTestCaseStore.SavedTestCase;

import java.time.Instant;
import java.util.List;

/**
 * The write-through port between the in-memory room state and PostgreSQL
 * (docs/decisions/persistence.md).
 *
 * <p>Every method that changes state either commits one transaction or throws
 * {@link PersistenceUnavailableException}; callers change memory only after it
 * returns, so memory never claims something the database lost. Rooms are
 * addressed by their public {@code room_id}; the implementation resolves the
 * internal key.
 *
 * <p>{@link NoOpRoomPersistence} is used when a service is built directly (unit
 * tests); in the running application Spring injects {@link JpaRoomPersistence}.
 */
public interface RoomPersistence {

    /** Insert a new room (and any members it already holds). */
    void createRoom(Room room);

    /** Room switches: AI (US-59), join approval (FR9.3), Host-only Run (US-60). */
    void updateRoomSettings(String roomId, boolean aiEnabled, boolean requiresApproval, boolean hostOnlyRun);

    /** A new session joined (US-05). */
    void addMember(String roomId, Member member);

    /** Role and permission changes of active members (US-27, US-36, US-60). */
    void updateMemberRights(String roomId, List<MemberRights> changes);

    /** Host transfer (US-54): new owner-token hash and every changed role, in one transaction. */
    void transferHost(String roomId, String newOwnerTokenHash, List<MemberRights> changes);

    /**
     * Member removal (US-28, US-42): mark removed and blocked, and apply the module
     * changes (ownership to the Host, writer revocation, pending requests deleted)
     * in the same transaction.
     */
    void removeMember(String roomId, String memberId, Instant removedAt, ModuleChanges moduleChanges);

    /** Re-admit (US-28): take one member off the block list. */
    void unblockMember(String roomId, String memberId);

    /** Regenerate link (US-28): new public id, block list cleared. */
    void changeRoomId(String oldRoomId, String newRoomId);

    /** Module rows to write and delete, in one transaction (US-39 to US-46). */
    void saveModules(String roomId, ModuleChanges changes);

    /**
     * Room end (US-55, US-56, FR32): delete every member, module, run, saved test and
     * audit row of the room and keep only a tombstone, in one transaction.
     */
    void endRoom(String roomId, String reason, Instant closedAt);

    /** The remote room-ended notification was acknowledged (US-56). */
    void markRemoteCleanupDone(String roomId);

    /** A delivered run result (FR29, US-52). */
    void insertRunRecord(RunRecord record, Instant ranAt);

    /** FR15 retention sweep; returns the number of deleted run records. */
    int deleteRunRecordsOlderThan(Instant cutoff);

    /** Internal purge of one room's run records (FR32); 0 if the room is unknown. */
    int deleteRunRecordsOfRoom(String roomId);

    /** Save as Test Case (FR38.2, US-72). */
    void insertSavedTest(String roomId, String memberId, SavedTestCase test, Instant createdAt);

    /**
     * An audit entry (FR34, US-58), trimmed to the newest {@code maxEntries}.
     * Returns the database id, or null when nothing is stored (no-op persistence).
     */
    Long insertAuditEntry(String roomId, Room.AuditLogEntry entry, int maxEntries);

    /** Read every open room, every tombstone and every pending remote cleanup. */
    RestoredState loadAll();
}

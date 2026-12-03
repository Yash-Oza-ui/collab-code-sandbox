package com.collabcode.syncservice.persistence;

import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.run.RunRecord;
import com.collabcode.syncservice.run.SavedTestCaseStore.SavedTestCase;

import java.time.Instant;
import java.util.List;

/**
 * Stores nothing. The default of every service built without Spring (unit tests
 * that construct services directly), so those tests keep testing the in-memory
 * rules alone. The running application always uses {@link JpaRoomPersistence}.
 */
public final class NoOpRoomPersistence implements RoomPersistence {

    public static final NoOpRoomPersistence INSTANCE = new NoOpRoomPersistence();

    @Override public void createRoom(Room room) { }
    @Override public void updateRoomSettings(String roomId, boolean aiEnabled, boolean requiresApproval,
                                             boolean hostOnlyRun) { }
    @Override public void addMember(String roomId, Member member) { }
    @Override public void updateMemberRights(String roomId, List<MemberRights> changes) { }
    @Override public void transferHost(String roomId, String newOwnerTokenHash, List<MemberRights> changes) { }
    @Override public void removeMember(String roomId, String memberId, Instant removedAt,
                                       ModuleChanges moduleChanges) { }
    @Override public void unblockMember(String roomId, String memberId) { }
    @Override public void changeRoomId(String oldRoomId, String newRoomId) { }
    @Override public void saveModules(String roomId, ModuleChanges changes) { }
    @Override public void endRoom(String roomId, String reason, Instant closedAt) { }
    @Override public void markRemoteCleanupDone(String roomId) { }
    @Override public void insertRunRecord(RunRecord record, Instant ranAt) { }
    @Override public int deleteRunRecordsOlderThan(Instant cutoff) { return 0; }
    @Override public int deleteRunRecordsOfRoom(String roomId) { return 0; }
    @Override public void insertSavedTest(String roomId, String memberId, SavedTestCase test,
                                          Instant createdAt) { }
    @Override public Long insertAuditEntry(String roomId, Room.AuditLogEntry entry, int maxEntries) { return null; }
    @Override public RestoredState loadAll() { return RestoredState.EMPTY; }
}

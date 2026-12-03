package com.collabcode.syncservice.persistence;

import com.collabcode.syncservice.module.ModuleRecord;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.run.RunRecord;
import com.collabcode.syncservice.run.SavedTestCaseStore.SavedTestCase;

import java.time.Instant;
import java.util.List;

/** Everything read back from PostgreSQL at start-up (docs/decisions/persistence.md section 4.3). */
public record RestoredState(List<OpenRoom> openRooms, List<Room> tombstones, List<PendingCleanup> pendingCleanups) {

    public static final RestoredState EMPTY = new RestoredState(List.of(), List.of(), List.of());

    /**
     * An open room with its active and blocked members and its audit log already
     * inside {@link Room}, plus the module, run and saved-test state that lives in
     * other in-memory stores.
     */
    public record OpenRoom(Room room, List<ModuleRecord> modules, List<StoredRun> runs, List<StoredTest> savedTests) {
    }

    /** A run record and the instant it is ordered and swept by. */
    public record StoredRun(RunRecord record, Instant ranAt) {
    }

    /** A saved test case, its owner and when it was saved (list order, FR38.2). */
    public record StoredTest(String memberId, SavedTestCase test, Instant createdAt) {
    }

    /** A closed room whose remote room-ended notification was never acknowledged (US-56). */
    public record PendingCleanup(String roomId, String reason) {
    }
}

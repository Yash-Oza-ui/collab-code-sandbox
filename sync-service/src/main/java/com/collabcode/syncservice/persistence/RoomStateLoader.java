package com.collabcode.syncservice.persistence;

import com.collabcode.syncservice.module.ModuleService;
import com.collabcode.syncservice.room.HostDepartureManager;
import com.collabcode.syncservice.room.RoomEndedNotifier;
import com.collabcode.syncservice.room.RoomStore;
import com.collabcode.syncservice.run.RunRecordStore;
import com.collabcode.syncservice.run.SavedTestCaseStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.stereotype.Component;

/**
 * Rebuilds the in-memory state from PostgreSQL once at start-up, before the web
 * server accepts connections (docs/decisions/persistence.md section 4.3).
 *
 * <p>Open rooms come back with their members, block list, modules, run records,
 * saved tests and audit log. Closed rooms come back as tombstones, so an old link
 * still gets close code 4410. Every open room gets a Host-departure deadline with
 * the restart grace period (FR31.2, D6), because no Host is connected after a
 * restart. Remote room-ended notifications that were never acknowledged are queued
 * again (US-56).
 *
 * <p>If the database cannot be read, start-up fails: sync-service never serves
 * from an empty memory while the database holds rooms.
 */
@Component
public class RoomStateLoader implements SmartInitializingSingleton {

    private static final Logger log = LoggerFactory.getLogger(RoomStateLoader.class);

    private final RoomPersistence persistence;
    private final RoomStore rooms;
    private final ModuleService modules;
    private final RunRecordStore runs;
    private final SavedTestCaseStore savedTests;
    private final HostDepartureManager hostDepartures;
    private final RoomEndedNotifier notifier;

    public RoomStateLoader(RoomPersistence persistence, RoomStore rooms, ModuleService modules,
                           RunRecordStore runs, SavedTestCaseStore savedTests,
                           HostDepartureManager hostDepartures, RoomEndedNotifier notifier) {
        this.persistence = persistence;
        this.rooms = rooms;
        this.modules = modules;
        this.runs = runs;
        this.savedTests = savedTests;
        this.hostDepartures = hostDepartures;
        this.notifier = notifier;
    }

    @Override
    public void afterSingletonsInstantiated() {
        RestoredState state = persistence.loadAll();
        for (var tombstone : state.tombstones()) {
            rooms.restore(tombstone);
        }
        for (RestoredState.OpenRoom open : state.openRooms()) {
            String roomId = open.room().getRoomId();
            rooms.restore(open.room());
            modules.restoreRoom(roomId, open.modules());
            for (RestoredState.StoredRun run : open.runs()) {
                runs.restore(run.record(), run.ranAt());
            }
            for (RestoredState.StoredTest test : open.savedTests()) {
                savedTests.restore(roomId, test.memberId(), test.test(), test.createdAt());
            }
            hostDepartures.scheduleAfterRestart(roomId);
        }
        for (RestoredState.PendingCleanup cleanup : state.pendingCleanups()) {
            notifier.queueRoomEnded(cleanup.roomId(), cleanup.reason());
        }
        // Counts only (NFR8.2).
        log.info("Persistence: restored {} open rooms, {} closed-room tombstones, {} pending remote cleanups",
                state.openRooms().size(), state.tombstones().size(), state.pendingCleanups().size());
    }
}

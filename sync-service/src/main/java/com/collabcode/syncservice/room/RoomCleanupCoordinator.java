package com.collabcode.syncservice.room;

import com.collabcode.syncservice.module.ModuleService;
import com.collabcode.syncservice.persistence.NoOpRoomPersistence;
import com.collabcode.syncservice.persistence.RoomPersistence;
import com.collabcode.syncservice.run.RunRecordStore;
import com.collabcode.syncservice.run.SavedTestCaseStore;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketSession;

import java.io.IOException;
import java.time.Instant;

/** US-56: one local teardown path, followed by non-blocking remote notification. */
@Component
public class RoomCleanupCoordinator {
    private final RoomStore rooms;
    private final RoomRegistry registry;
    private final ModuleService modules;
    private final RunRecordStore runs;
    private final RoomEndedNotifier notifier;
    private SavedTestCaseStore savedTests;
    private RoomPersistence persistence = NoOpRoomPersistence.INSTANCE;

    @Autowired(required = false)
    public void setSavedTestCaseStore(SavedTestCaseStore store) { this.savedTests = store; }

    @Autowired(required = false)
    public void setPersistence(RoomPersistence persistence) { this.persistence = persistence; }

    public RoomCleanupCoordinator(RoomStore rooms, RoomRegistry registry, ModuleService modules,
                                  RunRecordStore runs, RoomEndedNotifier notifier) {
        this.rooms = rooms;
        this.registry = registry;
        this.modules = modules;
        this.runs = runs;
        this.notifier = notifier;
    }

    /**
     * Idempotently end a room; retain an empty tombstone for WebSocket 4410.
     *
     * <p>The database is changed first, in one transaction: every member, module,
     * run, saved-test and audit row of the room is deleted and only a tombstone row
     * stays (FR32, docs/decisions/persistence.md). If that fails, this throws
     * {@code PersistenceUnavailableException} and the room is still open, so memory
     * never claims an end the database did not record.
     */
    public synchronized boolean endRoom(String roomId, String reason) {
        Room room = rooms.get(roomId);
        if (room == null) return false;
        if (room.isClosed()) return true;
        persistence.endRoom(roomId, reason, Instant.now());
        // Mark closed first, before changing any maps, to reject racing joins.
        room.close();
        for (WebSocketSession session : registry.getAllSessionsInRoom(roomId)) {
            try {
                session.close(new CloseStatus(4410, "Room is closed"));
            } catch (IOException ignored) {
                // Continue cleanup if a client disconnected mid-close.
            } finally {
                registry.remove(session);
            }
        }
        registry.clearRoom(roomId);
        modules.deleteByRoom(roomId);
        runs.deleteByRoom(roomId);
        if (savedTests != null) savedTests.deleteByRoom(roomId);
        room.clearSensitiveState();
        // Network traffic and retry never block local teardown.
        notifier.queueRoomEnded(roomId, reason);
        return true;
    }
}

package com.collabcode.syncservice.room;

import com.collabcode.syncservice.config.RoomLimitsProperties;
import com.collabcode.syncservice.persistence.PersistenceUnavailableException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketSession;

import java.io.IOException;
import java.time.Clock;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;

/** US-55: the single place for Host departure, return and room closure. */
@Component
public class HostDepartureManager {
    private static final Logger log = LoggerFactory.getLogger(HostDepartureManager.class);
    private final RoomStore store;
    private final RoomRegistry registry;
    private final RoomLimitsProperties limits;
    private final Clock clock;
    private RoomCleanupCoordinator roomCleanup;
    // D6 (docs/decisions/persistence.md): first deadline after a restart. Clients
    // reconnect with up to 30 s backoff, so the normal timeout alone could close
    // (and delete) a room whose Host is still reconnecting after a deploy.
    private long restartGraceMs = 120_000L;

    @Autowired(required = false)
    public void setRoomCleanupCoordinator(RoomCleanupCoordinator coordinator) {
        this.roomCleanup = coordinator;
    }

    @Value("${app.room.restart-grace-ms:120000}")
    public void setRestartGraceMs(long restartGraceMs) {
        this.restartGraceMs = restartGraceMs;
    }
    private final Map<String, PendingDeparture> pending = new HashMap<>();

    @Autowired
    public HostDepartureManager(RoomStore store, RoomRegistry registry, RoomLimitsProperties limits) {
        this(store, registry, limits, Clock.systemUTC());
    }

    // Package-private for deterministic tests with a mutable clock.
    HostDepartureManager(RoomStore store, RoomRegistry registry,
                         RoomLimitsProperties limits, Clock clock) {
        this.store = store;
        this.registry = registry;
        this.limits = limits;
        this.clock = clock;
    }

    /** Called after removing a control connection from the registry, including transport errors. */
    public synchronized void hostDisconnected(String roomId, String sessionId) {
        if (roomId == null || sessionId == null) return;
        Room room = store.get(roomId);
        if (room == null || room.isClosed()) return;
        boolean disconnectedHost = room.getMembers().values().stream()
                .anyMatch(m -> m.getRole() == Role.HOST && m.matchesSession(sessionId));
        if (disconnectedHost && !anyHostConnected(roomId, room)) {
            pending.putIfAbsent(roomId, new PendingDeparture(
                    clock.instant().plusMillis(limits.getHostLeavesTimeoutMs())));
        }
    }

    /**
     * Start-up (FR31.2, D6): no Host is connected after a restart, so every restored
     * open room gets a deadline of the longer of the normal timeout and the restart
     * grace. A Host who rejoins in time cancels it as usual; a room whose Host never
     * joined is not closed, as before ({@link #checkExpiredDepartures}).
     */
    public synchronized void scheduleAfterRestart(String roomId) {
        long delay = Math.max(limits.getHostLeavesTimeoutMs(), restartGraceMs);
        pending.putIfAbsent(roomId, new PendingDeparture(clock.instant().plusMillis(delay)));
    }

    /** Successful Host join (including an owner-token reconnect) cancels the deadline. */
    public synchronized void hostReturned(String roomId, Member member) {
        if (member != null && member.getRole() == Role.HOST) pending.remove(roomId);
    }

    /** US-54: any pending departure from the old Host no longer applies. */
    public synchronized void hostTransferred(String roomId) {
        pending.remove(roomId);
    }

    /** Periodic check; the clock is injectable and tests call this directly. */
    @Scheduled(fixedDelayString = "${app.room.limits.host-leaves-check-interval-ms:1000}")
    public synchronized void checkExpiredDepartures() {
        Instant now = clock.instant();
        for (Map.Entry<String, PendingDeparture> entry : new HashMap<>(pending).entrySet()) {
            String roomId = entry.getKey();
            PendingDeparture departure = entry.getValue();
            if (!departure.deadline().isAfter(now)) {
                Room room = store.get(roomId);
                if (room != null && !room.isClosed() && hasHost(room)
                        && !anyHostConnected(roomId, room)) {
                    try {
                        closeRoom(roomId);
                    } catch (PersistenceUnavailableException e) {
                        // The room stays open in memory and in the database; keep the
                        // deadline so the next check tries again.
                        log.warn("US-55 room close deferred: database unavailable");
                        continue;
                    }
                }
                pending.remove(roomId);
            }
        }
    }

    /** Single closure entry point for US-56 to extend with cross-service data deletion. */
    public synchronized void closeRoom(String roomId) {
        Room room = store.get(roomId);
        if (room == null || room.isClosed()) {
            pending.remove(roomId);
            return;
        }
        if (roomCleanup != null) {
            // Throws PersistenceUnavailableException with the room unchanged; the
            // pending deadline is removed only after the room really ended.
            roomCleanup.endRoom(roomId, "closed");
            pending.remove(roomId);
            return;
        }
        pending.remove(roomId);
        // Retain the closed tombstone so subsequent WebSocket connections get 4410.
        // US-56 will decide how tombstones survive actual room-data deletion.
        room.close();
        for (WebSocketSession session : registry.getAllSessionsInRoom(roomId)) {
            try {
                session.close(new CloseStatus(4410, "Room is closed"));
            } catch (IOException ignored) {
                // A connection can disappear during closure; finish closing the others.
            } finally {
                registry.remove(session);
            }
        }
    }

    private boolean hasHost(Room room) {
        return room.getMembers().values().stream().anyMatch(m -> m.getRole() == Role.HOST);
    }

    private boolean anyHostConnected(String roomId, Room room) {
        return registry.getJoinedControlSessions(roomId).stream().anyMatch(s ->
                room.getMembers().values().stream().anyMatch(m ->
                        m.getRole() == Role.HOST && m.matchesSession((String) s.getAttributes().get("sessionId"))));
    }

    private record PendingDeparture(Instant deadline) { }
}

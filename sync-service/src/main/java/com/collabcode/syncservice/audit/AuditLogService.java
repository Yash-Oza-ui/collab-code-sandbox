package com.collabcode.syncservice.audit;

import com.collabcode.syncservice.config.AuditLogProperties;
import com.collabcode.syncservice.handler.ControlHandler;
import com.collabcode.syncservice.persistence.JpaRoomPersistence;
import com.collabcode.syncservice.persistence.NoOpRoomPersistence;
import com.collabcode.syncservice.persistence.PersistenceUnavailableException;
import com.collabcode.syncservice.persistence.RoomPersistence;
import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.room.RoomStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Service managing room audit log entries for role and permission changes (US-58, V2.23; FR34).
 *
 * <p>Entries are server-written only and record successful mutations of roles,
 * edit access (Pair mode), module write access (Open mode), and run permissions.
 *
 * <p>Persistence (docs/decisions/persistence.md): an entry is written to
 * {@code audit_entry} in its own transaction, after the change it describes has
 * been committed, and the stored log is trimmed to the same bound as memory. The
 * stored entry's id is {@code aud_<number>}. If that write fails, the change itself
 * stands and the entry is kept in memory only (logged); it is then lost on a restart.
 */
@Service
public class AuditLogService {

    private static final Logger log = LoggerFactory.getLogger(AuditLogService.class);

    private final RoomStore roomStore;
    private final ControlHandler controlHandler;
    private final AuditLogProperties properties;
    private final AtomicLong counter = new AtomicLong(0);
    private RoomPersistence persistence = NoOpRoomPersistence.INSTANCE;

    @Autowired(required = false)
    public void setPersistence(RoomPersistence persistence) {
        this.persistence = persistence;
    }

    @Autowired
    public AuditLogService(
            RoomStore roomStore,
            @Autowired(required = false) ControlHandler controlHandler,
            AuditLogProperties properties) {
        this.roomStore = roomStore;
        this.controlHandler = controlHandler;
        this.properties = properties;
    }

    /**
     * Record a successful role or permission change in the room's audit log and
     * broadcast an audit-entry message over the control socket (FR34).
     *
     * <p>Neither code, user text, tokens, nor private session_ids are ever recorded (NFR8.2).
     */
    public Room.AuditLogEntry record(
            String roomId,
            String action,
            Member actor,
            Member target,
            String targetDisplayName,
            String targetMemberId,
            String property,
            Object oldValue,
            Object newValue,
            String details) {

        Room room = roomStore.get(roomId);
        if (room == null || room.isClosed()) {
            return null;
        }

        String actorName = actor != null ? actor.getDisplayName() : "Host";
        String actorId = actor != null ? actor.getMemberId() : null;

        String tgtName = target != null ? target.getDisplayName() : targetDisplayName;
        String tgtId = target != null ? target.getMemberId() : targetMemberId;

        int maxEntries = properties != null ? properties.getMaxEntries() : 100;
        Room.AuditLogEntry entry;
        // One entry at a time per room, so the stored id order and the in-memory
        // order are the same (the log is read back in id order after a restart).
        synchronized (room) {
            Instant now = Instant.now();
            Room.AuditLogEntry draft = new Room.AuditLogEntry(
                    null, now, action, actorName, actorId, tgtName, tgtId, property, oldValue, newValue, details);
            Long storedId = null;
            try {
                storedId = persistence.insertAuditEntry(roomId, draft, maxEntries);
            } catch (PersistenceUnavailableException e) {
                log.warn("Audit entry kept in memory only: database unavailable");
            }
            String id = storedId != null
                    ? JpaRoomPersistence.auditId(storedId)
                    : "aud_" + System.currentTimeMillis() + "_" + counter.incrementAndGet();
            entry = new Room.AuditLogEntry(
                    id, now, action, actorName, actorId, tgtName, tgtId, property, oldValue, newValue, details);
            room.addAuditEntry(entry, maxEntries);
        }

        if (controlHandler != null) {
            controlHandler.broadcastAuditEntry(roomId, entry);
        }

        return entry;
    }
}

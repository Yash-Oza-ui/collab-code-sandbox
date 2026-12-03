package com.collabcode.syncservice.room;

import com.collabcode.syncservice.persistence.NoOpRoomPersistence;
import com.collabcode.syncservice.persistence.RoomPersistence;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Store of {@link Room} records (T-05 default: platform state in sync-service).
 *
 * <p>The map is the in-memory copy that every read uses; PostgreSQL is the
 * durable copy (docs/decisions/persistence.md). {@link #put} writes a new room to
 * the database first and only then makes it visible.
 */
@Component
public class RoomStore {

    private final Map<String, Room> rooms = new ConcurrentHashMap<>();
    private RoomPersistence persistence = NoOpRoomPersistence.INSTANCE;

    @Autowired(required = false)
    public void setPersistence(RoomPersistence persistence) {
        this.persistence = persistence;
    }

    /**
     * Add a new room: stored in the database first (one transaction), then made
     * visible. Throws {@code PersistenceUnavailableException} if it cannot be stored.
     */
    public void put(Room room) {
        persistence.createRoom(room);
        rooms.put(room.getRoomId(), room);
    }

    /** Start-up load only: put a room read from the database, without writing it again. */
    public void restore(Room room) {
        rooms.put(room.getRoomId(), room);
    }

    /**
     * Regenerate link only (US-28): the caller has already stored the new id, so
     * this moves the in-memory entry without writing anything.
     */
    void rekey(String oldRoomId, Room fresh) {
        rooms.put(fresh.getRoomId(), fresh);
        rooms.remove(oldRoomId);
    }

    public Room get(String roomId) {
        return rooms.get(roomId);
    }

    public boolean exists(String roomId) {
        return rooms.containsKey(roomId);
    }

    public Room remove(String roomId) {
        return roomId != null ? rooms.remove(roomId) : null;
    }
}

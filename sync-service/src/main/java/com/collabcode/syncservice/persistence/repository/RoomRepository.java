package com.collabcode.syncservice.persistence.repository;

import com.collabcode.syncservice.persistence.entity.RoomEntity;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;

/** Access to {@code sync.room}. */
public interface RoomRepository extends JpaRepository<RoomEntity, Long> {

    Optional<RoomEntity> findByRoomId(String roomId);

    /**
     * The room row, locked until the transaction ends. Every write of a room's data
     * takes this lock first, so a room end and a write to the same room never
     * overlap: a write that waited sees the tombstone and is refused, and a room
     * end that waited deletes the rows the write added (FR32).
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select r from RoomEntity r where r.roomId = :roomId")
    Optional<RoomEntity> findByRoomIdForUpdate(@Param("roomId") String roomId);

    /** The internal key of a room, by its public link id. */
    @Query("select r.id from RoomEntity r where r.roomId = :roomId")
    Optional<Long> findPkByRoomId(@Param("roomId") String roomId);

    /** Open rooms, loaded into memory at start-up. */
    List<RoomEntity> findByClosedAtIsNullOrderByIdAsc();

    /** Closed rooms whose room-ended notification was never delivered (US-56). */
    List<RoomEntity> findByClosedAtIsNotNullOrderByIdAsc();

    List<RoomEntity> findByRemoteCleanupPendingTrueOrderByIdAsc();
}

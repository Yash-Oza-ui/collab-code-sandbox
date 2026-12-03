package com.collabcode.syncservice.persistence.repository;

import com.collabcode.syncservice.persistence.entity.AuditEntryEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;

/** Access to {@code sync.audit_entry}. */
public interface AuditEntryRepository extends JpaRepository<AuditEntryEntity, Long> {

    /** A room's entries, oldest first (start-up load). */
    List<AuditEntryEntity> findByRoomPkOrderByIdAsc(Long roomPk);

    /** Keep only the newest {@code keep} entries of a room (app.audit-log.max-entries). */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = "delete from sync.audit_entry where room_pk = :roomPk and id not in "
            + "(select id from sync.audit_entry where room_pk = :roomPk order by id desc limit :keep)",
            nativeQuery = true)
    int trimToNewest(@Param("roomPk") Long roomPk, @Param("keep") int keep);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("delete from AuditEntryEntity a where a.roomPk = :roomPk")
    int deleteByRoomPk(@Param("roomPk") Long roomPk);
}

package com.collabcode.syncservice.persistence.repository;

import com.collabcode.syncservice.persistence.entity.RunRecordEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.Instant;
import java.util.List;

/** Access to {@code sync.run_record}. Saved-version lines go with their run (ON DELETE CASCADE). */
public interface RunRecordRepository extends JpaRepository<RunRecordEntity, Long> {

    /** A room's runs in the order they were recorded (start-up load). */
    List<RunRecordEntity> findByRoomPkOrderByIdAsc(Long roomPk);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("delete from RunRecordEntity r where r.roomPk = :roomPk")
    int deleteByRoomPk(@Param("roomPk") Long roomPk);

    /** FR15 retention: runs strictly older than the cutoff, in every room. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("delete from RunRecordEntity r where r.ranAt < :cutoff")
    int deleteOlderThan(@Param("cutoff") Instant cutoff);
}

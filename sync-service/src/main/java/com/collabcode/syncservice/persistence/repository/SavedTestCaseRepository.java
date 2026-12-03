package com.collabcode.syncservice.persistence.repository;

import com.collabcode.syncservice.persistence.entity.SavedTestCaseEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.UUID;

/** Access to {@code sync.saved_test_case}. */
public interface SavedTestCaseRepository extends JpaRepository<SavedTestCaseEntity, UUID> {

    List<SavedTestCaseEntity> findByRoomPkOrderByCreatedAtAscIdAsc(Long roomPk);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("delete from SavedTestCaseEntity t where t.roomPk = :roomPk")
    int deleteByRoomPk(@Param("roomPk") Long roomPk);
}

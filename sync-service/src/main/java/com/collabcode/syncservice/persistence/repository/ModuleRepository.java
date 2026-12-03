package com.collabcode.syncservice.persistence.repository;

import com.collabcode.syncservice.persistence.entity.ModuleEntity;
import com.collabcode.syncservice.persistence.entity.ModuleKey;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;

/** Access to {@code sync.module}. */
public interface ModuleRepository extends JpaRepository<ModuleEntity, ModuleKey> {

    List<ModuleEntity> findByRoomPkOrderByModuleIdAsc(Long roomPk);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("delete from ModuleEntity m where m.roomPk = :roomPk and m.moduleId = :moduleId")
    int deleteOne(@Param("roomPk") Long roomPk, @Param("moduleId") String moduleId);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("delete from ModuleEntity m where m.roomPk = :roomPk")
    int deleteByRoomPk(@Param("roomPk") Long roomPk);
}

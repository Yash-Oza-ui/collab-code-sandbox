package com.collabcode.syncservice.persistence.repository;

import com.collabcode.syncservice.persistence.entity.ModuleWriterEntity;
import com.collabcode.syncservice.persistence.entity.ModuleWriterKey;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;

/** Access to {@code sync.module_writer}. */
public interface ModuleWriterRepository extends JpaRepository<ModuleWriterEntity, ModuleWriterKey> {

    List<ModuleWriterEntity> findByRoomPk(Long roomPk);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("delete from ModuleWriterEntity w where w.roomPk = :roomPk and w.moduleId = :moduleId")
    int deleteByModule(@Param("roomPk") Long roomPk, @Param("moduleId") String moduleId);
}

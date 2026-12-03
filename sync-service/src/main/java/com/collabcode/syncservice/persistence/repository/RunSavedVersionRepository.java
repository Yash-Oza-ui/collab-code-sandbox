package com.collabcode.syncservice.persistence.repository;

import com.collabcode.syncservice.persistence.entity.RunSavedVersionEntity;
import com.collabcode.syncservice.persistence.entity.RunSavedVersionKey;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

/** Access to {@code sync.run_saved_version}. */
public interface RunSavedVersionRepository extends JpaRepository<RunSavedVersionEntity, RunSavedVersionKey> {

    List<RunSavedVersionEntity> findByRunIdInOrderByRunIdAscOrdinalAsc(List<Long> runIds);
}

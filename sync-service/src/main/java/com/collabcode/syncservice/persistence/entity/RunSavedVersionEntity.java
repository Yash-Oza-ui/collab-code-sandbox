package com.collabcode.syncservice.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.time.Instant;

/**
 * Row of {@code sync.run_saved_version}: one saved module version used by a run
 * (FR26, FR29). A snapshot, so it still names a module deleted later.
 */
@Entity
@IdClass(RunSavedVersionKey.class)
@Table(name = "run_saved_version", schema = "sync")
public class RunSavedVersionEntity {

    @Id
    @Column(name = "run_id", nullable = false)
    private Long runId;

    @Id
    @Column(name = "ordinal", nullable = false)
    private Short ordinal;

    @Column(name = "module_id", nullable = false, length = 64)
    private String moduleId;

    @Column(name = "name", nullable = false, columnDefinition = "text")
    private String name;

    @Column(name = "version", nullable = false)
    private int version;

    @Column(name = "saved_by_member_id", length = 32)
    private String savedByMemberId;

    @Column(name = "saved_by_display_name", length = 50)
    private String savedByDisplayName;

    @Column(name = "saved_at")
    private Instant savedAt;

    protected RunSavedVersionEntity() {
    }

    public RunSavedVersionEntity(Long runId, short ordinal, String moduleId, String name, int version,
                                 String savedByMemberId, String savedByDisplayName, Instant savedAt) {
        this.runId = runId;
        this.ordinal = ordinal;
        this.moduleId = moduleId;
        this.name = name;
        this.version = version;
        this.savedByMemberId = savedByMemberId;
        this.savedByDisplayName = savedByDisplayName;
        this.savedAt = savedAt;
    }

    public Long getRunId() { return runId; }
    public Short getOrdinal() { return ordinal; }
    public String getModuleId() { return moduleId; }
    public String getName() { return name; }
    public int getVersion() { return version; }
    public String getSavedByMemberId() { return savedByMemberId; }
    public String getSavedByDisplayName() { return savedByDisplayName; }
    public Instant getSavedAt() { return savedAt; }
}

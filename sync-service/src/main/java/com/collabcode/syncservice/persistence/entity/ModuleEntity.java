package com.collabcode.syncservice.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.time.Instant;

/**
 * Row of {@code sync.module}: an Open-mode module or pending module request, with
 * its latest saved version inline (FR24.1, FR25.1). Deleted with the room (FR32).
 */
@Entity
@IdClass(ModuleKey.class)
@Table(name = "module", schema = "sync")
public class ModuleEntity {

    @Id
    @Column(name = "room_pk", nullable = false)
    private Long roomPk;

    @Id
    @Column(name = "module_id", nullable = false, length = 64)
    private String moduleId;

    @Column(name = "name", nullable = false, columnDefinition = "text")
    private String name;

    @Column(name = "owner_member_id", nullable = false, length = 32)
    private String ownerMemberId;

    @Column(name = "pending", nullable = false)
    private boolean pending;

    @Column(name = "runnable", nullable = false)
    private boolean runnable;

    @Column(name = "is_entry", nullable = false)
    private boolean entry;

    @Column(name = "saved_version", nullable = false)
    private int savedVersion;

    @Column(name = "saved_text", columnDefinition = "text")
    private String savedText;

    @Column(name = "saved_by_member_id", length = 32)
    private String savedByMemberId;

    @Column(name = "saved_at")
    private Instant savedAt;

    protected ModuleEntity() {
    }

    public ModuleEntity(Long roomPk, String moduleId, String name, String ownerMemberId,
                        boolean pending, boolean runnable, boolean entry) {
        this.roomPk = roomPk;
        this.moduleId = moduleId;
        this.name = name;
        this.ownerMemberId = ownerMemberId;
        this.pending = pending;
        this.runnable = runnable;
        this.entry = entry;
    }

    public Long getRoomPk() { return roomPk; }
    public String getModuleId() { return moduleId; }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
    public String getOwnerMemberId() { return ownerMemberId; }
    public void setOwnerMemberId(String ownerMemberId) { this.ownerMemberId = ownerMemberId; }
    public boolean isPending() { return pending; }
    public void setPending(boolean pending) { this.pending = pending; }
    public boolean isRunnable() { return runnable; }
    public void setRunnable(boolean runnable) { this.runnable = runnable; }
    public boolean isEntry() { return entry; }
    public void setEntry(boolean entry) { this.entry = entry; }
    public int getSavedVersion() { return savedVersion; }
    public String getSavedText() { return savedText; }
    public String getSavedByMemberId() { return savedByMemberId; }
    public Instant getSavedAt() { return savedAt; }

    public void setSaved(int version, String text, String savedByMemberId, Instant savedAt) {
        this.savedVersion = version;
        this.savedText = text;
        this.savedByMemberId = savedByMemberId;
        this.savedAt = savedAt;
    }
}

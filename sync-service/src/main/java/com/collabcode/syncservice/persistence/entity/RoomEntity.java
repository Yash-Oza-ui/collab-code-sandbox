package com.collabcode.syncservice.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;

/**
 * Row of {@code sync.room} (V1 migration). One row per room ever created; a closed
 * room keeps only a tombstone so old links still get close code 4410 (US-56).
 * {@code id} is the internal key every child row references, so regenerating the
 * link (US-28) only changes {@code room_id}.
 */
@Entity
@Table(name = "room", schema = "sync")
public class RoomEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "room_id", nullable = false, length = 64)
    private String roomId;

    @Column(name = "mode", nullable = false, length = 4)
    private String mode;

    @Column(name = "preset", length = 16)
    private String preset;

    @Column(name = "language", length = 10)
    private String language;

    @Column(name = "owner_token_hash", length = 64)
    private String ownerTokenHash;

    @Column(name = "ai_enabled", nullable = false)
    private boolean aiEnabled;

    @Column(name = "requires_approval", nullable = false)
    private boolean requiresApproval;

    @Column(name = "host_only_run", nullable = false)
    private boolean hostOnlyRun;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    @Column(name = "closed_at")
    private Instant closedAt;

    @Column(name = "close_reason", length = 7)
    private String closeReason;

    @Column(name = "remote_cleanup_pending", nullable = false)
    private boolean remoteCleanupPending;

    protected RoomEntity() {
    }

    public RoomEntity(String roomId, String mode, String preset, String language, String ownerTokenHash,
                      boolean aiEnabled, boolean requiresApproval, boolean hostOnlyRun, Instant createdAt) {
        this.roomId = roomId;
        this.mode = mode;
        this.preset = preset;
        this.language = language;
        this.ownerTokenHash = ownerTokenHash;
        this.aiEnabled = aiEnabled;
        this.requiresApproval = requiresApproval;
        this.hostOnlyRun = hostOnlyRun;
        this.createdAt = createdAt;
    }

    public Long getId() { return id; }
    public String getRoomId() { return roomId; }
    public void setRoomId(String roomId) { this.roomId = roomId; }
    public String getMode() { return mode; }
    public String getPreset() { return preset; }
    public String getLanguage() { return language; }
    public String getOwnerTokenHash() { return ownerTokenHash; }
    public void setOwnerTokenHash(String ownerTokenHash) { this.ownerTokenHash = ownerTokenHash; }
    public boolean isAiEnabled() { return aiEnabled; }
    public void setAiEnabled(boolean aiEnabled) { this.aiEnabled = aiEnabled; }
    public boolean isRequiresApproval() { return requiresApproval; }
    public void setRequiresApproval(boolean requiresApproval) { this.requiresApproval = requiresApproval; }
    public boolean isHostOnlyRun() { return hostOnlyRun; }
    public void setHostOnlyRun(boolean hostOnlyRun) { this.hostOnlyRun = hostOnlyRun; }
    public Instant getCreatedAt() { return createdAt; }
    public Instant getClosedAt() { return closedAt; }
    public void setClosedAt(Instant closedAt) { this.closedAt = closedAt; }
    public String getCloseReason() { return closeReason; }
    public void setCloseReason(String closeReason) { this.closeReason = closeReason; }
    public boolean isRemoteCleanupPending() { return remoteCleanupPending; }
    public void setRemoteCleanupPending(boolean remoteCleanupPending) { this.remoteCleanupPending = remoteCleanupPending; }
}

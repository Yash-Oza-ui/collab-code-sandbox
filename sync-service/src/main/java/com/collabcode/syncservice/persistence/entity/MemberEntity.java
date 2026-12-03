package com.collabcode.syncservice.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.time.Instant;

/**
 * Row of {@code sync.room_member}. Every person who joined the room, including
 * removed members, whose rows stay so attribution survives (FR21.5, FR28). The
 * private session id is stored only as its SHA-256 hash.
 */
@Entity
@IdClass(MemberKey.class)
@Table(name = "room_member", schema = "sync")
public class MemberEntity {

    @Id
    @Column(name = "room_pk", nullable = false)
    private Long roomPk;

    @Id
    @Column(name = "member_id", nullable = false, length = 32)
    private String memberId;

    @Column(name = "session_id_hash", nullable = false, length = 64)
    private String sessionIdHash;

    @Column(name = "display_name", nullable = false, length = 50)
    private String displayName;

    @Column(name = "display_name_key", nullable = false, columnDefinition = "text")
    private String displayNameKey;

    @Column(name = "role", nullable = false, length = 11)
    private String role;

    @Column(name = "can_edit", nullable = false)
    private boolean canEdit;

    @Column(name = "can_run", nullable = false)
    private boolean canRun;

    @Column(name = "removed_at")
    private Instant removedAt;

    @Column(name = "blocked", nullable = false)
    private boolean blocked;

    protected MemberEntity() {
    }

    public MemberEntity(Long roomPk, String memberId, String sessionIdHash, String displayName,
                        String displayNameKey, String role, boolean canEdit, boolean canRun) {
        this.roomPk = roomPk;
        this.memberId = memberId;
        this.sessionIdHash = sessionIdHash;
        this.displayName = displayName;
        this.displayNameKey = displayNameKey;
        this.role = role;
        this.canEdit = canEdit;
        this.canRun = canRun;
    }

    public Long getRoomPk() { return roomPk; }
    public String getMemberId() { return memberId; }
    public String getSessionIdHash() { return sessionIdHash; }
    public String getDisplayName() { return displayName; }
    public String getDisplayNameKey() { return displayNameKey; }
    public String getRole() { return role; }
    public boolean isCanEdit() { return canEdit; }
    public boolean isCanRun() { return canRun; }
    public Instant getRemovedAt() { return removedAt; }
    public boolean isBlocked() { return blocked; }
}

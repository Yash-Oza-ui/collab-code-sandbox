package com.collabcode.syncservice.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.Instant;

/**
 * Row of {@code sync.audit_entry} (FR34, US-58). Immutable once written; names are
 * copied at the time of the change. No code, user text, token or session id.
 */
@Entity
@Table(name = "audit_entry", schema = "sync")
public class AuditEntryEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "room_pk", nullable = false)
    private Long roomPk;

    @Column(name = "occurred_at", nullable = false)
    private Instant occurredAt;

    @Column(name = "action", nullable = false, length = 40)
    private String action;

    @Column(name = "actor_member_id", length = 32)
    private String actorMemberId;

    @Column(name = "actor_display_name", nullable = false, length = 50)
    private String actorDisplayName;

    @Column(name = "target_member_id", length = 32)
    private String targetMemberId;

    @Column(name = "target_display_name", length = 50)
    private String targetDisplayName;

    @Column(name = "property", length = 40)
    private String property;

    /**
     * JSON text of the old value (for example {@code "observer"} or {@code false}), so a
     * boolean stays a boolean and a role stays a string in the API. JpaRoomPersistence
     * writes and reads it with Jackson.
     */
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "old_value", columnDefinition = "jsonb")
    private String oldValueJson;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "new_value", columnDefinition = "jsonb")
    private String newValueJson;

    @Column(name = "details", columnDefinition = "text")
    private String details;

    protected AuditEntryEntity() {
    }

    public AuditEntryEntity(Long roomPk, Instant occurredAt, String action, String actorMemberId,
                            String actorDisplayName, String targetMemberId, String targetDisplayName,
                            String property, String oldValueJson, String newValueJson, String details) {
        this.roomPk = roomPk;
        this.occurredAt = occurredAt;
        this.action = action;
        this.actorMemberId = actorMemberId;
        this.actorDisplayName = actorDisplayName;
        this.targetMemberId = targetMemberId;
        this.targetDisplayName = targetDisplayName;
        this.property = property;
        this.oldValueJson = oldValueJson;
        this.newValueJson = newValueJson;
        this.details = details;
    }

    public Long getId() { return id; }
    public Long getRoomPk() { return roomPk; }
    public Instant getOccurredAt() { return occurredAt; }
    public String getAction() { return action; }
    public String getActorMemberId() { return actorMemberId; }
    public String getActorDisplayName() { return actorDisplayName; }
    public String getTargetMemberId() { return targetMemberId; }
    public String getTargetDisplayName() { return targetDisplayName; }
    public String getProperty() { return property; }
    public String getOldValueJson() { return oldValueJson; }
    public String getNewValueJson() { return newValueJson; }
    public String getDetails() { return details; }
}

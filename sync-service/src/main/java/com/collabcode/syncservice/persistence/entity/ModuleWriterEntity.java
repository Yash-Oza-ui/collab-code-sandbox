package com.collabcode.syncservice.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

/** Row of {@code sync.module_writer}: one member's write access to one module (FR22.1). */
@Entity
@IdClass(ModuleWriterKey.class)
@Table(name = "module_writer", schema = "sync")
public class ModuleWriterEntity {

    @Id
    @Column(name = "room_pk", nullable = false)
    private Long roomPk;

    @Id
    @Column(name = "module_id", nullable = false, length = 64)
    private String moduleId;

    @Id
    @Column(name = "member_id", nullable = false, length = 32)
    private String memberId;

    protected ModuleWriterEntity() {
    }

    public ModuleWriterEntity(Long roomPk, String moduleId, String memberId) {
        this.roomPk = roomPk;
        this.moduleId = moduleId;
        this.memberId = memberId;
    }

    public Long getRoomPk() { return roomPk; }
    public String getModuleId() { return moduleId; }
    public String getMemberId() { return memberId; }
}

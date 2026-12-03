package com.collabcode.syncservice.persistence.entity;

import java.io.Serializable;
import java.util.Objects;

/** Composite key of {@code sync.module_writer}. */
public class ModuleWriterKey implements Serializable {

    private Long roomPk;
    private String moduleId;
    private String memberId;

    protected ModuleWriterKey() {
    }

    public ModuleWriterKey(Long roomPk, String moduleId, String memberId) {
        this.roomPk = roomPk;
        this.moduleId = moduleId;
        this.memberId = memberId;
    }

    @Override
    public boolean equals(Object o) {
        return o instanceof ModuleWriterKey k && Objects.equals(roomPk, k.roomPk)
                && Objects.equals(moduleId, k.moduleId) && Objects.equals(memberId, k.memberId);
    }

    @Override
    public int hashCode() {
        return Objects.hash(roomPk, moduleId, memberId);
    }
}

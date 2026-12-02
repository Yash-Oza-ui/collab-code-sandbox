package com.collabcode.syncservice.persistence.entity;

import java.io.Serializable;
import java.util.Objects;

/** Composite key of {@code sync.module}. */
public class ModuleKey implements Serializable {

    private Long roomPk;
    private String moduleId;

    protected ModuleKey() {
    }

    public ModuleKey(Long roomPk, String moduleId) {
        this.roomPk = roomPk;
        this.moduleId = moduleId;
    }

    @Override
    public boolean equals(Object o) {
        return o instanceof ModuleKey k && Objects.equals(roomPk, k.roomPk) && Objects.equals(moduleId, k.moduleId);
    }

    @Override
    public int hashCode() {
        return Objects.hash(roomPk, moduleId);
    }
}

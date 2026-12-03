package com.collabcode.syncservice.persistence.entity;

import java.io.Serializable;
import java.util.Objects;

/** Composite key of {@code sync.run_saved_version}. */
public class RunSavedVersionKey implements Serializable {

    private Long runId;
    private Short ordinal;

    protected RunSavedVersionKey() {
    }

    public RunSavedVersionKey(Long runId, Short ordinal) {
        this.runId = runId;
        this.ordinal = ordinal;
    }

    @Override
    public boolean equals(Object o) {
        return o instanceof RunSavedVersionKey k && Objects.equals(runId, k.runId) && Objects.equals(ordinal, k.ordinal);
    }

    @Override
    public int hashCode() {
        return Objects.hash(runId, ordinal);
    }
}

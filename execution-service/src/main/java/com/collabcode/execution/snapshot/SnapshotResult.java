package com.collabcode.execution.snapshot;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Snapshot read response object – T-17 V2.8 (Decision 8).
 * Represents all module versions needed for one run read together in one call,
 * plus optional workspace_modules metadata for failure attribution (FR28, US-51).
 */
public class SnapshotResult {

    private String room_id;
    private String entry;
    private List<SnapshotModule> modules;
    private List<SnapshotModule> workspace_modules;

    public SnapshotResult() {
        this.modules = new ArrayList<>();
        this.workspace_modules = new ArrayList<>();
    }

    public SnapshotResult(String room_id, String entry, List<SnapshotModule> modules) {
        this(room_id, entry, modules, null);
    }

    public SnapshotResult(String room_id, String entry, List<SnapshotModule> modules, List<SnapshotModule> workspace_modules) {
        this.room_id = room_id;
        this.entry = entry;
        this.modules = (modules != null) ? new ArrayList<>(modules) : new ArrayList<>();
        this.workspace_modules = (workspace_modules != null) ? new ArrayList<>(workspace_modules) : new ArrayList<>(this.modules);
    }

    public String getRoom_id() { return room_id; }
    public void setRoom_id(String room_id) { this.room_id = room_id; }

    public String getEntry() { return entry; }
    public void setEntry(String entry) { this.entry = entry; }

    public List<SnapshotModule> getModules() { return Collections.unmodifiableList(modules); }
    public void setModules(List<SnapshotModule> modules) {
        this.modules = (modules != null) ? new ArrayList<>(modules) : new ArrayList<>();
        if (this.workspace_modules == null || this.workspace_modules.isEmpty()) {
            this.workspace_modules = new ArrayList<>(this.modules);
        }
    }

    public List<SnapshotModule> getWorkspace_modules() {
        if (workspace_modules == null || workspace_modules.isEmpty()) {
            return Collections.unmodifiableList(modules);
        }
        return Collections.unmodifiableList(workspace_modules);
    }

    public void setWorkspace_modules(List<SnapshotModule> workspace_modules) {
        this.workspace_modules = (workspace_modules != null) ? new ArrayList<>(workspace_modules) : new ArrayList<>();
    }
}

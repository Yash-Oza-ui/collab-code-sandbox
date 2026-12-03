package com.collabcode.execution.lookup;

import com.collabcode.execution.snapshot.SnapshotModule;
import java.util.List;

/**
 * Lookup interface for all approved modules in a workspace (US-51, FR28).
 * Enables failure attribution to identify unselected modules that caused failures (US-48).
 */
public interface WorkspaceModuleLookup {

    /**
     * Retrieves all approved modules for the specified room.
     *
     * @param roomId room identifier
     * @return list of snapshot modules in the workspace, or empty list if unavailable
     */
    List<SnapshotModule> lookupModules(String roomId);
}

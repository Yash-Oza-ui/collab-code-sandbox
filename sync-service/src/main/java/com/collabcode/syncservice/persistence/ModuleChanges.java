package com.collabcode.syncservice.persistence;

import java.util.List;

/**
 * Module rows to write and module rows to delete, applied in one transaction.
 * Deletions cascade to the module's writer rows (FR21.4).
 */
public record ModuleChanges(List<ModuleState> upserts, List<String> deletedModuleIds) {

    public static final ModuleChanges NONE = new ModuleChanges(List.of(), List.of());

    public ModuleChanges {
        upserts = List.copyOf(upserts);
        deletedModuleIds = List.copyOf(deletedModuleIds);
    }

    public static ModuleChanges upsert(ModuleState... states) {
        return new ModuleChanges(List.of(states), List.of());
    }

    public static ModuleChanges delete(String moduleId) {
        return new ModuleChanges(List.of(), List.of(moduleId));
    }

    public boolean isEmpty() {
        return upserts.isEmpty() && deletedModuleIds.isEmpty();
    }
}

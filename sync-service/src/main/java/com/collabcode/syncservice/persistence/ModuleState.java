package com.collabcode.syncservice.persistence;

import java.time.Instant;
import java.util.Set;

/**
 * The full stored image of one module row and its writer rows (tables
 * {@code module} and {@code module_writer}). Services build the state a change
 * will produce, write it, and only then change the in-memory record.
 *
 * <p>{@code savedVersion == 0} means never saved; then {@code savedText},
 * {@code savedByMemberId} and {@code savedAt} are null (CHECK
 * {@code module_saved_fields}).
 */
public record ModuleState(
        String moduleId,
        String name,
        String ownerMemberId,
        Set<String> writers,
        boolean pending,
        boolean runnable,
        boolean entry,
        int savedVersion,
        String savedText,
        String savedByMemberId,
        Instant savedAt) {

    public ModuleState {
        writers = Set.copyOf(writers);
    }

    public ModuleState withName(String newName) {
        return new ModuleState(moduleId, newName, ownerMemberId, writers, pending, runnable, entry,
                savedVersion, savedText, savedByMemberId, savedAt);
    }

    public ModuleState withOwnerAndWriters(String newOwner, Set<String> newWriters) {
        return new ModuleState(moduleId, name, newOwner, newWriters, pending, runnable, entry,
                savedVersion, savedText, savedByMemberId, savedAt);
    }

    public ModuleState withWriters(Set<String> newWriters) {
        return withOwnerAndWriters(ownerMemberId, newWriters);
    }

    public ModuleState withPending(boolean newPending) {
        return new ModuleState(moduleId, name, ownerMemberId, writers, newPending, runnable, entry,
                savedVersion, savedText, savedByMemberId, savedAt);
    }

    public ModuleState withRunnable(boolean newRunnable) {
        return new ModuleState(moduleId, name, ownerMemberId, writers, pending, newRunnable, entry,
                savedVersion, savedText, savedByMemberId, savedAt);
    }

    public ModuleState withEntry(boolean newEntry) {
        return new ModuleState(moduleId, name, ownerMemberId, writers, pending, runnable, newEntry,
                savedVersion, savedText, savedByMemberId, savedAt);
    }

    public ModuleState withSaved(int version, String text, String byMemberId, Instant at) {
        return new ModuleState(moduleId, name, ownerMemberId, writers, pending, runnable, entry,
                version, text, byMemberId, at);
    }
}

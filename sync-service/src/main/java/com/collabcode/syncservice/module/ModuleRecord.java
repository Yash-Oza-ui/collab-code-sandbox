package com.collabcode.syncservice.module;
import com.collabcode.syncservice.room.Member;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/** Authoritative Open-workspace module state needed by the V2.5/V2.6 boundary (FR20.1, DR4, US-39). */
public final class ModuleRecord {
    private final String moduleId;
    private volatile String name;
    private volatile String ownerMemberId;
    private final Set<String> writers = ConcurrentHashMap.newKeySet();
    private volatile boolean runnable = true;
    private volatile boolean isEntry = false;
    private volatile int version = 0;
    private volatile boolean pending;

    public record SavedVersion(
            int version,
            String text,
            String savedByMemberId,
            String savedByDisplayName,
            Instant savedAt) {}

    private volatile boolean dirty = false;
    private volatile String savedByMemberId;
    private volatile String savedByDisplayName;
    private volatile Instant savedAt;
    private volatile String savedText = "";
    private final List<SavedVersion> savedVersions = new ArrayList<>();

    ModuleRecord(String moduleId, String name, String ownerMemberId) {
        this(moduleId, name, ownerMemberId, true);
    }

    ModuleRecord(String moduleId, String name, String ownerMemberId, boolean pending) {
        this.moduleId = moduleId;
        this.name = name;
        this.ownerMemberId = ownerMemberId;
        this.pending = pending;
    }

    public String moduleId() { return moduleId; }
    public String name() { return name; }
    public synchronized void setName(String name) { this.name = name; }
    public String ownerMemberId() { return ownerMemberId; }
    public Set<String> writers() { return writers; }

    public synchronized boolean addWriter(String memberId) {
        if (memberId == null || memberId.isBlank()) {
            return false;
        }
        return writers.add(memberId);
    }

    public synchronized boolean removeWriter(String memberId) {
        if (memberId == null) {
            return false;
        }
        return writers.remove(memberId);
    }

    public boolean runnable() { return runnable; }
    public void setRunnable(boolean runnable) { this.runnable = runnable; }
    public boolean isEntry() { return isEntry; }
    public void setEntry(boolean entry) { this.isEntry = entry; }
    public int version() { return version; }
    public void setVersion(int version) { this.version = version; }
    public boolean pending() { return pending; }

    synchronized void approve() {
        this.pending = false;
    }

    synchronized void approve(String newOwnerMemberId) {
        this.pending = false;
        if (newOwnerMemberId != null && !newOwnerMemberId.isBlank()) {
            this.ownerMemberId = newOwnerMemberId;
        }
    }

    /**
     * US-41 / US-42: Transfer ownership of an existing module.
     * Removes the new owner from {@code writers} if present (the owner always
     * has write access), and does not change pending status, content, other
     * writers, runnable status, entry status or version.
     */
    public synchronized void transferOwnership(String newOwnerMemberId) {
        if (newOwnerMemberId == null || newOwnerMemberId.isBlank()) {
            throw new IllegalArgumentException("INVALID_OWNER");
        }
        this.ownerMemberId = newOwnerMemberId;
        this.writers.remove(newOwnerMemberId);
    }

    public boolean canEdit(String memberId) {
        return !pending && memberId != null
                && (ownerMemberId.equals(memberId) || writers.contains(memberId));
    }

    public boolean dirty() { return dirty; }
    public String savedByMemberId() { return savedByMemberId; }
    public String savedByDisplayName() { return savedByDisplayName; }
    public Instant savedAt() { return savedAt; }
    public String savedText() { return savedText; }

    public synchronized List<SavedVersion> savedVersions() {
        return List.copyOf(savedVersions);
    }

    public synchronized boolean markDirty() {
        if (dirty) {
            return false;
        }
        dirty = true;
        return true;
    }

    public synchronized SavedVersion save(Member saver, String text, Instant when) {
        this.version += 1;
        this.savedText = text;
        this.savedByMemberId = saver.getMemberId();
        this.savedByDisplayName = saver.getDisplayName();
        this.savedAt = when;
        this.dirty = false;
        SavedVersion snapshot = new SavedVersion(
                this.version,
                text,
                this.savedByMemberId,
                this.savedByDisplayName,
                when);
        this.savedVersions.add(snapshot);
        return snapshot;
    }

    /**
     * Clears saved versions, text, write-access list, and entry flag when deleted (US-41, FR21.4).
     */
    public synchronized void clearDeletedState() {
        this.writers.clear();
        this.savedVersions.clear();
        this.savedText = "";
        this.savedByMemberId = null;
        this.savedByDisplayName = null;
        this.savedAt = null;
        this.isEntry = false;
        this.dirty = false;
    }
}

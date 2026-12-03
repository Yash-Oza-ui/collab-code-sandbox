package com.collabcode.syncservice.module;

import com.collabcode.syncservice.persistence.ModuleChanges;
import com.collabcode.syncservice.persistence.ModuleState;
import com.collabcode.syncservice.persistence.NoOpRoomPersistence;
import com.collabcode.syncservice.persistence.RoomPersistence;
import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.OwnerTokens;
import com.collabcode.syncservice.room.Role;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.room.RoomMode;
import com.collabcode.syncservice.room.RoomStore;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.function.Supplier;

/**
 * Single source of truth for Open-mode modules (FR20.1, DR4, US-39).
 *
 * <p>Owns the workspace module state and lifecycle: creation with strict language/extension
 * validation, opaque server-generated {@code module_id}s, Host approval, and active document state.
 *
 * <p>Write-through (docs/decisions/persistence.md section 4.3): each change first
 * builds the {@link ModuleState} it will produce, writes it to PostgreSQL in one
 * transaction, and only then applies that same state to the in-memory record. If
 * the write fails, {@code PersistenceUnavailableException} is thrown and memory is
 * unchanged. The {@code dirty} flag ({@link #markDirty}) is set from the relay path
 * and is never written (CR13).
 */
@Component
public class ModuleService {
    // Provisional NFR15 default; Spring overrides from application.properties.
    @Value("${app.room.limits.max-modules-per-room:10}")
    private int maxModulesPerRoom = 10;

    // Provisional NFR15 default (US-63): largest saved module text, in UTF-8 bytes.
    // Spring overrides from application.properties; 0 turns the check off.
    @Value("${app.room.limits.max-module-size-bytes:1048576}")
    private long maxModuleSizeBytes = 1_048_576L;

    private final RoomStore rooms;
    private final SecureRandom random = new SecureRandom();
    private final Map<String, Map<String, ModuleRecord>> byRoom = new ConcurrentHashMap<>();

    private RoomPersistence persistence = NoOpRoomPersistence.INSTANCE;

    public ModuleService(RoomStore rooms) {
        this.rooms = rooms;
    }

    @Autowired(required = false)
    public void setPersistence(RoomPersistence persistence) {
        this.persistence = persistence;
    }

    /** Start-up load only: put a room's modules read from the database back in memory. */
    public synchronized void restoreRoom(String roomId, List<ModuleRecord> modules) {
        if (modules.isEmpty()) {
            return;
        }
        Map<String, ModuleRecord> byId = byRoom.computeIfAbsent(roomId, ignored -> new ConcurrentHashMap<>());
        for (ModuleRecord module : modules) {
            byId.put(module.moduleId(), module);
        }
    }

    /** Write one module's next state, then make the in-memory record match it. */
    private void persistAndApply(String roomId, ModuleRecord module, ModuleState next) {
        persistence.saveModules(roomId, ModuleChanges.upsert(next));
        module.applyState(next, module.savedByDisplayName());
    }

    private static Set<String> without(Set<String> members, String memberId) {
        Set<String> copy = new HashSet<>(members);
        copy.remove(memberId);
        return copy;
    }

    /**
     * Centralized module creation function (US-39, FR20.1, FR21.3, DR4).
     *
     * <p>Both Host direct creation and participant request-and-approve flows (US-40),
     * as well as future module limits (US-63), build through this single entrypoint.
     *
     * @param roomId room identifier
     * @param ownerMemberId owner of the module (every module has exactly one owner from inception)
     * @param name filename with valid extension for room's language
     * @param pending true if awaiting Host approval, false if approved/created by Host
     * @return the created {@link ModuleRecord}
     */
    public synchronized ModuleRecord createModule(String roomId, String ownerMemberId, String name, boolean pending) {
        Room room = requireOpenRoom(roomId);
        if (ownerMemberId == null || ownerMemberId.isBlank()) {
            throw new IllegalArgumentException("INVALID_REQUEST");
        }

        Member owner = room.getMembers().get(ownerMemberId);
        if (owner != null && owner.getRole() == Role.OBSERVER) {
            throw new IllegalArgumentException("OBSERVERS_CANNOT_REQUEST_MODULES");
        }

        // Validate language-appropriate extension and plain file name rules (DR4)
        ModuleFileNameValidator.validate(name, room.getLanguage());

        Map<String, ModuleRecord> modules = byRoom.computeIfAbsent(roomId, ignored -> new ConcurrentHashMap<>());
        if (modules.values().stream().anyMatch(module -> module.name().equals(name))) {
            throw new IllegalStateException("NAME_TAKEN");
        }

        // Pending requests are not approved modules. They may remain pending
        // when the room is full; capacity is checked again at Host approval.
        if (!pending && maxModulesPerRoom > 0
                && modules.values().stream().filter(m -> !m.pending()).count() >= maxModulesPerRoom) {
            throw new IllegalStateException("LIMIT_REACHED");
        }

        String moduleId = generateId();
        ModuleRecord module = new ModuleRecord(moduleId, name, ownerMemberId, pending);
        persistence.saveModules(roomId, ModuleChanges.upsert(module.state()));
        modules.put(moduleId, module);
        return module;
    }

    /**
     * Request creation of a module by a participant (US-40 / V2.6).
     * Module is created with {@code pending = true} awaiting Host approval.
     */
    public synchronized ModuleRecord requestCreate(String roomId, Member requester, String name) {
        if (requester == null) {
            throw new IllegalArgumentException("SESSION_NOT_FOUND");
        }
        return createModule(roomId, requester.getMemberId(), name, true);
    }

    /**
     * Direct creation of an approved module by the Host (US-39 / V2.6).
     * Module is created with {@code pending = false} and immediately active.
     */
    public synchronized ModuleRecord createApprovedModule(String roomId, Member host, String name) {
        if (host == null) {
            throw new IllegalArgumentException("SESSION_NOT_FOUND");
        }
        return createModule(roomId, host.getMemberId(), name, false);
    }

    /**
     * Host approves a pending module (FR21.2, V2.6).
     */
    public synchronized ModuleRecord approve(String roomId, String moduleId, Member caller, String ownerToken) {
        return approve(roomId, moduleId, caller, ownerToken, null);
    }

    /**
     * Host approves a pending module with optional new owner reassignment (FR21.2).
     */
    public synchronized ModuleRecord approve(
            String roomId,
            String moduleId,
            Member caller,
            String ownerToken,
            String optionalNewOwnerId) {

        Room room = requireOpenRoom(roomId);
        if (caller == null) {
            throw new IllegalArgumentException("SESSION_NOT_FOUND");
        }
        if (caller.getRole() != Role.HOST) {
            throw new SecurityException("NOT_OWNER");
        }
        if (!OwnerTokens.matches(ownerToken, room.getOwnerTokenHash())) {
            throw new SecurityException("NOT_OWNER");
        }
        ModuleRecord module = find(roomId, moduleId);
        if (module == null) {
            throw new IllegalStateException("MODULE_NOT_FOUND");
        }

        String targetOwnerId = (optionalNewOwnerId != null && !optionalNewOwnerId.isBlank())
                ? optionalNewOwnerId
                : module.ownerMemberId();

        Member target = room.getMembers().get(targetOwnerId);
        if (target == null && !room.getMembers().isEmpty()) {
            throw new IllegalArgumentException("MEMBER_NOT_FOUND");
        }
        if (target != null && target.getRole() == Role.OBSERVER) {
            throw new IllegalArgumentException("OBSERVER_CANNOT_OWN");
        }

        // Refuse approval when all active slots are occupied, without changing
        // the pending request or creating an approved module.
        if (module.pending() && maxModulesPerRoom > 0) {
            Map<String, ModuleRecord> modules = byRoom.get(roomId);
            long approved = modules == null ? 0
                    : modules.values().stream().filter(m -> !m.pending()).count();
            if (approved >= maxModulesPerRoom) {
                throw new IllegalStateException("LIMIT_REACHED");
            }
        }

        // ModuleRecord.approve: no longer pending, owned by the chosen member.
        persistAndApply(roomId, module, module.state().withPending(false)
                .withOwnerAndWriters(targetOwnerId, module.state().writers()));
        return module;
    }

    /**
     * Host declines a pending module request (US-40, FR21.2).
     */
    public synchronized ModuleRecord decline(String roomId, String moduleId, Member caller, String ownerToken) {
        Room room = requireOpenRoom(roomId);
        if (caller == null) {
            throw new IllegalArgumentException("SESSION_NOT_FOUND");
        }
        if (caller.getRole() != Role.HOST) {
            throw new SecurityException("NOT_OWNER");
        }
        if (!OwnerTokens.matches(ownerToken, room.getOwnerTokenHash())) {
            throw new SecurityException("NOT_OWNER");
        }
        ModuleRecord module = find(roomId, moduleId);
        if (module == null) {
            throw new IllegalStateException("MODULE_NOT_FOUND");
        }
        if (!module.pending()) {
            throw new IllegalArgumentException("MODULE_NOT_PENDING");
        }
        persistence.saveModules(roomId, ModuleChanges.delete(moduleId));
        Map<String, ModuleRecord> modules = byRoom.get(roomId);
        if (modules != null) {
            modules.remove(moduleId);
        }
        return module;
    }

    /**
     * Removes all pending module requests authored by the specified member (US-40).
     * Used when a requester leaves or is removed from the room.
     */
    public synchronized List<ModuleRecord> removePendingRequestsForMember(String roomId, String memberId) {
        List<ModuleRecord> pending = pendingRequestsOf(roomId, memberId);
        if (pending.isEmpty()) {
            return List.of();
        }
        persistence.saveModules(roomId, new ModuleChanges(List.of(),
                pending.stream().map(ModuleRecord::moduleId).toList()));
        dropModules(roomId, pending);
        return pending;
    }

    /** Pending requests owned by the member (US-40), in a stable order. */
    private List<ModuleRecord> pendingRequestsOf(String roomId, String memberId) {
        Map<String, ModuleRecord> modules = byRoom.get(roomId);
        if (modules == null || memberId == null) {
            return List.of();
        }
        return modules.values().stream()
                .filter(m -> m.pending() && memberId.equals(m.ownerMemberId()))
                .sorted(Comparator.comparing(ModuleRecord::moduleId))
                .toList();
    }

    private void dropModules(String roomId, List<ModuleRecord> dropped) {
        Map<String, ModuleRecord> modules = byRoom.get(roomId);
        if (modules != null) {
            for (ModuleRecord m : dropped) {
                modules.remove(m.moduleId());
            }
        }
    }

    /**
     * US-42: Transfer approved modules owned by a Host-removed member to the
     * current Host, and remove the former member from every approved module's
     * writer list. Returns changed modules for module-updated broadcasts.
     */
    public synchronized List<ModuleRecord> transferOwnedModules(
            String roomId, String removedMemberId, String hostMemberId) {
        Room room = requireOpenRoom(roomId);
        if (removedMemberId == null || removedMemberId.isBlank()
                || hostMemberId == null || hostMemberId.isBlank()
                || removedMemberId.equals(hostMemberId)) {
            throw new IllegalArgumentException("INVALID_MEMBER_ID");
        }
        Member host = room.getMembers().get(hostMemberId);
        if (host == null || host.getRole() != Role.HOST) {
            throw new IllegalArgumentException("HOST_NOT_FOUND");
        }
        Map<ModuleRecord, ModuleState> plan = planOwnedModuleTransfer(roomId, removedMemberId, hostMemberId);
        if (plan.isEmpty()) {
            return List.of();
        }
        persistence.saveModules(roomId, new ModuleChanges(List.copyOf(plan.values()), List.of()));
        return applyPlan(plan);
    }

    /**
     * The US-42 changes for approved modules: a module the removed member owned goes
     * to the Host (who then no longer needs a writer grant, as in
     * {@link ModuleRecord#transferOwnership}), and the removed member loses every
     * writer grant. Ordered by module id.
     */
    private Map<ModuleRecord, ModuleState> planOwnedModuleTransfer(
            String roomId, String removedMemberId, String hostMemberId) {
        Map<String, ModuleRecord> modules = byRoom.get(roomId);
        Map<ModuleRecord, ModuleState> plan = new java.util.LinkedHashMap<>();
        if (modules == null) {
            return plan;
        }
        List<ModuleRecord> ordered = modules.values().stream()
                .filter(m -> !m.pending())
                .sorted(Comparator.comparing(ModuleRecord::moduleId))
                .toList();
        for (ModuleRecord module : ordered) {
            ModuleState current = module.state();
            ModuleState next = current;
            if (removedMemberId.equals(current.ownerMemberId())) {
                next = next.withOwnerAndWriters(hostMemberId, without(next.writers(), hostMemberId));
            }
            if (next.writers().contains(removedMemberId)) {
                next = next.withWriters(without(next.writers(), removedMemberId));
            }
            if (!next.equals(current)) {
                plan.put(module, next);
            }
        }
        return plan;
    }

    private List<ModuleRecord> applyPlan(Map<ModuleRecord, ModuleState> plan) {
        List<ModuleRecord> updated = new java.util.ArrayList<>();
        for (Map.Entry<ModuleRecord, ModuleState> e : plan.entrySet()) {
            e.getKey().applyState(e.getValue(), e.getKey().savedByDisplayName());
            updated.add(e.getKey());
        }
        return updated;
    }

    /** Outcome of the single US-42 removal step. {@code removed} is null if the member was unknown. */
    public record MemberRemovalResult(Member removed,
                                      List<ModuleRecord> transferred,
                                      List<ModuleRecord> removedPending) {}

    /**
     * US-42 (FR21.5, FR21.3): remove a member and settle everything they hold in
     * the module workspace in ONE step.
     *
     * <p>The roster removal ({@code removeFromRoom}, the US-28
     * {@code RoomService.removeMember} path) runs while this service's lock is held,
     * followed in the same critical section by the ownership transfer to the
     * current Host, the writer revocation and the pending-request cleanup. Every
     * module operation (approve, grant/revoke, list, ...) is synchronized on this
     * service, so none of them can observe the member gone from the room while
     * still owning or writing a module, or the reverse.
     *
     * <p>Lock order is always ModuleService -> RoomService; RoomService never
     * calls into ModuleService, so this cannot deadlock.
     *
     * <p>The current Host is resolved before anything changes, so a missing Host
     * fails the whole step without a half-done removal.
     */
    public synchronized MemberRemovalResult removeMemberAndReassignModules(
            String roomId, String memberId, Supplier<Member> removeFromRoom) {
        // Without a combined write, the module changes are written separately after
        // the roster removal. The controller uses the Function overload below, which
        // writes both in one transaction.
        return removeMemberAndReassignModules(roomId, memberId, changes -> {
            Member removed = removeFromRoom.get();
            if (removed != null) {
                persistence.saveModules(roomId, changes);
            }
            return removed;
        });
    }

    /**
     * US-42 in ONE transaction: the module changes are planned first and handed to
     * {@code removeFromRoom} (the {@code RoomService.removeMember(roomId, memberId,
     * changes)} path), which writes the member removal, its block and these module
     * changes together. Memory is changed only after that write succeeds.
     */
    public synchronized MemberRemovalResult removeMemberAndReassignModules(
            String roomId, String memberId, Function<ModuleChanges, Member> removeFromRoom) {
        Room room = rooms.get(roomId);
        boolean hasModules = room != null && !room.isClosed() && room.getMode() == RoomMode.OPEN;
        String hostMemberId = null;
        if (hasModules) {
            hostMemberId = room.getMembers().values().stream()
                    .filter(m -> m.getRole() == Role.HOST && !m.getMemberId().equals(memberId))
                    .map(Member::getMemberId)
                    .findFirst()
                    .orElseThrow(() -> new IllegalStateException("HOST_NOT_FOUND"));
        }

        // Pair mode has no modules: nothing to transfer (FR21.5 applies to Open mode).
        Map<ModuleRecord, ModuleState> plan = hasModules
                ? planOwnedModuleTransfer(roomId, memberId, hostMemberId)
                : Map.of();
        List<ModuleRecord> pending = pendingRequestsOf(roomId, memberId);
        ModuleChanges changes = new ModuleChanges(List.copyOf(plan.values()),
                pending.stream().map(ModuleRecord::moduleId).toList());

        Member removed = removeFromRoom.apply(changes);
        if (removed == null) {
            return new MemberRemovalResult(null, List.of(), List.of());
        }
        List<ModuleRecord> transferred = applyPlan(plan);
        dropModules(roomId, pending);
        return new MemberRemovalResult(removed, transferred, pending);
    }

    /** Returns pending module requests awaiting Host approval (US-40). */
    public synchronized List<ModuleRecord> listPending(String roomId, Member requester) {
        requireOpenRoom(roomId);
        if (requester == null) {
            throw new IllegalArgumentException("SESSION_NOT_FOUND");
        }
        Map<String, ModuleRecord> modules = byRoom.get(roomId);
        if (modules == null) {
            return List.of();
        }
        return modules.values().stream()
                .filter(ModuleRecord::pending)
                .sorted(Comparator.comparing(ModuleRecord::moduleId))
                .toList();
    }

    /** Returns a stable snapshot of approved modules (for internal callers). */
    public synchronized List<ModuleRecord> listApproved(String roomId) {
        requireOpenRoom(roomId);
        Map<String, ModuleRecord> modules = byRoom.get(roomId);
        if (modules == null) {
            return List.of();
        }
        return modules.values().stream()
                .filter(module -> !module.pending())
                .sorted(Comparator.comparing(ModuleRecord::moduleId))
                .toList();
    }

    /** Returns a stable snapshot of approved modules for a joined room member. */
    public synchronized List<ModuleRecord> listApproved(String roomId, Member requester) {
        requireOpenRoom(roomId);
        if (requester == null) {
            throw new IllegalArgumentException("SESSION_NOT_FOUND");
        }
        return listApproved(roomId);
    }

    public record WriteAccessResult(ModuleRecord module, boolean changed) {}

    /**
     * Grant write access to a member for a module (US-43, FR22.1).
     *
     * <p>Only the module owner or the Host may grant write access.
     * When called by the Host, a valid {@code X-Owner-Token} is required.
     */
    public synchronized WriteAccessResult grantWriteAccessResult(
            String roomId,
            String moduleId,
            Member caller,
            String ownerToken,
            String targetMemberId) {

        Room room = requireOpenRoom(roomId);
        if (caller == null) {
            throw new IllegalArgumentException("SESSION_NOT_FOUND");
        }
        if (targetMemberId == null || targetMemberId.isBlank()) {
            throw new IllegalArgumentException("INVALID_REQUEST");
        }

        ModuleRecord module = find(roomId, moduleId);
        if (module == null) {
            throw new IllegalStateException("MODULE_NOT_FOUND");
        }

        boolean isOwner = caller.getMemberId().equals(module.ownerMemberId());
        boolean isHost = caller.getRole() == Role.HOST;

        if (!isOwner && !isHost) {
            throw new SecurityException("NOT_MODULE_OWNER");
        }
        if (!isOwner && isHost) {
            if (!OwnerTokens.matches(ownerToken, room.getOwnerTokenHash())) {
                throw new SecurityException("NOT_OWNER");
            }
        }

        Member target = room.getMembers().get(targetMemberId);
        if (target == null) {
            throw new IllegalArgumentException("MEMBER_NOT_FOUND");
        }

        ModuleState current = module.state();
        if (current.writers().contains(targetMemberId)) {
            return new WriteAccessResult(module, false);
        }
        Set<String> next = new HashSet<>(current.writers());
        next.add(targetMemberId);
        persistAndApply(roomId, module, current.withWriters(next));
        return new WriteAccessResult(module, true);
    }

    public synchronized ModuleRecord grantWriteAccess(
            String roomId,
            String moduleId,
            Member caller,
            String ownerToken,
            String targetMemberId) {
        return grantWriteAccessResult(roomId, moduleId, caller, ownerToken, targetMemberId).module();
    }

    /**
     * Revoke write access from a member for a module (US-43, FR22.1).
     *
     * <p>Only the module owner or the Host may revoke write access.
     * The module owner always keeps write access (cannot be revoked).
     */
    public synchronized WriteAccessResult revokeWriteAccessResult(
            String roomId,
            String moduleId,
            Member caller,
            String ownerToken,
            String targetMemberId) {

        Room room = requireOpenRoom(roomId);
        if (caller == null) {
            throw new IllegalArgumentException("SESSION_NOT_FOUND");
        }
        if (targetMemberId == null || targetMemberId.isBlank()) {
            throw new IllegalArgumentException("INVALID_REQUEST");
        }

        ModuleRecord module = find(roomId, moduleId);
        if (module == null) {
            throw new IllegalStateException("MODULE_NOT_FOUND");
        }

        boolean isOwner = caller.getMemberId().equals(module.ownerMemberId());
        boolean isHost = caller.getRole() == Role.HOST;

        if (!isOwner && !isHost) {
            throw new SecurityException("NOT_MODULE_OWNER");
        }
        if (!isOwner && isHost) {
            if (!OwnerTokens.matches(ownerToken, room.getOwnerTokenHash())) {
                throw new SecurityException("NOT_OWNER");
            }
        }

        if (targetMemberId.equals(module.ownerMemberId())) {
            throw new IllegalArgumentException("OWNER_CANNOT_LOSE_WRITE_ACCESS");
        }

        Member target = room.getMembers().get(targetMemberId);
        if (target == null) {
            throw new IllegalArgumentException("MEMBER_NOT_FOUND");
        }

        ModuleState current = module.state();
        if (!current.writers().contains(targetMemberId)) {
            return new WriteAccessResult(module, false);
        }
        persistAndApply(roomId, module, current.withWriters(without(current.writers(), targetMemberId)));
        return new WriteAccessResult(module, true);
    }

    public synchronized ModuleRecord revokeWriteAccess(
            String roomId,
            String moduleId,
            Member caller,
            String ownerToken,
            String targetMemberId) {
        return revokeWriteAccessResult(roomId, moduleId, caller, ownerToken, targetMemberId).module();
    }

    /** A socket may address only an approved module. */
    public boolean isActive(String roomId, String moduleId) {
        ModuleRecord module = find(roomId, moduleId);
        return module != null && !module.pending();
    }

    public boolean canEdit(String roomId, String moduleId, Member member) {
        if (member == null || member.getRole() == Role.OBSERVER) {
            return false;
        }
        ModuleRecord module = find(roomId, moduleId);
        return module != null && module.canEdit(member.getMemberId());
    }

    /**
     * Re-key a room's modules when its link is regenerated (US-28, V2.18): the
     * room id changes but module ownership and writers are preserved. Memory only:
     * the database rows belong to the room row, whose public id was already changed.
     */
    public synchronized void moveRoom(String oldRoomId, String newRoomId) {
        Map<String, ModuleRecord> modules = byRoom.remove(oldRoomId);
        if (modules != null) {
            byRoom.merge(newRoomId, modules, (existing, incoming) -> {
                existing.putAll(incoming);
                return existing;
            });
        }
    }

    /**
     * US-56: drop all module metadata, saved versions and pending requests for a room.
     * Memory only: the room-end transaction has already deleted the rows.
     */
    public synchronized void deleteByRoom(String roomId) {
        byRoom.remove(roomId);
    }

    public ModuleRecord find(String roomId, String moduleId) {
        Map<String, ModuleRecord> modules = byRoom.get(roomId);
        return modules == null ? null : modules.get(moduleId);
    }

    /**
     * Manually saves the module's current text as a new immutable version (US-45, FR24.1).
     * Kept in one function so US-63 size limits can plug in cleanly.
     */
    public synchronized ModuleRecord saveModule(String roomId, String moduleId, Member caller, String text) {
        requireOpenRoom(roomId);
        if (caller == null) {
            throw new IllegalArgumentException("SESSION_NOT_FOUND");
        }
        ModuleRecord module = find(roomId, moduleId);
        if (module == null) {
            throw new IllegalStateException("MODULE_NOT_FOUND");
        }
        if (module.pending()) {
            throw new IllegalStateException("MODULE_PENDING");
        }
        if (caller.getRole() == Role.OBSERVER || !module.canEdit(caller.getMemberId())) {
            throw new SecurityException("NOT_MODULE_WRITER");
        }
        if (text == null) {
            throw new IllegalArgumentException("INVALID_REQUEST");
        }
        // US-63 (NFR15): the save is the one place the server sees the whole text
        // (the relay never parses documents, CR13), so the size limit is checked here,
        // before anything is stored. A refused save leaves the previous saved version,
        // its version number and the dirty flag exactly as they were.
        if (maxModuleSizeBytes > 0
                && text.getBytes(StandardCharsets.UTF_8).length > maxModuleSizeBytes) {
            throw new IllegalStateException("LIMIT_REACHED");
        }
        Instant now = Instant.now();
        int newVersion = module.version() + 1;
        persistence.saveModules(roomId, ModuleChanges.upsert(
                module.state().withSaved(newVersion, text, caller.getMemberId(), now)));
        module.applySave(caller, text, now, newVersion);
        return module;
    }

    /** Largest saved module text in UTF-8 bytes (US-63, NFR15); 0 means no limit. */
    public long maxModuleSizeBytes() {
        return maxModuleSizeBytes;
    }

    /** Marks an approved module dirty after an accepted edit frame (US-45, FR24.2). */
    public boolean markDirty(String roomId, String moduleId) {
        ModuleRecord module = find(roomId, moduleId);
        return module != null && !module.pending() && module.markDirty();
    }

    /** Result of updating entry file designation. */
    public record EntryChangeResult(ModuleRecord updated, ModuleRecord replaced) {}

    /**
     * Mark or unmark a module as runnable (FR20.2, V2.6).
     * Callable only by the module owner.
     */
    public synchronized ModuleRecord setRunnable(String roomId, String moduleId, Member caller, boolean runnable) {
        ModuleRecord module = requireOwnedApprovedModule(roomId, moduleId, caller).module();
        persistAndApply(roomId, module, module.state().withRunnable(runnable));
        return module;
    }

    /**
     * Rename an approved module (US-41, FR21.4, V2.6, V2.25).
     * Callable only by the module owner. Preserves {@code module_id}, writers,
     * runnable status, entry flag, and saved versions.
     */
    public synchronized ModuleRecord renameModule(String roomId, String moduleId, Member caller, String newName) {
        OwnedModuleContext ctx = requireOwnedApprovedModule(roomId, moduleId, caller);
        Room room = ctx.room();
        ModuleRecord module = ctx.module();

        String trimmed = newName == null ? null : newName.trim();
        ModuleFileNameValidator.validate(trimmed, room.getLanguage());

        Map<String, ModuleRecord> modules = byRoom.get(roomId);
        if (modules != null && modules.values().stream()
                .anyMatch(other -> !other.moduleId().equals(moduleId) && other.name().equals(trimmed))) {
            throw new IllegalStateException("NAME_TAKEN");
        }

        persistAndApply(roomId, module, module.state().withName(trimmed));
        return module;
    }

    /**
     * Delete an approved module along with its writers, saved versions, and entry flag (US-41, FR21.4, V2.6, V2.25).
     * Callable only by the module owner.
     */
    public synchronized ModuleRecord deleteModule(String roomId, String moduleId, Member caller) {
        ModuleRecord module = requireOwnedApprovedModule(roomId, moduleId, caller).module();
        // Writer rows go with the module row (ON DELETE CASCADE, FR21.4).
        persistence.saveModules(roomId, ModuleChanges.delete(moduleId));
        Map<String, ModuleRecord> modules = byRoom.get(roomId);
        if (modules != null) {
            modules.remove(moduleId);
        }
        module.clearDeletedState();
        return module;
    }

    /**
     * Transfer ownership of an approved module to another non-Observer room member (US-41, FR21.4, FR21.3).
     * Uses {@link ModuleRecord#transferOwnership(String)} so the module always has exactly one owner.
     */
    public synchronized ModuleRecord transferModule(String roomId, String moduleId, Member caller, String toMemberId) {
        OwnedModuleContext ctx = requireOwnedApprovedModule(roomId, moduleId, caller);
        Room room = ctx.room();
        ModuleRecord module = ctx.module();

        if (toMemberId == null || toMemberId.isBlank()) {
            throw new IllegalArgumentException("INVALID_REQUEST");
        }
        Member target = room.getMembers().get(toMemberId);
        if (target == null) {
            throw new IllegalArgumentException("MEMBER_NOT_FOUND");
        }
        if (target.getRole() == Role.OBSERVER) {
            throw new IllegalArgumentException("OBSERVER_CANNOT_OWN");
        }

        // As ModuleRecord.transferOwnership: the new owner no longer needs a writer grant.
        ModuleState current = module.state();
        persistAndApply(roomId, module,
                current.withOwnerAndWriters(toMemberId, without(current.writers(), toMemberId)));
        return module;
    }

    private record OwnedModuleContext(Room room, ModuleRecord module) {}

    private OwnedModuleContext requireOwnedApprovedModule(String roomId, String moduleId, Member caller) {
        Room room = requireOpenRoom(roomId);
        if (caller == null) {
            throw new IllegalArgumentException("SESSION_NOT_FOUND");
        }
        ModuleRecord module = find(roomId, moduleId);
        if (module == null) {
            throw new IllegalStateException("MODULE_NOT_FOUND");
        }
        if (!caller.getMemberId().equals(module.ownerMemberId())) {
            throw new SecurityException("NOT_MODULE_OWNER");
        }
        if (module.pending()) {
            throw new IllegalStateException("MODULE_PENDING");
        }
        return new OwnedModuleContext(room, module);
    }

    /**
     * Designate or un-designate a module as the workspace entry file (FR20.3, V2.6).
     * Callable only by the room Host with a valid owner token.
     * Setting a new entry file replaces any previously designated entry file.
     */
    public synchronized EntryChangeResult setEntry(String roomId, String moduleId, Member caller, String ownerToken, boolean isEntry) {
        Room room = requireOpenRoom(roomId);
        if (caller == null) {
            throw new IllegalArgumentException("SESSION_NOT_FOUND");
        }
        if (caller.getRole() != Role.HOST) {
            throw new SecurityException("NOT_OWNER");
        }
        if (!OwnerTokens.matches(ownerToken, room.getOwnerTokenHash())) {
            throw new SecurityException("NOT_OWNER");
        }
        ModuleRecord module = find(roomId, moduleId);
        if (module == null) {
            throw new IllegalStateException("MODULE_NOT_FOUND");
        }
        if (module.pending()) {
            throw new IllegalStateException("MODULE_PENDING");
        }

        ModuleRecord replaced = null;
        List<ModuleRecord> cleared = new ArrayList<>();
        if (isEntry) {
            Map<String, ModuleRecord> modules = byRoom.get(roomId);
            if (modules != null) {
                for (ModuleRecord other : modules.values()) {
                    if (other.isEntry() && !other.moduleId().equals(moduleId)) {
                        cleared.add(other);
                        replaced = other;
                    }
                }
            }
        }
        // The old entry file is cleared and the new one set in ONE transaction, so the
        // database never has two entry files (ux_module_one_entry, FR20.3).
        List<ModuleState> states = new ArrayList<>();
        for (ModuleRecord other : cleared) {
            states.add(other.state().withEntry(false));
        }
        ModuleState next = module.state().withEntry(isEntry);
        states.add(next);
        persistence.saveModules(roomId, new ModuleChanges(states, List.of()));
        for (ModuleRecord other : cleared) {
            other.applyState(other.state().withEntry(false), other.savedByDisplayName());
        }
        module.applyState(next, module.savedByDisplayName());
        return new EntryChangeResult(module, replaced);
    }

    private Room requireOpenRoom(String roomId) {
        Room room = rooms.get(roomId);
        if (room == null || room.isClosed()) {
            throw new IllegalArgumentException("ROOM_NOT_FOUND");
        }
        if (room.getMode() != RoomMode.OPEN) {
            throw new IllegalArgumentException("PAIR_MODE_NO_MODULES");
        }
        return room;
    }

    /**
     * Generates a server-authoritative opaque module ID of at least 16 URL-safe characters (decision 7).
     * Format: {@code "mod_" + 16 base64url characters} = 20 URL-safe characters total.
     */
    public String generateId() {
        byte[] bytes = new byte[12]; // 96 bits = 16 base64url characters
        random.nextBytes(bytes);
        return "mod_" + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    /** Returns all approved (non-pending) modules for an open room. */
    public synchronized List<ModuleRecord> getApprovedModules(String roomId) {
        requireOpenRoom(roomId);
        Map<String, ModuleRecord> modules = byRoom.get(roomId);
        if (modules == null) {
            return List.of();
        }
        return modules.values().stream()
                .filter(m -> !m.pending())
                .sorted(Comparator.comparing(ModuleRecord::moduleId))
                .toList();
    }

    /** Returns the entry module for an open room, or null if none is designated. */
    public synchronized ModuleRecord findEntryModule(String roomId) {
        requireOpenRoom(roomId);
        Map<String, ModuleRecord> modules = byRoom.get(roomId);
        if (modules == null) {
            return null;
        }
        return modules.values().stream()
                .filter(m -> !m.pending() && m.isEntry())
                .findFirst()
                .orElse(null);
    }

    /** Immutable snapshot of a single saved module version (T-17 V2.8, US-47, US-48). */
    public record SnapshotModuleData(
            String moduleId,
            String name,
            String content,
            int version,
            String ownerMemberId,
            String savedByMemberId,
            String savedByDisplayName,
            Instant savedAt) {}

    /** Atomic snapshot read result for a single run (T-17 V2.8). */
    public record SnapshotReadResult(
            String entryName,
            List<SnapshotModuleData> modules) {}

    public static final class SnapshotException extends RuntimeException {
        private final int status;
        private final String code;

        public SnapshotException(int status, String code, String message) {
            super(message);
            this.status = status;
            this.code = code;
        }

        public int status() { return status; }
        public String code() { return code; }
    }

    /**
     * Atomically reads a single runnable saved module for {@code target: "module"} (US-47).
     */
    public synchronized SnapshotReadResult readModuleSnapshot(String roomId, String moduleId) {
        requireOpenRoom(roomId);
        if (moduleId == null || moduleId.isBlank()) {
            throw new SnapshotException(422, "INVALID_REQUEST",
                    "Field 'module_id' is required when target is 'module'.");
        }
        ModuleRecord module = find(roomId, moduleId);
        if (module == null || module.pending()) {
            throw new SnapshotException(404, "MODULE_NOT_FOUND", "Module not found: " + moduleId);
        }
        if (!module.runnable()) {
            throw new SnapshotException(422, "MODULE_NOT_RUNNABLE",
                    "Module '" + module.name() + "' is not marked runnable.");
        }
        if (module.version() == 0 || module.savedAt() == null) {
            throw new SnapshotException(422, "MODULE_NOT_SAVED",
                    "Module '" + module.name() + "' has never been saved. Save it first.");
        }
        return new SnapshotReadResult(module.name(), List.of(toSnapshotModuleData(module)));
    }

    /**
     * Atomically reads the entry file and selected (or all) modules for {@code target: "entry"} (US-48).
     * Executed under {@code ModuleService}'s monitor lock so a concurrent save cannot mix versions.
     */
    public synchronized SnapshotReadResult readEntrySnapshot(String roomId, Object moduleIdsObj) {
        requireOpenRoom(roomId);
        ModuleRecord entryModule = findEntryModule(roomId);
        if (entryModule == null) {
            throw new SnapshotException(422, "NO_ENTRY_FILE", "No entry file is set.");
        }
        if (entryModule.version() == 0 || entryModule.savedAt() == null) {
            throw new SnapshotException(422, "MODULE_NOT_SAVED",
                    "Module '" + entryModule.name() + "' has never been saved. Save it first.");
        }

        List<ModuleRecord> modulesToInclude = new ArrayList<>();
        modulesToInclude.add(entryModule);

        if ("all".equals(moduleIdsObj)) {
            List<ModuleRecord> allApproved = getApprovedModules(roomId);
            for (ModuleRecord m : allApproved) {
                if (m.version() == 0 || m.savedAt() == null) {
                    throw new SnapshotException(422, "MODULE_NOT_SAVED",
                            "Module '" + m.name() + "' has never been saved. Save it first.");
                }
                if (!m.moduleId().equals(entryModule.moduleId())) {
                    modulesToInclude.add(m);
                }
            }
        } else if (moduleIdsObj instanceof List<?> idList) {
            if (idList.isEmpty()) {
                throw new SnapshotException(422, "INVALID_REQUEST",
                        "Field 'module_ids' array must not be empty.");
            }
            for (Object idObj : idList) {
                if (!(idObj instanceof String mid) || mid.isBlank()) {
                    throw new SnapshotException(422, "INVALID_REQUEST",
                            "Field 'module_ids' must contain non-blank strings.");
                }
                ModuleRecord m = find(roomId, mid);
                if (m == null || m.pending()) {
                    throw new SnapshotException(404, "MODULE_NOT_FOUND",
                            "Module not found: " + mid);
                }
                if (m.version() == 0 || m.savedAt() == null) {
                    throw new SnapshotException(422, "MODULE_NOT_SAVED",
                            "Module '" + m.name() + "' has never been saved. Save it first.");
                }
                if (!m.moduleId().equals(entryModule.moduleId()) && !modulesToInclude.contains(m)) {
                    modulesToInclude.add(m);
                }
            }
        } else {
            throw new SnapshotException(422, "INVALID_REQUEST",
                    "Field 'module_ids' must be 'all' or a non-empty list of module IDs.");
        }

        List<SnapshotModuleData> snapshotData = modulesToInclude.stream()
                .map(ModuleService::toSnapshotModuleData)
                .toList();
        return new SnapshotReadResult(entryModule.name(), snapshotData);
    }

    private static SnapshotModuleData toSnapshotModuleData(ModuleRecord m) {
        return new SnapshotModuleData(
                m.moduleId(),
                m.name(),
                m.savedText() != null ? m.savedText() : "",
                m.version(),
                m.ownerMemberId(),
                m.savedByMemberId(),
                m.savedByDisplayName(),
                m.savedAt()
        );
    }
}

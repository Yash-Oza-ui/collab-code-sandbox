package com.collabcode.syncservice.persistence;

import com.collabcode.syncservice.module.ModuleRecord;
import com.collabcode.syncservice.persistence.entity.AuditEntryEntity;
import com.collabcode.syncservice.persistence.entity.MemberEntity;
import com.collabcode.syncservice.persistence.entity.ModuleEntity;
import com.collabcode.syncservice.persistence.entity.ModuleKey;
import com.collabcode.syncservice.persistence.entity.ModuleWriterEntity;
import com.collabcode.syncservice.persistence.entity.RoomEntity;
import com.collabcode.syncservice.persistence.entity.RunRecordEntity;
import com.collabcode.syncservice.persistence.entity.RunSavedVersionEntity;
import com.collabcode.syncservice.persistence.entity.SavedTestCaseEntity;
import com.collabcode.syncservice.persistence.repository.AuditEntryRepository;
import com.collabcode.syncservice.persistence.repository.MemberRepository;
import com.collabcode.syncservice.persistence.repository.ModuleRepository;
import com.collabcode.syncservice.persistence.repository.ModuleWriterRepository;
import com.collabcode.syncservice.persistence.repository.RoomRepository;
import com.collabcode.syncservice.persistence.repository.RunRecordRepository;
import com.collabcode.syncservice.persistence.repository.RunSavedVersionRepository;
import com.collabcode.syncservice.persistence.repository.SavedTestCaseRepository;
import com.collabcode.syncservice.room.DisplayNames;
import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.Role;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.room.RoomMode;
import com.collabcode.syncservice.run.RunRecord;
import com.collabcode.syncservice.run.SavedTestCaseStore.SavedTestCase;
import com.collabcode.syncservice.run.SavedVersionSummary;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.SQLException;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;

/**
 * PostgreSQL implementation of {@link RoomPersistence} (Spring Data JPA, schema
 * {@code sync}, docs/decisions/persistence.md).
 *
 * <p>Each public method is one transaction run through a {@link TransactionTemplate},
 * so a failure at commit time is caught here as well. Every failure becomes a
 * {@link PersistenceUnavailableException} without a cause, and the log line names
 * only the operation and the constraint name or SQLSTATE: a database error message
 * can contain row values (names, code, inputs), which must never be logged (NFR8.2).
 */
@Component
public class JpaRoomPersistence implements RoomPersistence {

    private static final Logger log = LoggerFactory.getLogger(JpaRoomPersistence.class);
    /** Audit values are plain strings, booleans or numbers; a private mapper keeps them stable. */
    private static final ObjectMapper JSON = new ObjectMapper();

    private final TransactionTemplate tx;
    private final TransactionTemplate readTx;
    private final RoomRepository rooms;
    private final MemberRepository members;
    private final ModuleRepository modules;
    private final ModuleWriterRepository writers;
    private final RunRecordRepository runs;
    private final RunSavedVersionRepository runVersions;
    private final SavedTestCaseRepository savedTests;
    private final AuditEntryRepository audit;

    public JpaRoomPersistence(PlatformTransactionManager transactionManager,
                              RoomRepository rooms,
                              MemberRepository members,
                              ModuleRepository modules,
                              ModuleWriterRepository writers,
                              RunRecordRepository runs,
                              RunSavedVersionRepository runVersions,
                              SavedTestCaseRepository savedTests,
                              AuditEntryRepository audit) {
        this.tx = new TransactionTemplate(transactionManager);
        this.readTx = new TransactionTemplate(transactionManager);
        this.readTx.setReadOnly(true);
        this.rooms = rooms;
        this.members = members;
        this.modules = modules;
        this.writers = writers;
        this.runs = runs;
        this.runVersions = runVersions;
        this.savedTests = savedTests;
        this.audit = audit;
    }

    // ----- rooms and members -----

    @Override
    public void createRoom(Room room) {
        inTx("createRoom", () -> {
            RoomEntity entity = rooms.saveAndFlush(new RoomEntity(
                    room.getRoomId(), room.getMode().value(), room.getPreset(), room.getLanguage(),
                    room.getOwnerTokenHash(), room.isAiEnabled(), room.isRequiresApproval(),
                    room.isHostOnlyRun(), Instant.now()));
            for (Member member : room.getMembers().values()) {
                insertMember(entity.getId(), member);
            }
            return null;
        });
    }

    @Override
    public void updateRoomSettings(String roomId, boolean aiEnabled, boolean requiresApproval,
                                   boolean hostOnlyRun) {
        inTx("updateRoomSettings", () -> {
            RoomEntity room = openRoom(roomId);
            room.setAiEnabled(aiEnabled);
            room.setRequiresApproval(requiresApproval);
            room.setHostOnlyRun(hostOnlyRun);
            return null;
        });
    }

    @Override
    public void addMember(String roomId, Member member) {
        inTx("addMember", () -> {
            insertMember(openRoom(roomId).getId(), member);
            return null;
        });
    }

    private void insertMember(Long roomPk, Member member) {
        members.saveAndFlush(new MemberEntity(roomPk, member.getMemberId(), member.getSessionIdHash(),
                member.getDisplayName(), DisplayNames.key(member.getDisplayName()),
                member.getRole().value(), member.isCanEdit(), member.isCanRun()));
    }

    @Override
    public void updateMemberRights(String roomId, List<MemberRights> changes) {
        inTx("updateMemberRights", () -> {
            Long roomPk = openRoom(roomId).getId();
            applyRights(roomPk, changes);
            return null;
        });
    }

    @Override
    public void transferHost(String roomId, String newOwnerTokenHash, List<MemberRights> changes) {
        inTx("transferHost", () -> {
            Long roomPk = openRoom(roomId).getId();
            // Bulk updates clear the persistence context, so the room row is read again after them.
            applyRights(roomPk, changes);
            openRoom(roomId).setOwnerTokenHash(newOwnerTokenHash);
            return null;
        });
    }

    private void applyRights(Long roomPk, List<MemberRights> changes) {
        for (MemberRights change : changes) {
            int updated = members.updateRights(roomPk, change.memberId(), change.role().value(),
                    change.canEdit(), change.canRun());
            requireOneRow(updated, "active member row missing");
        }
    }

    @Override
    public void removeMember(String roomId, String memberId, Instant removedAt, ModuleChanges moduleChanges) {
        inTx("removeMember", () -> {
            Long roomPk = openRoom(roomId).getId();
            requireOneRow(members.markRemovedAndBlocked(roomPk, memberId, removedAt), "active member row missing");
            applyModuleChanges(roomPk, moduleChanges);
            return null;
        });
    }

    @Override
    public void unblockMember(String roomId, String memberId) {
        inTx("unblockMember", () -> {
            requireOneRow(members.unblock(openRoom(roomId).getId(), memberId), "blocked member row missing");
            return null;
        });
    }

    @Override
    public void changeRoomId(String oldRoomId, String newRoomId) {
        inTx("changeRoomId", () -> {
            Long roomPk = openRoom(oldRoomId).getId();
            // A new link is a fresh start: the block list is cleared (V2.18).
            members.unblockAll(roomPk);
            openRoom(oldRoomId).setRoomId(newRoomId);
            return null;
        });
    }

    // ----- modules -----

    @Override
    public void saveModules(String roomId, ModuleChanges changes) {
        if (changes.isEmpty()) {
            return;
        }
        inTx("saveModules", () -> {
            applyModuleChanges(openRoom(roomId).getId(), changes);
            return null;
        });
    }

    private void applyModuleChanges(Long roomPk, ModuleChanges changes) {
        for (String moduleId : changes.deletedModuleIds()) {
            // module_writer rows go with the module (ON DELETE CASCADE, FR21.4).
            requireOneRow(modules.deleteOne(roomPk, moduleId), "module row missing");
        }
        // Rows that clear is_entry are written first, so the one-entry index
        // (ux_module_one_entry) never sees two entry files inside the transaction.
        List<ModuleState> ordered = new ArrayList<>(changes.upserts());
        ordered.sort(Comparator.comparing(ModuleState::entry));
        for (ModuleState state : ordered) {
            ModuleEntity entity = modules.findById(new ModuleKey(roomPk, state.moduleId()))
                    .orElseGet(() -> new ModuleEntity(roomPk, state.moduleId(), state.name(),
                            state.ownerMemberId(), state.pending(), state.runnable(), state.entry()));
            entity.setName(state.name());
            entity.setOwnerMemberId(state.ownerMemberId());
            entity.setPending(state.pending());
            entity.setRunnable(state.runnable());
            entity.setEntry(state.entry());
            if (state.savedVersion() == 0) {
                entity.setSaved(0, null, null, null);
            } else {
                entity.setSaved(state.savedVersion(), state.savedText(), state.savedByMemberId(), state.savedAt());
            }
            modules.saveAndFlush(entity);
            writers.deleteByModule(roomPk, state.moduleId());
            List<ModuleWriterEntity> rows = new ArrayList<>();
            for (String writer : new java.util.TreeSet<>(state.writers())) {
                rows.add(new ModuleWriterEntity(roomPk, state.moduleId(), writer));
            }
            writers.saveAllAndFlush(rows);
        }
    }

    // ----- room end -----

    @Override
    public void endRoom(String roomId, String reason, Instant closedAt) {
        inTx("endRoom", () -> {
            RoomEntity room = rooms.findByRoomIdForUpdate(roomId)
                    .orElseThrow(() -> new StoreInconsistency("room row missing"));
            if (room.getClosedAt() != null) {
                return null; // already a tombstone: ending is idempotent
            }
            Long roomPk = room.getId();
            // FR32: code (saved versions, saved test inputs), run records, the audit
            // log and every member row go now, in this one transaction. Order follows
            // the foreign keys: rows that reference room_member are deleted first.
            savedTests.deleteByRoomPk(roomPk);
            runs.deleteByRoomPk(roomPk);
            audit.deleteByRoomPk(roomPk);
            modules.deleteByRoomPk(roomPk);
            members.deleteByRoomPk(roomPk);
            RoomEntity tombstone = rooms.findById(roomPk)
                    .orElseThrow(() -> new StoreInconsistency("room row missing"));
            tombstone.setClosedAt(closedAt);
            tombstone.setCloseReason(reason);
            tombstone.setOwnerTokenHash(null);
            tombstone.setAiEnabled(false);
            tombstone.setRequiresApproval(false);
            tombstone.setHostOnlyRun(false);
            tombstone.setRemoteCleanupPending(true);
            return null;
        });
    }

    @Override
    public void markRemoteCleanupDone(String roomId) {
        inTx("markRemoteCleanupDone", () -> {
            rooms.findByRoomId(roomId).ifPresent(room -> room.setRemoteCleanupPending(false));
            return null;
        });
    }

    // ----- run records, saved tests, audit -----

    @Override
    public void insertRunRecord(RunRecord record, Instant ranAt) {
        inTx("insertRunRecord", () -> {
            Long roomPk = openRoom(record.getRoomId()).getId();
            RunRecordEntity run = runs.saveAndFlush(new RunRecordEntity(roomPk, record.getRunnerMemberId(),
                    record.getRunnerDisplayName(), ranAt, record.getLanguage(),
                    record.getFiles().toArray(new String[0]), record.getInputHash(),
                    record.getExecutionTimeMs(), record.getPeakMemoryMb()));
            List<RunSavedVersionEntity> versions = new ArrayList<>();
            short ordinal = 0;
            for (SavedVersionSummary sv : record.getSavedVersions()) {
                SavedVersionSummary.SavedBySummary by = sv.getSavedBy();
                versions.add(new RunSavedVersionEntity(run.getId(), ordinal++, sv.getModuleId(), sv.getName(),
                        sv.getVersion(), by == null ? null : by.getMemberId(),
                        by == null ? null : by.getDisplayName(), parseInstantOrNull(sv.getSavedAt())));
            }
            runVersions.saveAllAndFlush(versions);
            return null;
        });
    }

    @Override
    public int deleteRunRecordsOlderThan(Instant cutoff) {
        return inTx("deleteRunRecordsOlderThan", () -> runs.deleteOlderThan(cutoff));
    }

    @Override
    public int deleteRunRecordsOfRoom(String roomId) {
        // Open or closed: the internal purge is idempotent (a tombstone has no runs).
        return inTx("deleteRunRecordsOfRoom", () -> rooms.findByRoomIdForUpdate(roomId)
                .map(room -> runs.deleteByRoomPk(room.getId()))
                .orElse(0));
    }

    @Override
    public void insertSavedTest(String roomId, String memberId, SavedTestCase test, Instant createdAt) {
        inTx("insertSavedTest", () -> {
            Long roomPk = openRoom(roomId).getId();
            savedTests.saveAndFlush(new SavedTestCaseEntity(UUID.fromString(test.id()), roomPk, memberId,
                    test.input(), test.failureType(), test.language(), test.expectedOutput(), createdAt));
            return null;
        });
    }

    @Override
    public Long insertAuditEntry(String roomId, Room.AuditLogEntry entry, int maxEntries) {
        return inTx("insertAuditEntry", () -> {
            Long roomPk = openRoom(roomId).getId();
            AuditEntryEntity saved = audit.saveAndFlush(new AuditEntryEntity(roomPk, entry.timestamp(),
                    entry.action(), entry.actorMemberId(), entry.actorDisplayName(), entry.targetMemberId(),
                    entry.targetDisplayName(), entry.property(), toJson(entry.oldValue()), toJson(entry.newValue()),
                    entry.details()));
            // FR34 log is bounded like the in-memory one (app.audit-log.max-entries).
            audit.trimToNewest(roomPk, Math.max(1, maxEntries));
            return saved.getId();
        });
    }

    // ----- start-up load -----

    @Override
    public RestoredState loadAll() {
        return inTx(readTx, "loadAll", () -> {
            List<RestoredState.OpenRoom> open = new ArrayList<>();
            for (RoomEntity entity : rooms.findByClosedAtIsNullOrderByIdAsc()) {
                open.add(loadOpenRoom(entity));
            }
            List<Room> tombstones = new ArrayList<>();
            for (RoomEntity entity : rooms.findByClosedAtIsNotNullOrderByIdAsc()) {
                Room room = new Room(entity.getRoomId(), RoomMode.fromValue(entity.getMode()),
                        entity.getPreset(), entity.getLanguage(), null);
                room.clearSensitiveState(); // closed, nothing private kept (US-56)
                tombstones.add(room);
            }
            List<RestoredState.PendingCleanup> pending = new ArrayList<>();
            for (RoomEntity entity : rooms.findByRemoteCleanupPendingTrueOrderByIdAsc()) {
                pending.add(new RestoredState.PendingCleanup(entity.getRoomId(), entity.getCloseReason()));
            }
            return new RestoredState(open, tombstones, pending);
        });
    }

    private RestoredState.OpenRoom loadOpenRoom(RoomEntity entity) {
        Long roomPk = entity.getId();
        Room room = new Room(entity.getRoomId(), RoomMode.fromValue(entity.getMode()), entity.getPreset(),
                entity.getLanguage(), entity.getOwnerTokenHash());
        room.setAiEnabled(entity.isAiEnabled());
        room.setRequiresApproval(entity.isRequiresApproval());
        room.setHostOnlyRun(entity.isHostOnlyRun());

        Map<String, String> namesById = new HashMap<>();
        for (MemberEntity m : members.findByRoomPkOrderByMemberIdAsc(roomPk)) {
            namesById.put(m.getMemberId(), m.getDisplayName());
            if (m.getRemovedAt() == null) {
                room.getMembers().put(m.getMemberId(), Member.restored(m.getMemberId(), m.getSessionIdHash(),
                        m.getDisplayName(), roleOf(m.getRole()), m.isCanEdit(), m.isCanRun()));
            } else if (m.isBlocked()) {
                room.blockSessionHash(m.getSessionIdHash(), m.getMemberId(), m.getDisplayName(), m.getRemovedAt());
            }
        }

        Map<String, Set<String>> writersByModule = new HashMap<>();
        for (ModuleWriterEntity w : writers.findByRoomPk(roomPk)) {
            writersByModule.computeIfAbsent(w.getModuleId(), k -> new HashSet<>()).add(w.getMemberId());
        }
        List<ModuleRecord> moduleRecords = new ArrayList<>();
        for (ModuleEntity m : modules.findByRoomPkOrderByModuleIdAsc(roomPk)) {
            ModuleState state = new ModuleState(m.getModuleId(), m.getName(), m.getOwnerMemberId(),
                    writersByModule.getOrDefault(m.getModuleId(), Set.of()), m.isPending(), m.isRunnable(),
                    m.isEntry(), m.getSavedVersion(), m.getSavedText(), m.getSavedByMemberId(), m.getSavedAt());
            String savedByName = m.getSavedByMemberId() == null ? null : namesById.get(m.getSavedByMemberId());
            moduleRecords.add(ModuleRecord.restore(state, savedByName));
        }

        List<RunRecordEntity> runRows = runs.findByRoomPkOrderByIdAsc(roomPk);
        Map<Long, List<SavedVersionSummary>> versionsByRun = new HashMap<>();
        if (!runRows.isEmpty()) {
            List<Long> ids = runRows.stream().map(RunRecordEntity::getId).toList();
            for (RunSavedVersionEntity v : runVersions.findByRunIdInOrderByRunIdAscOrdinalAsc(ids)) {
                SavedVersionSummary.SavedBySummary by =
                        (v.getSavedByMemberId() == null && v.getSavedByDisplayName() == null)
                                ? null
                                : new SavedVersionSummary.SavedBySummary(v.getSavedByMemberId(),
                                        v.getSavedByDisplayName());
                versionsByRun.computeIfAbsent(v.getRunId(), k -> new ArrayList<>()).add(
                        new SavedVersionSummary(v.getModuleId(), v.getName(), v.getVersion(), by,
                                v.getSavedAt() == null ? "" : v.getSavedAt().toString()));
            }
        }
        List<RestoredState.StoredRun> runRecords = new ArrayList<>();
        for (RunRecordEntity r : runRows) {
            RunRecord record = new RunRecord(entity.getRoomId(), r.getRunnerMemberId(), r.getRunnerDisplayName(),
                    r.getRanAt().toString(), r.getLanguage(), List.of(r.getFiles()),
                    versionsByRun.getOrDefault(r.getId(), List.of()), r.getInputHash(),
                    r.getExecutionTimeMs(), r.getPeakMemoryMb());
            runRecords.add(new RestoredState.StoredRun(record, r.getRanAt()));
        }

        List<RestoredState.StoredTest> tests = new ArrayList<>();
        for (SavedTestCaseEntity t : savedTests.findByRoomPkOrderByCreatedAtAscIdAsc(roomPk)) {
            tests.add(new RestoredState.StoredTest(t.getMemberId(),
                    new SavedTestCase(t.getId().toString(), t.getInput(), t.getFailureType(), t.getLanguage(),
                            t.getExpectedOutput()),
                    t.getCreatedAt()));
        }

        for (AuditEntryEntity a : audit.findByRoomPkOrderByIdAsc(roomPk)) {
            room.addAuditEntry(new Room.AuditLogEntry(auditId(a.getId()), a.getOccurredAt(), a.getAction(),
                    a.getActorDisplayName(), a.getActorMemberId(), a.getTargetDisplayName(),
                    a.getTargetMemberId(), a.getProperty(), fromJson(a.getOldValueJson()),
                    fromJson(a.getNewValueJson()), a.getDetails()),
                    Integer.MAX_VALUE);
        }
        return new RestoredState.OpenRoom(room, moduleRecords, runRecords, tests);
    }

    private static String toJson(Object value) {
        if (value == null) {
            return null;
        }
        try {
            return JSON.writeValueAsString(value);
        } catch (JsonProcessingException e) {
            throw new StoreInconsistency("audit value is not JSON");
        }
    }

    private static Object fromJson(String json) {
        if (json == null) {
            return null;
        }
        try {
            return JSON.readValue(json, Object.class);
        } catch (JsonProcessingException e) {
            throw new StoreInconsistency("stored audit value is not JSON");
        }
    }

    /** The public audit id of a stored entry (opaque to the client, US-58). */
    public static String auditId(long databaseId) {
        return "aud_" + databaseId;
    }

    // ----- helpers -----

    /** The open room's row, locked for the rest of the transaction (see findByRoomIdForUpdate). */
    private RoomEntity openRoom(String roomId) {
        RoomEntity room = rooms.findByRoomIdForUpdate(roomId)
                .orElseThrow(() -> new StoreInconsistency("room row missing"));
        if (room.getClosedAt() != null) {
            throw new StoreInconsistency("room is closed");
        }
        return room;
    }

    private static Role roleOf(String value) {
        for (Role role : Role.values()) {
            if (role.value().equals(value)) {
                return role;
            }
        }
        throw new StoreInconsistency("unknown role value");
    }

    private static void requireOneRow(int updated, String problem) {
        if (updated != 1) {
            throw new StoreInconsistency(problem);
        }
    }

    private static Instant parseInstantOrNull(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return Instant.parse(value);
        } catch (DateTimeParseException e) {
            return null;
        }
    }

    private <T> T inTx(String operation, Supplier<T> work) {
        return inTx(tx, operation, work);
    }

    private <T> T inTx(TransactionTemplate template, String operation, Supplier<T> work) {
        try {
            return template.execute(status -> work.get());
        } catch (RuntimeException e) {
            // Never log e.getMessage(): PostgreSQL error details can contain row values.
            log.error("Persistence operation {} failed ({})", operation, describe(e));
            throw new PersistenceUnavailableException(operation);
        }
    }

    /**
     * A log-safe description of a database failure: the violated constraint name, or
     * the SQLSTATE, or this class's own fixed consistency message, or the exception type.
     */
    static String describe(Throwable failure) {
        String sqlState = null;
        for (Throwable t = failure; t != null; t = t.getCause()) {
            if (t instanceof org.hibernate.exception.ConstraintViolationException cve
                    && cve.getConstraintName() != null) {
                return "constraint=" + cve.getConstraintName();
            }
            if (sqlState == null && t instanceof SQLException sql && sql.getSQLState() != null) {
                sqlState = sql.getSQLState();
            }
            if (t.getCause() == t) {
                break;
            }
        }
        if (sqlState != null) {
            return "sqlstate=" + sqlState;
        }
        if (failure instanceof StoreInconsistency) {
            return failure.getMessage(); // fixed text written in this class, no row values
        }
        return "type=" + failure.getClass().getSimpleName();
    }

    /**
     * The database does not match memory (for example the row to update is missing).
     * Messages are fixed strings from this class, so they are safe to log.
     */
    private static final class StoreInconsistency extends RuntimeException {
        StoreInconsistency(String message) {
            super(message);
        }
    }
}

package com.collabcode.syncservice.room;

import com.collabcode.syncservice.persistence.MemberRights;
import com.collabcode.syncservice.persistence.ModuleChanges;
import com.collabcode.syncservice.persistence.NoOpRoomPersistence;
import com.collabcode.syncservice.persistence.RoomPersistence;
import com.collabcode.syncservice.run.RunRecordStore;
import com.collabcode.syncservice.run.SavedTestCaseStore;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/**
 * Join and roster logic (T-17 V2.3, V2.4; FR42).
 *
 * <p>This is the server-side model only; wiring it onto the control socket is
 * done where the control/document sockets are split (the Bhavya part of T-20).
 * A member is identified publicly by its member_id; the private session_id
 * is never exposed.
 *
 * <p>Write-through (docs/decisions/persistence.md section 4.3): every mutating
 * method checks against memory, writes the change to PostgreSQL in one
 * transaction, and only then changes memory. If the write fails it throws
 * {@code PersistenceUnavailableException} and memory is unchanged.
 */
@Component
public class RoomService {

    // Provisional NFR15 limit; Spring overrides it from application.properties.
    // The initializer also gives standalone unit tests the same default.
    @Value("${app.room.limits.max-members-per-room:10}")
    private int maxMembersPerRoom = 10;
    private final RoomStore store;
    private final RunRecordStore runRecordStore;
    private HostDepartureManager hostDepartures;
    private RoomCleanupCoordinator roomCleanup;
    private SavedTestCaseStore savedTests;
    private RoomPersistence persistence = NoOpRoomPersistence.INSTANCE;
    @Autowired(required = false)
    public void setSavedTestCaseStore(SavedTestCaseStore store) { this.savedTests = store; }

    @Autowired(required = false)
    public void setPersistence(RoomPersistence persistence) { this.persistence = persistence; }

    @Autowired(required = false)
    public void setRoomCleanupCoordinator(RoomCleanupCoordinator roomCleanup) {
        this.roomCleanup = roomCleanup;
    }

    @Autowired(required = false)
    public void setHostDepartureManager(HostDepartureManager hostDepartures) {
        this.hostDepartures = hostDepartures;
    }

    public RoomService(RoomStore store) {
        this(store, null);
    }

    @Autowired
    public RoomService(RoomStore store, @Autowired(required = false) RunRecordStore runRecordStore) {
        this.store = store;
        this.runRecordStore = runRecordStore;
    }

    /**
     * Apply a join to a room.
     *
     * @throws IllegalArgumentException if the room does not exist (an unknown
     *         room closes the socket with 4404 before this is reached)
     */
    public synchronized JoinOutcome join(String roomId, String sessionId,
                                         String displayName, String ownerToken) {
        return join(roomId, sessionId, displayName, ownerToken, false);
    }

    /**
     * Apply a join, optionally requiring the Host to be in a Pair room first.
     *
     * <p>With {@code requireHost} set, a new joiner without the owner token is refused with
     * {@code HOST_NOT_PRESENT} in a Pair room until the Host has joined. The control socket
     * uses this; the plain overload above never applies the rule, so server-side callers
     * (and unit tests) that build a roster directly are not affected.
     */
    public synchronized JoinOutcome join(String roomId, String sessionId,
                                         String displayName, String ownerToken,
                                         boolean requireHost) {
        Room room = store.get(roomId);
        if (room == null || room.isClosed()) {
            return JoinOutcome.refused("ROOM_CLOSED");
        }

        // US-28 (V2.18, CR04): a removed session is blocked — a reconnect, refresh,
        // new tab or a different display name is refused at join with USER_BLOCKED.
        if (room.isBlocked(sessionId)) {
            return JoinOutcome.refused("USER_BLOCKED");
        }

        // Reconnect: the same session rejoining (refresh or a second tab) is
        // accepted, not refused (FR42 identifies a person by session id).
        Member existing = findBySession(room, sessionId);
        if (existing != null) {
            return JoinOutcome.joined(existing);
        }
        // Pair mode: nobody but the Host can enter while the Host is not in the room.
        // A returning member (same session) was accepted above, so only new joiners wait.
        if (requireHost && room.getMode() == RoomMode.PAIR
                && !isOwner(room, ownerToken) && !hostIsPresent(room)) {
            return JoinOutcome.refused("HOST_NOT_PRESENT");
        }

        // FR42: uniqueness is case-insensitive, across different sessions only.
        // Check before approval: a taken name must not enter an approval queue.
        if (findByName(room, displayName) != null) {
            return JoinOutcome.refused("NAME_TAKEN");
        }

        // US-63: An existing session was already accepted above. A returning Host
        // with the valid owner token can rejoin even after the room reaches its cap.
        // Others count once per session, not once per browser tab.
        if (maxMembersPerRoom > 0
                && room.getMembers().size() >= maxMembersPerRoom
                && !isOwner(room, ownerToken)) {
            return JoinOutcome.refused("ROOM_FULL");
        }

        // FR9.3 / US-26: if the room requires Host approval, the join is held as
        // APPROVAL_PENDING. The control socket must remain open (V2.3 review 2).
        if (room.isRequiresApproval()) {
            return JoinOutcome.refused("APPROVAL_PENDING");
        }

        Role role = isOwner(room, ownerToken) ? Role.HOST : Role.PARTICIPANT;
        boolean canRun = role != Role.OBSERVER;
        boolean canEdit = computeCanEdit(room, role);

        Member member = new Member(MemberIds.generate(), sessionId, displayName, role, canEdit, canRun);
        persistence.addMember(roomId, member);
        room.getMembers().put(member.getMemberId(), member);
        return JoinOutcome.joined(member);
    }

    /** A snapshot of the room's current members (empty if the room is unknown). */
    public List<Member> roster(String roomId) {
        Room room = store.get(roomId);
        if (room == null) {
            return List.of();
        }
        return new ArrayList<>(room.getMembers().values());
    }

    /**
     * Resolve a member by its private session id (null if the room or session
     * is unknown). Used by the edit-permission check (Bhavya) and the internal
     * session-lookup endpoint (Jay), so it is public.
     */
    public Member findMemberBySession(String roomId, String sessionId) {
        Room room = store.get(roomId);
        if (room == null) {
            return null;
        }
        return findBySession(room, sessionId);
    }

    /**
     * Change a member's role and recompute its permissions (US-27, V2.17).
     * Returns the updated member, or null if the room or member is unknown.
     */
    public synchronized Member changeRole(String roomId, String memberId, Role newRole) {
        Room room = store.get(roomId);
        if (room == null) {
            return null;
        }
        Member member = room.getMembers().get(memberId);
        if (member == null) {
            return null;
        }
        boolean canEdit = computeCanEdit(room, newRole);
        // A role change starts from the role's default permissions (V2.17 rule 4), so a
        // Run restriction (US-60) is cleared here; the Host can set it again afterwards.
        boolean canRun = newRole != Role.OBSERVER;
        persistence.updateMemberRights(roomId, List.of(new MemberRights(memberId, newRole, canEdit, canRun)));
        // Change what the member may do before the role label, so a frame that arrives while
        // this runs never sees the old access together with the new role.
        member.setCanEdit(canEdit);
        member.setCanRun(canRun);
        member.setRole(newRole);
        return member;
    }

    /**
     * Take Run away from a participant, or give it back (US-60, V2.20; FR41.2).
     * Returns the member, or null if the room or member is unknown. The caller has
     * already checked that the member is a participant (not the Host, not an Observer).
     *
     * <p>This and {@link #setHostOnlyRun} are the only two places run permission
     * changes, so the audit log of US-58 (FR34) records the change events from here.
     */
    public synchronized Member setMemberRunAllowed(String roomId, String memberId, boolean allowed) {
        Room room = store.get(roomId);
        if (room == null) {
            return null;
        }
        Member member = room.getMembers().get(memberId);
        if (member == null) {
            return null;
        }
        persistence.updateMemberRights(roomId,
                List.of(new MemberRights(memberId, member.getRole(), member.isCanEdit(), allowed)));
        member.setCanRun(allowed);
        return member;
    }

    /**
     * Give or take back edit access for a participant in Pair mode (US-36, V2.21; FR19.1).
     * Returns the updated member, or null if the room or member is unknown.
     * The caller has already checked that the room is in Pair mode and the target is a participant.
     *
     * <p>This is the only place edit access changes for an existing member, so the
     * audit log of US-58 (FR34) records the change event from here.
     */
    public synchronized Member setEditAccess(String roomId, String memberId, boolean canEdit) {
        Room room = store.get(roomId);
        if (room == null) {
            return null;
        }
        Member member = room.getMembers().get(memberId);
        if (member == null) {
            return null;
        }
        persistence.updateMemberRights(roomId,
                List.of(new MemberRights(memberId, member.getRole(), canEdit, member.isCanRun())));
        member.setCanEdit(canEdit);
        return member;
    }

    /** US-59: update the one authoritative room-level AI switch. */
    public synchronized Room setAiEnabled(String roomId, boolean enabled) {
        Room room = store.get(roomId);
        if (room == null || room.isClosed()) return null;
        persistence.updateRoomSettings(roomId, enabled, room.isRequiresApproval(), room.isHostOnlyRun());
        room.setAiEnabled(enabled);
        return room;
    }

    /**
     * Switch Host-only running on or off for the room (US-60, V2.20; FR41.3).
     * Returns the room, or null if it is unknown. See {@link #setMemberRunAllowed}
     * for the audit (US-58) note.
     */
    public synchronized Room setHostOnlyRun(String roomId, boolean hostOnlyRun) {
        Room room = store.get(roomId);
        if (room == null) {
            return null;
        }
        persistence.updateRoomSettings(roomId, room.isAiEnabled(), room.isRequiresApproval(), hostOnlyRun);
        room.setHostOnlyRun(hostOnlyRun);
        return room;
    }

    /**
     * Remove a member (US-28, V2.18). Records the block FIRST — keyed by the
     * member's private session_id, with its member_id, display_name and the
     * removal time — so a racing reconnect (FR11) is already refused, THEN drops
     * the member from the roster. Returns the removed member (whose session_id the
     * caller uses to close its sockets), or null if the room or member is unknown.
     */
    public synchronized Member removeMember(String roomId, String memberId) {
        return removeMember(roomId, memberId, ModuleChanges.NONE);
    }

    /**
     * {@link #removeMember(String, String)} together with the module changes the
     * removal causes (US-42: ownership to the Host, writer revocation, pending
     * requests deleted). The member removal, the block and the module changes are
     * written in ONE transaction; the caller applies the module changes to memory
     * after this returns a member.
     */
    public synchronized Member removeMember(String roomId, String memberId, ModuleChanges moduleChanges) {
        Room room = store.get(roomId);
        if (room == null) {
            return null;
        }
        Member member = room.getMembers().get(memberId);
        if (member == null) {
            return null;
        }
        Instant removedAt = Instant.now();
        persistence.removeMember(roomId, memberId, removedAt, moduleChanges);
        // Keyed by the session-id hash, so a member loaded at start-up (whose plain
        // session id is not known yet) is blocked as well.
        room.blockSessionHash(member.getSessionIdHash(), member.getMemberId(), member.getDisplayName(), removedAt);
        room.getMembers().remove(memberId);
        return member;
    }

    /**
     * Remove a disconnected member from the room roster without blocking them.
     * Frees their display_name for future joins while keeping US-28 block
     * semantics exclusive to removeMember().
     */

    /**
     * Re-admit a member (US-28, V2.18): remove the one block entry with this
     * member_id. Returns false if no block entry matches (404 MEMBER_NOT_FOUND).
     */
    public synchronized boolean readmit(String roomId, String memberId) {
        Room room = store.get(roomId);
        if (room == null || !room.isMemberBlocked(memberId)) {
            return false;
        }
        persistence.unblockMember(roomId, memberId);
        return room.unblockByMemberId(memberId);
    }

    /** The blocked members of a room (US-28 list), or empty if the room is unknown. */
    public List<Room.BlockedSession> listBlocked(String roomId) {
        Room room = store.get(roomId);
        if (room == null) {
            return List.of();
        }
        return new ArrayList<>(room.blockedSessions());
    }

    /**
     * Regenerate the room link (US-28, V2.18): move the room's state to a new,
     * unguessable id (NFR16, US-62) — members keep their member_ids (V2.3) — leave
     * the block list behind (a new link is a fresh start) and make the old id stop
     * resolving. Modules are re-keyed by the caller (ModuleService). Returns the
     * new Room, or null if the room is unknown.
     */
    public synchronized Room regenerateLink(String roomId) {
        Room old = store.get(roomId);
        if (old == null) {
            return null;
        }
        Room fresh = old.withNewId(RoomIds.generate());
        persistence.changeRoomId(roomId, fresh.getRoomId());
        store.rekey(roomId, fresh);
        // Move the run history to the new id (US-52/US-68); the old id is retired.
        if (runRecordStore != null) {
            runRecordStore.moveRoom(roomId, fresh.getRoomId());
        }
        // Saved tests belong to members, who keep their member_ids (V2.3); the
        // database keeps them with the room row, so memory moves them as well.
        if (savedTests != null) {
            savedTests.moveRoom(roomId, fresh.getRoomId());
        }
        return fresh;
    }

    /**
     * Transfer the Host role (US-54, V2.19; FR31.1). Reissues the owner token
     * (the previous one stops granting Host rights at once, T-10), demotes every
     * current Host to participant and promotes {@code targetMemberId}, so there is
     * exactly one Host after the call. The caller must already have checked that the
     * target is a current participant (V2.19 rule 2). Returns the new Host, or null
     * if the room or target is unknown.
     */
    public synchronized Member transferHost(String roomId, String targetMemberId, String newOwnerTokenHash) {
        Room room = store.get(roomId);
        if (room == null) {
            return null;
        }
        Member target = room.getMembers().get(targetMemberId);
        if (target == null) {
            return null;
        }
        // Exactly one Host at all times: demote every current Host, then promote the target.
        List<Member> demoted = new ArrayList<>();
        List<MemberRights> rights = new ArrayList<>();
        for (Member m : room.getMembers().values()) {
            if (m.getRole() == Role.HOST && m != target) {
                demoted.add(m);
                rights.add(new MemberRights(m.getMemberId(), Role.PARTICIPANT,
                        computeCanEdit(room, Role.PARTICIPANT), true));
            }
        }
        rights.add(new MemberRights(targetMemberId, Role.HOST, computeCanEdit(room, Role.HOST), true));
        // New owner-token hash and every role change in one transaction (US-54).
        persistence.transferHost(roomId, newOwnerTokenHash, rights);
        // Reissue the owner token: the previous token no longer matches (T-10).
        room.setOwnerTokenHash(newOwnerTokenHash);
        for (Member m : demoted) {
            m.setRole(Role.PARTICIPANT);
            m.setCanEdit(computeCanEdit(room, Role.PARTICIPANT));
            m.setCanRun(true);
        }
        target.setRole(Role.HOST);
        target.setCanEdit(computeCanEdit(room, Role.HOST));
        target.setCanRun(true);
        if (hostDepartures != null) hostDepartures.hostTransferred(roomId);
        return target;
    }

    // ----- helpers -----

    /** Whether the room has a Host on its roster, that is, the Host has joined. */
    private boolean hostIsPresent(Room room) {
        return room.getMembers().values().stream().anyMatch(m -> m.getRole() == Role.HOST);
    }

    private boolean isOwner(Room room, String ownerToken) {
        return ownerToken != null && OwnerTokens.matches(ownerToken, room.getOwnerTokenHash());
    }

    /**
     * Base edit permission at join. In Pair mode the preset decides the default
     * (FR19.2). In Open mode edit rights are per module so this flag is not sent.
     */
    private boolean computeCanEdit(Room room, Role role) {
        if (role == Role.OBSERVER) {
            return false;
        }
        if (room.getMode() != RoomMode.PAIR) {
            return false;
        }
        if (role == Role.HOST) {
            return true;
        }
        return "debug_together".equals(room.getPreset());
    }

    private Member findBySession(Room room, String sessionId) {
        for (Member m : room.getMembers().values()) {
            if (m.matchesSession(sessionId)) {
                return m;
            }
        }
        return null;
    }

    private Member findByName(Room room, String displayName) {
        for (Member m : room.getMembers().values()) {
            if (DisplayNames.key(m.getDisplayName()).equals(DisplayNames.key(displayName))) {
                return m;
            }
        }
        return null;
    }

    /**
     * Mark a room as closed / destroyed (FR31.2, T-17 V2.5).
     * Deletes associated run records from memory (FR32, US-52, US-56).
     * Returns false if the room is unknown.
     */
    public boolean closeRoom(String roomId) {
        if (roomCleanup != null) return roomCleanup.endRoom(roomId, "closed");
        Room room = store.get(roomId);
        if (room == null) return false;
        room.close();
        if (runRecordStore != null) {
            runRecordStore.deleteByRoom(roomId);
        }
        if (savedTests != null) savedTests.deleteByRoom(roomId);
        return true;
    }

    /**
     * Purges room metadata and its run records (FR32, US-56 room destruction).
     */
    public boolean deleteRoom(String roomId) {
        if (roomCleanup != null) return roomCleanup.endRoom(roomId, "deleted");
        Room room = store.remove(roomId);
        if (runRecordStore != null) {
            runRecordStore.deleteByRoom(roomId);
        }
        if (savedTests != null) savedTests.deleteByRoom(roomId);
        return room != null;
    }
}

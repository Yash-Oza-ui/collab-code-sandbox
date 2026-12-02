package com.collabcode.syncservice.room;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * A member of a room (T-17 V2.3, V2.4).
 *
 * <p>{@code memberId} is the public, per-room id used in {@code roster},
 * module data and REST targets. {@code sessionId} is the caller's private
 * credential (v0 §3.3) and is <strong>never</strong> broadcast, so one member
 * cannot learn another's session id and impersonate them.
 *
 * <p>Only the SHA-256 hash of the session id is stored in the database (D4,
 * docs/decisions/persistence.md). A member loaded at start-up therefore has no
 * plain session id until that session connects again; {@link #matchesSession}
 * compares by hash in that case and then keeps the plain id in memory.
 */
public class Member {

    private final String memberId;
    // Private; never put in roster or any broadcast. Null after a restart until the
    // session rejoins (see matchesSession).
    private volatile String sessionId;
    private final String sessionIdHash;
    private final String displayName;
    // Read by WebSocket threads on every frame and written by REST calls (role change,
    // Host transfer, Run permission), so a change must be visible to the next frame without
    // locking.
    private volatile Role role;
    private volatile boolean canEdit;
    /**
     * The member's own Run grant (US-60, V2.20). {@code false} means the Host took
     * Run away (FR41.2), or the member is an Observer. It is not the effective
     * permission: Host-only running and the Host's own right are applied by
     * {@link Room#canRun(Member)}, which is what every reader must use.
     */
    private volatile boolean canRun;

    public Member(String memberId, String sessionId, String displayName,
                  Role role, boolean canEdit, boolean canRun) {
        this(memberId, sessionId, SessionIds.hash(sessionId), displayName, role, canEdit, canRun);
    }

    private Member(String memberId, String sessionId, String sessionIdHash, String displayName,
                   Role role, boolean canEdit, boolean canRun) {
        this.memberId = memberId;
        this.sessionId = sessionId;
        this.sessionIdHash = sessionIdHash;
        this.displayName = displayName;
        this.role = role;
        this.canEdit = canEdit;
        this.canRun = canRun;
    }

    /** A member read back from the database: the plain session id is not known yet. */
    public static Member restored(String memberId, String sessionIdHash, String displayName,
                                  Role role, boolean canEdit, boolean canRun) {
        return new Member(memberId, null, sessionIdHash, displayName, role, canEdit, canRun);
    }

    public String getMemberId() { return memberId; }

    /**
     * The plain session id, or {@code null} for a member loaded at start-up whose
     * session has not connected since. Use {@link #matchesSession} to compare.
     */
    public String getSessionId() { return sessionId; }

    /** SHA-256 hash of the session id (what the database and the block list keep). */
    public String getSessionIdHash() { return sessionIdHash; }

    public String getDisplayName() { return displayName; }

    /**
     * True if {@code candidate} is this member's session id. Compares the plain id
     * when it is known; otherwise compares hashes and, on a match, keeps the plain
     * id so later lookups and socket fan-out work as before the restart.
     */
    public boolean matchesSession(String candidate) {
        if (candidate == null) {
            return false;
        }
        String known = sessionId;
        if (known != null) {
            return known.equals(candidate);
        }
        if (sessionIdHash == null) {
            return false;
        }
        boolean match = MessageDigest.isEqual(
                sessionIdHash.getBytes(StandardCharsets.UTF_8),
                SessionIds.hash(candidate).getBytes(StandardCharsets.UTF_8));
        if (match) {
            sessionId = candidate;
        }
        return match;
    }

    public Role getRole() { return role; }
    public void setRole(Role role) { this.role = role; }

    public boolean isCanEdit() { return canEdit; }
    public void setCanEdit(boolean canEdit) { this.canEdit = canEdit; }

    public boolean isCanRun() { return canRun; }
    public void setCanRun(boolean canRun) { this.canRun = canRun; }
}

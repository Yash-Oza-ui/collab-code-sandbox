package com.collabcode.syncservice.room;

/**
 * Session ids at rest (D4 in docs/decisions/persistence.md).
 *
 * <p>The browser {@code session_id} is a bearer credential (contract section
 * 3.3), so the database keeps only its SHA-256 hash, the same rule as the
 * owner token (T-10). The plain id is kept in memory only while the person is
 * connected; after a restart it is attached again when the session rejoins.
 */
public final class SessionIds {

    private SessionIds() {
    }

    /** SHA-256 of the session id as lower-case hex, or null for a null id. */
    public static String hash(String sessionId) {
        return sessionId == null ? null : OwnerTokens.hash(sessionId);
    }
}

package com.collabcode.syncservice.persistence;

/**
 * A state change could not be written to PostgreSQL, so nothing was changed in
 * memory either (write-through, docs/decisions/persistence.md section 4.3).
 *
 * <p>REST callers get {@code 503 PERSISTENCE_UNAVAILABLE} (see
 * {@link PersistenceErrorAdvice}). The message names only the operation and the
 * exception carries no cause: database errors can contain row values, which
 * must never reach a log or a response (NFR8.2).
 *
 * <p>It deliberately extends {@link RuntimeException} directly, not
 * {@link IllegalStateException} or {@link IllegalArgumentException}, so the
 * controllers' existing mappings of those types never turn it into a 4xx.
 */
public class PersistenceUnavailableException extends RuntimeException {

    private final String operation;

    public PersistenceUnavailableException(String operation) {
        super("PERSISTENCE_UNAVAILABLE: " + operation);
        this.operation = operation;
    }

    /** The persistence operation that failed, for example {@code addMember}. */
    public String operation() {
        return operation;
    }
}

package com.collabcode.syncservice.persistence;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Maps {@link PersistenceUnavailableException} to {@code 503 PERSISTENCE_UNAVAILABLE}
 * in the common error envelope of contract section 7 (D9 in
 * docs/decisions/persistence.md). The change was not applied, so the client can
 * simply try again; live editing and relay are not affected.
 */
@RestControllerAdvice
public class PersistenceErrorAdvice {

    static final String CODE = "PERSISTENCE_UNAVAILABLE";
    static final String MESSAGE = "The change could not be saved, so it was not applied. Try again.";

    @ExceptionHandler(PersistenceUnavailableException.class)
    public ResponseEntity<Map<String, Object>> persistenceUnavailable(PersistenceUnavailableException ignored) {
        Map<String, Object> error = new LinkedHashMap<>();
        error.put("code", CODE);
        error.put("message", MESSAGE);
        error.put("retry_after_seconds", null);

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("request_id", null);
        body.put("error", error);
        return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(body);
    }
}

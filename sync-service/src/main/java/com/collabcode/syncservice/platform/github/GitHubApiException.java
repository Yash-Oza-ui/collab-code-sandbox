package com.collabcode.syncservice.platform.github;

import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Domain exception carrying the HTTP status and Section-7 error payload
 * for GitHub OAuth and public repository import operations (US-29).
 */
public class GitHubApiException extends RuntimeException {

    private final HttpStatus status;
    private final String code;
    private final Integer retryAfterSeconds;

    public GitHubApiException(HttpStatus status, String code, String message) {
        this(status, code, message, null);
    }

    public GitHubApiException(HttpStatus status, String code, String message, Integer retryAfterSeconds) {
        super(message);
        this.status = status;
        this.code = code;
        this.retryAfterSeconds = retryAfterSeconds;
    }

    public HttpStatus getStatus() {
        return status;
    }

    public String getCode() {
        return code;
    }

    public Integer getRetryAfterSeconds() {
        return retryAfterSeconds;
    }

    public ResponseEntity<Map<String, Object>> toResponseEntity() {
        return errorResponse(status, code, getMessage(), retryAfterSeconds);
    }

    public static ResponseEntity<Map<String, Object>> errorResponse(
            HttpStatus status, String code, String message, Integer retryAfterSeconds) {
        Map<String, Object> error = new LinkedHashMap<>();
        error.put("code", code);
        error.put("message", message);
        error.put("retry_after_seconds", retryAfterSeconds);

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("request_id", null);
        body.put("error", error);

        ResponseEntity.BodyBuilder builder = ResponseEntity.status(status);
        if (retryAfterSeconds != null) {
            builder.header(HttpHeaders.RETRY_AFTER, String.valueOf(retryAfterSeconds));
        }
        return builder.body(body);
    }
}

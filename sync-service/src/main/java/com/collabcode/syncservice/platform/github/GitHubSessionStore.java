package com.collabcode.syncservice.platform.github;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * In-memory store for OAuth CSRF state tokens and authenticated GitHub sessions (US-29).
 *
 * <p>GitHub user access tokens are stored exclusively in server memory, never sent
 * to the browser, never logged, and cleared immediately on logout or expiration (NFR8.2).
 */
@Component
public class GitHubSessionStore {

    private static final Base64.Encoder URL_ENCODER = Base64.getUrlEncoder().withoutPadding();

    private final SecureRandom random = new SecureRandom();
    private final GitHubProperties properties;
    private final Map<String, PendingState> pendingStates = new ConcurrentHashMap<>();
    private final Map<String, GitHubSession> sessions = new ConcurrentHashMap<>();

    public GitHubSessionStore(GitHubProperties properties) {
        this.properties = properties;
    }

    public record PendingState(String state, String bindingToken, Instant expiresAt) {
        @Override
        public String toString() {
            return "PendingState[redacted]";
        }
    }

    public record GitHubSession(
            String sessionId,
            String accessToken,
            String githubUsername,
            String avatarUrl,
            Instant expiresAt) {
        @Override
        public String toString() {
            return "GitHubSession[redacted]";
        }
    }

    /**
     * Generates a single-use OAuth state and browser binding token with TTL.
     */
    public PendingState createPendingState() {
        evictExpired();
        String state = generateToken();
        String bindingToken = generateToken();
        long ttl = Math.max(60L, properties.getStateTtlSeconds());
        PendingState pending = new PendingState(state, bindingToken, Instant.now().plusSeconds(ttl));
        pendingStates.put(state, pending);
        return pending;
    }

    /**
     * Atomically verifies and consumes the OAuth state and matching cookie binding.
     */
    public boolean consumePendingState(String state, String bindingCookie) {
        if (state == null || state.isBlank() || bindingCookie == null || bindingCookie.isBlank()) {
            return false;
        }
        PendingState pending = pendingStates.remove(state);
        if (pending == null || Instant.now().isAfter(pending.expiresAt())) {
            return false;
        }
        return MessageDigest.isEqual(
                pending.bindingToken().getBytes(StandardCharsets.UTF_8),
                bindingCookie.getBytes(StandardCharsets.UTF_8));
    }

    /**
     * Creates a new authenticated session holding the user's GitHub OAuth token in memory.
     */
    public GitHubSession createSession(String accessToken, String githubUsername, String avatarUrl) {
        evictExpired();
        String sessionId = generateToken();
        long ttl = Math.max(60L, properties.getSessionTtlSeconds());
        GitHubSession session = new GitHubSession(
                sessionId,
                accessToken,
                githubUsername,
                avatarUrl,
                Instant.now().plusSeconds(ttl));
        sessions.put(sessionId, session);
        return session;
    }

    /**
     * Returns the active non-expired session for {@code sessionId}, or {@code null}.
     */
    public GitHubSession getSession(String sessionId) {
        if (sessionId == null || sessionId.isBlank()) {
            return null;
        }
        GitHubSession session = sessions.get(sessionId);
        if (session == null) {
            return null;
        }
        if (Instant.now().isAfter(session.expiresAt())) {
            sessions.remove(sessionId, session);
            return null;
        }
        return session;
    }

    /**
     * Immediately removes the session and drops its stored GitHub access token.
     */
    public void invalidateSession(String sessionId) {
        if (sessionId != null && !sessionId.isBlank()) {
            sessions.remove(sessionId);
        }
    }

    @Scheduled(fixedDelay = 60_000L)
    public void evictExpired() {
        Instant now = Instant.now();
        pendingStates.entrySet().removeIf(entry -> now.isAfter(entry.getValue().expiresAt()));
        sessions.entrySet().removeIf(entry -> now.isAfter(entry.getValue().expiresAt()));
    }

    private String generateToken() {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        return URL_ENCODER.encodeToString(bytes);
    }
}

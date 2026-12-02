package com.collabcode.syncservice.platform.github;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Per-room sliding-window rate limiter for GitHub import requests (US-29, DR3).
 */
@Component
public class GitHubImportRateLimiter {

    private static final Duration WINDOW = Duration.ofMinutes(1);

    private final GitHubProperties properties;
    private final Clock clock;
    private final Map<String, Deque<Instant>> roomWindows = new ConcurrentHashMap<>();

    @Autowired
    public GitHubImportRateLimiter(GitHubProperties properties) {
        this(properties, Clock.systemUTC());
    }

    GitHubImportRateLimiter(GitHubProperties properties, Clock clock) {
        this.properties = properties;
        this.clock = clock;
    }

    /**
     * Checks and consumes one import slot for {@code roomId}.
     *
     * @throws GitHubApiException HTTP 429 RATE_LIMITED when the per-minute cap is reached
     */
    public void checkAndConsume(String roomId) {
        int limit = properties.getImportRateLimitPerMinute();
        if (limit <= 0) {
            return;
        }

        Deque<Instant> timestamps = roomWindows.computeIfAbsent(roomId, ignored -> new ArrayDeque<>());
        synchronized (timestamps) {
            Instant now = clock.instant();
            Instant cutoff = now.minus(WINDOW);
            while (!timestamps.isEmpty() && !timestamps.peekFirst().isAfter(cutoff)) {
                timestamps.pollFirst();
            }
            if (timestamps.size() >= limit) {
                Instant oldest = timestamps.peekFirst();
                long waitSeconds = oldest == null ? 60L : Duration.between(now, oldest.plus(WINDOW)).getSeconds() + 1;
                int retryAfter = (int) Math.max(1L, waitSeconds);
                throw new GitHubApiException(
                        HttpStatus.TOO_MANY_REQUESTS,
                        "RATE_LIMITED",
                        "Room import rate limit exceeded. Please wait a moment and try again.",
                        retryAfter);
            }
            timestamps.addLast(now);
        }
    }
}

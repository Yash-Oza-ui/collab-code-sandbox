package com.collabcode.syncservice.platform.github;

import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class GitHubSessionAndRateLimiterTest {

    @Test
    void stateIsSingleUseAndRequiresMatchingBindingCookie() {
        GitHubProperties props = new GitHubProperties();
        GitHubSessionStore store = new GitHubSessionStore(props);

        GitHubSessionStore.PendingState pending = store.createPendingState();

        // Wrong binding cookie rejected and consumes state
        assertThat(store.consumePendingState(pending.state(), "wrong-cookie")).isFalse();
        assertThat(store.consumePendingState(pending.state(), pending.bindingToken())).isFalse();

        // Fresh state succeeds once and cannot be replayed
        GitHubSessionStore.PendingState second = store.createPendingState();
        assertThat(store.consumePendingState(second.state(), second.bindingToken())).isTrue();
        assertThat(store.consumePendingState(second.state(), second.bindingToken())).isFalse();
    }

    @Test
    void sessionDoesNotExposeSensitiveFieldsInToStringAndClearsOnInvalidate() {
        GitHubProperties props = new GitHubProperties();
        GitHubSessionStore store = new GitHubSessionStore(props);

        GitHubSessionStore.GitHubSession session =
                store.createSession("mock-access-token-secret", "octocat", "https://avatars.example/u/1");

        assertThat(session.toString()).doesNotContain("mock-access-token-secret");
        assertThat(session.toString()).doesNotContain("octocat");
        assertThat(store.getSession(session.sessionId())).isNotNull();

        store.invalidateSession(session.sessionId());
        assertThat(store.getSession(session.sessionId())).isNull();
    }

    @Test
    void rateLimiterEnforcesPerRoomMinuteQuotaAndRecoversAfterWindow() {
        GitHubProperties props = new GitHubProperties();
        props.setImportRateLimitPerMinute(2);

        AtomicReference<Instant> now = new AtomicReference<>(Instant.parse("2026-12-01T00:00:00Z"));
        Clock clock = new Clock() {
            @Override
            public ZoneOffset getZone() { return ZoneOffset.UTC; }
            @Override
            public Clock withZone(java.time.ZoneId zone) { return this; }
            @Override
            public Instant instant() { return now.get(); }
        };

        GitHubImportRateLimiter limiter = new GitHubImportRateLimiter(props, clock);
        limiter.checkAndConsume("room-a");
        limiter.checkAndConsume("room-a");

        assertThatThrownBy(() -> limiter.checkAndConsume("room-a"))
                .isInstanceOf(GitHubApiException.class)
                .satisfies(ex -> {
                    GitHubApiException gex = (GitHubApiException) ex;
                    assertThat(gex.getCode()).isEqualTo("RATE_LIMITED");
                    assertThat(gex.getRetryAfterSeconds()).isPositive();
                });

        // Different room has its own independent budget
        limiter.checkAndConsume("room-b");

        // Advance past 60s window
        now.set(now.get().plusSeconds(61));
        limiter.checkAndConsume("room-a");
    }
}

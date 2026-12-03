package com.collabcode.execution.config;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Verifies the resource-limits configuration section (DR3, T-03 AC / Definition of Done).
 *
 * Checks that:
 *   1. The configuration section is present and bound (the app starts).
 *   2. Every limit field has a non-zero default from application.yml
 *      (placeholder values; real values set in Sprint 2 / NFR4).
 *   3. No limit value is hard-coded in Java source (enforced by reading
 *      only through ExecutionLimitsProperties, never from a literal).
 */
@SpringBootTest
class ExecutionLimitsPropertiesTest {

    @Autowired
    private ExecutionLimitsProperties limits;

    @Test
    @DisplayName("Limits config section is present and bound (DR3)")
    void limitsConfigSection_isBoundFromYaml() {
        // If this fails, the app.execution.limits section is missing from application.yml.
        assertThat(limits).isNotNull();
    }

    @Test
    @DisplayName("wall-time-seconds has a placeholder value > 0 (NFR4.1)")
    void wallTimeSeconds_hasPlaceholderValue() {
        assertThat(limits.getWallTimeSeconds()).isGreaterThan(0);
    }

    @Test
    @DisplayName("memory-mb has a placeholder value > 0 (NFR4.2)")
    void memoryMb_hasPlaceholderValue() {
        assertThat(limits.getMemoryMb()).isGreaterThan(0);
    }

    @Test
    @DisplayName("pids-limit has a placeholder value > 0 (NFR4.3)")
    void pidsLimit_hasPlaceholderValue() {
        assertThat(limits.getPidsLimit()).isGreaterThan(0);
    }

    @Test
    @DisplayName("max-output-bytes has a placeholder value > 0 (NFR4.4)")
    void maxOutputBytes_hasPlaceholderValue() {
        assertThat(limits.getMaxOutputBytes()).isGreaterThan(0);
    }

    @Test
    @DisplayName("compile-timeout-seconds has a value > 0 (NFR4.5, US-13)")
    void compileTimeoutSeconds_hasValue() {
        assertThat(limits.getCompileTimeoutSeconds()).isGreaterThan(0);
    }

    @Test
    @DisplayName("max-request-body-bytes has a placeholder value > 0 (T-06 section 2)")
    void maxRequestBodyBytes_hasPlaceholderValue() {
        assertThat(limits.getMaxRequestBodyBytes()).isGreaterThan(0);
    }

    @Test
    @DisplayName("max-queue-length is at least 1 and queue-retry-after-seconds > 0 (FR16, US-11)")
    void queueLimits_haveValues() {
        assertThat(limits.getMaxQueueLength()).isGreaterThanOrEqualTo(1);
        assertThat(limits.getQueueRetryAfterSeconds()).isGreaterThan(0);
    }

    @Test
    @DisplayName("Repeated-run budget limits have positive defaults (NFR14, DR3, US-64)")
    void repeatedRunBudgetLimits_haveValues() {
        assertThat(limits.getAggregateTimeBudgetMs()).isGreaterThan(0);
        assertThat(limits.getMaxRunsPerRequest()).isGreaterThanOrEqualTo(1);
        assertThat(limits.getBudgetRetryAfterSeconds()).isGreaterThan(0);
    }

    @Test
    @DisplayName("sanitizer-memory-mb has a configured value >= 128 MB (DR3, DR5, US-73)")
    void sanitizerMemoryMb_hasConfiguredValue() {
        assertThat(limits.getSanitizerMemoryMb()).isGreaterThanOrEqualTo(128);
    }

    @Test
    @DisplayName("compile-memory-mb has a configured value >= 256 MB (NFR4.5, DR3)")
    void compileMemoryMb_hasConfiguredValue() {
        assertThat(limits.getCompileMemoryMb()).isGreaterThanOrEqualTo(256);
    }

    @Test
    @DisplayName("max-concurrent-compiles bounds compile concurrency (NFR4.5, DR3)")
    void maxConcurrentCompiles_hasBoundedDefault() {
        assertThat(limits.getMaxConcurrentCompiles()).isBetween(1, 2);
    }
}

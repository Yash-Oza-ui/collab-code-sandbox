package com.collabcode.execution.budget;

import com.collabcode.execution.config.ExecutionLimitsProperties;
import com.collabcode.execution.queue.RunQueueGate;
import com.collabcode.execution.runner.ExecutionResult;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * White-box tests for {@link RunBudget#recordRun(ExecutionResult, double)} and the
 * boundaries of {@link RunBudget#checkBudgetBeforeNextRun()} (NFR14, US-64).
 *
 * <p>recordRun has three decisions: D1 {@code result != null} (line 165), D2
 * {@code compileTimeMs != null && compileTimeMs > 0} (line 167) and D3
 * {@code result != null} (line 175). V(G) = 4, but D1 and D3 test the same value, so the
 * basis path "D1 false, D3 true" is infeasible: three paths cover every branch.
 * Before these tests JaCoCo showed 5 of 8 branches covered: no test passed a null
 * result, and one outcome of the compile-time condition was never taken.
 */
class RunBudgetRecordRunWhiteBoxTest {

    private RunBudget budget;

    @BeforeEach
    void setUp() {
        ExecutionLimitsProperties limits = new ExecutionLimitsProperties();
        limits.setMaxQueueLength(2);
        limits.setQueueRetryAfterSeconds(1);
        budget = new RunBudget("req-wb", 3, 100, 5, new RunQueueGate(limits));
    }

    private static ExecutionResult result(double execMs, Double compileMs) {
        return new ExecutionResult("", "", 0, execMs, 1.0, false, false, null, false, null,
                compileMs, null);
    }

    @Test
    @DisplayName("Path A (D1 F, D3 F): a null result counts as a run, uses wall time, adds no result")
    void nullResult_countsRunWithWallTimeOnly() {
        budget.recordRun(null, 7.5);

        assertThat(budget.getRunsCompleted()).isEqualTo(1);
        assertThat(budget.getTotalRunTimeMs()).isEqualTo(7.5);
        assertThat(budget.getCompletedResults()).isEmpty();
    }

    @Test
    @DisplayName("Path B (D1 T, D2 T, D3 T): compile time > 0 is added to execution time")
    void positiveCompileTime_isAdded() {
        ExecutionResult r = result(10.0, 5.0);
        budget.recordRun(r, 1.0);

        assertThat(budget.getTotalRunTimeMs()).isEqualTo(15.0);
        assertThat(budget.getCompletedResults()).containsExactly(r);
    }

    @Test
    @DisplayName("Path C (D1 T, D2 F via null): no compile time means execution time only")
    void nullCompileTime_isIgnored() {
        budget.recordRun(result(10.0, null), 1.0);
        assertThat(budget.getTotalRunTimeMs()).isEqualTo(10.0);
    }

    @Test
    @DisplayName("Path C (D1 T, D2 F via 0.0): a compile time of exactly 0 is not added")
    void zeroCompileTime_isIgnored() {
        budget.recordRun(result(10.0, 0.0), 1.0);
        assertThat(budget.getTotalRunTimeMs()).isEqualTo(10.0);
    }

    @Test
    @DisplayName("Wall time wins when it is larger than the reported time; negative times count as 0")
    void largerOfWallAndReportedTime_isRecorded() {
        budget.recordRun(result(-3.0, null), 4.0);
        assertThat(budget.getTotalRunTimeMs()).isEqualTo(4.0);
    }

    @Test
    @DisplayName("checkBudget boundary: total == budget refuses the next run with AGGREGATE_TIME_BUDGET")
    void totalExactlyAtBudget_refusesNextRun() {
        budget.recordRun(result(99.0, null), 0.0);
        budget.checkBudgetBeforeNextRun();                  // 99 < 100: allowed

        budget.recordRun(result(1.0, null), 0.0);           // total = 100 == budget
        assertThatThrownBy(budget::checkBudgetBeforeNextRun)
                .isInstanceOf(RunBudgetExceededException.class)
                .satisfies(e -> assertThat(((RunBudgetExceededException) e).getLimitKind())
                        .isEqualTo(BudgetLimitKind.AGGREGATE_TIME_BUDGET));
        assertThat(budget.isBudgetExhausted()).isTrue();
        assertThat(budget.getRemainingTimeMs()).isZero();
    }

    @Test
    @DisplayName("checkBudget: the run cap is checked before the time budget when both are reached")
    void runCapCheckedFirst() {
        budget.recordRun(result(50.0, null), 0.0);
        budget.recordRun(result(50.0, null), 0.0);
        budget.recordRun(result(50.0, null), 0.0);         // 3 runs == cap, 150 ms > budget

        assertThatThrownBy(budget::checkBudgetBeforeNextRun)
                .isInstanceOf(RunBudgetExceededException.class)
                .satisfies(e -> assertThat(((RunBudgetExceededException) e).getLimitKind())
                        .isEqualTo(BudgetLimitKind.MAX_RUNS_PER_REQUEST));
        assertThat(budget.getRemainingRuns()).isZero();
    }
}

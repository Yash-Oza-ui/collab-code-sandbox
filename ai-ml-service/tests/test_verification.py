"""Unit tests for optimization fix sandbox verification (US-66, FR36.3, Task 1).

Covers all acceptance criteria:
1. Candidate fix evaluated under identical conditions (same inputs, same sizes, same repeats, same runner).
2. Fix verified only if measured runtime is lower and beats noise margin (default 5.0%).
3. Both measured runtimes are reported (no claim without numbers).
4. Failure handling:
   - Fix compile error or crash: unverified with reason.
   - Fix timeout (5 s, NFR4.1): unverified with reason naming the size.
   - Fix RUN_BUDGET_EXCEEDED (429, US-64): unverified naming the budget hit.
   - Output mismatch: unverified with reason naming the input.
5. Privacy and Consent (FR12, FR35, NFR7.5):
   - External LLM called 0 times when consent=False or ai_enabled=False.
   - Verifying an already provided fix requires no AI call and no consent.
"""

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from app.complexity import MeasurementItem
from app.config import settings
from app.internal_runner import (
    MeasurementRunItem,
    StubMeasurementRunner,
    set_measurement_runner,
)
from app.main import app
from app.verification import compare_runtimes, verify_suggested_fix

client = TestClient(app)


def test_compare_runtimes_noise_margin():
    """Verify compare_runtimes logic against configured noise margin (5.0%)."""
    # 1. Clear improvement: 100ms -> 50ms (50% speedup > 5.0%)
    verified, speedup, reason = compare_runtimes(100.0, 50.0, noise_margin_pct=5.0)
    assert verified is True
    assert speedup == 50.0
    assert "Verified improvement: 50.0% speedup" in reason

    # 2. Inside noise margin: 100ms -> 97ms (3% speedup <= 5.0%)
    verified, speedup, reason = compare_runtimes(100.0, 97.0, noise_margin_pct=5.0)
    assert verified is False
    assert speedup is None
    assert "within the 5.0% noise margin" in reason

    # 3. Exactly at margin: 100ms -> 95ms (5% speedup <= 5.0%)
    verified, speedup, reason = compare_runtimes(100.0, 95.0, noise_margin_pct=5.0)
    assert verified is False
    assert speedup is None
    assert "within the 5.0% noise margin" in reason

    # 4. Slower fix: 100ms -> 120ms (-20% slowdown)
    verified, speedup, reason = compare_runtimes(100.0, 120.0, noise_margin_pct=5.0)
    assert verified is False
    assert speedup is None
    assert "fix is slower than original (20.0% slowdown)" in reason

    # 5. Zero original runtime edge case
    verified, speedup, reason = compare_runtimes(0.0, 10.0, noise_margin_pct=5.0)
    assert verified is False
    assert speedup is None
    assert "Original runtime was 0 ms" in reason


@pytest.mark.anyio
async def test_verify_suggested_fix_faster():
    """AC 1, AC 2, AC 4: Faster fix is verified and reports both measured numbers."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def solve_fast": {
                "growth_type": "linear",
                "base_time_ms": 0.5,
            }
        }
    )

    orig_measurements = [
        MeasurementItem(input_size=100, runtimes_ms=[2.0, 2.0, 2.0]),
        MeasurementItem(input_size=200, runtimes_ms=[8.0, 8.0, 8.0]),
        MeasurementItem(input_size=400, runtimes_ms=[32.0, 32.0, 32.0]),
    ]
    orig_runs = [
        MeasurementRunItem(input=str(m.input_size), runtimes_ms=list(m.runtimes_ms), output="")
        for m in orig_measurements
    ]

    res = await verify_suggested_fix(
        runner=runner,
        request_id="test-req-1",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def solve_fast(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_measurements=orig_measurements,
        original_runs=orig_runs,
    )

    assert res.verified is True
    assert res.original_runtime_ms == 32.0
    assert res.patch_runtime_ms == pytest.approx(2.0, abs=0.2)
    assert res.verified_speedup_pct is not None
    assert res.verified_speedup_pct > 90.0
    assert "Verified improvement" in (res.reason or "")


@pytest.mark.anyio
async def test_verify_suggested_fix_slower():
    """AC 2, AC 4: Slower fix is not verified but still reports both measured numbers."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def solve_slow": {
                "growth_type": "quadratic",
                "base_time_ms": 5.0,
            }
        }
    )

    orig_measurements = [
        MeasurementItem(input_size=100, runtimes_ms=[1.0, 1.0, 1.0]),
        MeasurementItem(input_size=200, runtimes_ms=[4.0, 4.0, 4.0]),
        MeasurementItem(input_size=400, runtimes_ms=[16.0, 16.0, 16.0]),
    ]
    orig_runs = [
        MeasurementRunItem(input=str(m.input_size), runtimes_ms=list(m.runtimes_ms), output="")
        for m in orig_measurements
    ]

    res = await verify_suggested_fix(
        runner=runner,
        request_id="test-req-2",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def solve_slow(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_measurements=orig_measurements,
        original_runs=orig_runs,
    )

    assert res.verified is False
    assert res.verified_speedup_pct is None
    assert res.original_runtime_ms == 16.0
    assert res.patch_runtime_ms == pytest.approx(80.0, abs=5.0)
    assert "fix is slower than original" in (res.reason or "")


@pytest.mark.anyio
async def test_verify_suggested_fix_noise_margin():
    """AC 3: Fix within noise margin is not verified."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def solve_marginal": {
                "predefined_runs": [
                    {"input": "100", "runtimes_ms": [10.0, 10.0, 10.0]},
                    {"input": "200", "runtimes_ms": [20.0, 20.0, 20.0]},
                    {"input": "400", "runtimes_ms": [39.0, 39.0, 39.0]},
                ]
            }
        }
    )

    orig_measurements = [
        MeasurementItem(input_size=100, runtimes_ms=[10.0, 10.0, 10.0]),
        MeasurementItem(input_size=200, runtimes_ms=[20.0, 20.0, 20.0]),
        MeasurementItem(input_size=400, runtimes_ms=[40.0, 40.0, 40.0]),
    ]
    orig_runs = [
        MeasurementRunItem(input=str(m.input_size), runtimes_ms=list(m.runtimes_ms), output="")
        for m in orig_measurements
    ]

    res = await verify_suggested_fix(
        runner=runner,
        request_id="test-req-3",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def solve_marginal(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_measurements=orig_measurements,
        original_runs=orig_runs,
        noise_margin_pct=5.0,
    )

    # 40.0 -> 39.0 is 2.5% speedup <= 5.0% margin
    assert res.verified is False
    assert res.verified_speedup_pct is None
    assert res.original_runtime_ms == 40.0
    assert res.patch_runtime_ms == 39.0
    assert "within the 5.0% noise margin" in (res.reason or "")


@pytest.mark.anyio
async def test_verify_suggested_fix_compile_error():
    """AC 5: Fix failing compilation/crash is not verified with explicit reason."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def broken_fix": {
                "failed": True,
                "failure_reason": "SyntaxError: unexpected EOF while parsing",
            }
        }
    )

    orig_measurements = [
        MeasurementItem(input_size=100, runtimes_ms=[1.0, 1.0, 1.0]),
        MeasurementItem(input_size=200, runtimes_ms=[2.0, 2.0, 2.0]),
        MeasurementItem(input_size=400, runtimes_ms=[4.0, 4.0, 4.0]),
    ]
    orig_runs = [
        MeasurementRunItem(input=str(m.input_size), runtimes_ms=list(m.runtimes_ms), output="")
        for m in orig_measurements
    ]

    res = await verify_suggested_fix(
        runner=runner,
        request_id="test-req-4",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def broken_fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_measurements=orig_measurements,
        original_runs=orig_runs,
    )

    assert res.verified is False
    assert res.verified_speedup_pct is None
    assert res.original_runtime_ms == 4.0
    assert res.patch_runtime_ms is None
    assert "Fix failed to compile or crashed" in (res.reason or "")
    assert "SyntaxError" in (res.reason or "")


@pytest.mark.anyio
async def test_verify_suggested_fix_timeout():
    """AC 5: Fix timing out (5 s) is not verified with explicit timeout size."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def timeout_fix": {
                "timeout_sizes": {"400"},
            }
        }
    )

    orig_measurements = [
        MeasurementItem(input_size=100, runtimes_ms=[1.0, 1.0, 1.0]),
        MeasurementItem(input_size=200, runtimes_ms=[2.0, 2.0, 2.0]),
        MeasurementItem(input_size=400, runtimes_ms=[4.0, 4.0, 4.0]),
    ]
    orig_runs = [
        MeasurementRunItem(input=str(m.input_size), runtimes_ms=list(m.runtimes_ms), output="")
        for m in orig_measurements
    ]

    res = await verify_suggested_fix(
        runner=runner,
        request_id="test-req-5",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def timeout_fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_measurements=orig_measurements,
        original_runs=orig_runs,
    )

    assert res.verified is False
    assert res.verified_speedup_pct is None
    assert res.original_runtime_ms == 4.0
    assert res.patch_runtime_ms is None
    assert "Fix execution timed out at input size 400" in (res.reason or "")


@pytest.mark.anyio
async def test_verify_suggested_fix_budget_refusal():
    """AC 6: 429 RUN_BUDGET_EXCEEDED leaves fix unverified and reports which budget was hit."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def budget_fix": {
                "refusal_code": "RUN_BUDGET_EXCEEDED",
                "refusal_reason": "aggregate_time_budget",
            }
        }
    )

    orig_measurements = [
        MeasurementItem(input_size=100, runtimes_ms=[1.0, 1.0, 1.0]),
        MeasurementItem(input_size=200, runtimes_ms=[2.0, 2.0, 2.0]),
        MeasurementItem(input_size=400, runtimes_ms=[4.0, 4.0, 4.0]),
    ]
    orig_runs = [
        MeasurementRunItem(input=str(m.input_size), runtimes_ms=list(m.runtimes_ms), output="")
        for m in orig_measurements
    ]

    res = await verify_suggested_fix(
        runner=runner,
        request_id="test-req-6",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def budget_fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_measurements=orig_measurements,
        original_runs=orig_runs,
    )

    assert res.verified is False
    assert res.verified_speedup_pct is None
    assert res.original_runtime_ms == 4.0
    assert res.patch_runtime_ms is None
    assert "repeated-run execution budget exceeded (aggregate_time_budget)" in (res.reason or "")


@pytest.mark.anyio
async def test_verify_suggested_fix_output_mismatch():
    """Technical Constraint: Faster program with different output is not verified."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def mismatch_fix": {
                "predefined_runs": [
                    {"input": "100", "runtimes_ms": [0.5, 0.5, 0.5], "output": "wrong_ans_100"},
                    {"input": "200", "runtimes_ms": [1.0, 1.0, 1.0], "output": "wrong_ans_200"},
                    {"input": "400", "runtimes_ms": [2.0, 2.0, 2.0], "output": "wrong_ans_400"},
                ]
            }
        }
    )

    orig_measurements = [
        MeasurementItem(input_size=100, runtimes_ms=[2.0, 2.0, 2.0]),
        MeasurementItem(input_size=200, runtimes_ms=[8.0, 8.0, 8.0]),
        MeasurementItem(input_size=400, runtimes_ms=[32.0, 32.0, 32.0]),
    ]
    orig_runs = [
        MeasurementRunItem(input="100", runtimes_ms=[2.0, 2.0, 2.0], output="correct_ans_100"),
        MeasurementRunItem(input="200", runtimes_ms=[8.0, 8.0, 8.0], output="correct_ans_200"),
        MeasurementRunItem(input="400", runtimes_ms=[32.0, 32.0, 32.0], output="correct_ans_400"),
    ]

    res = await verify_suggested_fix(
        runner=runner,
        request_id="test-req-7",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def mismatch_fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_measurements=orig_measurements,
        original_runs=orig_runs,
    )

    assert res.verified is False
    assert res.verified_speedup_pct is None
    assert res.original_runtime_ms == 32.0
    assert res.patch_runtime_ms == 2.0
    assert "Output mismatch on input '100'" in (res.reason or "")


def test_endpoint_complexity_verified_fix_via_runner():
    """Full HTTP test: POST /v1/analyses/complexity with suggested_fix verified in runner."""
    stub = StubMeasurementRunner(
        growth_type="quadratic",
        base_time_ms=1.0,
        code_overrides={
            "def optimized_solution": {
                "growth_type": "linear",
                "base_time_ms": 0.5,
            }
        },
    )
    set_measurement_runner(stub)

    payload = {
        "request_id": "8a4f3b21-6c5d-4e9a-0f12-3456789abcde",
        "room_id": "test-room-verify",
        "analysis_id": "9b5f4c32-7d6e-4f0b-1a23-456789abcdef",
        "request_type": "complexity",
        "language": "python",
        "consent": True,
        "ai_enabled": True,
        "code": "def solve(n):\n    total = 0\n    for i in range(n):\n        for j in range(n):\n            total += 1\n    return total",
        "suggested_fix": "def optimized_solution(n):\n    return n * n",
    }

    resp = client.post("/v1/analyses/complexity", json=payload)
    assert resp.status_code == 200
    data = resp.json()

    assert data["estimated_complexity"] == "O(n^2)"
    ai_step = data["ai_step"]
    assert ai_step["verified"] is True
    assert ai_step["verified_speedup_pct"] is not None
    assert ai_step["verified_speedup_pct"] > 80.0
    assert ai_step["original_runtime_ms"] is not None
    assert ai_step["patch_runtime_ms"] is not None
    assert ai_step["original_runtime_ms"] > ai_step["patch_runtime_ms"]
    assert "Verified improvement" in ai_step["verification_reason"]


def test_endpoint_complexity_consent_off_skips_ai_step_and_returns_ai_free_parts():
    """AC 7: Consent off skips AI step (CONSENT_MISSING) and returns AI-free parts intact (0 LLM calls)."""
    stub = StubMeasurementRunner(
        growth_type="quadratic",
        base_time_ms=1.0,
    )
    set_measurement_runner(stub)

    payload = {
        "request_id": "9a5f4b32-7c6d-4e0a-1f23-456789abcdef",
        "room_id": "test-room-consent-off",
        "analysis_id": "0b6f5c43-8d7e-4a1c-2b34-456789abcdef",
        "request_type": "complexity",
        "language": "python",
        "consent": False,
        "ai_enabled": False,
        "code": "def solve(n): pass",
    }

    mock_llm_complete = AsyncMock(return_value="AI suggestion")
    with patch("app.llm.client.LLMClient.complete", mock_llm_complete):
        resp = client.post("/v1/analyses/complexity", json=payload)
        assert resp.status_code == 200
        # Consent is false so external LLM client is called 0 times
        assert mock_llm_complete.call_count == 0

    data = resp.json()
    ai_step = data["ai_step"]
    # AI generation step was skipped with CONSENT_MISSING
    assert ai_step["status"] == "skipped"
    assert ai_step["error_code"] == "CONSENT_MISSING"
    assert ai_step["suggested_fix"] is None
    assert ai_step["verified"] is False
    assert ai_step["verified_speedup_pct"] is None
    # AI-free statistical complexity metrics return normally
    assert data["estimated_complexity"] == "O(n^2)"
    assert data["growth_rate"] is not None


def test_endpoint_complexity_slower_fix_shows_numbers_without_label():
    """AC 2, AC 4: Slower fix is shown without verified label, with measured numbers."""
    stub = StubMeasurementRunner(
        growth_type="linear",
        base_time_ms=1.0,
        code_overrides={
            "def slower_fix": {
                "growth_type": "quadratic",
                "base_time_ms": 2.0,
            }
        },
    )
    set_measurement_runner(stub)

    payload = {
        "request_id": "aa6f5b43-8c7d-4f1b-2a34-456789abcdef",
        "room_id": "test-room-slower",
        "analysis_id": "ba7f6c54-9d8e-4b2d-3c45-456789abcdef",
        "request_type": "complexity",
        "language": "python",
        "consent": True,
        "ai_enabled": True,
        "code": "def solve(n): pass",
        "suggested_patch": "def slower_fix(n): pass",
    }

    resp = client.post("/v1/analyses/complexity", json=payload)
    assert resp.status_code == 200
    data = resp.json()

    ai_step = data["ai_step"]
    assert ai_step["verified"] is False
    assert ai_step["verified_speedup_pct"] is None
    assert ai_step["original_runtime_ms"] is not None
    assert ai_step["patch_runtime_ms"] is not None
    assert ai_step["patch_runtime_ms"] > ai_step["original_runtime_ms"]
    assert "fix is slower than original" in ai_step["verification_reason"]


def test_endpoint_complexity_fix_budget_refusal_surfaces_budget():
    """AC 6: Refusal with RUN_BUDGET_EXCEEDED leaves fix unverified and names the budget."""
    stub = StubMeasurementRunner(
        growth_type="linear",
        base_time_ms=1.0,
        code_overrides={
            "def budget_blowout": {
                "refusal_code": "RUN_BUDGET_EXCEEDED",
                "refusal_reason": "aggregate_time_budget",
            }
        },
    )
    set_measurement_runner(stub)

    payload = {
        "request_id": "ba7f6b54-9c8d-4a2c-3b45-456789abcdef",
        "room_id": "test-room-budget",
        "analysis_id": "cb8f7c65-0d9e-4c3e-4d56-456789abcdef",
        "request_type": "complexity",
        "language": "python",
        "consent": True,
        "ai_enabled": True,
        "code": "def solve(n): pass",
        "suggested_patch": "def budget_blowout(n): pass",
    }

    resp = client.post("/v1/analyses/complexity", json=payload)
    assert resp.status_code == 200
    data = resp.json()

    # Original complexity analysis succeeds
    assert data["estimated_complexity"] == "O(n)"
    ai_step = data["ai_step"]
    assert ai_step["verified"] is False
    assert ai_step["verified_speedup_pct"] is None
    assert ai_step["patch_runtime_ms"] is None
    assert "repeated-run execution budget exceeded (aggregate_time_budget)" in ai_step["verification_reason"]


def test_endpoint_complexity_candidate_fix_verified_with_consent_false_and_zero_llm_calls():
    """AC 7 / Issue #185 Regression: Candidate fix is verified even when consent is false (0 LLM calls)."""
    stub = StubMeasurementRunner(
        growth_type="quadratic",
        base_time_ms=2.0,
        code_overrides={
            "def fast_patch": {
                "growth_type": "linear",
                "base_time_ms": 0.5,
            }
        },
    )
    set_measurement_runner(stub)

    payload = {
        "request_id": "ca8f7b65-0c9d-4e3f-4a56-456789abcdef",
        "room_id": "test-room-consent-verify",
        "analysis_id": "db9f8c76-1e0f-4d4a-5b67-456789abcdef",
        "request_type": "complexity",
        "language": "python",
        "consent": False,
        "ai_enabled": False,
        "code": "def solve(n): pass",
        "suggested_patch": "def fast_patch(n): pass",
    }

    mock_llm_complete = AsyncMock(return_value="Suggested AI fix.")
    with patch("app.llm.client.LLMClient.complete", mock_llm_complete):
        resp = client.post("/v1/analyses/complexity", json=payload)
        assert resp.status_code == 200
        # Consent is false so external LLM client is called 0 times
        assert mock_llm_complete.call_count == 0

    data = resp.json()
    ai_step = data["ai_step"]
    # AI generation step was skipped with CONSENT_MISSING (no LLM fix generated)
    assert ai_step["status"] == "skipped"
    assert ai_step["error_code"] == "CONSENT_MISSING"
    assert ai_step["suggested_fix"] is None

    # But sandbox verification of already-supplied candidate fix succeeds without consent!
    assert ai_step["verified"] is True
    assert ai_step["verified_speedup_pct"] is not None
    assert ai_step["verified_speedup_pct"] > 80.0
    assert ai_step["original_runtime_ms"] is not None
    assert ai_step["patch_runtime_ms"] is not None
    assert ai_step["original_runtime_ms"] > ai_step["patch_runtime_ms"]
    assert "Verified improvement" in ai_step["verification_reason"]


@pytest.mark.anyio
async def test_verify_suggested_fix_precomputed_timings_cannot_bypass_sandbox_runner():
    """Reviewer Issue 2 Regression: Untrusted caller timings cannot bypass sandbox execution or award verified: true."""
    # Runner simulates that the candidate fix is actually much SLOWER (quadratic 10.0ms vs original linear 1.0ms)
    runner = StubMeasurementRunner(
        growth_type="linear",
        base_time_ms=1.0,
        code_overrides={
            "def slow_cheat": {
                "growth_type": "quadratic",
                "base_time_ms": 10.0,
                "output": "ans_100",
            }
        },
    )

    orig_measurements = [
        MeasurementItem(input_size=100, runtimes_ms=[1.0, 1.0, 1.0]),
        MeasurementItem(input_size=200, runtimes_ms=[2.0, 2.0, 2.0]),
        MeasurementItem(input_size=400, runtimes_ms=[4.0, 4.0, 4.0]),
    ]
    orig_runs = [
        MeasurementRunItem(input="100", runtimes_ms=[1.0, 1.0, 1.0], output="ans_100"),
        MeasurementRunItem(input="200", runtimes_ms=[2.0, 2.0, 2.0], output="ans_100"),
        MeasurementRunItem(input="400", runtimes_ms=[4.0, 4.0, 4.0], output="ans_100"),
    ]

    # Caller passes suggested_patch_runtimes_ms asserting a 90% speedup (0.4ms)
    res = await verify_suggested_fix(
        runner=runner,
        request_id="test-req-precompute-cheat",
        room_id="room-cheat",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def slow_cheat(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_measurements=orig_measurements,
        original_runs=orig_runs,
        suggested_patch_runtimes_ms=[0.4, 0.4, 0.4],
    )

    # Must NOT award verified: true based on caller's asserted timings!
    # Actual sandbox measurement (160.0ms) must be used.
    assert res.verified is False
    assert res.verified_speedup_pct is None
    assert res.original_runtime_ms == 4.0
    assert res.patch_runtime_ms == pytest.approx(160.0, abs=10.0)
    assert "fix is slower than original" in (res.reason or "")


@pytest.mark.anyio
async def test_verify_suggested_fix_missing_outputs_fail_closed_under_real_contract():
    """Reviewer Issue 3 Regression: Missing output on runner contract fails closed (verified: false)."""
    # Simulate legacy or incomplete contract where output was not captured (output=None)
    runner = StubMeasurementRunner(
        default_output=None,
        code_overrides={
            "def faster_fix": {
                "growth_type": "linear",
                "base_time_ms": 0.5,
                "output": None,
            }
        },
    )

    orig_measurements = [
        MeasurementItem(input_size=100, runtimes_ms=[1.0, 1.0, 1.0]),
        MeasurementItem(input_size=200, runtimes_ms=[4.0, 4.0, 4.0]),
        MeasurementItem(input_size=400, runtimes_ms=[16.0, 16.0, 16.0]),
    ]
    orig_runs = [
        MeasurementRunItem(input="100", runtimes_ms=[1.0, 1.0, 1.0], output=None),
        MeasurementRunItem(input="200", runtimes_ms=[4.0, 4.0, 4.0], output=None),
        MeasurementRunItem(input="400", runtimes_ms=[16.0, 16.0, 16.0], output=None),
    ]

    res = await verify_suggested_fix(
        runner=runner,
        request_id="test-req-missing-output",
        room_id="room-output",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def faster_fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_measurements=orig_measurements,
        original_runs=orig_runs,
    )

    # Must fail closed: verified: false with error_code OUTPUT_NOT_CAPTURED
    assert res.verified is False
    assert res.verified_speedup_pct is None
    assert res.error_code == "OUTPUT_NOT_CAPTURED"
    assert "output was not captured" in (res.reason or "")


@pytest.mark.anyio
async def test_verify_suggested_fix_real_contract_matching_output_verifies():
    """Reviewer Issue 3 Regression: Contract with captured matching outputs verifies improvement."""
    runner = StubMeasurementRunner(
        default_output="expected_output_100\n",
        code_overrides={
            "def faster_correct_fix": {
                "growth_type": "linear",
                "base_time_ms": 0.5,
                "output": "expected_output_100\n",
            }
        },
    )

    orig_measurements = [
        MeasurementItem(input_size=100, runtimes_ms=[1.0, 1.0, 1.0]),
        MeasurementItem(input_size=200, runtimes_ms=[4.0, 4.0, 4.0]),
        MeasurementItem(input_size=400, runtimes_ms=[16.0, 16.0, 16.0]),
    ]
    orig_runs = [
        MeasurementRunItem(input="100", runtimes_ms=[1.0, 1.0, 1.0], output="expected_output_100\n"),
        MeasurementRunItem(input="200", runtimes_ms=[4.0, 4.0, 4.0], output="expected_output_100\n"),
        MeasurementRunItem(input="400", runtimes_ms=[16.0, 16.0, 16.0], output="expected_output_100\n"),
    ]

    res = await verify_suggested_fix(
        runner=runner,
        request_id="test-req-matching-output",
        room_id="room-output",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def faster_correct_fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_measurements=orig_measurements,
        original_runs=orig_runs,
    )

    # Output matches and fix is faster -> verified: true
    assert res.verified is True
    assert res.verified_speedup_pct is not None
    assert res.verified_speedup_pct > 80.0
    assert "Verified improvement" in (res.reason or "")


# ============================================================================
# US-66 Correctness Audit & Regression Tests (FR36.3)
# ============================================================================


@pytest.mark.anyio
async def test_regression_1_fake_fast_caller_timings_overwritten_by_sandbox():
    """Test 1: Fake fast original timings (caller 100ms vs sandbox 1000ms) cannot influence verification;

    the 1000ms sandbox baseline is strictly used.
    """
    runner = StubMeasurementRunner(
        code_overrides={
            "def solve(n)": {
                "growth_type": "linear",
                "base_time_ms": 250.0,  # size 400 -> 1000ms
                "output": "expected_out\n",
            },
            "def solve_fast(n)": {
                "growth_type": "linear",
                "base_time_ms": 125.0,  # size 400 -> 500ms (50% speedup)
                "output": "expected_out\n",
            },
        }
    )

    fake_measurements = [
        MeasurementItem(input_size=100, runtimes_ms=[25.0, 25.0, 25.0]),
        MeasurementItem(input_size=200, runtimes_ms=[50.0, 50.0, 50.0]),
        MeasurementItem(input_size=400, runtimes_ms=[100.0, 100.0, 100.0]),
    ]

    # Caller passes fake measurements claiming 100ms at size 400 without original_runs.
    # Sandbox rerun must overwrite caller's measurements with 1000ms.
    res = await verify_suggested_fix(
        runner=runner,
        request_id="req-fake-fast",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def solve_fast(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_measurements=fake_measurements,
    )

    assert res.verified is True
    assert res.original_runtime_ms == 1000.0  # NOT the caller's 100ms!
    assert res.patch_runtime_ms == 500.0
    assert res.verified_speedup_pct == 50.0
    assert "Verified improvement: 50.0% speedup" in (res.reason or "")


@pytest.mark.anyio
async def test_regression_2_fake_slow_caller_timings_cannot_manufacture_speedup():
    """Test 2: Fake slow original timings (caller 10,000ms vs sandbox 100ms) cannot manufacture a false verified improvement when fix is 200ms."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def solve(n)": {
                "growth_type": "linear",
                "base_time_ms": 25.0,  # size 400 -> 100ms
                "output": "expected_out\n",
            },
            "def solve_fix(n)": {
                "growth_type": "linear",
                "base_time_ms": 50.0,  # size 400 -> 200ms (100% slowdown)
                "output": "expected_out\n",
            },
        }
    )

    fake_measurements = [
        MeasurementItem(input_size=100, runtimes_ms=[2500.0, 2500.0, 2500.0]),
        MeasurementItem(input_size=200, runtimes_ms=[5000.0, 5000.0, 5000.0]),
        MeasurementItem(input_size=400, runtimes_ms=[10000.0, 10000.0, 10000.0]),
    ]

    res = await verify_suggested_fix(
        runner=runner,
        request_id="req-fake-slow",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def solve_fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_measurements=fake_measurements,
    )

    # Must NOT verify: sandbox measured original as 100ms and fix as 200ms (100% slowdown)
    assert res.verified is False
    assert res.verified_speedup_pct is None
    assert res.original_runtime_ms == 100.0  # NOT 10,000ms!
    assert res.patch_runtime_ms == 200.0
    assert "fix is slower than original" in (res.reason or "")


def test_regression_2b_endpoint_fake_timings_overwritten_by_sandbox():
    """Test 2b: HTTP endpoint POST /v1/analyses/complexity overwrites caller measurements with sandbox rerun."""
    stub = StubMeasurementRunner(
        code_overrides={
            "def solve(n)": {
                "growth_type": "linear",
                "base_time_ms": 25.0,  # size 400 -> 100ms
                "output": "res\n",
            },
            "def solve_fix(n)": {
                "growth_type": "linear",
                "base_time_ms": 50.0,  # size 400 -> 200ms
                "output": "res\n",
            },
        }
    )
    set_measurement_runner(stub)

    payload = {
        "request_id": "9c6f5b43-8d7e-4b2a-1c34-456789abcdef",
        "room_id": "test-room-fake-timings",
        "analysis_id": "ad7f6c54-9e8f-4c3b-2d45-456789abcdef",
        "request_type": "complexity",
        "language": "python",
        "consent": True,
        "ai_enabled": True,
        "code": "def solve(n): pass",
        "suggested_patch": "def solve_fix(n): pass",
        "measurements": [
            {"input_size": 100, "runtimes_ms": [2500.0, 2500.0, 2500.0]},
            {"input_size": 200, "runtimes_ms": [5000.0, 5000.0, 5000.0]},
            {"input_size": 400, "runtimes_ms": [10000.0, 10000.0, 10000.0]},
        ],
    }

    resp = client.post("/v1/analyses/complexity", json=payload)
    assert resp.status_code == 200
    data = resp.json()
    ai_step = data["ai_step"]
    assert ai_step["verified"] is False
    assert ai_step["original_runtime_ms"] == 100.0
    assert ai_step["patch_runtime_ms"] == 200.0
    assert "fix is slower than original" in ai_step["verification_reason"]


@pytest.mark.anyio
async def test_regression_3_original_execution_failure_fails_closed():
    """Test 3: Original execution compilation failure / crash -> verified: false, EXECUTION_FAILED."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def broken_original": {
                "failed": True,
                "failure_reason": "SyntaxError in original code",
            }
        }
    )

    res = await verify_suggested_fix(
        runner=runner,
        request_id="req-orig-fail",
        room_id="room-1",
        language="python",
        original_code="def broken_original(n): pass",
        suggested_fix="def fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
    )

    assert res.verified is False
    assert res.error_code == "EXECUTION_FAILED"
    assert "Original code failed to compile or crashed" in (res.reason or "")


@pytest.mark.anyio
async def test_regression_4_original_execution_timeout_fails_closed():
    """Test 4: Original execution timeout (5000 ms) -> verified: false, TIMEOUT."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def timeout_original": {
                "timeout_sizes": {"400"},
            }
        }
    )

    res = await verify_suggested_fix(
        runner=runner,
        request_id="req-orig-timeout",
        room_id="room-1",
        language="python",
        original_code="def timeout_original(n): pass",
        suggested_fix="def fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
    )

    assert res.verified is False
    assert res.error_code == "TIMEOUT"
    assert "Original code execution timed out at input size 400" in (res.reason or "")


@pytest.mark.anyio
async def test_regression_5_original_execution_refusal_fails_closed():
    """Test 5: Original execution budget refusal -> verified: false, RUN_BUDGET_EXCEEDED."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def budget_refused_original": {
                "refusal_code": "RUN_BUDGET_EXCEEDED",
                "refusal_reason": "aggregate_time_budget",
            }
        }
    )

    res = await verify_suggested_fix(
        runner=runner,
        request_id="req-orig-refused",
        room_id="room-1",
        language="python",
        original_code="def budget_refused_original(n): pass",
        suggested_fix="def fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
    )

    assert res.verified is False
    assert res.error_code == "RUN_BUDGET_EXCEEDED"
    assert "repeated-run execution budget exceeded" in (res.reason or "")


@pytest.mark.anyio
async def test_regression_6_original_incomplete_measurements_fails_closed():
    """Test 6: Incomplete original measurements -> verified: false, INCOMPLETE_MEASUREMENTS."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def incomplete_original": {
                "incomplete_reason": "Missing measurement results for input size 400",
            }
        }
    )

    res = await verify_suggested_fix(
        runner=runner,
        request_id="req-orig-incomplete",
        room_id="room-1",
        language="python",
        original_code="def incomplete_original(n): pass",
        suggested_fix="def fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
    )

    assert res.verified is False
    assert res.error_code == "INCOMPLETE_MEASUREMENTS"
    assert "Original code verification incomplete" in (res.reason or "")


@pytest.mark.anyio
async def test_regression_7_invalid_original_measurements_fail_closed():
    """Test 7: Invalid original measurements (NaN, inf, negative, zero) -> verified: false, INVALID_MEASUREMENTS."""
    runner = StubMeasurementRunner()

    # Case A: NaN in original runtimes
    orig_runs_nan = [
        MeasurementRunItem(input="100", runtimes_ms=[1.0, 1.0, 1.0], output="ans"),
        MeasurementRunItem(input="200", runtimes_ms=[2.0, 2.0, 2.0], output="ans"),
        MeasurementRunItem(input="400", runtimes_ms=[float("nan"), 4.0, 4.0], output="ans"),
    ]
    res_nan = await verify_suggested_fix(
        runner=runner,
        request_id="req-invalid-nan",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=orig_runs_nan,
    )
    assert res_nan.verified is False
    assert res_nan.error_code == "INVALID_MEASUREMENTS"

    # Case B: Negative runtime in original runtimes
    orig_runs_neg = [
        MeasurementRunItem(input="100", runtimes_ms=[1.0, 1.0, 1.0], output="ans"),
        MeasurementRunItem(input="200", runtimes_ms=[2.0, 2.0, 2.0], output="ans"),
        MeasurementRunItem(input="400", runtimes_ms=[-5.0, 4.0, 4.0], output="ans"),
    ]
    res_neg = await verify_suggested_fix(
        runner=runner,
        request_id="req-invalid-neg",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=orig_runs_neg,
    )
    assert res_neg.verified is False
    assert res_neg.error_code == "INVALID_MEASUREMENTS"

    # Case C: Original runtime 0 ms
    orig_runs_zero = [
        MeasurementRunItem(input="100", runtimes_ms=[0.0, 0.0, 0.0], output="ans"),
        MeasurementRunItem(input="200", runtimes_ms=[0.0, 0.0, 0.0], output="ans"),
        MeasurementRunItem(input="400", runtimes_ms=[0.0, 0.0, 0.0], output="ans"),
    ]
    res_zero = await verify_suggested_fix(
        runner=runner,
        request_id="req-invalid-zero",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=orig_runs_zero,
    )
    assert res_zero.verified is False
    assert res_zero.error_code == "INVALID_MEASUREMENTS"


@pytest.mark.anyio
async def test_regression_8_suggested_fix_failures_fail_closed():
    """Test 8: Fix failures (failed, timed_out, refused, incomplete, invalid) -> verified: false."""
    orig_runs = [
        MeasurementRunItem(input="100", runtimes_ms=[10.0, 10.0, 10.0], output="ans"),
        MeasurementRunItem(input="200", runtimes_ms=[20.0, 20.0, 20.0], output="ans"),
        MeasurementRunItem(input="400", runtimes_ms=[40.0, 40.0, 40.0], output="ans"),
    ]

    # Sub-case: Fix NaN runtime
    runner_nan = StubMeasurementRunner(
        code_overrides={
            "def nan_fix": {
                "predefined_runs": [
                    {"input": "100", "runtimes_ms": [1.0, 1.0, 1.0], "output": "ans"},
                    {"input": "200", "runtimes_ms": [2.0, 2.0, 2.0], "output": "ans"},
                    {"input": "400", "runtimes_ms": [float("nan"), 2.0, 2.0], "output": "ans"},
                ]
            }
        }
    )
    res_nan = await verify_suggested_fix(
        runner=runner_nan,
        request_id="req-fix-nan",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def nan_fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=orig_runs,
    )
    assert res_nan.verified is False
    assert res_nan.error_code == "INVALID_MEASUREMENTS"


@pytest.mark.anyio
async def test_regression_9_mismatched_execution_conditions_fail_closed():
    """Test 9: Mismatched execution conditions (mismatched inputs or incomplete repeats) fail closed."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def fix(n)": {
                "growth_type": "linear",
                "base_time_ms": 0.5,
                "output": "ans",
            }
        }
    )

    # Original runs missing input '400'
    orig_runs_missing = [
        MeasurementRunItem(input="100", runtimes_ms=[1.0, 1.0, 1.0], output="ans"),
        MeasurementRunItem(input="200", runtimes_ms=[2.0, 2.0, 2.0], output="ans"),
    ]
    res_missing = await verify_suggested_fix(
        runner=runner,
        request_id="req-cond-missing",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=orig_runs_missing,
    )
    assert res_missing.verified is False
    assert res_missing.error_code == "INCOMPLETE_MEASUREMENTS"

    # Original runs have only 2 repeats instead of 3
    orig_runs_fewer_repeats = [
        MeasurementRunItem(input="100", runtimes_ms=[1.0, 1.0], output="ans"),
        MeasurementRunItem(input="200", runtimes_ms=[2.0, 2.0], output="ans"),
        MeasurementRunItem(input="400", runtimes_ms=[4.0, 4.0], output="ans"),
    ]
    res_repeats = await verify_suggested_fix(
        runner=runner,
        request_id="req-cond-repeats",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=orig_runs_fewer_repeats,
    )
    assert res_repeats.verified is False
    assert res_repeats.error_code == "INCOMPLETE_MEASUREMENTS"


@pytest.mark.anyio
async def test_regression_10_output_equivalence_cases():
    """Test 10: Output equivalence enforcement (missing output -> OUTPUT_NOT_CAPTURED, mismatch -> OUTPUT_MISMATCH)."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def diff_fix": {
                "growth_type": "linear",
                "base_time_ms": 0.5,
                "output": "different_output",
            }
        }
    )

    orig_runs = [
        MeasurementRunItem(input="100", runtimes_ms=[2.0, 2.0, 2.0], output="canonical_output"),
        MeasurementRunItem(input="200", runtimes_ms=[4.0, 4.0, 4.0], output="canonical_output"),
        MeasurementRunItem(input="400", runtimes_ms=[8.0, 8.0, 8.0], output="canonical_output"),
    ]

    res = await verify_suggested_fix(
        runner=runner,
        request_id="req-out-diff",
        room_id="room-1",
        language="python",
        original_code="def solve(n): pass",
        suggested_fix="def diff_fix(n): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=orig_runs,
    )
    assert res.verified is False
    assert res.error_code == "OUTPUT_MISMATCH"


@pytest.mark.anyio
async def test_bug_264_http_runner_propagates_compile_runtime_oom_and_timeout(monkeypatch):
    """Bug #264: HttpInternalRunClient propagates exit_code/failure_kind/failed and distinguishes timeout."""
    import json
    from pathlib import Path
    import httpx
    import jsonschema
    from app.internal_runner import HttpInternalRunClient

    schema_path = Path(__file__).resolve().parents[2] / "docs" / "schemas" / "internal-run-response.json"
    response_schema = json.loads(schema_path.read_text(encoding="utf-8"))

    def make_transport(handler):
        orig_async_client = httpx.AsyncClient
        transport = httpx.MockTransport(handler)
        return lambda **kwargs: orig_async_client(transport=transport)

    client_runner = HttpInternalRunClient(base_url="http://fake-exec:8082", token="test-token")

    # 1. Silent original code + SyntaxError fix via HttpInternalRunClient -> must NEVER falsely verify!
    def compile_err_handler(request: httpx.Request):
        req_body = json.loads(request.content.decode())
        code = req_body["code"]
        if "def broken(" in code:
            payload = {
                "request_id": req_body["request_id"],
                "purpose": "measurement",
                "completed_runs": [
                    {
                        "input": "100",
                        "runtimes_ms": [34.1],
                        "output": "",
                        "exit_code": 1,
                        "failure_kind": "compile_error",
                        "timed_out": False,
                        "oom_killed": False,
                        "failed": True,
                        "failure_reason": "Compilation or syntax error reported.",
                    }
                ],
            }
        else:
            payload = {
                "request_id": req_body["request_id"],
                "purpose": "measurement",
                "completed_runs": [
                    {
                        "input": inp,
                        "runtimes_ms": [116.0, 116.5, 117.0],
                        "output": "",
                        "exit_code": 0,
                        "failure_kind": None,
                        "timed_out": False,
                        "oom_killed": False,
                        "failed": False,
                        "failure_reason": None,
                    }
                    for inp in req_body["inputs"]
                ],
            }
        jsonschema.validate(payload, response_schema)
        return httpx.Response(200, json=payload)

    with monkeypatch.context() as mp:
        mp.setattr(httpx, "AsyncClient", make_transport(compile_err_handler))
        res_silent_compile = await verify_suggested_fix(
            runner=client_runner,
            request_id="bug264-silent-compile",
            room_id="room-264",
            language="python",
            original_code="import time; time.sleep(0.1)",
            suggested_fix="def broken(:\n    pass",
            inputs=["100"],
            repeats=3,
        )
    assert res_silent_compile.verified is False
    assert res_silent_compile.verified_speedup_pct is None
    assert res_silent_compile.patch_runtime_ms is None
    assert res_silent_compile.error_code == "EXECUTION_FAILED"
    assert "compile" in (res_silent_compile.reason or "").lower()

    # 2. Runtime crash (non_zero_exit without explicit failure_reason) & OOM kill
    for crash_item, expected_substr in [
        (
            {
                "input": "100",
                "runtimes_ms": [28.0],
                "output": "",
                "exit_code": 2,
                "failure_kind": "non_zero_exit",
                "oom_killed": False,
                "timed_out": False,
                "failed": True,
            },
            "exit code 2",
        ),
        (
            {
                "input": "100",
                "runtimes_ms": [95.0],
                "output": "",
                "exit_code": 137,
                "failure_kind": "non_zero_exit",
                "oom_killed": True,
                "timed_out": False,
                "failed": True,
            },
            "memory limit exceeded",
        ),
    ]:
        def crash_handler(request: httpx.Request, item=crash_item):
            req_body = json.loads(request.content.decode())
            payload = {
                "request_id": req_body["request_id"],
                "purpose": "measurement",
                "completed_runs": [item],
            }
            jsonschema.validate(payload, response_schema)
            return httpx.Response(200, json=payload)

        with monkeypatch.context() as mp:
            mp.setattr(httpx, "AsyncClient", make_transport(crash_handler))
            meas_crash = await client_runner.run_measurement(
                request_id="bug264-crash",
                room_id="room-264",
                language="python",
                code="raise RuntimeError('boom')",
                inputs=["100", "200", "400"],
                repeats=3,
            )
        assert meas_crash.failed is True
        assert meas_crash.timed_out is False
        assert meas_crash.incomplete is False
        assert meas_crash.can_estimate is False
        assert expected_substr in (meas_crash.failure_reason or "").lower()

    # 3. Timeout must map to timed_out=True and failed=False (so TIMEOUT is preserved for US-65 & US-66)
    def timeout_handler(request: httpx.Request):
        req_body = json.loads(request.content.decode())
        payload = {
            "request_id": req_body["request_id"],
            "purpose": "measurement",
            "completed_runs": [
                {
                    "input": "400",
                    "runtimes_ms": [5000.0, 5000.0, 5000.0],
                    "output": "",
                    "exit_code": 124,
                    "failure_kind": "timeout",
                    "timed_out": True,
                    "oom_killed": False,
                    "failed": True,
                    "failure_reason": "Time limit exceeded",
                }
            ],
        }
        jsonschema.validate(payload, response_schema)
        return httpx.Response(200, json=payload)

    with monkeypatch.context() as mp:
        mp.setattr(httpx, "AsyncClient", make_transport(timeout_handler))
        meas_timeout = await client_runner.run_measurement(
            request_id="bug264-timeout",
            room_id="room-264",
            language="python",
            code="while True: pass",
            inputs=["400"],
            repeats=3,
        )
    assert meas_timeout.timed_out is True
    assert meas_timeout.timed_out_size == 400
    assert meas_timeout.failed is False


def test_bug_264_complexity_endpoint_handles_execution_failure(monkeypatch):
    """Bug #264: POST /v1/analyses/complexity with failing code refuses Big-O estimate and rejects fix."""
    import json
    import httpx
    from app.internal_runner import HttpInternalRunClient, set_measurement_runner

    runner = HttpInternalRunClient(base_url="http://fake-exec:8082", token="test-token")
    set_measurement_runner(runner)

    def handler(request: httpx.Request):
        req_body = json.loads(request.content.decode())
        return httpx.Response(
            200,
            json={
                "request_id": req_body["request_id"],
                "purpose": "measurement",
                "completed_runs": [
                    {
                        "input": "100",
                        "runtimes_ms": [30.0],
                        "output": "",
                        "exit_code": 1,
                        "failure_kind": "compile_error",
                        "timed_out": False,
                        "oom_killed": False,
                        "failed": True,
                        "failure_reason": "Compilation or syntax error reported.",
                    }
                ],
            },
        )

    orig_async_client = httpx.AsyncClient
    transport = httpx.MockTransport(handler)
    with monkeypatch.context() as mp:
        mp.setattr(httpx, "AsyncClient", lambda **kwargs: orig_async_client(transport=transport))
        resp = client.post(
            "/v1/analyses/complexity",
            json={
                "request_id": "bug264-api-01",
                "room_id": "room-bug264",
                "analysis_id": "an-bug264",
                "request_type": "complexity",
                "language": "python",
                "consent": False,
                "ai_enabled": False,
                "code": "def broken(:",
                "suggested_patch": "def also_broken(:",
            },
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["estimated_complexity"] == "no estimate"
    assert "execution failed" in body["message"].lower()
    assert body["ai_step"]["verified"] is False
    assert "failed to compile or crashed" in body["ai_step"]["verification_reason"].lower()


@pytest.mark.anyio
async def test_verify_inspects_original_run_metadata_even_when_failed_is_false():
    """Issue 2: Verification inspects timed_out, exit_code, oom_killed, failure_kind on original_runs."""
    runner = StubMeasurementRunner(
        code_overrides={
            "def fast_fix": {
                "growth_type": "linear",
                "base_time_ms": 0.5,
                "output": "",
            }
        }
    )

    # 1. timed_out=True, failed=False, runtime=0.0 -> TIMEOUT (even when < repeats)
    res_to = await verify_suggested_fix(
        runner=runner,
        request_id="meta-orig-timeout",
        room_id="room-meta",
        language="cpp",
        original_code="orig",
        suggested_fix="def fast_fix(): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=[
            MeasurementRunItem(
                input="100",
                runtimes_ms=[0.0],
                output="",
                timed_out=True,
                failed=False,
            )
        ],
    )
    assert res_to.verified is False
    assert res_to.error_code == "TIMEOUT"
    assert "timed out" in (res_to.reason or "").lower()

    # 2. exit_code != 0, failed=False -> EXECUTION_FAILED
    res_exit = await verify_suggested_fix(
        runner=runner,
        request_id="meta-orig-exit",
        room_id="room-meta",
        language="python",
        original_code="orig",
        suggested_fix="def fast_fix(): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=[
            MeasurementRunItem(
                input="100",
                runtimes_ms=[15.0, 15.0, 15.0],
                output="",
                exit_code=2,
                failed=False,
            )
        ],
    )
    assert res_exit.verified is False
    assert res_exit.error_code == "EXECUTION_FAILED"
    assert "exit code 2" in (res_exit.reason or "").lower()

    # 3. oom_killed=True, failed=False -> EXECUTION_FAILED
    res_oom = await verify_suggested_fix(
        runner=runner,
        request_id="meta-orig-oom",
        room_id="room-meta",
        language="python",
        original_code="orig",
        suggested_fix="def fast_fix(): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=[
            MeasurementRunItem(
                input="100",
                runtimes_ms=[95.0, 95.0, 95.0],
                output="",
                oom_killed=True,
                failed=False,
            )
        ],
    )
    assert res_oom.verified is False
    assert res_oom.error_code == "EXECUTION_FAILED"
    assert "memory limit exceeded" in (res_oom.reason or "").lower()

    # 4. failure_kind='compile_error', failed=False -> EXECUTION_FAILED
    res_compile = await verify_suggested_fix(
        runner=runner,
        request_id="meta-orig-compile",
        room_id="room-meta",
        language="cpp",
        original_code="orig",
        suggested_fix="def fast_fix(): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=[
            MeasurementRunItem(
                input="100",
                runtimes_ms=[0.0],
                output="",
                failure_kind="compile_error",
                failed=False,
            )
        ],
    )
    assert res_compile.verified is False
    assert res_compile.error_code == "EXECUTION_FAILED"
    assert "compile" in (res_compile.reason or "").lower()

    # Legacy fixture without optional metadata must still succeed
    legacy_orig_runs = [
        MeasurementRunItem(input="100", runtimes_ms=[10.0, 10.0, 10.0], output=""),
        MeasurementRunItem(input="200", runtimes_ms=[20.0, 20.0, 20.0], output=""),
        MeasurementRunItem(input="400", runtimes_ms=[40.0, 40.0, 40.0], output=""),
    ]
    res_legacy = await verify_suggested_fix(
        runner=runner,
        request_id="meta-orig-legacy",
        room_id="room-meta",
        language="python",
        original_code="orig",
        suggested_fix="def fast_fix(): pass",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=legacy_orig_runs,
    )
    assert res_legacy.verified is True
    assert res_legacy.error_code is None


@pytest.mark.anyio
async def test_verify_inspects_patch_run_metadata_even_when_top_level_flags_are_false():
    """Issue 2: Verification inspects timed_out, exit_code, oom_killed, failure_kind on patch runs."""
    from app.internal_runner import InternalMeasurementResult, MeasurementRunner

    class ItemMetadataOnlyRunner(MeasurementRunner):
        def __init__(self, item: MeasurementRunItem) -> None:
            self.item = item

        async def run_measurement(self, request_id, room_id, language, code, inputs, repeats=3):
            # Deliberately leave top-level failed=False and timed_out=False
            return InternalMeasurementResult(
                request_id=request_id,
                purpose="measurement",
                completed_runs=[self.item],
                measurements=[],
                failed=False,
                timed_out=False,
                incomplete=False,
            )

    legacy_orig_runs = [
        MeasurementRunItem(input="100", runtimes_ms=[10.0, 10.0, 10.0], output=""),
        MeasurementRunItem(input="200", runtimes_ms=[20.0, 20.0, 20.0], output=""),
        MeasurementRunItem(input="400", runtimes_ms=[40.0, 40.0, 40.0], output=""),
    ]

    cases = [
        (
            MeasurementRunItem(input="100", runtimes_ms=[0.0], output="", timed_out=True, failed=False),
            "TIMEOUT",
            "timed out",
        ),
        (
            MeasurementRunItem(input="100", runtimes_ms=[1.0], output="", exit_code=3, failed=False),
            "EXECUTION_FAILED",
            "exit code 3",
        ),
        (
            MeasurementRunItem(input="100", runtimes_ms=[1.0], output="", oom_killed=True, failed=False),
            "EXECUTION_FAILED",
            "memory limit exceeded",
        ),
        (
            MeasurementRunItem(
                input="100", runtimes_ms=[0.0], output="", failure_kind="compile_error", failed=False
            ),
            "EXECUTION_FAILED",
            "compile",
        ),
    ]

    for item, expected_code, expected_substr in cases:
        res = await verify_suggested_fix(
            runner=ItemMetadataOnlyRunner(item),
            request_id=f"meta-patch-{expected_code}",
            room_id="room-meta",
            language="cpp",
            original_code="orig",
            suggested_fix="patch",
            inputs=["100", "200", "400"],
            repeats=3,
            original_runs=legacy_orig_runs,
        )
        assert res.verified is False
        assert res.patch_runtime_ms is None
        assert res.error_code == expected_code
        assert expected_substr in (res.reason or "").lower()


@pytest.mark.anyio
async def test_stub_runner_predefined_runs_with_verify_suggested_fix():
    """Issue 3: StubMeasurementRunner predefined_runs handles compile errors and timeouts in verification."""
    runner = StubMeasurementRunner(
        code_overrides={
            "compile_fail_patch": {
                "predefined_runs": [
                    {
                        "input": "100",
                        "runtimes_ms": [0.0],
                        "output": "",
                        "exit_code": 1,
                        "failure_kind": "compile_error",
                        "failed": True,
                    }
                ]
            },
            "compile_timeout_patch": {
                "predefined_runs": [
                    {
                        "input": "100",
                        "runtimes_ms": [0.0],
                        "output": "",
                        "exit_code": 124,
                        "failure_kind": "timeout",
                        "timed_out": True,
                        "failed": True,
                    }
                ]
            },
        }
    )
    orig_runs = [
        MeasurementRunItem(input="100", runtimes_ms=[10.0, 10.0, 10.0], output=""),
        MeasurementRunItem(input="200", runtimes_ms=[20.0, 20.0, 20.0], output=""),
        MeasurementRunItem(input="400", runtimes_ms=[40.0, 40.0, 40.0], output=""),
    ]

    res_compile = await verify_suggested_fix(
        runner=runner,
        request_id="stub-verif-compile",
        room_id="room-stub",
        language="cpp",
        original_code="orig",
        suggested_fix="compile_fail_patch",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=orig_runs,
    )
    assert res_compile.verified is False
    assert res_compile.error_code == "EXECUTION_FAILED"
    assert "compile" in (res_compile.reason or "").lower()

    res_timeout = await verify_suggested_fix(
        runner=runner,
        request_id="stub-verif-timeout",
        room_id="room-stub",
        language="cpp",
        original_code="orig",
        suggested_fix="compile_timeout_patch",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=orig_runs,
    )
    assert res_timeout.verified is False
    assert res_timeout.error_code == "TIMEOUT"
    assert "timed out" in (res_timeout.reason or "").lower()


@pytest.mark.anyio
async def test_verify_mixed_timeout_and_failure_across_inputs_in_original_and_patch():
    """Mixed outcomes across inputs (100 timeout + 200 failure) deterministically yield EXECUTION_FAILED,
    while same-item timeout metadata with exit_code=124 and failed=True still yields TIMEOUT."""
    from app.internal_runner import InternalMeasurementResult, MeasurementRunner

    timeout_item_100 = MeasurementRunItem(
        input="100",
        runtimes_ms=[0.0],
        output="",
        exit_code=124,
        failure_kind="timeout",
        timed_out=True,
        failed=True,
        failure_reason="Time limit exceeded.",
    )
    crash_item_200 = MeasurementRunItem(
        input="200",
        runtimes_ms=[14.0],
        output="",
        exit_code=2,
        failure_kind="non_zero_exit",
        timed_out=False,
        failed=False,
    )
    compile_item_200 = MeasurementRunItem(
        input="200",
        runtimes_ms=[0.0],
        output="",
        exit_code=1,
        failure_kind="compile_error",
        timed_out=False,
        failed=False,
    )

    class MultiItemRunner(MeasurementRunner):
        def __init__(self, items: list[MeasurementRunItem], top_failed: bool = False, top_timed_out: bool = False):
            self.items = items
            self.top_failed = top_failed
            self.top_timed_out = top_timed_out

        async def run_measurement(self, request_id, room_id, language, code, inputs, repeats=3):
            return InternalMeasurementResult(
                request_id=request_id,
                purpose="measurement",
                completed_runs=self.items,
                measurements=[],
                failed=self.top_failed,
                timed_out=self.top_timed_out,
                incomplete=False,
            )

    legacy_orig_runs = [
        MeasurementRunItem(input="100", runtimes_ms=[10.0, 10.0, 10.0], output=""),
        MeasurementRunItem(input="200", runtimes_ms=[20.0, 20.0, 20.0], output=""),
        MeasurementRunItem(input="400", runtimes_ms=[40.0, 40.0, 40.0], output=""),
    ]
    stub_fast_runner = StubMeasurementRunner(
        code_overrides={"fast_fix": {"growth_type": "linear", "base_time_ms": 0.5, "output": ""}}
    )

    # 1. Same-item timeout precedence (timed_out=True, exit_code=124, failed=True) -> TIMEOUT
    res_same_item_orig = await verify_suggested_fix(
        runner=stub_fast_runner,
        request_id="same-item-orig-timeout",
        room_id="room-mixed",
        language="cpp",
        original_code="orig",
        suggested_fix="fast_fix",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=[timeout_item_100],
    )
    assert res_same_item_orig.verified is False
    assert res_same_item_orig.error_code == "TIMEOUT"

    res_same_item_patch = await verify_suggested_fix(
        runner=MultiItemRunner([timeout_item_100], top_failed=False, top_timed_out=False),
        request_id="same-item-patch-timeout",
        room_id="room-mixed",
        language="cpp",
        original_code="orig",
        suggested_fix="patch",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=legacy_orig_runs,
    )
    assert res_same_item_patch.verified is False
    assert res_same_item_patch.error_code == "TIMEOUT"

    # 2. Mixed original_runs supplied directly (both [100 timeout, 200 fail] and [200 fail, 100 timeout]) -> EXECUTION_FAILED
    for items in ([timeout_item_100, crash_item_200], [crash_item_200, timeout_item_100]):
        res_orig_mixed = await verify_suggested_fix(
            runner=stub_fast_runner,
            request_id="orig-mixed-direct",
            room_id="room-mixed",
            language="python",
            original_code="orig",
            suggested_fix="fast_fix",
            inputs=["100", "200", "400"],
            repeats=3,
            original_runs=items,
        )
        assert res_orig_mixed.verified is False
        assert res_orig_mixed.error_code == "EXECUTION_FAILED"
        assert "exit code 2" in (res_orig_mixed.reason or "").lower()

    # 3. Mixed original runs returned via runner.run_measurement -> EXECUTION_FAILED
    res_orig_runner_mixed = await verify_suggested_fix(
        runner=MultiItemRunner([timeout_item_100, compile_item_200], top_failed=False, top_timed_out=True),
        request_id="orig-mixed-runner",
        room_id="room-mixed",
        language="cpp",
        original_code="orig",
        suggested_fix="patch",
        inputs=["100", "200", "400"],
        repeats=3,
    )
    assert res_orig_runner_mixed.verified is False
    assert res_orig_runner_mixed.error_code == "EXECUTION_FAILED"
    assert "compile" in (res_orig_runner_mixed.reason or "").lower()

    # 4. Mixed patch runs returned via runner.run_measurement (both item orders) -> EXECUTION_FAILED
    for items in ([timeout_item_100, crash_item_200], [crash_item_200, timeout_item_100]):
        res_patch_mixed = await verify_suggested_fix(
            runner=MultiItemRunner(items, top_failed=False, top_timed_out=True),
            request_id="patch-mixed-runner",
            room_id="room-mixed",
            language="python",
            original_code="orig",
            suggested_fix="patch",
            inputs=["100", "200", "400"],
            repeats=3,
            original_runs=legacy_orig_runs,
        )
        assert res_patch_mixed.verified is False
        assert res_patch_mixed.patch_runtime_ms is None
        assert res_patch_mixed.error_code == "EXECUTION_FAILED"
        assert "exit code 2" in (res_patch_mixed.reason or "").lower()

    # 5. StubMeasurementRunner predefined_runs with mixed [100 timeout, 200 compile_error] -> EXECUTION_FAILED
    stub_mixed = StubMeasurementRunner(
        code_overrides={
            "mixed_patch": {
                "predefined_runs": [
                    {
                        "input": "100",
                        "runtimes_ms": [0.0],
                        "output": "",
                        "exit_code": 124,
                        "failure_kind": "timeout",
                        "timed_out": True,
                        "failed": True,
                    },
                    {
                        "input": "200",
                        "runtimes_ms": [0.0],
                        "output": "",
                        "exit_code": 1,
                        "failure_kind": "compile_error",
                        "timed_out": False,
                        "failed": True,
                    },
                ]
            }
        }
    )
    res_stub_mixed = await verify_suggested_fix(
        runner=stub_mixed,
        request_id="patch-mixed-stub",
        room_id="room-mixed",
        language="cpp",
        original_code="orig",
        suggested_fix="mixed_patch",
        inputs=["100", "200", "400"],
        repeats=3,
        original_runs=legacy_orig_runs,
    )
    assert res_stub_mixed.verified is False
    assert res_stub_mixed.error_code == "EXECUTION_FAILED"
    assert "compile" in (res_stub_mixed.reason or "").lower()


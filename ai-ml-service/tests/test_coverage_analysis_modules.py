"""Unit tests targeting 100% line coverage for analysis and ML modules.

Covers edge branches in app/complexity.py, app/verification.py, app/slowdown.py,
app/diff.py, app/rules/patterns.py, app/failing_input.py, app/minimizer.py,
and app/sanitizer.py.
"""

import json
import math
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from fastapi import HTTPException

from app.complexity import MeasurementItem, fit_complexity_curve, map_growth_rate_to_complexity
from app.diff import diff_line_hashes, diff_modules_changed_lines
from app.failing_input import (
    Budget,
    FailingInputRequest,
    _extract_script,
    ai_inputs,
    edge_cases,
    failing_input,
    sandbox_batch,
)
from app.internal_runner import (
    ExecutionServiceUnavailableError,
    InternalMeasurementResult,
    MeasurementRunItem,
    RunBudgetExceededError,
)
from app.llm.client import (
    AIDisabledError,
    ConsentMissingError,
    LLMProviderError,
    LLMRateLimitError,
    LLMTimeoutError,
    RoomRateLimitedError,
)
from app.minimizer import minimize_failure
from app.rules.patterns import detect_slow_patterns, run_rule_based_analysis_with_ai_fallback
from app.sanitizer import extract_sanitizer_error_type, extract_sanitizer_line_number, parse_sanitizer_report
from app.slowdown import ChangedLineItem, SlowdownStore, detect_slowdown, generate_slowdown_explanation
from app.verification import compare_runtimes, verify_suggested_fix


# ============================================================================
# app/complexity.py
# ============================================================================

def test_complexity_edge_and_error_branches():
    assert map_growth_rate_to_complexity(4.0) == "O(2^n)"

    # Timeout detected inside measurements list
    res_to = fit_complexity_curve(
        [
            MeasurementItem(input_size=100, runtimes_ms=[10.0, 12.0]),
            MeasurementItem(input_size=200, runtimes_ms=[5500.0]),
        ],
        timed_out=True,
        timed_out_size=None,
    )
    assert res_to.timeout_at_size == 200
    assert res_to.can_estimate is False

    res_to_empty = fit_complexity_curve([], timed_out=True, timed_out_size=None)
    assert res_to_empty.can_estimate is False and "5000ms limit reached" in res_to_empty.message

    # Budget refusal, incomplete, and failure reasons
    assert fit_complexity_curve([], budget_refusal_reason="cap").can_estimate is False
    assert fit_complexity_curve([], incomplete_reason="partial").can_estimate is False
    assert fit_complexity_curve([], failure_reason="compile err").can_estimate is False

    # Negative/nan runtimes skipped, leaving < 3 points
    res_bad = fit_complexity_curve(
        [
            MeasurementItem(input_size=100, runtimes_ms=[-1.0, float("nan")]),
            MeasurementItem(input_size=200, runtimes_ms=[10.0]),
        ]
    )
    assert res_bad.can_estimate is False

    # Tiny/zero medians (< 1e-6) clamp to 0.001 ms and return O(1)
    res_zero = fit_complexity_curve(
        [
            MeasurementItem(input_size=10, runtimes_ms=[0.0]),
            MeasurementItem(input_size=20, runtimes_ms=[0.0]),
            MeasurementItem(input_size=40, runtimes_ms=[0.0]),
        ]
    )
    assert res_zero.estimated_complexity == "O(1)"

    # Empty valid_runtimes after clamping
    res_empty_rt = fit_complexity_curve(
        [
            MeasurementItem(input_size=10, runtimes_ms=[10.0]),
            MeasurementItem(input_size=20, runtimes_ms=[20.0]),
            MeasurementItem(input_size=40, runtimes_ms=[]),
            MeasurementItem(input_size=80, runtimes_ms=[80.0]),
        ]
    )
    assert res_empty_rt.can_estimate is True

    # Negative projected timeout (simulated via np.exp <= 0) and 0-rounded projected timeout
    with patch("app.complexity.np.exp", return_value=-5.0):
        res_neg_proj = fit_complexity_curve(
            [
                MeasurementItem(input_size=10, runtimes_ms=[10.0]),
                MeasurementItem(input_size=20, runtimes_ms=[20.0]),
                MeasurementItem(input_size=40, runtimes_ms=[40.0]),
            ]
        )
        assert res_neg_proj.projected_timeout_input_size == "limit not reached"

    with patch("app.complexity.np.exp", return_value=0.1):
        res_tiny_proj = fit_complexity_curve(
            [
                MeasurementItem(input_size=10, runtimes_ms=[10.0]),
                MeasurementItem(input_size=20, runtimes_ms=[20.0]),
                MeasurementItem(input_size=40, runtimes_ms=[40.0]),
            ]
        )
        assert res_tiny_proj.projected_timeout_input_size == "limit not reached"

    # OverflowError when computing projected_timeout fails and returns no estimate
    with patch("app.complexity.np.exp", side_effect=OverflowError("too big")):
        res_ov = fit_complexity_curve(
            [
                MeasurementItem(input_size=10, runtimes_ms=[10.0]),
                MeasurementItem(input_size=20, runtimes_ms=[20.0]),
                MeasurementItem(input_size=40, runtimes_ms=[40.0]),
            ]
        )
        assert res_ov.projected_timeout_input_size is None
        assert res_ov.can_estimate is False

    # np.polyfit raises exception
    with patch("app.complexity.np.polyfit", side_effect=RuntimeError("linalg fail")):
        res_exc = fit_complexity_curve(
            [
                MeasurementItem(input_size=10, runtimes_ms=[10.0]),
                MeasurementItem(input_size=20, runtimes_ms=[20.0]),
                MeasurementItem(input_size=40, runtimes_ms=[40.0]),
            ]
        )
        assert res_exc.can_estimate is False

    with patch("app.complexity.np.median", side_effect=[10.0, 20.0]):
        res_skip = fit_complexity_curve(
            [
                MeasurementItem(input_size=10, runtimes_ms=[10.0]),
                MeasurementItem(input_size=20, runtimes_ms=[20.0]),
                MeasurementItem(input_size=40, runtimes_ms=[float("nan")]),
            ]
        )
        assert res_skip.can_estimate is False


# ============================================================================
# app/verification.py
# ============================================================================

def test_verification_compare_runtimes_guards():
    assert compare_runtimes(float("nan"), 10.0)[0] is False
    assert compare_runtimes(10.0, -1.0)[0] is False
    assert compare_runtimes(0.0, 10.0)[0] is False


@pytest.mark.anyio
async def test_verify_suggested_fix_original_and_patch_error_paths():
    def _runner_raising(exc):
        r = MagicMock()
        r.run_measurement = AsyncMock(side_effect=exc)
        return r

    # Original execution exceptions
    for exc, expected_code in [
        (ExecutionServiceUnavailableError("down"), "ROOM_SERVICE_UNAVAILABLE"),
        (RunBudgetExceededError("cap"), "RUN_BUDGET_EXCEEDED"),
        (RuntimeError("boom"), "INTERNAL_ERROR"),
    ]:
        res = await verify_suggested_fix(_runner_raising(exc), "r1", "room", "python", "a", "b", ["10"], repeats=1)
        assert res.verified is False
        assert res.error_code == expected_code

    # Original incomplete / empty / >= 5000ms
    for orig_res, expected_code in [
        (InternalMeasurementResult(request_id="o1", purpose="measurement", timed_out=True, timed_out_size=10), "TIMEOUT"),
        (InternalMeasurementResult(request_id="o2", purpose="measurement", completed_runs=[MeasurementRunItem(input="10", runtimes_ms=[1.0], timed_out=True)]), "TIMEOUT"),
        (InternalMeasurementResult(request_id="o3", purpose="measurement", incomplete=True, incomplete_reason="cut"), "INCOMPLETE_MEASUREMENTS"),
        (InternalMeasurementResult(request_id="o4", purpose="measurement", completed_runs=[]), "INCOMPLETE_MEASUREMENTS"),
        (InternalMeasurementResult(request_id="o5", purpose="measurement", completed_runs=[MeasurementRunItem(input="10", runtimes_ms=[5500.0])]), "TIMEOUT"),
    ]:
        r = MagicMock()
        r.run_measurement = AsyncMock(return_value=orig_res)
        res = await verify_suggested_fix(r, "r1", "room", "python", "a", "b", ["10"], repeats=1)
        assert res.verified is False
        assert res.error_code == expected_code

    # Patch side exceptions & bad results (with valid original_runs supplied)
    valid_orig = [MeasurementRunItem(input="10", runtimes_ms=[100.0], output="ok\n")]
    for exc, expected_code in [
        (ExecutionServiceUnavailableError("down"), "ROOM_SERVICE_UNAVAILABLE"),
        (RunBudgetExceededError("cap"), "RUN_BUDGET_EXCEEDED"),
        (RuntimeError("boom"), "INTERNAL_ERROR"),
    ]:
        res = await verify_suggested_fix(
            _runner_raising(exc), "r1", "room", "python", "a", "b", ["10"], repeats=1, original_runs=valid_orig
        )
        assert res.verified is False
        assert res.error_code == expected_code

    for patch_res, expected_code in [
        (InternalMeasurementResult(request_id="p1", purpose="measurement", incomplete=True, incomplete_reason="short"), "INCOMPLETE_MEASUREMENTS"),
        (InternalMeasurementResult(request_id="p2", purpose="measurement", completed_runs=[]), "INCOMPLETE_MEASUREMENTS"),
        (InternalMeasurementResult(request_id="p3", purpose="measurement", completed_runs=[MeasurementRunItem(input="99", runtimes_ms=[5.0])]), "INCOMPLETE_MEASUREMENTS"),
        (InternalMeasurementResult(request_id="p4", purpose="measurement", completed_runs=[MeasurementRunItem(input="10", runtimes_ms=[5100.0])]), "TIMEOUT"),
    ]:
        r = MagicMock()
        r.run_measurement = AsyncMock(return_value=patch_res)
        res = await verify_suggested_fix(
            r, "r1", "room", "python", "a", "b", ["10"], repeats=1, original_runs=valid_orig
        )
        assert res.verified is False
        assert res.error_code == expected_code

    r_ge5s = MagicMock()
    r_ge5s.run_measurement = AsyncMock(return_value=InternalMeasurementResult(
        request_id="o-5s", purpose="measurement",
        completed_runs=[MeasurementRunItem(input="10", runtimes_ms=[5000.0])],
    ))
    assert (await verify_suggested_fix(r_ge5s, "r1", "room", "python", "a", "b", ["10"], repeats=1)).error_code == "TIMEOUT"


# ============================================================================
# app/slowdown.py & app/diff.py
# ============================================================================

def test_slowdown_store_and_diff_edge_cases():
    store = SlowdownStore(max_history_per_hash=2)
    with pytest.raises(ValueError):
        from app.slowdown import SlowdownAnalysisRequest, SlowdownCurrentRun
        SlowdownAnalysisRequest(
            request_id="r", room_id="   ", analysis_id="a",
            request_type="slowdown", language="python",
            input_hash="a" * 64,
            current_run=SlowdownCurrentRun(execution_time_ms=1.0, peak_memory_mb=1.0, code="x=1"),
        )

    store.record_measurement("r1", "h1", execution_time_ms=10.0, peak_memory_mb=1.0)
    store.record_measurement("r1", "h1", execution_time_ms=11.0, peak_memory_mb=1.0)
    store.record_measurement("r1", "h1", execution_time_ms=12.0, peak_memory_mb=1.0)
    assert len(store.get_history("r1", "h1")) == 2
    if hasattr(store, "get_last_normal_module_hashes"):
        assert store.get_last_normal_module_hashes("r1", "missing") is None
    store.record_normal_line_hashes("r1", "h1", ["abc"])
    store.clear_room("r1")
    assert store.get_history("r1", "h1") == []

    # Invalid float override + z_threshold alias + invalid timestamp
    from app.slowdown import _validate_float_override
    with pytest.raises(HTTPException) as exc_ov:
        _validate_float_override("not-a-float", "factor_threshold", 1.0)
    assert exc_ov.value.status_code == 422

    store2 = SlowdownStore(max_history_per_hash=5)
    store2.record_measurement("r2", "h2", execution_time_ms=10.0, peak_memory_mb=1.0)
    store2.record_measurement("r2", "h2", execution_time_ms=10.0, peak_memory_mb=1.0)
    store2.record_measurement("r2", "h2", execution_time_ms=10.0, peak_memory_mb=1.0)
    res = detect_slowdown(
        room_id="r2",
        input_hash="h2",
        execution_time_ms=100.0,
        peak_memory_mb=1.0,
        code="x = 1",
        z_threshold=2.0,
        store=store2,
    )
    assert res["is_slowdown"] is True

    # Diff edge cases: both empty, and diff_modules with removed line
    empty_diff = diff_line_hashes([], "")
    assert empty_diff.comparison_available is True and empty_diff.changed_lines == []

    from app.diff import compute_line_hashes
    mod_diff = diff_modules_changed_lines(
        previous_module_hashes={"a.py": compute_line_hashes("x = 1\ny = 2\n")},
        current_modules={"a.py": "x = 1\n"},
    )
    assert mod_diff.removed_lines_count == 1
    assert "removed across modules" in (mod_diff.comparison_note or "")


@pytest.mark.anyio
async def test_generate_slowdown_explanation_all_gates_and_errors():
    import inspect
    kwargs = dict(
        room_id="room-slw",
        code="x = 1",
        language="python",
        execution_time_ms=1000.0,
        baseline_median_ms=100.0,
        slowdown_factor=10.0,
    )
    if "changed_lines" in inspect.signature(generate_slowdown_explanation).parameters:
        kwargs["changed_lines"] = [ChangedLineItem(line=1, module_id="main.py")]
    assert (await generate_slowdown_explanation(**kwargs, consent=False, ai_enabled=True)).error_code == "CONSENT_MISSING"
    assert (await generate_slowdown_explanation(**kwargs, consent=True, ai_enabled=False)).error_code == "AI_DISABLED"

    with patch("app.slowdown.get_total_usage", return_value={"cost_cap_reached": True}):
        assert (await generate_slowdown_explanation(**kwargs, consent=True, ai_enabled=True)).error_code == "COST_CAP_REACHED"

    with patch("app.slowdown.get_room_rate_limiter") as mock_lim:
        mock_lim.return_value.check_and_reserve.return_value = False
        assert (await generate_slowdown_explanation(**kwargs, consent=True, ai_enabled=True)).error_code == "ROOM_RATE_LIMITED"

    for exc, expected in [
        (RoomRateLimitedError(), "ROOM_RATE_LIMITED"),
        (ConsentMissingError(), "CONSENT_MISSING"),
        (AIDisabledError(), "AI_DISABLED"),
        (LLMTimeoutError(), "PROVIDER_TIMEOUT"),
        (LLMRateLimitError(), "RATE_LIMITED_PROVIDER"),
        (LLMProviderError("weird", code="UNKNOWN_XYZ"), "PROVIDER_ERROR"),
        (RuntimeError("unexpected"), "PROVIDER_ERROR"),
    ]:
        with patch("app.slowdown.call_llm_with_consent", AsyncMock(side_effect=exc)):
            step = await generate_slowdown_explanation(**kwargs, consent=True, ai_enabled=True)
            assert step.status == "skipped"
            assert step.error_code == expected


# ============================================================================
# app/rules/patterns.py
# ============================================================================

@pytest.mark.anyio
async def test_rules_do_while_and_python_string_concat_variants():
    cpp_do_while = """
    for (int i = 0; i < n; i++) {
        do {
            x += 1;
        } while (x < 10);
    }
    do {
        y++;
    } while (y < 5);
    """
    findings = detect_slow_patterns(cpp_do_while, language="cpp")
    assert any(f["pattern"] == "nested_loops" for f in findings)

    cpp_lin = """
    for (int i = 0; i < n; i++) {
        if (std::find(v.begin(), v.end(), i) != v.end()) {}
    }
    """
    assert any(f["pattern"] == "linear_search_in_loop" for f in detect_slow_patterns(cpp_lin, language="cpp"))

    py_str = """
def build(items):
    s = str(0)
    out = ""
    for x in items:
        s = ",".join([x]) + s
        out = out + "a"
        out += ",".join([x])
        s = s + "!"
    return out + s
"""
    py_findings = detect_slow_patterns(py_str, language="python")
    assert any(f["pattern"] == "repeated_string_concat" for f in py_findings)

    # Unbraced outer loop with braced inner loop (patterns.py line 201) + nested string target_id concat (line 346)
    unbraced_cpp = "for (int i=0; i<n; i++) for (int j=0; j<n; j++) { x++; }"
    assert any(f["pattern"] == "nested_loops" for f in detect_slow_patterns(unbraced_cpp, language="cpp"))
    py_var_str = """
def build(items, other_var):
    message = "start"
    for x in items:
        message += other_var
    return message
"""
    assert any(f["pattern"] == "repeated_string_concat" for f in detect_slow_patterns(py_var_str, language="python"))

    res = await run_rule_based_analysis_with_ai_fallback(
        code=py_str, language="python", consent=False, ai_enabled=True, room_id="r-rules", rules_first=True
    )
    assert res["slow_patterns"]
    # rules_first=False bypasses slow pattern rules (patterns.py line 423)
    res_no_rules = await run_rule_based_analysis_with_ai_fallback(
        code=py_str, language="python", consent=False, ai_enabled=True, room_id="r-rules2", rules_first=False
    )
    assert res_no_rules["ai_step"]["error_code"] == "CONSENT_MISSING"

    with patch("app.chain.answer", AsyncMock(return_value=SimpleNamespace(rule_findings=None, ai_step={"status": "skipped"}))):
        res_none_rf = await run_rule_based_analysis_with_ai_fallback(
            code=py_str, language="python", consent=False, ai_enabled=True, room_id="r-rules3", rules_first=True
        )
        assert res_none_rf["slow_patterns"]


# ============================================================================
# app/sanitizer.py
# ============================================================================

def test_sanitizer_edge_cases():
    assert extract_sanitizer_error_type("") is None
    assert extract_sanitizer_error_type("runtime error: load of misaligned address: 0x1") == "load-of-misaligned-address"
    assert extract_sanitizer_line_number("") is None
    with patch("app.sanitizer.int", side_effect=ValueError("bad")):
        assert extract_sanitizer_line_number("main.cpp:12") is None

    rep_sigsegv = parse_sanitizer_report("ERROR: Program received signal SIGSEGV, Segmentation fault", exit_code=None)
    assert "Segmentation fault" in rep_sigsegv.summary

    rep_other = parse_sanitizer_report("ERROR: unknown fatal termination", exit_code=None)
    assert rep_other.summary == "Process terminated without sanitizer diagnostics."


# ============================================================================
# app/failing_input.py & app/minimizer.py
# ============================================================================

@pytest.mark.anyio
async def test_failing_input_sandbox_batch_ai_inputs_and_minimizer_edges(monkeypatch):
    b = Budget()
    b.remaining = 2
    assert b.can_run(5) is False
    assert b.exhausted is True

    assert _extract_script(None) is None
    assert _extract_script("x" * 5000) is None

    payload = FailingInputRequest(
        request_id="fi-cov-1",
        room_id="roomFiCov0123456789012",
        analysis_id="an-fi-cov",
        request_type="failing_input",
        language="python",
        code="print(input())",
        consent=False,
        ai_enabled=True,
    )
    assert "Budget" in str(Budget.__name__)
    assert (await ai_inputs(payload, Budget()))[1].error_code == "CONSENT_MISSING"
    payload.consent = True
    payload.ai_enabled = False
    assert (await ai_inputs(payload, Budget()))[1].error_code == "AI_DISABLED"
    payload.ai_enabled = True
    b_zero = Budget()
    b_zero.remaining = 0
    assert (await ai_inputs(payload, b_zero))[0] == []

    # sandbox_batch error branches
    monkeypatch.delenv("INTERNAL_API_TOKEN", raising=False)
    with pytest.raises(HTTPException) as e503:
        await sandbox_batch(payload, Budget(), "print(1)", ["1"])
    assert e503.value.status_code == 503

    monkeypatch.setenv("INTERNAL_API_TOKEN", "tok")
    assert await sandbox_batch(payload, b_zero, "print(1)", ["1"]) == ([], True)

    # HTTP error from AsyncClient
    with patch("app.failing_input.httpx.AsyncClient") as mock_cli:
        mock_cli.return_value.__aenter__.return_value.post = AsyncMock(side_effect=httpx.ConnectError("refused"))
        with pytest.raises(HTTPException) as e502:
            await sandbox_batch(payload, Budget(), "print(1)", ["1"])
        assert e502.value.status_code == 502

    # Non-dict JSON, non-200 status, mismatched request_id, wrong batch_results length, invalid record
    async def _fake_batch_resp(status_code, json_data):
        resp = MagicMock()
        resp.status_code = status_code
        resp.json.return_value = json_data
        with patch("app.failing_input.httpx.AsyncClient") as mc:
            mc.return_value.__aenter__.return_value.post = AsyncMock(return_value=resp)
            return await sandbox_batch(payload, Budget(), "print(1)", ["1"], expected=["1"])

    for bad_sc, bad_json in [
        (200, ["not-a-dict"]),
        (500, {"error": "fail"}),
        (200, {"request_id": "wrong-id", "batch_results": []}),
    ]:
        with pytest.raises(HTTPException):
            await _fake_batch_resp(bad_sc, bad_json)

    # Check invalid batch_results length & invalid item status using real uuid match
    with patch("app.failing_input.uuid.uuid4", return_value="fixed-uuid"):
        with pytest.raises(HTTPException):
            await _fake_batch_resp(200, {"request_id": "fixed-uuid", "batch_results": []})
        with pytest.raises(HTTPException):
            await _fake_batch_resp(200, {"request_id": "fixed-uuid", "batch_results": [{"input": "1", "status": "bogus"}]})

        # Deadline already expired after valid response
        b_dl = Budget()
        b_dl.deadline = time.monotonic() + 100.0
        with patch("app.failing_input.httpx.AsyncClient") as mc:
            resp_ok = MagicMock(status_code=200)
            resp_ok.json.return_value = {"request_id": "fixed-uuid", "batch_results": [{"input": "1", "status": "pass"}]}
            mc.return_value.__aenter__.return_value.post = AsyncMock(return_value=resp_ok)
            with patch("app.failing_input.time.monotonic", side_effect=[b_dl.deadline - 10, b_dl.deadline + 1]):
                _, exh = await sandbox_batch(payload, b_dl, "print(1)", ["1"])
                assert exh is True

    # ai_inputs: chain error / non-pass script / invalid JSON / non-list JSON
    with patch("app.failing_input.chain.answer", AsyncMock(return_value=SimpleNamespace(ai_step={"status": "ok"}, answer="print('[1]')"))):
        with patch("app.failing_input.sandbox_batch", AsyncMock(return_value=([{"status": "crash"}], False))):
            assert (await ai_inputs(payload, Budget()))[0] == []
        with patch("app.failing_input.sandbox_batch", AsyncMock(return_value=([{"status": "pass", "stdout": "not json"}], False))):
            assert (await ai_inputs(payload, Budget()))[0] == []
        with patch("app.failing_input.sandbox_batch", AsyncMock(return_value=([{"status": "pass", "stdout": '{"a": 1}'}], False))):
            assert (await ai_inputs(payload, Budget()))[0] == []

    with patch("app.failing_input.chain.answer", AsyncMock(return_value=SimpleNamespace(ai_step={"status": "ok"}, answer=""))):
        assert (await ai_inputs(payload, Budget()))[1].error_code == "PROVIDER_ERROR"

    # Minimizer edge cases: max_batches=1 with reference, truncated/no valid positions, budget exhausted
    pl_ref = FailingInputRequest(
        request_id="min-1", room_id="roomMin012345678901234", analysis_id="an-min",
        request_type="failing_input", language="python", code="print(input())",
        reference_solution="print(input())", consent=False, ai_enabled=True,
    )
    res_min_lim = await minimize_failure(
        pl_ref, Budget(), original_input="1 2 3", failure_type="wrong_output",
        expected_output="1", actual_output="2", max_rounds=3, max_batches=1, reference_used=True,
    )
    assert res_min_lim.status == "budget_exhausted"

    # Reference returns all crashes (no valid_positions) + budget=0 stop
    with patch("app.failing_input.sandbox_batch", AsyncMock(side_effect=[
        ([{"input": "2 3", "status": "crash"}], False),
        ([{"input": "1 3", "status": "crash"}], True),
    ])):
        res_noval = await minimize_failure(
            pl_ref, Budget(), original_input="1 2 3", failure_type="wrong_output",
            expected_output="1", actual_output="2", max_rounds=2, max_batches=10, reference_used=True,
        )
        assert res_noval.status == "budget_exhausted"

    # Candidate returns output_truncated and wrong_output mismatch, then batch_size==0 via budget=0 mid-loop
    b_one = Budget()
    b_one.remaining = 1
    with patch("app.failing_input.sandbox_batch", AsyncMock(return_value=([
        {"input": "1", "status": "crash", "output_truncated": True},
        {"input": "2", "status": "wrong_output", "stdout": "bad"},
    ], False))):
        res_trunc = await minimize_failure(
            payload, b_one, original_input="1 2 3 4", failure_type="crash",
            expected_output=None, actual_output=None, max_rounds=2, max_batches=5, reference_used=False,
        )
        assert res_trunc.status == "budget_exhausted"

    # Exercise max_batches exhausted while proposed still has candidates (line 168) + budget exhausted mid-loop (line 100-101)
    with patch("app.failing_input.sandbox_batch", AsyncMock(return_value=([{"input": "2 3", "status": "pass"}], False))):
        res_bmax = await minimize_failure(
            payload, Budget(), original_input="1 2 3 4", failure_type="crash",
            expected_output=None, actual_output=None, max_rounds=2, max_batches=1, reference_used=False,
        )
        assert res_bmax.status == "budget_exhausted"

    # budget.exhausted=True mid-loop (lines 100-101)
    b_exh = Budget()
    b_exh.exhausted = True
    res_exh_mid = await minimize_failure(
        payload, b_exh, original_input="1 2 3 4", failure_type="crash",
        expected_output=None, actual_output=None, max_rounds=2, max_batches=5, reference_used=False,
    )
    assert res_exh_mid.status == "budget_exhausted"

    # failing_input endpoint branch: failure found when budget already exhausted (line 374)
    req_obj = MagicMock()
    req_obj.state = SimpleNamespace()
    resp_obj = MagicMock()
    resp_obj.headers = {}
    payload.code = "x = input().split()"
    payload.consent = False
    async def _fake_exhausting_batch(p, b, c, inp, **kw):
        b.remaining = 0
        b.exhausted = False
        return [{"input": "1 2 3", "status": "crash", "exit_code": 1}], False
    with patch("app.failing_input.sandbox_batch", side_effect=_fake_exhausting_batch):
        fi_res = await failing_input(payload, req_obj, resp_obj)
        assert fi_res.minimization_status == "budget_exhausted"

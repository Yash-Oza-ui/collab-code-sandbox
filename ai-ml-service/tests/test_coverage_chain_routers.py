"""Unit tests targeting 100% line coverage for chain, LLM, runner, and router modules.

Covers edge branches in app/llm/client.py, app/llm/explainer.py, app/chain.py,
app/internal_runner.py, app/routers/explain.py, and app/routers/analyses.py.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from fastapi.testclient import TestClient

import app.chain as chain
from app.chain import (
    ChainRequest,
    _build_default_prompt,
    _enforce_prompt_size,
    answer,
    query_local_model,
    set_local_model_runner,
)
from app.complexity import ComplexityFitResult, MeasurementItem
from app.config import settings
from app.internal_runner import (
    ExecutionServiceUnavailableError,
    HttpInternalRunClient,
    InternalMeasurementResult,
    MeasurementRunItem,
    RunBudgetExceededError,
    StubMeasurementRunner,
    _build_measurement_result_from_runs,
    get_measurement_runner,
    resolve_measurement_failure_reason,
    set_measurement_runner,
)
from app.llm.client import (
    AIDisabledError,
    ConsentMissingError,
    LLMClient,
    RoomRateLimitedError,
)
from app.llm.explainer import (
    call_llm_api,
    enforce_sentence_limit,
    generate_explanation,
    parse_crash_explanation_output,
    split_sentences,
)
from app.main import app
from app.routers.analyses import (
    ComplexityRequest,
    _extract_probe_runtimes,
    _inspect_completed_runs,
    _maybe_scale_measurements_above_startup_noise,
    _measurement_result_to_orig_error,
    estimate_complexity_from_measurements,
)


client = TestClient(app)


# ============================================================================
# app/llm/client.py & app/llm/explainer.py
# ============================================================================

@pytest.mark.anyio
async def test_llm_client_response_parsing_edge_cases():
    err = RoomRateLimitedError()
    assert err.code == "ROOM_RATE_LIMITED" and err.status_code == 429

    llm = LLMClient()
    with patch.object(settings, "LLM_API_KEY", "test-key"), patch.object(settings, "LLM_MODEL", "gemini-3.6-flash"):
        # Empty candidates, missing parts, non-dict usageMetadata
        for bad_json in [
            {"candidates": []},
            {"candidates": [{"content": {"parts": []}}]},
        ]:
            resp = MagicMock(status_code=200)
            resp.json.return_value = bad_json
            with patch("app.llm.client.httpx.AsyncClient") as mc:
                mc.return_value.__aenter__.return_value.post = AsyncMock(return_value=resp)
                with pytest.raises(Exception):
                    await llm._execute_complete(
                        "hi", None, None, None, None, "r1", MagicMock(), max_tokens=None
                    )

        resp_ok_gem = MagicMock(status_code=200)
        resp_ok_gem.json.return_value = {
            "candidates": [{"content": {"parts": [{"text": "ok"}]}}],
            "usageMetadata": "not-a-dict",
        }
        with patch("app.llm.client.httpx.AsyncClient") as mc:
            mc.return_value.__aenter__.return_value.post = AsyncMock(return_value=resp_ok_gem)
            out = await llm._execute_complete("hi", None, None, None, None, "r1", MagicMock(), max_tokens=None)
            assert out == "ok"

    # OpenAI branch: empty choices and non-dict usage
    with patch.object(settings, "LLM_API_KEY", "test-key"), patch.object(settings, "LLM_MODEL", "gpt-4o-mini"):
        resp_empty = MagicMock(status_code=200)
        resp_empty.json.return_value = {"choices": []}
        with patch("app.llm.client.httpx.AsyncClient") as mc:
            mc.return_value.__aenter__.return_value.post = AsyncMock(return_value=resp_empty)
            with pytest.raises(Exception):
                await llm._execute_complete("hi", None, None, None, None, "r1", MagicMock(), max_tokens=64)

        resp_ok_oai = MagicMock(status_code=200)
        resp_ok_oai.json.return_value = {"choices": [{"message": {"content": "hello"}}], "usage": "bad"}
        with patch("app.llm.client.httpx.AsyncClient") as mc:
            mc.return_value.__aenter__.return_value.post = AsyncMock(return_value=resp_ok_oai)
            out = await llm._execute_complete("hi", None, None, None, None, "r1", MagicMock(), max_tokens=64)
            assert out == "hello"


@pytest.mark.anyio
async def test_llm_explainer_helpers_and_reraise_paths():
    assert split_sentences("   ") == []
    assert enforce_sentence_limit("") == ""
    assert enforce_sentence_limit("One. Two. Three without period! Four.") == "One. Two. Three without period!"
    assert enforce_sentence_limit("One. Two. Three without period Four.", max_sentences=2) == "One. Two."
    # Trigger line 60 (missing trailing punctuation after slicing)
    with patch("app.llm.explainer.split_sentences", return_value=["One", "Two", "Three", "Four"]):
        assert enforce_sentence_limit("x", max_sentences=2) == "One Two."

    assert parse_crash_explanation_output("") == ("", None)
    assert "buffer" in parse_crash_explanation_output("Out of bounds.", error_type="heap-buffer-read")[1].lower()
    assert "operand" in parse_crash_explanation_output("Overflow.", error_type="signed-integer-overflow", line_number=None)[1].lower()
    assert "line 7" in parse_crash_explanation_output("Bad access.", line_number=7, error_type="heap-buffer-read")[1]
    assert "line 9" in parse_crash_explanation_output("Crashed.", line_number=9, error_type="unknown")[1]
    assert "Verify pointer" in parse_crash_explanation_output("Crashed.", line_number=None, error_type="unknown")[1]

    with patch("app.chain.ChainRequest", MagicMock()), patch("app.chain.answer", AsyncMock(return_value=SimpleNamespace(answer="ok-ans"))):
        assert await call_llm_api("prompt", consent=True, ai_enabled=True) == "ok-ans"

    for code, exc_cls in [
        ("CONSENT_MISSING", ConsentMissingError),
        ("AI_DISABLED", AIDisabledError),
        ("COST_CAP_REACHED", Exception),
        ("ROOM_RATE_LIMITED", RoomRateLimitedError),
    ]:
        with patch("app.chain.answer", AsyncMock(return_value=SimpleNamespace(status="skipped", error_code=code, answer=None))):
            with pytest.raises(exc_cls):
                await generate_explanation("python", consent=True, ai_enabled=True, code="x=1")


# ============================================================================
# app/chain.py
# ============================================================================

@pytest.mark.anyio
async def test_chain_local_model_prompts_evaluators_and_error_catches():
    # Sync and awaitable local runners + exception fallback
    set_local_model_runner(lambda p, ctx: "sync-local")
    assert await query_local_model("p") == "sync-local"

    async def _coro():
        return "awaitable-local"
    set_local_model_runner(lambda p, ctx: _coro())
    assert await query_local_model("p") == "awaitable-local"

    def _boom(p, ctx):
        raise RuntimeError("local crash")
    set_local_model_runner(_boom)
    assert await query_local_model("p") is None
    set_local_model_runner(None)

    with patch.object(settings, "LOCAL_MODEL_ENABLED", True), patch.object(settings, "LOCAL_MODEL_URL", "http://localhost:11434"):
        assert await query_local_model("p") is None

    # _build_default_prompt across all request types
    assert _build_default_prompt(ChainRequest(request_type="complexity", code="x=1", prompt="custom")) == "custom"
    assert "JSON array" in _build_default_prompt(ChainRequest(request_type="failing_input", code="x=1", pre_sliced=False))
    assert "JSON array" in _build_default_prompt(ChainRequest(request_type="failing_input", code="x=1", pre_sliced=True))
    long_c = "\n".join(f"int x{i} = {i};" for i in range(50))
    assert "Summary" in _build_default_prompt(
        ChainRequest(request_type="crash_explanation", code=long_c, language="c", pre_sliced=True, sanitizer_summary="Summary")
    )
    assert "Summary" in _build_default_prompt(
        ChainRequest(request_type="crash_explanation", code=long_c, language="c", pre_sliced=False, error_line=5, sanitizer_summary="Summary")
    )
    assert "Summary" in _build_default_prompt(
        ChainRequest(request_type="crash_explanation", code=long_c, language="c", pre_sliced=False, error_line=999, sanitizer_summary="Summary")
    )
    assert "Summary" in _build_default_prompt(
        ChainRequest(request_type="crash_explanation", code="int a=1;", language="c", pre_sliced=False, sanitizer_summary="Summary")
    )
    assert "python" in _build_default_prompt(
        ChainRequest(request_type="explain", code=long_c, language="python", pre_sliced=True)
    ).lower()
    assert "python" in _build_default_prompt(
        ChainRequest(request_type="explain", code="x=1", language="python", pre_sliced=False, error_output="line 1")
    ).lower()
    assert "Analyze" in _build_default_prompt(ChainRequest(request_type="other", code="x=1", language="python"))

    assert _enforce_prompt_size("too long", ChainRequest(request_type="explain", code=""), max_prompt_length=3) is None

    # Stage 2 rule_evaluator (awaitable), Stage 3 local crash_explanation, and prompt_builder
    async def _async_rule():
        return "rule-ans"
    res_rule = await answer(ChainRequest(
        request_type="complexity", code="def f(:\n  pass", language="python",
        room_id="r-ch", rule_evaluator=lambda: _async_rule(),
    ))
    assert res_rule.stage == "rules" and res_rule.answer == "rule-ans"

    # Parse error inside detect_slow_patterns
    with patch("app.chain.detect_slow_patterns", side_effect=RuntimeError("ast fail")):
        set_local_model_runner(lambda p, ctx: "Crash explanation. Fix: check line 1.")
        try:
            res_loc = await answer(ChainRequest(
                request_type="crash_explanation", code="int main(){}", language="c",
                room_id="r-ch2", consent=True, ai_enabled=True, prompt_builder=lambda: "prompt",
            ))
            assert res_loc.stage == "local_model"
        finally:
            set_local_model_runner(None)

    # Async ai_fallback + ConsentMissing/AIDisabled/RoomRateLimited exceptions + trailing return
    async def _async_fb():
        return "fb-ok"
    res_fb = await answer(ChainRequest(
        request_type="complexity", code="x=1", language="python", room_id="r-fb",
        consent=True, ai_enabled=True, rules_first=False, ai_fallback=_async_fb,
    ))
    assert res_fb.stage == "paid_model" and res_fb.answer == "fb-ok"

    # Non-callable awaitable ai_fallback (line 857)
    res_fb2 = await answer(ChainRequest(
        request_type="complexity", code="x=1", language="python", room_id="r-fb2",
        consent=True, ai_enabled=True, rules_first=False, ai_fallback=_async_fb(),
    ))
    assert res_fb2.stage == "paid_model" and res_fb2.answer == "fb-ok"

    for exc, err_code in [
        (ConsentMissingError(), "CONSENT_MISSING"),
        (AIDisabledError(), "AI_DISABLED"),
        (RoomRateLimitedError(), "ROOM_RATE_LIMITED"),
    ]:
        with patch("app.chain.call_llm_with_consent", AsyncMock(side_effect=exc)):
            res_err = await answer(ChainRequest(
                request_type="complexity", code="x=1", language="python", room_id="r-err",
                consent=True, ai_enabled=True, rules_first=False,
            ))
            assert res_err.error_code == err_code

    # Reraise path in chain.answer (line 1078) + short explain prompt (line 311)
    assert "x=1" in _build_default_prompt(ChainRequest(request_type="explain", code="x=1", language="python", pre_sliced=True))
    with patch("app.chain.call_llm_with_consent", AsyncMock(side_effect=RuntimeError("boom"))):
        with pytest.raises(RuntimeError):
            await answer(ChainRequest(
                request_type="explain", code="x=1", language="python",
                room_id="r-rr", consent=True, ai_enabled=True, reraise_ai_errors=True,
            ))


# ============================================================================
# app/internal_runner.py
# ============================================================================

@pytest.mark.anyio
async def test_internal_runner_http_and_helper_branches():
    rbe = RunBudgetExceededError("cap", retry_after_seconds=10)
    assert rbe.code == "RUN_BUDGET_EXCEEDED"

    res_pts = InternalMeasurementResult(
        request_id="req-pts", purpose="measurement",
        measurements=[
            MeasurementItem(input_size=10, runtimes_ms=[1.0]),
            MeasurementItem(input_size=20, runtimes_ms=[2.0]),
            MeasurementItem(input_size=40, runtimes_ms=[4.0]),
        ],
    )
    assert res_pts.can_estimate is True

    assert resolve_measurement_failure_reason({}) == "Execution failed during measurement."
    built = _build_measurement_result_from_runs(
        request_id="req-1",
        completed_runs_raw=[{"input": "bad", "runtimes_ms": [1.0], "output": None, "stdout": "hi\n"}],
        inputs=["bad", "20"],
        repeats=2,
    )
    assert built.incomplete is True
    assert built.completed_runs[0].output == "hi\n"

    from app.internal_runner import MeasurementRunner
    assert await MeasurementRunner.run_measurement(StubMeasurementRunner(), "r0", "rm0", "python", "x", ["10"], 1) is None

    # StubMeasurementRunner with non-numeric input and noisy mode + to_uuid_string + non-JSON 503/422
    from app.internal_runner import to_uuid_string
    assert len(to_uuid_string("")) == 36
    noisy_stub = StubMeasurementRunner(growth_type="noisy", base_time_ms=1.0)
    noisy_res = await noisy_stub.run_measurement("rn", "room", "python", "pass", ["10"], repeats=2)
    assert len(noisy_res.completed_runs[0].runtimes_ms) == 2

    stub = StubMeasurementRunner(growth_type="linear", base_time_ms=1.0)
    stub_res = await stub.run_measurement("req-s", "room-s", "python", "pass", ["abc"], repeats=2)
    assert len(stub_res.completed_runs[0].runtimes_ms) == 2

    hc_bad = HttpInternalRunClient(base_url="http://exec.local", token="tok")
    for bad_sc in [503, 422]:
        def _bad_json_handler(req, _sc=bad_sc):
            return httpx.Response(_sc, text="plain error")
        orig_ac = httpx.AsyncClient
        with patch("app.internal_runner.httpx.AsyncClient", lambda **kw: orig_ac(transport=httpx.MockTransport(_bad_json_handler))):
            if bad_sc == 503:
                with pytest.raises(ExecutionServiceUnavailableError):
                    await hc_bad.run_measurement("r1", "room", "python", "pass", ["10"], repeats=1)
            else:
                res_422 = await hc_bad.run_measurement("r1", "room", "python", "pass", ["10"], repeats=1)
                assert res_422.incomplete is True

    # HttpInternalRunClient testing 429, 503, 422, 500, 200, and generic exception via httpx.MockTransport
    for sc, body in [
        (429, {"error": {"reason": "time", "retry_after_seconds": 12}}),
        (422, {"error": {"code": "INVALID_REQUEST", "message": "bad"}}),
        (200, {"completed_runs": [{"input": "10", "runtimes_ms": [2.0], "stdout": "ok"}]}),
    ]:
        def _handler(req, _sc=sc, _body=body):
            return httpx.Response(_sc, json=_body)

        hc = HttpInternalRunClient(base_url="http://exec.local", token="tok")
        orig_async_client = httpx.AsyncClient
        with patch("app.internal_runner.httpx.AsyncClient", lambda **kw: orig_async_client(transport=httpx.MockTransport(_handler))):
            out = await hc.run_measurement("r1", "room", "python", "pass", ["10"], repeats=1)
            assert out.request_id == "r1"

    for sc in [503, 500]:
        def _err_handler(req, _sc=sc):
            return httpx.Response(_sc, json={"error": {"message": "down"}})

        hc = HttpInternalRunClient(base_url="http://exec.local")
        orig_async_client = httpx.AsyncClient
        with patch("app.internal_runner.httpx.AsyncClient", lambda **kw: orig_async_client(transport=httpx.MockTransport(_err_handler))):
            with pytest.raises(ExecutionServiceUnavailableError):
                await hc.run_measurement("r1", "room", "python", "pass", ["10"], repeats=1)

    hc = HttpInternalRunClient(base_url="http://exec.local")
    with patch("app.internal_runner.httpx.AsyncClient") as mc:
        mc.return_value.__aenter__.return_value.post = AsyncMock(side_effect=RuntimeError("unexpected"))
        with pytest.raises(ExecutionServiceUnavailableError):
            await hc.run_measurement("r1", "room", "python", "pass", ["10"], repeats=1)

    # get_measurement_runner factory branches
    prev = get_measurement_runner()
    try:
        set_measurement_runner(None)
        with patch.object(settings, "USE_STUB_RUNNER", True):
            assert isinstance(get_measurement_runner(), StubMeasurementRunner)
        set_measurement_runner(None)
        with patch.object(settings, "USE_STUB_RUNNER", False):
            assert isinstance(get_measurement_runner(), HttpInternalRunClient)
    finally:
        set_measurement_runner(prev)


# ============================================================================
# app/routers/explain.py & app/routers/analyses.py
# ============================================================================

def test_routers_explain_and_analyses_edge_branches():
    # explain.py: rule_findings is None fallback + unexpected Exception -> 502
    with patch("app.routers.explain.chain.answer", AsyncMock(return_value=SimpleNamespace(
        rule_findings=None, answer="Short reason.", ai_step={"status": "ok", "suggested_fix": "Short reason."}
    ))):
        r_ok = client.post("/v1/explain", json={
            "request_id": "exp-cov-1", "room_id": "r-exp", "language": "python",
            "code": "x = 1", "exit_code": 1, "execution_time_ms": 10.0, "peak_memory_mb": 4.0,
            "consent": True, "ai_enabled": True,
        })
        assert r_ok.status_code == 200

    with patch("app.routers.explain.chain.answer", AsyncMock(side_effect=RuntimeError("boom"))):
        r_502 = client.post("/v1/explain", json={
            "request_id": "exp-cov-2", "room_id": "r-exp", "language": "python",
            "code": "x = 1", "exit_code": 1, "execution_time_ms": 10.0, "peak_memory_mb": 4.0,
            "consent": True, "ai_enabled": True,
        })
        assert r_502.status_code == 502
        assert r_502.json()["error"]["code"] == "PROVIDER_ERROR"

    # analyses.py: estimate_complexity helper + /analyses/usage?room_id=...
    est = estimate_complexity_from_measurements([
        MeasurementItem(input_size=10, runtimes_ms=[10.0]),
        MeasurementItem(input_size=20, runtimes_ms=[20.0]),
        MeasurementItem(input_size=40, runtimes_ms=[40.0]),
    ])
    assert est["estimated_complexity"] == "O(n)"

    r_usage = client.get("/v1/analyses/usage", params={"room_id": "r-exp"})
    assert r_usage.status_code == 200

    # _inspect_completed_runs non-int input timeout + _measurement_result_to_orig_error branches
    f_flag, _, to_flag, to_sz = _inspect_completed_runs([
        MeasurementRunItem(input="non-int", runtimes_ms=[1.0], timed_out=True)
    ])
    assert to_flag is True and to_sz is None and f_flag is False

    assert _measurement_result_to_orig_error(
        InternalMeasurementResult(request_id="m1", purpose="measurement", refused=True, refusal_code="RUN_BUDGET_EXCEEDED"), ["10"]
    ).error_code == "RUN_BUDGET_EXCEEDED"
    assert _measurement_result_to_orig_error(
        InternalMeasurementResult(request_id="m2", purpose="measurement", timed_out=True), ["10"]
    ).error_code == "TIMEOUT"
    assert _measurement_result_to_orig_error(
        InternalMeasurementResult(request_id="m3", purpose="measurement", incomplete=True), ["10"]
    ).error_code == "INCOMPLETE_MEASUREMENTS"

    # _extract_probe_runtimes failure branches
    assert _extract_probe_runtimes(InternalMeasurementResult(request_id="p0", purpose="measurement", failed=True))[0] is True
    assert _extract_probe_runtimes(
        InternalMeasurementResult(request_id="p1", purpose="measurement", completed_runs=[MeasurementRunItem(input="10", runtimes_ms=[1.0], failed=True)])
    )[0] is True

    # Complexity endpoint verification orig_error path when runner fails on -orig
    err_runner = MagicMock()
    err_runner.run_measurement = AsyncMock(side_effect=ExecutionServiceUnavailableError("down"))
    set_measurement_runner(err_runner)
    r_503 = client.post("/v1/analyses/complexity", json={
        "request_id": "cmp-503", "room_id": "r-cmp", "analysis_id": "a1",
        "request_type": "complexity",
        "language": "python", "code": "x=1", "consent": False, "ai_enabled": False,
    })
    assert r_503.status_code == 503

    rbe_runner = MagicMock()
    rbe_runner.run_measurement = AsyncMock(side_effect=RunBudgetExceededError("cap", retry_after_seconds=15))
    set_measurement_runner(rbe_runner)
    r_429 = client.post("/v1/analyses/complexity", json={
        "request_id": "cmp-429", "room_id": "r-cmp", "analysis_id": "a1b",
        "request_type": "complexity",
        "language": "python", "code": "x=1", "consent": False, "ai_enabled": False,
    })
    assert r_429.status_code == 429

    # Verify orig_error paths in /v1/analyses/complexity when measurements provided + suggested_patch
    for exc in [
        ExecutionServiceUnavailableError("down"),
        RunBudgetExceededError("cap"),
        RuntimeError("boom"),
    ]:
        er = MagicMock()
        er.run_measurement = AsyncMock(side_effect=exc)
        set_measurement_runner(er)
        r_v = client.post("/v1/analyses/complexity", json={
            "request_id": "cmp-v", "room_id": "r-cmp", "analysis_id": "a2",
            "request_type": "complexity",
            "language": "python", "code": "x=1", "suggested_patch": "x=2",
            "consent": False, "ai_enabled": False,
            "measurements": [
                {"input_size": 10, "runtimes_ms": [10.0]},
                {"input_size": 20, "runtimes_ms": [20.0]},
                {"input_size": 40, "runtimes_ms": [40.0]},
            ],
        })
        assert r_v.status_code == 200
        assert r_v.json()["ai_step"]["verified"] is False

    # Crash explanation long snippet (> SECTION_MAX_LINES) + suggested_fix fallbacks (no line number)
    long_c = "\n".join(f"int v{i} = {i};" for i in range(40))
    for sig_out, expected_word in [
        ("runtime error: signed integer overflow\n", "operand ranges"),
        ("ERROR: AddressSanitizer: SEGV on unknown address\n", "pointer validity"),
        ("==1==ERROR: AddressSanitizer: SEGV on unknown address\n    #0 0x1 in main solution.c:5\n", "faulty statement at line 5"),
    ]:
        with patch("app.routers.analyses.chain.answer", AsyncMock(return_value=SimpleNamespace(
            answer="Explained.", ai_step={"status": "ok", "suggested_fix": None}
        ))):
            r_cr = client.post("/v1/analyses/crash-explanation", json={
                "request_id": "cr-cov", "room_id": "r-cr", "analysis_id": "a3",
                "request_type": "crash_explanation",
                "language": "c", "code_snippet": long_c,
                "sanitizer_output": sig_out, "consent": True, "ai_enabled": True,
            })
            assert r_cr.status_code == 200
            assert expected_word in r_cr.json()["ai_step"]["suggested_fix"]


@pytest.mark.anyio
async def test_adaptive_complexity_scaling_all_branches():
    pl = ComplexityRequest(
        request_id="scale-1", room_id="r-sc", analysis_id="an-sc",
        request_type="complexity", language="python", code="def f(n): return n",
        consent=False, ai_enabled=False,
    )
    init_res = InternalMeasurementResult(request_id="scale-1", purpose="measurement")
    poor_metrics = ComplexityFitResult(
        growth_rate=0.1, estimated_complexity="O(1)", r2_score=0.5,
        projected_timeout_input_size="limit not reached", timeout_at_size=None,
        is_poor_fit=True, can_estimate=True, message="low",
        medians={100: 5.0, 200: 5.0, 400: 5.0},
    )

    # Probe 1 exception, failure, timeout
    r_exc = MagicMock()
    r_exc.run_measurement = AsyncMock(side_effect=RuntimeError("probe1 fail"))
    assert (await _maybe_scale_measurements_above_startup_noise(r_exc, pl, 1, init_res, poor_metrics))[0] is None

    r_p1_fail = MagicMock()
    r_p1_fail.run_measurement = AsyncMock(return_value=InternalMeasurementResult(request_id="p1", purpose="measurement", failed=True))
    assert (await _maybe_scale_measurements_above_startup_noise(r_p1_fail, pl, 1, init_res, poor_metrics))[0] is None

    r_p1_to_hi = MagicMock()
    r_p1_to_hi.run_measurement = AsyncMock(return_value=InternalMeasurementResult(
        request_id="p1", purpose="measurement",
        timed_out=True, completed_runs=[MeasurementRunItem(input="1000", runtimes_ms=[2000.0])]
    ))
    assert (await _maybe_scale_measurements_above_startup_noise(r_p1_to_hi, pl, 1, init_res, poor_metrics))[0] is None

    # Probe 1 timeout with t_1000 < 1500 -> scaled runs succeed
    r_p1_to_ok = MagicMock()
    r_p1_to_ok.run_measurement = AsyncMock(side_effect=[
        InternalMeasurementResult(request_id="p1", purpose="measurement", timed_out=True, completed_runs=[MeasurementRunItem(input="1000", runtimes_ms=[500.0])]),
        InternalMeasurementResult(request_id="sc", purpose="measurement", measurements=[
            MeasurementItem(input_size=500, runtimes_ms=[100.0]),
            MeasurementItem(input_size=1000, runtimes_ms=[200.0]),
            MeasurementItem(input_size=2000, runtimes_ms=[400.0]),
        ]),
    ])
    sr, sm, si = await _maybe_scale_measurements_above_startup_noise(r_p1_to_ok, pl, 1, init_res, poor_metrics)
    assert si == ["500", "1000", "2000"] and sm.can_estimate is True

    # Probe 1 thresholds: >= 1500, >= 450, >= 120
    for t2500, expected_inputs in [
        (1600.0, ["500", "1000", "2000"]),
        (500.0, ["1000", "2000", "4000"]),
        (200.0, ["2500", "5000", "10000"]),
    ]:
        rk = MagicMock()
        rk.run_measurement = AsyncMock(side_effect=[
            InternalMeasurementResult(request_id="p1", purpose="measurement", completed_runs=[MeasurementRunItem(input="2500", runtimes_ms=[t2500])]),
            InternalMeasurementResult(request_id="sc", purpose="measurement", measurements=[
                MeasurementItem(input_size=int(x), runtimes_ms=[float(i + 1) * 100.0])
                for i, x in enumerate(expected_inputs)
            ]),
        ])
        _, _, si = await _maybe_scale_measurements_above_startup_noise(rk, pl, 1, init_res, poor_metrics)
        assert si == expected_inputs

    # Probe 2 branches: exception, fail, timeout (<1500 and >=1500), >=800, >=120, >=35, <35, and scaled fail
    r_p2_exc = MagicMock()
    r_p2_exc.run_measurement = AsyncMock(side_effect=[
        InternalMeasurementResult(request_id="p1", purpose="measurement", completed_runs=[MeasurementRunItem(input="2500", runtimes_ms=[10.0])]),
        RuntimeError("p2 fail"),
    ])
    assert (await _maybe_scale_measurements_above_startup_noise(r_p2_exc, pl, 1, init_res, poor_metrics))[0] is None

    r_p2_fail = MagicMock()
    r_p2_fail.run_measurement = AsyncMock(side_effect=[
        InternalMeasurementResult(request_id="p1", purpose="measurement", completed_runs=[MeasurementRunItem(input="2500", runtimes_ms=[10.0])]),
        InternalMeasurementResult(request_id="p2", purpose="measurement", failed=True),
    ])
    assert (await _maybe_scale_measurements_above_startup_noise(r_p2_fail, pl, 1, init_res, poor_metrics))[0] is None

    for p2_res, exp_inputs in [
        (InternalMeasurementResult(request_id="p2", purpose="measurement", timed_out=True, completed_runs=[MeasurementRunItem(input="25000", runtimes_ms=[500.0])]), ["5000", "10000", "20000"]),
        (InternalMeasurementResult(request_id="p2", purpose="measurement", timed_out=True, completed_runs=[MeasurementRunItem(input="25000", runtimes_ms=[2000.0])]), ["2500", "5000", "10000"]),
        (InternalMeasurementResult(request_id="p2", purpose="measurement", completed_runs=[MeasurementRunItem(input="100000", runtimes_ms=[900.0])]), ["25000", "50000", "100000"]),
        (InternalMeasurementResult(request_id="p2", purpose="measurement", completed_runs=[MeasurementRunItem(input="100000", runtimes_ms=[200.0])]), ["100000", "200000", "400000"]),
        (InternalMeasurementResult(request_id="p2", purpose="measurement", completed_runs=[MeasurementRunItem(input="100000", runtimes_ms=[50.0])]), ["200000", "400000", "800000"]),
        (InternalMeasurementResult(request_id="p2", purpose="measurement", completed_runs=[MeasurementRunItem(input="100000", runtimes_ms=[5.0])]), ["1000000", "2000000", "4000000"]),
    ]:
        rk = MagicMock()
        rk.run_measurement = AsyncMock(side_effect=[
            InternalMeasurementResult(request_id="p1", purpose="measurement", completed_runs=[MeasurementRunItem(input="2500", runtimes_ms=[10.0])]),
            p2_res,
            InternalMeasurementResult(request_id="sc", purpose="measurement", measurements=[
                MeasurementItem(input_size=int(x), runtimes_ms=[float(i + 1) * 100.0])
                for i, x in enumerate(exp_inputs)
            ]),
        ])
        _, _, si = await _maybe_scale_measurements_above_startup_noise(rk, pl, 1, init_res, poor_metrics)
        assert si == exp_inputs

    # Scaled run raises / fails / cannot estimate
    for scaled_side in [RuntimeError("scaled err"), InternalMeasurementResult(request_id="sc", purpose="measurement", failed=True), InternalMeasurementResult(request_id="sc", purpose="measurement", measurements=[])]:
        rk = MagicMock()
        rk.run_measurement = AsyncMock(side_effect=[
            InternalMeasurementResult(request_id="p1", purpose="measurement", completed_runs=[MeasurementRunItem(input="2500", runtimes_ms=[500.0])]),
            scaled_side,
        ])
        assert (await _maybe_scale_measurements_above_startup_noise(rk, pl, 1, init_res, poor_metrics))[0] is None

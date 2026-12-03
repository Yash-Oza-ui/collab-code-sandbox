"""T-24a deterministic evaluation unit tests (US-65, US-66, US-68, US-69).

Matches:
    cd ai-ml-service
    pytest -k "evaluation and (complexity or fix or slowdown or changed)"

All runner calls use StubMeasurementRunner and all AI calls use a mocked LLMClient
so zero user code executes on the host and zero paid model calls are made.
"""

from __future__ import annotations

import logging
from pathlib import Path
import sys
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import t24a_evaluation as eval_mod  # noqa: E402

from app.complexity import MeasurementItem, fit_complexity_curve
from app.diff import diff_line_hashes
from app.internal_runner import StubMeasurementRunner, set_measurement_runner
from app.main import app
from app.slowdown import detect_slowdown, get_slowdown_store


@pytest.fixture(autouse=True)
def _clean_state():
    get_slowdown_store().clear_all()
    yield
    set_measurement_runner(None)
    get_slowdown_store().clear_all()


client = TestClient(app)


def test_evaluation_complexity_growth_classes():
    """US-65: Seeded growth classes (constant, linear, n log n, quadratic, cubic)."""
    # Constant O(1): flat timings -> m ~ 0.0, 'limit not reached'
    res_const = fit_complexity_curve(
        [
            MeasurementItem(input_size=100, runtimes_ms=[15.0, 15.0, 15.0]),
            MeasurementItem(input_size=200, runtimes_ms=[15.0, 15.0, 15.0]),
            MeasurementItem(input_size=400, runtimes_ms=[15.0, 15.0, 15.0]),
        ]
    )
    assert res_const.estimated_complexity == "O(1)"
    assert res_const.growth_rate == pytest.approx(0.0, abs=0.05)
    assert res_const.projected_timeout_input_size == "limit not reached"

    # Linear O(n) via API + StubMeasurementRunner
    set_measurement_runner(StubMeasurementRunner(growth_type="linear", base_time_ms=10.0))
    resp_lin = client.post(
        "/v1/analyses/complexity",
        json={
            "request_id": "eval-lin-1",
            "room_id": "eval-room-t1",
            "analysis_id": "eval-ana-lin-1",
            "request_type": "complexity",
            "language": "python",
            "consent": False,
            "ai_enabled": False,
            "code": eval_mod.PROG_LINEAR,
        },
    )
    assert resp_lin.status_code == 200
    d_lin = resp_lin.json()
    assert d_lin["estimated_complexity"] == "O(n)"
    assert d_lin["growth_rate"] == pytest.approx(1.0, abs=0.05)
    assert d_lin["r2_score"] > 0.99
    assert isinstance(d_lin["projected_timeout_input_size"], int)

    # n log n (base_input_size=4 -> [4, 8, 16], theoretical local exponent 1.50)
    res_nlogn = fit_complexity_curve(
        [
            MeasurementItem(input_size=4, runtimes_ms=[10.0, 10.0, 10.0]),
            MeasurementItem(input_size=8, runtimes_ms=[30.0, 30.0, 30.0]),
            MeasurementItem(input_size=16, runtimes_ms=[80.0, 80.0, 80.0]),
        ]
    )
    assert res_nlogn.estimated_complexity == "O(n log n)"
    assert 1.3 <= res_nlogn.growth_rate < 1.8
    assert res_nlogn.r2_score > 0.99

    # Quadratic O(n^2) via API + StubMeasurementRunner
    set_measurement_runner(StubMeasurementRunner(growth_type="quadratic", base_time_ms=5.0))
    resp_quad = client.post(
        "/v1/analyses/complexity",
        json={
            "request_id": "eval-quad-1",
            "room_id": "eval-room-t1",
            "analysis_id": "eval-ana-quad-1",
            "request_type": "complexity",
            "language": "python",
            "consent": False,
            "ai_enabled": False,
            "code": eval_mod.PROG_QUADRATIC,
        },
    )
    assert resp_quad.status_code == 200
    d_quad = resp_quad.json()
    assert d_quad["estimated_complexity"] == "O(n^2)"
    assert d_quad["growth_rate"] == pytest.approx(2.0, abs=0.05)

    # Cubic O(n^3)
    res_cubic = fit_complexity_curve(
        [
            MeasurementItem(input_size=50, runtimes_ms=[5.0, 5.0, 5.0]),
            MeasurementItem(input_size=100, runtimes_ms=[40.0, 40.0, 40.0]),
            MeasurementItem(input_size=200, runtimes_ms=[320.0, 320.0, 320.0]),
        ]
    )
    assert res_cubic.estimated_complexity == "O(n^3)"
    assert res_cubic.growth_rate == pytest.approx(3.0, abs=0.05)
    assert res_cubic.r2_score > 0.99


def test_evaluation_complexity_edge_cases():
    """US-65 edge cases: timeout at 4n, RUN_BUDGET_EXCEEDED, noisy R2, flat limit not reached."""
    # 1. Timeout at 4n (400) -> no estimate, names size 400
    set_measurement_runner(StubMeasurementRunner(growth_type="linear", base_time_ms=10.0, timeout_sizes={"400"}))
    r_to = client.post(
        "/v1/analyses/complexity",
        json={
            "request_id": "eval-to-4n",
            "room_id": "eval-room-t1",
            "analysis_id": "eval-ana-to-4n",
            "request_type": "complexity",
            "language": "python",
            "consent": False,
            "ai_enabled": False,
            "code": eval_mod.PROG_TIMEOUT_4N,
        },
    )
    assert r_to.status_code == 200
    d_to = r_to.json()
    assert d_to["estimated_complexity"] == "no estimate"
    assert d_to["growth_rate"] is None
    assert d_to["timeout_at_size"] == 400
    assert "400" in d_to["message"]

    # 2a. RUN_BUDGET_EXCEEDED (max_runs_per_request > 10)
    r_cap = client.post(
        "/v1/analyses/complexity",
        json={
            "request_id": "eval-cap-12",
            "room_id": "eval-room-t1",
            "analysis_id": "eval-ana-cap-12",
            "request_type": "complexity",
            "language": "python",
            "consent": False,
            "ai_enabled": False,
            "inputs": ["100", "200", "400", "800"],
            "repeats": 3,
            "code": eval_mod.PROG_CONSTANT,
        },
    )
    assert r_cap.status_code == 429
    assert r_cap.json()["error"]["code"] == "RUN_BUDGET_EXCEEDED"
    assert r_cap.json()["error"]["reason"] == "max_runs_per_request"

    # 2b. RUN_BUDGET_EXCEEDED (aggregate_time_budget)
    set_measurement_runner(
        StubMeasurementRunner(refusal_code="RUN_BUDGET_EXCEEDED", refusal_reason="aggregate_time_budget")
    )
    r_agg = client.post(
        "/v1/analyses/complexity",
        json={
            "request_id": "eval-agg-1",
            "room_id": "eval-room-t1",
            "analysis_id": "eval-ana-agg-1",
            "request_type": "complexity",
            "language": "python",
            "consent": False,
            "ai_enabled": False,
            "code": eval_mod.PROG_BUDGET_AGG_TIME,
        },
    )
    assert r_agg.status_code == 429
    assert r_agg.json()["error"]["code"] == "RUN_BUDGET_EXCEEDED"
    assert r_agg.json()["error"]["reason"] == "aggregate_time_budget"

    # 3. Noisy program -> low R² reported as weak estimate
    set_measurement_runner(
        StubMeasurementRunner(
            predefined_runs=[
                {"input": "100", "runtimes_ms": [250.0, 252.0, 248.0], "output": "100\n"},
                {"input": "200", "runtimes_ms": [20.0, 21.0, 19.0], "output": "200\n"},
                {"input": "400", "runtimes_ms": [350.0, 355.0, 345.0], "output": "400\n"},
            ]
        )
    )
    r_noisy = client.post(
        "/v1/analyses/complexity",
        json={
            "request_id": "eval-noisy-1",
            "room_id": "eval-room-t1",
            "analysis_id": "eval-ana-noisy-1",
            "request_type": "complexity",
            "language": "python",
            "consent": False,
            "ai_enabled": False,
            "code": eval_mod.PROG_NOISY,
        },
    )
    assert r_noisy.status_code == 200
    d_noisy = r_noisy.json()
    assert d_noisy["r2_score"] is not None and d_noisy["r2_score"] < 0.85
    assert d_noisy["is_poor_fit"] is True
    assert "low confidence" in d_noisy["message"]

    # 4. Flat program -> 'limit not reached'
    set_measurement_runner(StubMeasurementRunner(growth_type="constant", base_time_ms=200.0))
    r_flat = client.post(
        "/v1/analyses/complexity",
        json={
            "request_id": "eval-flat-1",
            "room_id": "eval-room-t1",
            "analysis_id": "eval-ana-flat-1",
            "request_type": "complexity",
            "language": "python",
            "consent": False,
            "ai_enabled": False,
            "code": eval_mod.PROG_FLAT_SLEEP,
        },
    )
    assert r_flat.status_code == 200
    assert r_flat.json()["projected_timeout_input_size"] == "limit not reached"


def test_evaluation_fix_verification_outcomes_mocked_ai():
    """US-66: Faster, slower, noise-margin, compile-error, output-mismatch, and mocked AI."""
    # Helper runner configuring original vs each candidate fix marker
    runner = StubMeasurementRunner(
        code_overrides={
            "ORIG_MARKER": {
                "predefined_runs": [
                    {"input": "100", "runtimes_ms": [100.0, 100.0, 100.0], "output": "res:100\n"},
                    {"input": "200", "runtimes_ms": [200.0, 200.0, 200.0], "output": "res:200\n"},
                    {"input": "400", "runtimes_ms": [400.0, 400.0, 400.0], "output": "res:400\n"},
                ]
            },
            "FAST_MARKER": {
                "predefined_runs": [
                    {"input": "100", "runtimes_ms": [40.0, 40.0, 40.0], "output": "res:100\n"},
                    {"input": "200", "runtimes_ms": [40.0, 40.0, 40.0], "output": "res:200\n"},
                    {"input": "400", "runtimes_ms": [40.0, 40.0, 40.0], "output": "res:400\n"},
                ]
            },
            "SLOWER_MARKER": {
                "predefined_runs": [
                    {"input": "100", "runtimes_ms": [150.0, 150.0, 150.0], "output": "res:100\n"},
                    {"input": "200", "runtimes_ms": [300.0, 300.0, 300.0], "output": "res:200\n"},
                    {"input": "400", "runtimes_ms": [600.0, 600.0, 600.0], "output": "res:400\n"},
                ]
            },
            "MARGIN_MARKER": {
                "predefined_runs": [
                    {"input": "100", "runtimes_ms": [97.0, 97.0, 97.0], "output": "res:100\n"},
                    {"input": "200", "runtimes_ms": [194.0, 194.0, 194.0], "output": "res:200\n"},
                    {"input": "400", "runtimes_ms": [388.0, 388.0, 388.0], "output": "res:400\n"},
                ]
            },
            "COMPILE_ERR_MARKER": {
                "failed": True,
                "failure_reason": "SyntaxError: invalid syntax",
            },
            "MISMATCH_MARKER": {
                "predefined_runs": [
                    {"input": "100", "runtimes_ms": [20.0, 20.0, 20.0], "output": "wrong:100\n"},
                    {"input": "200", "runtimes_ms": [20.0, 20.0, 20.0], "output": "wrong:200\n"},
                    {"input": "400", "runtimes_ms": [20.0, 20.0, 20.0], "output": "wrong:400\n"},
                ]
            },
        }
    )
    set_measurement_runner(runner)

    # 1. Mocked AI client generates FAST_MARKER -> verified=True without any paid call
    mock_complete = AsyncMock(return_value="# FAST_MARKER\nprint('res:' + input())")
    with patch("app.llm.client.LLMClient.complete", mock_complete):
        r_ai = client.post(
            "/v1/analyses/complexity",
            json={
                "request_id": "eval-fix-ai",
                "room_id": "eval-room-fix",
                "analysis_id": "eval-ana-fix-ai",
                "request_type": "complexity",
                "language": "python",
                "consent": True,
                "ai_enabled": True,
                "rules_first": False,
                "code": "# ORIG_MARKER\nprint('res:' + input())",
            },
        )
    assert r_ai.status_code == 200
    assert mock_complete.await_count == 1
    ai_step = r_ai.json()["ai_step"]
    assert ai_step["status"] == "ok"
    assert ai_step["verified"] is True
    assert ai_step["verified_speedup_pct"] == 90.0
    assert ai_step["original_runtime_ms"] == 400.0
    assert ai_step["patch_runtime_ms"] == 40.0

    # 2. Slower, noise margin, compile error, output mismatch -> all not verified with mocked AI untouched
    cases = [
        ("SLOWER_MARKER", False, "slower"),
        ("MARGIN_MARKER", False, "noise margin"),
        ("COMPILE_ERR_MARKER", False, "compile"),
        ("MISMATCH_MARKER", False, "Output mismatch"),
    ]
    forbidden_llm = AsyncMock(side_effect=AssertionError("Paid model called when consent=False"))
    with patch("app.llm.client.LLMClient.complete", forbidden_llm):
        for idx, (marker, exp_verified, expected_substr) in enumerate(cases):
            resp = client.post(
                "/v1/analyses/complexity",
                json={
                    "request_id": f"eval-fix-{idx}",
                    "room_id": "eval-room-fix",
                    "analysis_id": f"eval-ana-fix-{idx}",
                    "request_type": "complexity",
                    "language": "python",
                    "consent": False,
                    "ai_enabled": False,
                    "code": "# ORIG_MARKER\nprint('res:' + input())",
                    "suggested_patch": f"# {marker}",
                },
            )
            assert resp.status_code == 200
            step = resp.json()["ai_step"]
            assert step["verified"] is exp_verified
            assert step["verified_speedup_pct"] is None
            assert expected_substr.lower() in (step["verification_reason"] or "").lower()
    forbidden_llm.assert_not_called()


def test_evaluation_slowdown_factor_matrix():
    """US-68: Seeded slowdowns around 8.0x threshold plus MAD=0 protection."""
    for cid, exec_ms, exp_flag in eval_mod.SLOWDOWN_FACTOR_CASES:
        room = f"unit-{cid}"
        for idx, t in enumerate(eval_mod.BASELINE_5_TIMES_MS):
            res_seed = client.post(
                "/v1/analyses/slowdown",
                json={
                    "request_id": f"{cid}-seed-{idx}",
                    "room_id": room,
                    "analysis_id": f"{cid}-seed-a-{idx}",
                    "request_type": "slowdown",
                    "language": "python",
                    "consent": False,
                    "ai_enabled": False,
                    "input_hash": eval_mod.HASH_PRIMARY,
                    "current_run": {
                        "execution_time_ms": t,
                        "peak_memory_mb": 12.0,
                        "code": eval_mod.DIFF_BASE_CODE,
                    },
                },
            )
            assert res_seed.status_code == 200

        res = client.post(
            "/v1/analyses/slowdown",
            json={
                "request_id": f"{cid}-probe",
                "room_id": room,
                "analysis_id": f"{cid}-probe-a",
                "request_type": "slowdown",
                "language": "python",
                "consent": False,
                "ai_enabled": False,
                "input_hash": eval_mod.HASH_PRIMARY,
                "current_run": {
                    "execution_time_ms": exec_ms,
                    "peak_memory_mb": 12.0,
                    "code": eval_mod.DIFF_BASE_CODE,
                },
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["is_slowdown"] is exp_flag, f"{cid}: expected {exp_flag}, got {body}"
        assert body["baseline"]["median_ms"] == 100.0
        assert body["baseline"]["mad_ms"] == 1.0


def test_evaluation_slowdown_input_hash_isolation():
    """US-68: Runs with a different input_hash are not compared."""
    room = "unit-diff-hash"
    for idx, t in enumerate(eval_mod.BASELINE_5_TIMES_MS):
        client.post(
            "/v1/analyses/slowdown",
            json={
                "request_id": f"dh-seed-{idx}",
                "room_id": room,
                "analysis_id": f"dh-seed-a-{idx}",
                "request_type": "slowdown",
                "language": "python",
                "consent": False,
                "ai_enabled": False,
                "input_hash": eval_mod.HASH_PRIMARY,
                "current_run": {"execution_time_ms": t, "peak_memory_mb": 10.0, "code": eval_mod.DIFF_BASE_CODE},
            },
        )
    resp = client.post(
        "/v1/analyses/slowdown",
        json={
            "request_id": "dh-other",
            "room_id": room,
            "analysis_id": "dh-other-a",
            "request_type": "slowdown",
            "language": "python",
            "consent": False,
            "ai_enabled": False,
            "input_hash": eval_mod.HASH_SECONDARY,
            "current_run": {"execution_time_ms": 1500.0, "peak_memory_mb": 10.0, "code": eval_mod.DIFF_BASE_CODE},
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["is_slowdown"] is False
    assert body["baseline"]["sample_count"] == 1
    assert "Baseline establishing" in body["message"]


def test_evaluation_slowdown_long_noisy_series():
    """US-68: 100 seeded normal noisy runs yield 0 false flags."""
    room = "unit-long-noisy"
    series = eval_mod.generate_noisy_normal_series(count=100, seed=2026)
    false_flags = 0
    for idx, t in enumerate(series):
        resp = client.post(
            "/v1/analyses/slowdown",
            json={
                "request_id": f"ln-{idx}",
                "room_id": room,
                "analysis_id": f"ln-a-{idx}",
                "request_type": "slowdown",
                "language": "python",
                "consent": False,
                "ai_enabled": False,
                "input_hash": eval_mod.HASH_PRIMARY,
                "current_run": {"execution_time_ms": t, "peak_memory_mb": 10.0, "code": eval_mod.DIFF_BASE_CODE},
            },
        )
        assert resp.status_code == 200
        if resp.json()["is_slowdown"]:
            false_flags += 1
    assert false_flags == 0


def test_evaluation_changed_lines_seeded_diffs():
    """US-69: Changed lines match modified/added lines; unflagged runs and poisoned baselines behave properly."""
    cases = [
        ("mod-l2", eval_mod.DIFF_MODIFIED_L2, 900.0, True, [2], 0, True),
        ("add-l3", eval_mod.DIFF_ADDED_L3, 900.0, True, [3], 0, True),
        ("multi", eval_mod.DIFF_MULTI_ADD_MOD, 900.0, True, [2, 4, 5], 0, True),
        ("rem-rep", eval_mod.DIFF_REMOVED_AND_REPLACED, 900.0, True, [2], 1, True),
        ("normal", eval_mod.DIFF_MODIFIED_L2, 120.0, False, [], 0, False),
    ]
    for label, code_v2, ms, exp_slow, exp_lines, exp_rem, exp_avail in cases:
        room = f"unit-diff-{label}"
        for idx in range(3):
            client.post(
                "/v1/analyses/slowdown",
                json={
                    "request_id": f"{label}-b-{idx}",
                    "room_id": room,
                    "analysis_id": f"{label}-ba-{idx}",
                    "request_type": "slowdown",
                    "language": "python",
                    "consent": False,
                    "ai_enabled": False,
                    "input_hash": eval_mod.HASH_PRIMARY,
                    "current_run": {"execution_time_ms": 100.0, "peak_memory_mb": 10.0, "code": eval_mod.DIFF_BASE_CODE},
                },
            )
        r = client.post(
            "/v1/analyses/slowdown",
            json={
                "request_id": f"{label}-curr",
                "room_id": room,
                "analysis_id": f"{label}-curra",
                "request_type": "slowdown",
                "language": "python",
                "consent": False,
                "ai_enabled": False,
                "input_hash": eval_mod.HASH_PRIMARY,
                "current_run": {"execution_time_ms": ms, "peak_memory_mb": 10.0, "code": code_v2},
            },
        )
        assert r.status_code == 200
        d = r.json()
        assert d["is_slowdown"] is exp_slow
        assert [x["line"] for x in d["changed_lines"]] == exp_lines
        assert d["removed_lines_count"] == exp_rem
        assert d["comparison_available"] is exp_avail


def test_evaluation_changed_lines_no_earlier_normal_run_and_privacy(caplog):
    """US-69: No earlier normal run produces no highlight; logs stay metadata-only."""
    store = get_slowdown_store()
    room = "unit-no-normal-hash"
    for _ in range(3):
        store.record_measurement(room, eval_mod.HASH_PRIMARY, 100.0, 10.0, line_hashes=None)

    canary = "CANARY_SECRET_SOURCE_LINE_DO_NOT_LOG"
    with caplog.at_level(logging.INFO):
        res = detect_slowdown(
            room_id=room,
            input_hash=eval_mod.HASH_PRIMARY,
            execution_time_ms=900.0,
            peak_memory_mb=10.0,
            code=f"x = '{canary}'\nprint(x)",
            store=store,
        )
    assert res["is_slowdown"] is True
    assert res["changed_lines"] == []
    assert res["comparison_available"] is False
    assert "No earlier normal run to compare." in (res["comparison_note"] or "")
    for rec in caplog.records:
        assert canary not in rec.getMessage()

    pure = diff_line_hashes(None, "x = 1\ny = 2")
    assert pure.changed_lines == []
    assert pure.comparison_available is False
    assert pure.comparison_note == "No earlier normal run to compare."


def test_evaluation_t24a_script_row_contract():
    """Verify the T-24a script row formatter contains every required audit column."""
    row = eval_mod._row(
        case_id="sample",
        section="task1_growth",
        input_desc="seed",
        expected="exp",
        observed="obs",
        passed=True,
        sha="deadbeef00",
    )
    for key in ("id", "input", "expected", "observed", "result", "commit", "reproduce"):
        assert key in row and row[key]

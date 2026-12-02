"""T-24a evaluation script and seeded fixtures for Task 1 (US-65, US-66) and Task 2 (US-68, US-69).

All seeded programs and timings are synthetic. Seeded source code is NEVER executed
on the host; it is submitted exclusively to ai-ml-service over HTTP, which delegates
execution to execution-service inside isolated Docker containers (POST /internal/runs).
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import random
from typing import Any, Callable, Optional
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import NAMESPACE_URL, uuid5

# ---------------------------------------------------------------------------
# Seeded Made-Up Python Programs for Task 1 (US-65 & US-66)
# ---------------------------------------------------------------------------

PROG_CONSTANT = """import sys
n = int(sys.stdin.read().strip() or "100")
s = 0
for i in range(13000000):
    s += (i & 3)
print(s)
"""

PROG_LINEAR = """import sys
n = int(sys.stdin.read().strip() or "100")
s = 0
for _ in range(n):
    for j in range(55000):
        s += (j & 3)
print(s)
"""

PROG_NLOGN = """import sys, math
n = int(sys.stdin.read().strip() or "4")
k = int(n * math.log2(max(2, n)))
s = 0
for _ in range(k):
    for j in range(450000):
        s += (j & 3)
print(s)
"""

PROG_NLOGN_BASE100 = """import sys, math
n = int(sys.stdin.read().strip() or "100")
k = int(n * math.log2(max(2, n)))
s = 0
for _ in range(k):
    for j in range(5000):
        s += (j & 3)
print(s)
"""

PROG_QUADRATIC = """import sys
n = int(sys.stdin.read().strip() or "100")
s = 0
for i in range(n):
    for j in range(n):
        for k in range(250):
            s += (k & 1)
print(s)
"""

PROG_CUBIC = """import sys, time
n = int(sys.stdin.read().strip() or "50")
time.sleep(0.065 * ((n / 50.0) ** 3))
print(n)
"""

PROG_TIMEOUT_4N = """import sys, time
n = int(sys.stdin.read().strip() or "100")
if n >= 400:
    time.sleep(6.0)
else:
    time.sleep(0.05)
print(n)
"""

PROG_BUDGET_AGG_TIME = """import sys, time
n = int(sys.stdin.read().strip() or "100")
time.sleep(2.5)
print(n)
"""

PROG_NOISY = """import sys, time
n = int(sys.stdin.read().strip() or "100")
if n == 100:
    time.sleep(0.25)
elif n == 200:
    time.sleep(0.02)
else:
    time.sleep(0.35)
print(n)
"""

PROG_FLAT_SLEEP = """import sys, time
n = int(sys.stdin.read().strip() or "100")
time.sleep(0.20)
print("done")
"""

PROG_FIX_ORIG_SLOW_PRINT = """import sys, time
n = int(sys.stdin.read().strip() or "100")
time.sleep(0.08)
print(f"res:{n}")
"""

PROG_FIX_ORIG_SLOW_SILENT = """import sys, time
n = int(sys.stdin.read().strip() or "100")
time.sleep(0.08)
"""

PROG_FIX_FAST_PRINT = """import sys
n = int(sys.stdin.read().strip() or "100")
print(f"res:{n}")
"""

PROG_FIX_SLOWER_PRINT = """import sys, time
n = int(sys.stdin.read().strip() or "100")
time.sleep(0.16)
print(f"res:{n}")
"""

PROG_FIX_NOISE_ORIG = """import sys, time
n = int(sys.stdin.read().strip() or "100")
time.sleep(1.500)
print(f"res:{n}")
"""

PROG_FIX_NOISE_MARGIN = """import sys, time
n = int(sys.stdin.read().strip() or "100")
time.sleep(1.490)
print(f"res:{n}")
"""

PROG_FIX_COMPILE_ERROR = """def broken(:
    pass
"""

PROG_FIX_WRONG_OUTPUT = """import sys
n = int(sys.stdin.read().strip() or "100")
print(f"wrong:{n}")
"""


# ---------------------------------------------------------------------------
# Seeded Data for Task 2 (US-68 & US-69)
# ---------------------------------------------------------------------------

def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


HASH_PRIMARY = sha256_hex("seed-input-primary")
HASH_SECONDARY = sha256_hex("seed-input-secondary")
BASELINE_5_TIMES_MS = [98.0, 99.0, 100.0, 101.0, 102.0]  # median=100.0, MAD=1.0

SLOWDOWN_FACTOR_CASES: tuple[tuple[str, float, bool], ...] = (
    ("t2_slowdown_factor_1_0x", 100.0, False),
    ("t2_slowdown_factor_2_0x", 200.0, False),
    ("t2_slowdown_factor_5_0x", 500.0, False),
    ("t2_slowdown_factor_7_9x", 790.0, False),
    ("t2_slowdown_factor_7_99x", 799.0, False),
    ("t2_slowdown_factor_8_0x", 800.0, True),
    ("t2_slowdown_factor_8_01x", 801.0, True),
    ("t2_slowdown_factor_8_1x", 810.0, True),
    ("t2_slowdown_factor_12_0x", 1200.0, True),
)


def generate_noisy_normal_series(count: int = 100, seed: int = 2026) -> list[float]:
    """Generate a deterministic series of normal noisy runtimes (plus <8x spikes)."""
    rng = random.Random(seed)
    series: list[float] = []
    for idx in range(count):
        if idx in (18, 42, 67, 89):
            # Transient 2.5x-4.0x GC/container jitter spikes (still < 8.0x)
            val = float(round(250.0 + (idx % 4) * 40.0, 2))
        else:
            sample = rng.gauss(100.0, 12.0)
            val = float(round(max(60.0, min(160.0, sample)), 2))
        series.append(val)
    return series


DIFF_BASE_CODE = "a = 10\nb = 20\nc = 30\nprint(a + b + c)"
DIFF_MODIFIED_L2 = "a = 10\nb = 99\nc = 30\nprint(a + b + c)"
DIFF_ADDED_L3 = "a = 10\nb = 20\nextra = 5\nc = 30\nprint(a + b + c)"
DIFF_MULTI_ADD_MOD = "a = 10\nb = 99\nc = 30\nd = 40\ne = 50\nprint(a + b + c)"
DIFF_REMOVED_AND_REPLACED = "a = 10\nc = 300\nprint(a + b + c)"
DIFF_MODIFIED_L1 = "a = 77\nb = 20\nc = 30\nprint(a + b + c)"


# ---------------------------------------------------------------------------
# HTTP Client Helpers (Never runs user code locally)
# ---------------------------------------------------------------------------

def _http_post(
    url: str,
    body: dict[str, Any],
    headers: Optional[dict[str, str]] = None,
    timeout: float = 90.0,
) -> tuple[int, dict[str, Any]]:
    hdrs = {"Content-Type": "application/json"}
    if headers:
        hdrs.update(headers)
    req = Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers=hdrs,
        method="POST",
    )
    try:
        with urlopen(req, timeout=timeout) as resp:
            return resp.status, json.load(resp)
    except HTTPError as exc:
        try:
            err_body = json.loads(exc.read().decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            err_body = {"error": {"message": "non-json error response"}}
        return exc.code, err_body
    except URLError as exc:
        raise RuntimeError(f"Service unavailable at {url}: {exc}") from exc


def _http_delete(url: str, timeout: float = 30.0) -> tuple[int, dict[str, Any]]:
    req = Request(url, method="DELETE")
    try:
        with urlopen(req, timeout=timeout) as resp:
            return resp.status, json.load(resp)
    except HTTPError as exc:
        try:
            err_body = json.loads(exc.read().decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            err_body = {}
        return exc.code, err_body


def _uuid(tag: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"t24a-eval:{tag}"))


def _row(
    case_id: str,
    section: str,
    input_desc: str,
    expected: str,
    observed: str,
    passed: bool,
    sha: str,
    details: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    return {
        "id": case_id,
        "section": section,
        "input": input_desc,
        "expected": expected,
        "observed": observed,
        "result": "PASS" if passed else "FAIL",
        "commit": sha,
        "reproduce": (
            f"python3 ai-ml-service/tests/t24a_evaluation.py --case {case_id} "
            f"--sha {sha} --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>"
        ),
        "details": details or {},
    }


# ---------------------------------------------------------------------------
# Case Evaluators (Docker HTTP)
# ---------------------------------------------------------------------------

def _post_complexity(
    base_url: str,
    case_id: str,
    code: str,
    base_input_size: int = 100,
    inputs: Optional[list[str]] = None,
    repeats: int = 3,
    suggested_patch: Optional[str] = None,
    consent: bool = False,
    ai_enabled: bool = False,
) -> tuple[int, dict[str, Any]]:
    payload: dict[str, Any] = {
        "request_id": _uuid(f"req:{case_id}"),
        "room_id": f"room-t24a-{case_id}",
        "analysis_id": _uuid(f"ana:{case_id}"),
        "request_type": "complexity",
        "language": "python",
        "consent": consent,
        "ai_enabled": ai_enabled,
        "base_input_size": base_input_size,
        "repeats": repeats,
        "code": code,
    }
    if inputs is not None:
        payload["inputs"] = inputs
    if suggested_patch is not None:
        payload["suggested_patch"] = suggested_patch
    return _http_post(f"{base_url.rstrip('/')}/v1/analyses/complexity", payload)


def _measure_single_size(
    exec_url: str,
    token: str,
    case_id: str,
    code: str,
    size: int,
) -> Optional[dict[str, Any]]:
    if not token:
        return None
    status, body = _http_post(
        f"{exec_url.rstrip('/')}/internal/runs",
        {
            "request_id": _uuid(f"check:{case_id}:{size}"),
            "room_id": f"room-t24a-{case_id}",
            "purpose": "measurement",
            "language": "python",
            "code": code,
            "inputs": [str(size)],
            "repeats": 1,
        },
        headers={"X-Internal-Token": token},
    )
    if status != 200:
        return {"http": status, "error": body.get("error")}
    runs = body.get("completed_runs", [])
    rt = runs[0]["runtimes_ms"][0] if runs and runs[0].get("runtimes_ms") else None
    return {"http": 200, "size": size, "runtime_ms": rt}


def _eval_growth_case(
    case_id: str,
    true_class: str,
    expected_classes: tuple[str, ...],
    code: str,
    base_n: int,
    expect_limit_not_reached: bool,
    check_predicted_limit: bool,
    max_check_size: int,
    base_url: str,
    exec_url: str,
    token: str,
    sha: str,
    repeats: int = 3,
) -> dict[str, Any]:
    status, data = _post_complexity(base_url, case_id, code, base_input_size=base_n, repeats=repeats)
    if status != 200:
        return _row(
            case_id,
            "task1_growth",
            f"{true_class} Python seed (n={base_n},2n,4n)",
            f"HTTP 200, class in {expected_classes}",
            f"HTTP {status}: {data}",
            False,
            sha,
        )

    est = data.get("estimated_complexity")
    slope = data.get("growth_rate")
    r2 = data.get("r2_score")
    proj = data.get("projected_timeout_input_size")

    measured_check = None
    if check_predicted_limit and isinstance(proj, int) and 0 < proj <= max_check_size:
        measured_check = _measure_single_size(exec_url, token, case_id, code, proj)

    passed = est in expected_classes
    if expect_limit_not_reached:
        passed = passed and proj == "limit not reached"
    else:
        passed = passed and isinstance(proj, int) and proj > 0 and (r2 is not None and r2 >= 0.85)

    obs_parts = [
        f"est={est}",
        f"m={slope}",
        f"R2={r2}",
        f"proj_timeout={proj}",
    ]
    if measured_check and measured_check.get("runtime_ms") is not None:
        obs_parts.append(f"measured@{proj}={measured_check['runtime_ms']}ms")

    exp_str = f"class={expected_classes[0]}, " + (
        "proj='limit not reached'" if expect_limit_not_reached else "R2>=0.85, int proj_timeout"
    )
    return _row(
        case_id,
        "task1_growth",
        f"{true_class} seed (base_n={base_n})",
        exp_str,
        ", ".join(obs_parts),
        passed,
        sha,
        details={
            "true_class": true_class,
            "estimated_complexity": est,
            "growth_rate": slope,
            "r2_score": r2,
            "projected_timeout_input_size": proj,
            "measured_check": measured_check,
            "is_poor_fit": data.get("is_poor_fit"),
        },
    )


def _eval_task1_edge_cases(base_url: str, sha: str) -> dict[str, Callable[[], dict[str, Any]]]:
    def timeout_4n() -> dict[str, Any]:
        cid = "t1_edge_timeout_4n"
        status, data = _post_complexity(base_url, cid, PROG_TIMEOUT_4N, base_input_size=100)
        est = data.get("estimated_complexity")
        t_size = data.get("timeout_at_size")
        msg = data.get("message", "")
        passed = (
            status == 200
            and est == "no estimate"
            and data.get("growth_rate") is None
            and t_size == 400
            and "400" in msg
        )
        return _row(
            cid,
            "task1_edge",
            "PROG_TIMEOUT_4N (sleeps 6s at n=400)",
            "est='no estimate', timeout_at_size=400",
            f"HTTP {status}, est={est}, timeout_at_size={t_size}",
            passed,
            sha,
            details=data,
        )

    def budget_max_runs() -> dict[str, Any]:
        cid = "t1_edge_budget_max_runs"
        status, data = _post_complexity(
            base_url, cid, PROG_CONSTANT, inputs=["100", "200", "400", "800"], repeats=3
        )
        err = data.get("error", {})
        passed = (
            status == 429
            and err.get("code") == "RUN_BUDGET_EXCEEDED"
            and err.get("reason") == "max_runs_per_request"
        )
        return _row(
            cid,
            "task1_edge",
            "4 inputs x 3 repeats = 12 runs (>10 cap)",
            "HTTP 429 RUN_BUDGET_EXCEEDED (max_runs_per_request), no estimate",
            f"HTTP {status}, code={err.get('code')}, reason={err.get('reason')}",
            passed,
            sha,
            details=data,
        )

    def budget_aggregate_time() -> dict[str, Any]:
        cid = "t1_edge_budget_aggregate_time"
        status, data = _post_complexity(base_url, cid, PROG_BUDGET_AGG_TIME, base_input_size=100)
        err = data.get("error", {})
        passed = (
            status == 429
            and err.get("code") == "RUN_BUDGET_EXCEEDED"
            and err.get("reason") == "aggregate_time_budget"
        )
        return _row(
            cid,
            "task1_edge",
            "PROG_BUDGET_AGG_TIME (2.5s x 9 runs > 20s)",
            "HTTP 429 RUN_BUDGET_EXCEEDED (aggregate_time_budget), no estimate",
            f"HTTP {status}, code={err.get('code')}, reason={err.get('reason')}",
            passed,
            sha,
            details=data,
        )

    def noisy_poor_fit() -> dict[str, Any]:
        cid = "t1_edge_noisy_poor_fit"
        status, data = _post_complexity(base_url, cid, PROG_NOISY, base_input_size=100)
        r2 = data.get("r2_score")
        poor = data.get("is_poor_fit")
        msg = data.get("message", "")
        passed = (
            status == 200
            and r2 is not None
            and r2 < 0.85
            and poor is True
            and ("low confidence" in msg or "weak fit" in msg)
        )
        return _row(
            cid,
            "task1_edge",
            "PROG_NOISY (0.25s, 0.02s, 0.35s)",
            "R2 < 0.85, is_poor_fit=True, weak-estimate warning",
            f"HTTP {status}, R2={r2}, is_poor_fit={poor}, est={data.get('estimated_complexity')}",
            passed,
            sha,
            details=data,
        )

    def flat_limit_not_reached() -> dict[str, Any]:
        cid = "t1_edge_flat_limit_not_reached"
        status, data = _post_complexity(base_url, cid, PROG_FLAT_SLEEP, base_input_size=100)
        proj = data.get("projected_timeout_input_size")
        slope = data.get("growth_rate")
        passed = status == 200 and proj == "limit not reached" and slope is not None and slope <= 0.05
        return _row(
            cid,
            "task1_edge",
            "PROG_FLAT_SLEEP (0.20s flat)",
            "growth_rate <= 0.05, proj_timeout='limit not reached'",
            f"HTTP {status}, m={slope}, R2={data.get('r2_score')}, proj_timeout={proj}",
            passed,
            sha,
            details=data,
        )

    return {
        "t1_edge_timeout_4n": timeout_4n,
        "t1_edge_budget_max_runs": budget_max_runs,
        "t1_edge_budget_aggregate_time": budget_aggregate_time,
        "t1_edge_noisy_poor_fit": noisy_poor_fit,
        "t1_edge_flat_limit_not_reached": flat_limit_not_reached,
    }


def _eval_task1_fix_cases(base_url: str, sha: str) -> dict[str, Callable[[], dict[str, Any]]]:
    specs = [
        (
            "t1_fix_verified_faster",
            "Slow print orig (80ms) vs fast print fix (~34ms)",
            PROG_FIX_ORIG_SLOW_PRINT,
            PROG_FIX_FAST_PRINT,
            100,
            3,
            True,
            "verified=True, speedup > 5.0%",
            lambda ai: (
                ai.get("verified") is True
                and isinstance(ai.get("verified_speedup_pct"), (int, float))
                and ai["verified_speedup_pct"] > 5.0
                and ai.get("original_runtime_ms") is not None
                and ai.get("patch_runtime_ms") is not None
                and ai.get("error_code") == "CONSENT_MISSING"
            ),
        ),
        (
            "t1_fix_not_verified_slower",
            "Slow print orig (80ms) vs slower print fix (160ms)",
            PROG_FIX_ORIG_SLOW_PRINT,
            PROG_FIX_SLOWER_PRINT,
            100,
            3,
            False,
            "verified=False, speedup=None, slower reason",
            lambda ai: (
                ai.get("verified") is False
                and ai.get("verified_speedup_pct") is None
                and "slower" in (ai.get("verification_reason") or "").lower()
            ),
        ),
        (
            "t1_fix_not_verified_noise_margin",
            "1.50s orig vs 1.49s fix (repeats=2, ~0.7% nominal speedup, < 5.0% margin even across 50ms poll)",
            PROG_FIX_NOISE_ORIG,
            PROG_FIX_NOISE_MARGIN,
            100,
            2,
            False,
            "verified=False, speedup=None, within 5.0% noise margin (or jitter-slower)",
            lambda ai: (
                ai.get("verified") is False
                and ai.get("verified_speedup_pct") is None
                and (
                    "noise margin" in (ai.get("verification_reason") or "").lower()
                    or "slower" in (ai.get("verification_reason") or "").lower()
                )
            ),
        ),
        (
            "t1_fix_not_verified_compile_err_stdout",
            "Print orig (80ms) vs Python SyntaxError fix",
            PROG_FIX_ORIG_SLOW_PRINT,
            PROG_FIX_COMPILE_ERROR,
            100,
            3,
            False,
            "verified=False with compile/execution failure reason",
            lambda ai: (
                ai.get("verified") is False
                and "compile" in (ai.get("verification_reason") or "").lower()
            ),
        ),
        (
            "t1_fix_not_verified_compile_err_silent",
            "Silent orig (80ms, empty stdout) vs Python SyntaxError fix",
            PROG_FIX_ORIG_SLOW_SILENT,
            PROG_FIX_COMPILE_ERROR,
            100,
            3,
            False,
            "verified=False (non-compiling fix never verified)",
            lambda ai: ai.get("verified") is False,
        ),
        (
            "t1_fix_not_verified_output_mismatch",
            "Print orig ('res:n') vs faster fix ('wrong:n')",
            PROG_FIX_ORIG_SLOW_PRINT,
            PROG_FIX_WRONG_OUTPUT,
            100,
            3,
            False,
            "verified=False, reason='Output mismatch on input ...'",
            lambda ai: (
                ai.get("verified") is False
                and ai.get("verified_speedup_pct") is None
                and "Output mismatch on input" in (ai.get("verification_reason") or "")
            ),
        ),
        (
            "t1_fix_ai_disabled_no_ai_call",
            "consent=True, ai_enabled=False with fast suggested_patch",
            PROG_FIX_ORIG_SLOW_PRINT,
            PROG_FIX_FAST_PRINT,
            100,
            3,
            True,
            "ai_step.error_code=AI_DISABLED, suggested_fix=None, verified=True",
            lambda ai: (
                ai.get("status") == "skipped"
                and ai.get("error_code") == "AI_DISABLED"
                and ai.get("suggested_fix") is None
                and ai.get("verified") is True
            ),
        ),
    ]

    out: dict[str, Callable[[], dict[str, Any]]] = {}
    for cid, desc, orig, patch, base_n, repeats, _exp_v, exp_str, check_fn in specs:
        consent_flag = cid == "t1_fix_ai_disabled_no_ai_call"
        def make_fn(
            _cid=cid,
            _desc=desc,
            _orig=orig,
            _patch=patch,
            _base_n=base_n,
            _repeats=repeats,
            _consent=consent_flag,
            _exp_str=exp_str,
            _check_fn=check_fn,
        ) -> Callable[[], dict[str, Any]]:
            def run() -> dict[str, Any]:
                status, data = _post_complexity(
                    base_url,
                    _cid,
                    _orig,
                    base_input_size=_base_n,
                    repeats=_repeats,
                    suggested_patch=_patch,
                    consent=_consent,
                    ai_enabled=False,
                )
                ai = data.get("ai_step", {})
                passed = status == 200 and _check_fn(ai)
                obs = (
                    f"verified={ai.get('verified')}, orig={ai.get('original_runtime_ms')}ms, "
                    f"patch={ai.get('patch_runtime_ms')}ms, speedup={ai.get('verified_speedup_pct')}%, "
                    f"reason={ai.get('verification_reason')}"
                )
                return _row(_cid, "task1_fix", _desc, _exp_str, obs, passed, sha, details=ai)
            return run
        out[cid] = make_fn()
    return out


def _post_slowdown(
    base_url: str,
    room_id: str,
    seq: int,
    input_hash: str,
    exec_ms: float,
    code: str,
    consent: bool = False,
    ai_enabled: bool = False,
) -> tuple[int, dict[str, Any]]:
    return _http_post(
        f"{base_url.rstrip('/')}/v1/analyses/slowdown",
        {
            "request_id": _uuid(f"sd:{room_id}:{seq}"),
            "room_id": room_id,
            "analysis_id": _uuid(f"sd-ana:{room_id}:{seq}"),
            "request_type": "slowdown",
            "language": "python",
            "consent": consent,
            "ai_enabled": ai_enabled,
            "input_hash": input_hash,
            "current_run": {
                "execution_time_ms": exec_ms,
                "peak_memory_mb": 12.0,
                "code": code,
            },
        },
    )


def _seed_baseline(
    base_url: str,
    room_id: str,
    times: list[float],
    input_hash: str = HASH_PRIMARY,
    code: str = DIFF_BASE_CODE,
) -> None:
    _http_delete(f"{base_url.rstrip('/')}/v1/rooms/{room_id}/state")
    for idx, t in enumerate(times):
        st, _ = _post_slowdown(base_url, room_id, idx, input_hash, t, code)
        if st != 200:
            raise RuntimeError(f"Failed to seed baseline for {room_id}: HTTP {st}")


def _eval_task2_cases(base_url: str, sha: str) -> dict[str, Callable[[], dict[str, Any]]]:
    out: dict[str, Callable[[], dict[str, Any]]] = {}

    # 1. Slowdown factor threshold sweep around 8.0x
    for cid, exec_ms, exp_flag in SLOWDOWN_FACTOR_CASES:
        def make_factor_fn(_cid=cid, _ms=exec_ms, _exp=exp_flag) -> Callable[[], dict[str, Any]]:
            def run() -> dict[str, Any]:
                room = f"room-t24a-{_cid}"
                _seed_baseline(base_url, room, BASELINE_5_TIMES_MS)
                st, data = _post_slowdown(base_url, room, 99, HASH_PRIMARY, _ms, DIFF_BASE_CODE)
                flag = data.get("is_slowdown")
                factor = data.get("slowdown_factor")
                base = data.get("baseline", {})
                passed = st == 200 and flag is _exp
                obs = (
                    f"is_slowdown={flag}, factor={factor}x "
                    f"(median={base.get('median_ms')}ms, mad={base.get('mad_ms')}ms)"
                )
                return _row(
                    _cid,
                    "task2_slowdown",
                    f"baseline={BASELINE_5_TIMES_MS}, current={_ms}ms ({_ms/100.0:.2f}x)",
                    f"is_slowdown={_exp}",
                    obs,
                    passed,
                    sha,
                    details=data,
                )
            return run
        out[cid] = make_factor_fn()

    # 2. Different input_hash isolation
    def diff_input_hash() -> dict[str, Any]:
        cid = "t2_slowdown_different_input_hash"
        room = f"room-t24a-{cid}"
        _seed_baseline(base_url, room, BASELINE_5_TIMES_MS, input_hash=HASH_PRIMARY)
        st, data = _post_slowdown(base_url, room, 99, HASH_SECONDARY, 1500.0, DIFF_BASE_CODE)
        flag = data.get("is_slowdown")
        base = data.get("baseline", {})
        passed = st == 200 and flag is False and base.get("sample_count") == 1
        return _row(
            cid,
            "task2_slowdown",
            "Baseline on HASH_PRIMARY; 1500ms run on HASH_SECONDARY",
            "Not compared to HASH_PRIMARY (is_slowdown=False, sample_count=1)",
            f"is_slowdown={flag}, sample_count={base.get('sample_count')}, msg={data.get('message')}",
            passed,
            sha,
            details=data,
        )
    out["t2_slowdown_different_input_hash"] = diff_input_hash

    # 3. MAD = 0 handling (identical baseline [100, 100, 100])
    def mad_zero_safe() -> dict[str, Any]:
        cid = "t2_slowdown_mad_zero"
        room = f"room-t24a-{cid}"
        _seed_baseline(base_url, room, [100.0, 100.0, 100.0])
        st1, d1 = _post_slowdown(base_url, room, 10, HASH_PRIMARY, 105.0, DIFF_BASE_CODE)
        st2, d2 = _post_slowdown(base_url, room, 11, HASH_PRIMARY, 800.0, DIFF_BASE_CODE)
        passed = st1 == 200 and st2 == 200 and d1.get("is_slowdown") is False and d2.get("is_slowdown") is True
        return _row(
            cid,
            "task2_slowdown",
            "baseline=[100,100,100] (MAD=0); probes 105ms (1.05x) and 800ms (8.0x)",
            "105ms -> False, 800ms -> True (no div-by-zero)",
            f"105ms->{d1.get('is_slowdown')} ({d1.get('slowdown_factor')}x), 800ms->{d2.get('is_slowdown')} ({d2.get('slowdown_factor')}x)",
            passed,
            sha,
            details={"minor": d1, "severe": d2},
        )
    out["t2_slowdown_mad_zero"] = mad_zero_safe

    # 4. Long series of normal, noisy runs -> false flag count
    def long_noisy_series() -> dict[str, Any]:
        cid = "t2_slowdown_long_noisy_series"
        room = f"room-t24a-{cid}"
        _http_delete(f"{base_url.rstrip('/')}/v1/rooms/{room}/state")
        series = generate_noisy_normal_series(count=100, seed=2026)
        false_flags = 0
        max_factor = 0.0
        last_base: dict[str, Any] = {}
        for idx, t in enumerate(series):
            st, d = _post_slowdown(base_url, room, idx, HASH_PRIMARY, t, DIFF_BASE_CODE)
            if st != 200:
                raise RuntimeError(f"Long series HTTP {st} at step {idx}")
            if d.get("is_slowdown"):
                false_flags += 1
            max_factor = max(max_factor, float(d.get("slowdown_factor", 0.0)))
            last_base = d.get("baseline", {})
        passed = false_flags == 0
        return _row(
            cid,
            "task2_slowdown",
            "100 seeded noisy normal runs (seed=2026, normal~100ms sd=12 + 4 spikes <4x)",
            "false_flags=0 (factor_threshold=8.0, outlier_threshold=3.0)",
            f"false_flags={false_flags}/100, max_factor={max_factor}x, final_median={last_base.get('median_ms')}ms, final_mad={last_base.get('mad_ms')}ms",
            passed,
            sha,
            details={
                "series_length": len(series),
                "false_flags": false_flags,
                "max_factor": max_factor,
                "final_baseline": last_base,
                "factor_threshold": 8.0,
                "outlier_threshold": 3.0,
            },
        )
    out["t2_slowdown_long_noisy_series"] = long_noisy_series

    # 5. Changed-lines (US-69) cases
    diff_specs = [
        ("t2_changed_single_modified", "Modify line 2 on 9x slow run", DIFF_MODIFIED_L2, 900.0, True, [2], 0, True),
        ("t2_changed_single_added", "Insert line 3 on 9x slow run", DIFF_ADDED_L3, 900.0, True, [3], 0, True),
        ("t2_changed_multi_add_mod", "Modify line 2 + add lines 4,5 on 9x slow run", DIFF_MULTI_ADD_MOD, 900.0, True, [2, 4, 5], 0, True),
        ("t2_changed_removed_replaced", "Remove line 2 + replace line 3 (->line 2) on 9x slow run", DIFF_REMOVED_AND_REPLACED, 900.0, True, [2], 1, True),
        ("t2_changed_unflagged_normal", "Modify line 2 on normal 1.2x run", DIFF_MODIFIED_L2, 120.0, False, [], 0, False),
    ]
    for cid, desc, code_v2, run_ms, exp_slow, exp_lines, exp_rem, exp_avail in diff_specs:
        def make_diff_fn(
            _cid=cid,
            _desc=desc,
            _code=code_v2,
            _ms=run_ms,
            _es=exp_slow,
            _el=exp_lines,
            _er=exp_rem,
            _ea=exp_avail,
        ) -> Callable[[], dict[str, Any]]:
            def run() -> dict[str, Any]:
                room = f"room-t24a-{_cid}"
                _seed_baseline(base_url, room, [100.0, 100.0, 100.0], code=DIFF_BASE_CODE)
                st, d = _post_slowdown(base_url, room, 20, HASH_PRIMARY, _ms, _code)
                lines = [c["line"] for c in d.get("changed_lines", [])]
                rem = d.get("removed_lines_count", 0)
                avail = d.get("comparison_available")
                passed = (
                    st == 200
                    and d.get("is_slowdown") is _es
                    and lines == _el
                    and rem == _er
                    and avail is _ea
                )
                return _row(
                    _cid,
                    "task2_changed",
                    _desc,
                    f"is_slowdown={_es}, changed_lines={_el}, removed={_er}, avail={_ea}",
                    f"is_slowdown={d.get('is_slowdown')}, changed_lines={lines}, removed={rem}, avail={avail}",
                    passed,
                    sha,
                    details=d,
                )
            return run
        out[cid] = make_diff_fn()

    # Flagged run does NOT poison normal line hashes
    def no_baseline_poisoning() -> dict[str, Any]:
        cid = "t2_changed_no_poisoning"
        room = f"room-t24a-{cid}"
        _seed_baseline(base_url, room, [100.0, 100.0, 100.0], code=DIFF_BASE_CODE)
        st1, d1 = _post_slowdown(base_url, room, 21, HASH_PRIMARY, 900.0, DIFF_MODIFIED_L2)
        st2, d2 = _post_slowdown(base_url, room, 22, HASH_PRIMARY, 950.0, DIFF_MODIFIED_L1)
        l1 = [c["line"] for c in d1.get("changed_lines", [])]
        l2 = [c["line"] for c in d2.get("changed_lines", [])]
        passed = st1 == 200 and st2 == 200 and l1 == [2] and l2 == [1]
        return _row(
            cid,
            "task2_changed",
            "Flagged run 1 edits line 2; flagged run 2 edits only line 1",
            "Run 1 -> [2]; Run 2 compares vs last normal -> [1]",
            f"Run 1 -> {l1}; Run 2 -> {l2}",
            passed,
            sha,
            details={"run1": d1, "run2": d2},
        )
    out["t2_changed_no_poisoning"] = no_baseline_poisoning

    return out


def build_docker_cases(base_url: str, exec_url: str, token: str, sha: str) -> dict[str, Callable[[], dict[str, Any]]]:
    cases: dict[str, Callable[[], dict[str, Any]]] = {}

    growth_specs = [
        ("t1_growth_constant", "O(1)", ("O(1)",), PROG_CONSTANT, 100, 3, True, False, 0),
        ("t1_growth_linear", "O(n)", ("O(n)",), PROG_LINEAR, 100, 3, False, True, 5000),
        ("t1_growth_nlogn", "O(n log n)", ("O(n log n)",), PROG_NLOGN, 4, 3, False, True, 200),
        ("t1_growth_nlogn_base100", "O(n log n) @ n=100", ("O(n)", "O(n log n)"), PROG_NLOGN_BASE100, 100, 3, False, True, 2000),
        ("t1_growth_quadratic", "O(n^2)", ("O(n^2)",), PROG_QUADRATIC, 115, 3, False, True, 2000),
        ("t1_growth_cubic", "O(n^3)", ("O(n^3)",), PROG_CUBIC, 50, 2, False, True, 500),
    ]
    for cid, tcls, ecls, code, bn, rep, lnr, chk, mchk in growth_specs:
        cases[cid] = (
            lambda _cid=cid, _tc=tcls, _ec=ecls, _c=code, _bn=bn, _rep=rep, _lnr=lnr, _chk=chk, _mc=mchk:
                _eval_growth_case(_cid, _tc, _ec, _c, _bn, _lnr, _chk, _mc, base_url, exec_url, token, sha, repeats=_rep)
        )

    cases.update(_eval_task1_edge_cases(base_url, sha))
    cases.update(_eval_task1_fix_cases(base_url, sha))
    cases.update(_eval_task2_cases(base_url, sha))
    return cases


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default=os.getenv("AI_ML_SERVICE_URL", "http://localhost:8000"))
    parser.add_argument("--exec-url", default=os.getenv("EXECUTION_SERVICE_URL", "http://localhost:8082"))
    parser.add_argument("--sha", default=os.getenv("GITHUB_SHA", "unverified"))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--report-out", type=Path, default=None)
    parser.add_argument("--case", default="all")
    parser.add_argument(
        "--allow-known-bug-ids",
        default="",
        help="Comma-separated case IDs that are tracked known bugs (do not fail exit code).",
    )
    args = parser.parse_args()

    token = os.getenv("INTERNAL_API_TOKEN", "")
    cases = build_docker_cases(args.base_url, args.exec_url, token, args.sha)
    if args.case != "all":
        if args.case not in cases:
            raise SystemExit(f"Unknown case {args.case!r}. Valid: {', '.join(cases)}")
        selected = [args.case]
    else:
        selected = list(cases.keys())

    rows: list[dict[str, Any]] = []
    for cid in selected:
        try:
            row = cases[cid]()
        except Exception as exc:
            row = _row(
                cid,
                "error",
                cid,
                "successful evaluation",
                f"{type(exc).__name__}: {exc}",
                False,
                args.sha,
            )
        rows.append(row)
        print(
            "T24A_EVAL_ROW "
            + json.dumps(
                {
                    "id": row["id"],
                    "section": row["section"],
                    "result": row["result"],
                    "observed": row["observed"],
                },
                separators=(",", ":"),
            )
        )

    known_bugs = {x.strip() for x in args.allow_known_bug_ids.split(",") if x.strip()}
    passes = sum(1 for r in rows if r["result"] == "PASS")
    fails = sum(1 for r in rows if r["result"] == "FAIL")
    unexpected_fails = sum(1 for r in rows if r["result"] == "FAIL" and r["id"] not in known_bugs)

    artifact = {
        "report_version": 1,
        "commit": args.sha,
        "execution": "Docker-backed ai-ml-service + execution-service",
        "passes": passes,
        "fails": fails,
        "unexpected_fails": unexpected_fails,
        "rows": rows,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(artifact, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if args.report_out:
        md_lines = [
            "# T-24a Measured Tasks 1 & 2 Evaluation Results",
            "",
            f"Docker-backed evaluation at commit `{args.sha}`.",
            "",
            "| Case ID | Section | Input | Expected | Observed | Result | Commit | Reproduce |",
            "|---|---|---|---|---|---|---|---|",
        ]
        for r in rows:
            md_lines.append(
                f"| `{r['id']}` | `{r['section']}` | {r['input']} | {r['expected']} | "
                f"{r['observed']} | **{r['result']}** | `{r['commit'][:10]}` | `{r['reproduce']}` |"
            )
        args.report_out.parent.mkdir(parents=True, exist_ok=True)
        args.report_out.write_text("\n".join(md_lines) + "\n", encoding="utf-8")

    print(f"T24A_EVAL_SUMMARY passes={passes} fails={fails} unexpected_fails={unexpected_fails}")
    return 0 if unexpected_fails == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

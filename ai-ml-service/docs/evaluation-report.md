# Sprint 5 AI/ML Service Evaluation Report (T-24)

> **Consolidated Evaluation Document for Sprint 5**
> Covers Tasks 1 & 2 (T-24a; Prince, #221), Task 3 (T-24b; #222), and Tasks 4 & 5 (T-24c; Digvijay, #223).
> Tracking Issues: #221, #222, #223

---

## Shared Report Overview

This document provides empirical evaluation evidence for all AI/ML subsystems implemented during Sprint 5. All evaluations are performed using synthetic, sanitized code and mock model clients to guarantee zero paid API expenditures and zero exposure of private user data or student code.

This is the shared report for the three owners. Results must be measured, not assumed. Other owners can fill their own sections without replacing this file.

- **T-24a (Tasks 1 & 2)** — Complexity Analysis, Verified Fixes, Slowdown Detection & Changed-Line Highlight *(Contributed by Prince, #221)*
- **T-24b (Task 3)** — Failing Input Search & Containerized Test Batching *(Contributed by Task 3 Owner, #222)*
- **T-24c (Tasks 4 & 5)** — Sanitizer Crash Parsing, Plain-Language Crash Explanation, AI Usage Counters, Monthly AI Cost Cap, Fallback Behavior & Multi-Room Load Evaluation *(Contributed by Digvijay, #223)*

---

## Overall Evaluation Summary

| Subsystem / Evaluation Task | Owner | Implementation Scope | Evaluation Status | Empirical Evidence & Methodology |
|---|---|---|---|---|
| **T-24a: Task 1** — Complexity & Verified Fixes | Prince (#221) | US-65, US-66 | **COMPLETED (BUG #264 FILED)** | 18 Docker cases (`34/36` overall T-24a PASS, `2` FAIL on non-compiling fix verification tracked in #264); 8/8 mocked-AI pytest evaluation tests PASS |
| **T-24a: Task 2** — Slowdown & Changed Lines | Prince (#221) | US-68, US-69 | **COMPLETED** | 18/18 Docker cases PASS (8x boundary sweep, `0/100` false flags on noisy series, input-hash isolation, US-69 diff lines); no-earlier-normal-run verified in pytest |
| **T-24b: Task 3** — Failing-Input Search & Minimisation | Task 3 Owner (#222) | US-70, US-71, US-72 | **COMPLETED** | Verified via Docker CI runs #553 and #563 (11/11 passing); US-71 single container batch verified |
| **T-24c: Task 4** — Sanitizer Crash Parsing & Explanation | Digvijay (#223) | US-73, US-74, US-76, US-22 | **COMPLETED** | 16/16 sanitizer parsing matrix PASS; 3-sentence limit & canary isolation PASS; cache hits PASS |
| **T-24c: Task 5** — Usage Counters, Cost Cap, Fallback & Concurrency | Digvijay (#223) | US-75, US-24, US-78 | **COMPLETED** | Multi-room counters PASS; atomic cost cap reservations PASS; fallback mapping PASS; concurrency & stampede analysis documented |

> [!NOTE]
> **Consolidated Evaluation Summary Status:** All three evaluation sections (T-24a, T-24b, T-24c) now contain measured empirical results. Failures discovered during T-24a Docker evaluation (non-compiling fix verification) are recorded explicitly as **FAIL** with root-cause evidence rather than hidden or masked.

---

## T-24a — Complexity Analysis, Verified Fixes, Slowdown Detection & Changed Lines (Tasks 1 & 2; #221)

**Author / Evaluator:** Prince (`docs/T-24a-evaluation-tasks-1-2`)
**Evaluation Target:** Task 1 (`US-65`, `US-66`) & Task 2 (`US-68`, `US-69`)
**Commit Evaluated:** `f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98` (code and fixtures evaluated by the raw artifacts; subsequent commit reconciles report and artifacts)
**Raw Artifacts:** `tests/integration/results/t24a-evaluation.json` and `tests/integration/results/t24a-evaluation.md`

### Method

All fixtures are made-up synthetic Python programs and seeded numeric timing series in `ai-ml-service/tests/t24a_evaluation.py`. **No seed or user source code is ever executed on the host.**

1. **Docker-Backed Real Runner Evaluation:** `ai-ml-service/tests/t24a_evaluation.py` sends HTTP requests to `ai-ml-service` (`POST /v1/analyses/complexity` and `POST /v1/analyses/slowdown`). For Task 1 (`USE_STUB_RUNNER=false`), `ai-ml-service` delegates every run through `HttpInternalRunClient` to `execution-service` `POST /internal/runs` (`purpose="measurement"`), which runs inside isolated Docker containers (`collab-sandbox-python:0.2.0`, 128 MB RAM, 5 s wall-time limit, 20,000 ms aggregate budget, 10-run cap, `--network none`). Where a finite `projected_timeout_input_size` is predicted and feasible within the 5 s sandbox limit, the script additionally runs a single verification check at that predicted input size via `POST /internal/runs`.
2. **Repeatable Mocked Unit Evaluation:** `ai-ml-service/tests/test_t24a_evaluation.py` exercises all Task 1 and Task 2 claims using `StubMeasurementRunner`, `TestClient(app)`, and a mocked `LLMClient.complete` (`AsyncMock`) so **zero paid model calls** are made. In Docker runs, `consent=False` and `ai_enabled=False` (or `consent=True, ai_enabled=False`) ensure zero outbound model calls while still exercising sandbox verification and statistical analysis.
3. **Unmodified Thresholds:** All limits come from `ai-ml-service/app/config.py` and `.env.example`: `COMPLEXITY_TIMEOUT_MS=5000.0`, `COMPLEXITY_R2_POOR_FIT_THRESHOLD=0.85`, `VERIFICATION_NOISE_MARGIN_PCT=5.0`, `SLOWDOWN_FACTOR_THRESHOLD=8.0`, `SLOWDOWN_OUTLIER_THRESHOLD=3.0`, `SLOWDOWN_MIN_SAMPLES=3`.

Reproduction commands:

```bash
# Unit evaluation (mocked runner & mocked LLM client, 8 tests)
cd ai-ml-service
pytest -k "evaluation and (complexity or fix or slowdown or changed)" -v

# Real Docker evaluation (requires Docker stack via tests/integration/up.sh)
bash tests/integration/test-t24a-tasks1-2-evaluation.sh
```

---

### Task 1 — Growth Estimate (US-65, Real Docker Runner)

| Case ID | Input (Made-Up Seed) | True Class | Expected Outcome | Observed Outcome (Estimated Class, $m$, $R^2$, Predicted Limit, Measured Limit) | Pass/Fail | Commit | Reproduce |
|---|---|---|---|---|---|---|---|
| `t1_growth_constant` | `PROG_CONSTANT` (`base_n=100`, `repeats=2`, 13M ops) | $O(1)$ | `O(1)`, `proj="limit not reached"` | `O(1)`, `m=-0.01`, `R²=0.257`, `proj="limit not reached"` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_growth_constant --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_growth_linear` | `PROG_LINEAR` (`base_n=100`, `repeats=2`, `n*55k` ops) | $O(n)$ | `O(n)`, `R²>=0.85`, int limit | `O(n)`, `m=0.94`, `R²=1.0`, `proj=793`, **measured@793 = `5002.329 ms`** | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_growth_linear --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_growth_nlogn` | `PROG_NLOGN` (`base_n=4`, `repeats=2`, `n*log2(n)*450k` ops) | $O(n \log n)$ | `O(n log n)`, `R²>=0.85`, int limit | `O(n log n)`, `m=1.39`, `R²=1.0`, `proj=22`, **measured@22 = `4981.047 ms`** | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_growth_nlogn --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_growth_nlogn_base100` | `PROG_NLOGN_BASE100` (`base_n=100`, `n*log2(n)*5k` ops) | $O(n \log n)$ | Local slope $\approx 1.19 < 1.3$ classifies as `O(n)` at `[100,200,400]` | `O(n)`, `m=1.14`, `R²=1.0`, `proj=884`, **measured@884 = `5002.751 ms`** (timeout) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_growth_nlogn_base100 --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_growth_quadratic` | `PROG_QUADRATIC` (`base_n=100`, `repeats=2`, `0.26*(n/100)^2` s) | $O(n^2)$ | `O(n^2)`, `R²>=0.85`, int limit | `O(n^2)`, `m=1.86`, `R²=0.999`, `proj=443`, **measured@443 = `5003.234 ms`** (timeout) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_growth_quadratic --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_growth_cubic` | `PROG_CUBIC` (`base_n=50`, `repeats=2`, `0.065*(n/50)^3` s) | $O(n^3)$ | `O(n^3)`, `R²>=0.85`, int limit | `O(n^3)`, `m=2.58`, `R²=0.995`, `proj=220`, **measured@220 = `5003.388 ms`** (timeout) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_growth_cubic --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |

### Task 1 — Edge Cases (US-65, Real Docker Runner)

| Case ID | Input (Made-Up Seed) | Expected Outcome | Observed Outcome | Pass/Fail | Commit | Reproduce |
|---|---|---|---|---|---|---|
| `t1_edge_timeout_4n` | `PROG_TIMEOUT_4N` (sleeps 6s at `n=400`) | `est="no estimate"`, `timeout_at_size=400`, no 2-point fit | HTTP 200, `est="no estimate"`, `growth_rate=None`, `timeout_at_size=400` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_edge_timeout_4n --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_edge_budget_max_runs` | `4` inputs `["100","200","400","800"]` $\times$ `3` repeats (`12` runs > `10` cap) | HTTP 429 `RUN_BUDGET_EXCEEDED` (`max_runs_per_request`), no estimate | HTTP 429, `code=RUN_BUDGET_EXCEEDED`, `reason=max_runs_per_request` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_edge_budget_max_runs --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_edge_budget_aggregate_time` | `PROG_BUDGET_AGG_TIME` (`2.5s` $\times$ `9` runs > `20s` aggregate budget) | HTTP 429 `RUN_BUDGET_EXCEEDED` (`aggregate_time_budget`), no estimate | HTTP 429, `code=RUN_BUDGET_EXCEEDED`, `reason=aggregate_time_budget` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_edge_budget_aggregate_time --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_edge_noisy_poor_fit` | `PROG_NOISY` (`0.25s`, `0.02s`, `0.35s`) | `R² < 0.85`, `is_poor_fit=True`, weak-estimate warning | HTTP 200, `R²=0.019`, `is_poor_fit=True`, `est=O(log n)` (low confidence) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_edge_noisy_poor_fit --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_edge_flat_limit_not_reached` | `PROG_FLAT_SLEEP` (`0.20s` flat) | `growth_rate <= 0.05`, `proj_timeout="limit not reached"` | HTTP 200, `m=-0.0`, `R²=0.062`, `proj_timeout="limit not reached"` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_edge_flat_limit_not_reached --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |

### Task 1 — Verified Fix (US-66, Real Docker Runner & Mocked AI Step)

| Case ID | Input (Made-Up Seed) | Expected Outcome | Observed Outcome | Pass/Fail | Commit | Reproduce |
|---|---|---|---|---|---|---|
| `t1_fix_verified_faster` | `PROG_FIX_ORIG_SLOW_PRINT` vs `PROG_FIX_FAST_PRINT` (`consent=False`) | `verified=True`, speedup > `5.0%`, both runtimes reported | `verified=True`, `orig=116.643 ms`, `patch=34.385 ms`, `speedup=70.5%`, `error_code=CONSENT_MISSING` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_fix_verified_faster --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_fix_not_verified_slower` | `PROG_FIX_ORIG_SLOW_PRINT` vs `PROG_FIX_SLOWER_PRINT` (`160ms` sleep) | `verified=False`, `speedup=None`, slower reason | `verified=False`, `orig=116.558 ms`, `patch=217.351 ms`, `speedup=None`, `"86.5% slowdown"` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_fix_not_verified_slower --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_fix_not_verified_noise_margin` | `PROG_FIX_NOISE_ORIG` (`1.50s`) vs `PROG_FIX_NOISE_MARGIN` (`1.49s`, `repeats=2`) | `verified=False`, `speedup=None`, within `5.0%` noise margin (or jitter-slower) | `verified=False`, `orig=1572.686 ms`, `patch=1547.398 ms`, `speedup=None`, `"1.6% is within the 5.0% noise margin"` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_fix_not_verified_noise_margin --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_fix_not_verified_compile_err_stdout` | `PROG_FIX_ORIG_SLOW_PRINT` vs `PROG_FIX_COMPILE_ERROR` (`def broken(:`) | `verified=False` with compile/execution failure reason | `verified=False`, `orig=116.478 ms`, `patch=34.725 ms`, reason=`"Output mismatch on input '100'"` (did NOT report compile error) | **FAIL** *(Bug #264)* | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_fix_not_verified_compile_err_stdout --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_fix_not_verified_compile_err_silent` | `PROG_FIX_ORIG_SLOW_SILENT` (no stdout) vs `PROG_FIX_COMPILE_ERROR` (`def broken(:`) | `verified=False` (non-compiling fix must never verify) | **`verified=True`**, `orig=116.776 ms`, `patch=34.405 ms`, **`speedup=70.5%`** (`SyntaxError` exited fast with empty stdout) | **FAIL** *(Bug #264)* | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_fix_not_verified_compile_err_silent --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_fix_not_verified_output_mismatch` | `PROG_FIX_ORIG_SLOW_PRINT` vs `PROG_FIX_WRONG_OUTPUT` (`wrong:{n}`) | `verified=False`, `speedup=None`, `"Output mismatch on input ..."` | `verified=False`, `orig=117.053 ms`, `patch=34.232 ms`, `speedup=None`, `"Output mismatch on input '100'"` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_fix_not_verified_output_mismatch --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t1_fix_ai_disabled_no_ai_call` | `PROG_FIX_ORIG_SLOW_PRINT` vs `PROG_FIX_FAST_PRINT` (`consent=True, ai_enabled=False`) | `error_code=AI_DISABLED`, `suggested_fix=None`, `verified=True` | `verified=True`, `orig=116.768 ms`, `patch=34.365 ms`, `speedup=70.6%`, `error_code=AI_DISABLED` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t1_fix_ai_disabled_no_ai_call --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `test_evaluation_fix_verification_outcomes_mocked_ai` | Pytest mocked `LLMClient.complete` + `StubMeasurementRunner` | Mocked AI fix verified (`90.0%`); slower/margin/compile/mismatch unverified (`0` paid calls) | All 5 outcomes asserted with `mock_complete.await_count == 1` (consent on) and `0` calls (consent off) | **PASS** *(Unit/Mocked)* | `f9a5e0ea9c` | `cd ai-ml-service && pytest -k test_evaluation_fix_verification_outcomes_mocked_ai` |

---

### Task 2 — Slowdown Detection (US-68, Live `POST /v1/analyses/slowdown`)

Baseline for factor sweep: `[98.0, 99.0, 100.0, 101.0, 102.0]` ms (`median = 100.0 ms`, `MAD = 1.0 ms`, `outlier_threshold = 3.0` $\rightarrow$ outlier cutoff `103.0 ms`, `factor_threshold = 8.0` $\rightarrow$ factor cutoff `800.0 ms`).

| Case ID | Input (Seeded Timing / Hash) | Expected Outcome | Observed Outcome | Pass/Fail | Commit | Reproduce |
|---|---|---|---|---|---|---|
| `t2_slowdown_factor_1_0x` | `100.0 ms` (`1.00x`) | `is_slowdown=False` | `is_slowdown=False`, `factor=1.0x` (`median=100.0`, `mad=1.0`) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_slowdown_factor_1_0x --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_slowdown_factor_2_0x` | `200.0 ms` (`2.00x`) | `is_slowdown=False` | `is_slowdown=False`, `factor=2.0x` (`median=100.0`, `mad=1.0`) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_slowdown_factor_2_0x --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_slowdown_factor_5_0x` | `500.0 ms` (`5.00x`) | `is_slowdown=False` | `is_slowdown=False`, `factor=5.0x` (`median=100.0`, `mad=1.0`) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_slowdown_factor_5_0x --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_slowdown_factor_7_9x` | `790.0 ms` (`7.90x`) | `is_slowdown=False` | `is_slowdown=False`, `factor=7.9x` (`median=100.0`, `mad=1.0`) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_slowdown_factor_7_9x --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_slowdown_factor_7_99x` | `799.0 ms` (`7.99x`) | `is_slowdown=False` | `is_slowdown=False`, `factor=7.99x` (`median=100.0`, `mad=1.0`) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_slowdown_factor_7_99x --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_slowdown_factor_8_0x` | `800.0 ms` (`8.00x`) | `is_slowdown=True` | `is_slowdown=True`, `factor=8.0x` (`median=100.0`, `mad=1.0`) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_slowdown_factor_8_0x --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_slowdown_factor_8_01x` | `801.0 ms` (`8.01x`) | `is_slowdown=True` | `is_slowdown=True`, `factor=8.01x` (`median=100.0`, `mad=1.0`) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_slowdown_factor_8_01x --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_slowdown_factor_8_1x` | `810.0 ms` (`8.10x`) | `is_slowdown=True` | `is_slowdown=True`, `factor=8.1x` (`median=100.0`, `mad=1.0`) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_slowdown_factor_8_1x --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_slowdown_factor_12_0x` | `1200.0 ms` (`12.00x`) | `is_slowdown=True` | `is_slowdown=True`, `factor=12.0x` (`median=100.0`, `mad=1.0`) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_slowdown_factor_12_0x --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_slowdown_different_input_hash` | Baseline on `HASH_PRIMARY`; `1500.0 ms` on `HASH_SECONDARY` | Not compared (`is_slowdown=False`, `sample_count=1`) | `is_slowdown=False`, `sample_count=1` (`Baseline establishing (1 of 3 minimum samples collected).`) | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_slowdown_different_input_hash --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_slowdown_mad_zero` | `[100, 100, 100]` (`MAD=0`); probes `105 ms` & `800 ms` | `105 ms -> False`, `800 ms -> True` | `105 ms -> False (1.05x)`, `800 ms -> True (8.0x)` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_slowdown_mad_zero --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_slowdown_long_noisy_series` | `100` seeded runs (`seed=2026`, $\mu=100\text{ ms}, \sigma=12\text{ ms}$ + 4 spikes `<4x`) | `false_flags=0` (`factor_threshold=8.0`, `outlier_threshold=3.0`) | **`false_flags=0/100`**, `max_factor=3.72x`, `final_median=99.3 ms`, `final_mad=8.5 ms` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_slowdown_long_noisy_series --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |

### Task 2 — Changed Lines Highlight (US-69, Live `POST /v1/analyses/slowdown` & Unit Verification)

| Case ID | Input (Seeded Change) | Expected Outcome | Observed Outcome | Pass/Fail | Commit | Reproduce |
|---|---|---|---|---|---|---|
| `t2_changed_single_modified` | Modify line 2 (`b = 99`) on `9x` slow run | `is_slowdown=True`, `changed_lines=[2]`, `removed=0` | `is_slowdown=True`, `changed_lines=[2]`, `removed=0`, `avail=True` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_changed_single_modified --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_changed_single_added` | Insert line 3 (`extra = 5`) on `9x` slow run | `is_slowdown=True`, `changed_lines=[3]`, `removed=0` | `is_slowdown=True`, `changed_lines=[3]`, `removed=0`, `avail=True` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_changed_single_added --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_changed_multi_add_mod` | Modify line 2 + add lines 4, 5 on `9x` slow run | `is_slowdown=True`, `changed_lines=[2, 4, 5]`, `removed=0` | `is_slowdown=True`, `changed_lines=[2, 4, 5]`, `removed=0`, `avail=True` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_changed_multi_add_mod --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_changed_removed_replaced` | Remove line 2 + replace line 3 (`-> line 2`) on `9x` slow run | `is_slowdown=True`, `changed_lines=[2]`, `removed=1` | `is_slowdown=True`, `changed_lines=[2]`, `removed=1`, `avail=True` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_changed_removed_replaced --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_changed_unflagged_normal` | Modify line 2 on normal `1.2x` run | `is_slowdown=False`, `changed_lines=[]`, `avail=False` | `is_slowdown=False`, `changed_lines=[]`, `removed=0`, `avail=False` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_changed_unflagged_normal --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `t2_changed_no_poisoning` | Flagged run 1 edits line 2; flagged run 2 edits only line 1 | Run 1 `-> [2]`; Run 2 compares vs last normal `-> [1]` | Run 1 `-> [2]`; Run 2 `-> [1]` | **PASS** | `f9a5e0ea9c` | `python3 ai-ml-service/tests/t24a_evaluation.py --case t2_changed_no_poisoning --sha f9a5e0ea9c2d059584de85cfac1b0ff1f081ff98 --base-url <AI_ML_SERVICE_URL> --out <RESULT_JSON>` |
| `test_evaluation_changed_lines_no_earlier_normal_run_and_privacy` | Baseline measurements recorded with `line_hashes=None` + `diff_line_hashes(None, code)` + canary string | `changed_lines=[]`, `comparison_available=False`, `"No earlier normal run to compare."`, canary absent from logs | `changed_lines=[]`, `comparison_available=False`, `"No earlier normal run to compare."`, `0` canary leaks | **PASS** *(Unit)* | `f9a5e0ea9c` | `cd ai-ml-service && pytest -k test_evaluation_changed_lines_no_earlier_normal_run_and_privacy` |

---

### Unmet Claims, Bugs Discovered & Boundary Observations (T-24a)

1. **BUG (US-66 / `execution-service` + `ai-ml-service` contract) — Non-compiling or crashing fixes are not reported as `EXECUTION_FAILED` through `POST /internal/runs` (`purpose="measurement"`):**
   - **Affected Rows:** `t1_fix_not_verified_compile_err_stdout` (**FAIL**: rejected only via `OUTPUT_MISMATCH` instead of compile failure) and `t1_fix_not_verified_compile_err_silent` (**FAIL — Critical**: non-compiling `SyntaxError` fix was falsely marked **`verified: true` with `70.5%` speedup**).
   - **Root Cause:** `InternalRunController.runMeasurement()` (`execution-service/src/main/java/com/collabcode/execution/controller/InternalRunController.java`, lines 189–211) puts only `input`, `runtimes_ms`, and `output` (`stdout`) into `completed_runs` (matching `docs/schemas/internal-run-response.json` `additionalProperties: false`) and drops `exit_code`, `failure_kind`, `stderr`, and `failed`. Consequently `HttpInternalRunClient.run_measurement()` (`ai-ml-service/app/internal_runner.py`, lines 436–486) never sets `failed=True`. When original code produces empty stdout (`""`), the `SyntaxError` fix also produces empty stdout (`""`) and exits in ~34 ms, passing `verify_suggested_fix` output equivalence and beating the runtime margin.
   - **Action / Tracking:** Filed as **[#264](https://github.com/Yash-Oza-ui/collab-code-sandbox/issues/264)** (extending `internal-run-response.json` `completed_runs` and `InternalRunController.runMeasurement` + `HttpInternalRunClient` to propagate `exit_code` / `failure_kind` / `failed` and fail verification closed on non-zero exit or compile error).

2. **Boundary Note (US-65) — $O(n \log n)$ at default `[100, 200, 400]` & `README.md` vs `complexity.py` threshold wording:**
   - For $T(N) = a \cdot N \log_2 N$, the local log-log exponent over `[100, 200, 400]` is mathematically $\frac{\ln(400 \log_2 400 / (100 \log_2 100))}{\ln 4} \approx 1.19$, which falls inside `O(n)` (`m < 1.3` in `ai-ml-service/app/complexity.py` and `m < 1.25` in `ai-ml-service/README.md`). Tested with `base_input_size=100` (`t1_growth_nlogn_base100`), Docker measured `m=1.14` (`O(n)`), whereas `base_input_size=4` (`[4, 8, 16]`, local exponent $1.50$) measured `m=1.39` (`O(n log n)`).
   - Note also a minor threshold mismatch between `complexity.py` (`1.3` / `1.8`) and `ai-ml-service/README.md` (`1.25` / `1.75`).

3. **Boundary Note (US-65) — $O(1)$ flat-line $R^2$ sensitivity & `0.05 < m < 0.20`:**
   - Because Python container startup (~17–34 ms) + small OS scheduling jitter yields near-zero total variance ($SS_{\text{tot}} \approx 0$) on a constant-time curve, $R^2 = 1 - SS_{\text{res}}/SS_{\text{tot}}$ fluctuates (`0.062`–`0.257` in this run, and up to `0.749`–`0.829` across earlier runs) even on a true $O(1)$ program (`t1_growth_constant`, `t1_edge_flat_limit_not_reached`). Additionally, any $O(1)$ run whose jitter yields $0.05 < m < 0.20$ is classified `O(1)` yet bypasses the `m <= 0.05` `"limit not reached"` guard in `complexity.py`.

4. **Boundary Note (US-65) — `runner.py` 50 ms polling quantization & $O(n^2)$ / $O(n^3)$ budget window:**
   - `execution-service/runtime-images/python/runner.py` invokes `subprocess.Popen.wait(timeout=...)`, whose CPython stdlib polling loop caps at a `50 ms` interval once elapsed > 16 ms. Combined with the 5,000 ms per-run limit (`NFR4.1`) and 20,000 ms aggregate 9-run budget (`US-64`), an $O(n^3)$ Python CPU loop over `[n, 2n, 4n]` ($64\times$ growth) can spend at most ~60 ms at `n` and therefore straddles `m ≈ 2.44–2.56` across VM CPU speeds (`m=2.44` observed in CI run #46819400674 for pure CPU loops at `repeats=3`). Similarly, a CPU-bound $O(n^2)$ loop scaled to stay safely above `m=1.8` across faster CI runners can exceed the 20 s aggregate budget on slower local CPUs at `repeats=3`. Using `repeats=2` with CPU-independent delays (`0.26 * (n/100)^2` s for `PROG_QUADRATIC` and `0.065 * (n/50)^3` s for `PROG_CUBIC`) keeps 6 runs comfortably inside the 20 s budget and yields `m=1.86` (`O(n^2)`) and `m=2.58` (`O(n^3)`).

5. **Scope Note (US-69) — Reachability of `"No earlier normal run to compare."` over HTTP:**
   - `SlowdownAnalysisRequest.current_run.code` is a required `str`, so every baseline-establishing HTTP run (`min_samples >= 1`) stores `line_hashes` (`[]` when empty). `"No earlier normal run to compare."` therefore occurs only when historical numeric baseline entries exist with `line_hashes=None` (verified via `test_evaluation_changed_lines_no_earlier_normal_run_and_privacy`) or via `diff_line_hashes(None, code)`.

6. **Language Scope:** All Docker-backed Task 1 & Task 2 fixtures in this evaluation used Python (`collab-sandbox-python:0.2.0`, the runtime image built by `tests/integration/up.sh`). Compiled languages (`c`, `cpp`, `java`) and `javascript` require building their corresponding runtime images in Docker before claiming per-language Docker coverage.

---

## T-24b — Task 3: Failing-Input Search and Minimisation (#222)

### Method

All fixtures are made-up Python programs in `ai-ml-service/tests/task3_evaluation.py`. The evaluator **never executes source on the host**. It makes HTTP requests to `POST /v1/analyses/failing-input`; ai-ml-service then submits source and inputs to execution-service `POST /internal/runs` with `purpose=test_batch`, which executes inside Docker. No real student submissions or paid model calls are used. The trusted reference requires `INTERNAL_API_TOKEN`, which is never logged.

Repeatable mock-only unit checks:

```bash
cd ai-ml-service
pytest -k "evaluation and (failing_input or minimi)"
```

Real Docker evaluation:

```bash
bash tests/integration/up.sh
bash tests/integration/test-t24b-task3-evaluation.sh
```

The existing `tests/integration/run-all.sh` automatically discovers this test. An on-demand workflow in `.github/workflows/task3-evaluation-evidence.yml` uploads `tests/integration/results/task3-evaluation.json` and `task3-evaluation.md`. **Only a completed Docker-backed run provides measured evidence**. Every generated result row gives the expected outcome, observed outcome, pass/fail, SHA, and exact reproduction command. Until actual CI results are recorded, the entries below are expectations, not observations.

### Synthetic scenario matrix

| ID and input | Expected result | Trusted reference | Measured observation |
|---|---|---|---|
| `wrong_output_reference`, duplicate `1 1` | `wrong_output` | Yes | Pending Docker evidence |
| `wrong_output_unreferenced`, same code | No provable wrong output; only crashes/timeouts | No | Pending |
| `crash_empty_unref`, empty input | Crash | No | Pending |
| `crash_empty_ref`, empty input | Crash | Yes | Pending |
| `crash_negative`, `10 -5 20` | Crash, potentially reduced | No | Pending |
| `crash_negative_repeat`, same seed | Same kind and minimized input | No | Pending |
| `timeout_single`, `1` | Timeout | No | Pending |
| `correct_unreferenced`, integer sum | Nothing found in tested inputs, not proof of correctness | No | Pending |
| `correct_reference`, integer sum | No mismatch found in tested inputs | Yes | Pending |
| `host_ai_disabled_correct`, integer sum | `AI_DISABLED`, edge search still runs | No | Pending |
| `consent_disabled_correct`, integer sum | `CONSENT_MISSING`, edge search still runs | No | Pending |

An individual case can be reproduced with:

```bash
python3 ai-ml-service/tests/task3_evaluation.py --case crash_negative \
  --base-url http://localhost:8000 --sha "$(git rev-parse HEAD)" \
  --out tests/integration/results/task3-evaluation.json
```

The JSON artifact includes each case's exact reproduction command and its observed sizes, rounds, candidate count, batch count, skip headers, reference usage, and budget status. The Markdown artifact prints measured rows for the tested commit. Do not transfer results from a different SHA without identifying it.

### Measured Docker evidence — CI #553

This table contains **actual results**, not expected placeholders. They were obtained from the
Docker-backed integration job in [CI run #553](https://github.com/Yash-Oza-ui/collab-code-sandbox/actions/runs/44931090377),
at commit `e161ba9dd54a3191894be1e708ce80ae439f5381`. The run logged
`TASK3_EVAL_SUMMARY passes=11 fails=0`. It did **not** expose total
reference-plus-candidate process counts or direct container-create events, so those are
not retroactively invented. The latest CI artifact provides those fields for its own SHA.

| Scenario | Observed result | Candidate tests | Rounds | Minimizer batches | Original → reduced |
|---|---|---:|---:|---:|---|
| wrong_output_reference | wrong_output | 4 | 1 | 0 | 3 → 3 |
| wrong_output_unreferenced | none found (unreferenced) | 5 | 0 | 0 | — |
| crash_empty_unref | crash | 2 | 0 | 0 | 0 → 0 |
| crash_empty_ref | crash | 2 | 0 | 0 | 0 → 0 |
| crash_negative | crash | 8 | 2 | 1 | 8 → 5 |
| crash_negative_repeat | crash | 8 | 2 | 1 | 8 → 5 |
| timeout_single | timeout | 5 | 0 | 0 | 1 → 1 |
| correct_unreferenced | none found (unreferenced) | 5 | 0 | 0 | — |
| correct_reference | none found with reference | 4 | 0 | 0 | — |
| host_ai_disabled_correct | none found; AI disabled | 5 | 0 | 0 | — |
| consent_disabled_correct | none found; no consent | 5 | 0 | 0 | — |

The generated-input-stage **mock** is separately verified by
`test_evaluation_failing_input_mocked_ai_generated_finds_bug`:
edge cases pass, an approved mocked AI response supplies a synthetic candidate,
and only the simulated `test_batch` response finds its crash. This is **not**
evidence of a real paid model call or a real Docker-generated-script run.

Aggregate instrumentation now records every actual completed sandbox process
(`aggregate_runs_executed`, including reference checks, candidate tests,
script validation and minimizer probes), `aggregate_batch_requests`, and
`aggregate_run_cap`. The evaluator fails if the total exceeds the configured cap.
The candidate-only `tests_executed` metric is retained separately. HTTP
`X-Failing-Input-Aggregate-Runs` and `X-Failing-Input-Run-Cap` are
cross-checked against the JSON body.

A batch-container evidence JSON is produced by
`tests/integration/test-us71-test-batch.sh` using timestamp-bounded
Docker container-create events during its ten-test batch. Its assertions
require exactly one `run-` container-create event and no leftover runtime
containers. Both this JSON and Task 3's measured JSON/Markdown are uploaded
from the CI integration job as run artifacts; see that run's *Artifacts* tab.

### Aggregate and runtime-container measurements — CI #563

[CI #563](https://github.com/Yash-Oza-ui/collab-code-sandbox/actions/runs/44941833481)
ran real Docker test batches at commit `ebe0306f8b2335ee2f2a517b991078a303d7ff6c`.
Its integration job **passed** all eleven Task 3 rows with aggregate accounting enabled,
and GitHub uploaded the `task3-and-batch-evidence` artifact (raw JSON,
measured Markdown, and a separate US-71 Docker event record).

| Scenario | Candidate tests | All sandbox runs / cap | Batch requests | Finding |
|---|---:|---:|---:|---|
| wrong_output_reference | 4 | 8 / 8 | 2 | wrong_output |
| wrong_output_unreferenced | 5 | 5 / 8 | 1 | none; crash/timeout scope |
| crash_empty_unref | 2 | 2 / 8 | 1 | crash |
| crash_empty_ref | 2 | 4 / 8 | 2 | crash |
| crash_negative | 8 | 8 / 8 | 2 | crash, shrunk 8 → 5 |
| crash_negative_repeat | 8 | 8 / 8 | 2 | same reduction |
| timeout_single | 5 | 5 / 8 | 1 | timeout |
| correct_unreferenced | 5 | 5 / 8 | 1 | none found; not proven correct |
| correct_reference | 4 | 8 / 8 | 2 | none found |
| host_ai_disabled_correct | 5 | 5 / 8 | 1 | AI_DISABLED |
| consent_disabled_correct | 5 | 5 / 8 | 1 | CONSENT_MISSING |

In the same Docker CI run, US-71's ten-input batch test recorded
`batch-10-one-runtime-container-created = 1` and passed all US-71
assertions. The separate `us71-container-count.json` artifact records the
container-create count and before/after container snapshots, with its original
commit SHA. These measurements are valid for the cited commit; a subsequent
code amendment requires its own exact-SHA CI evidence, which the CI workflow
automatically uploads. The Python-only and real-model boundaries remain as
stated below.

### Scope and coverage

Conservative deterministic edge inputs are empty stdin and `1`. When the source has a recognisable token reader, the search also tries duplicates (`1 1`), multiple tokens (`1 2 3`), and valid negatives (`10 -5 20`). Maximum bounds, where unspecified, are **skipped with reason**, not invented. When no trusted reference is supplied, a wrong-output result cannot be established; a negative search result must never be described as proof of correctness.

The configured run cap `FAILING_INPUT_MAX_RUNS` is not changed. `tests_executed` counts candidate executions; `aggregate_runs_executed` counts **all completed processes**, including references, generated-script validation, and minimisation. `aggregate_batch_requests` counts outgoing batch HTTP calls, not container starts; the US-71 event evidence measures actual container starts. `minimization_rounds` and `minimization_batches` show how much work the deterministic minimizer completed. If the sandbox returns 429 `RUN_BUDGET_EXCEEDED`, a partial result must remain marked `budget_exhausted` and must not be called globally minimal. The 429 partial response is tested with a mocked batch, **not claimed as an observed real Docker refusal**.

The pair `crash_negative` and `crash_negative_repeat` uses independent requests to verify deterministic minimization results. The US-71 integration test uses Docker event measurements to confirm exactly one runtime container starts per ten-test batch and no runtime container remains. The evidence JSON is stored alongside the Task 3 artifacts. The HTTP evaluator's batch-request count is a separate metric, not an observed container count.

### Consent, Host switch, and model calls

The evaluator's AI-off and consent-off requests still exercise deterministic edge cases. The companion `test_evaluation_failing_input_consent_host_switch_no_paid_model_calls` explicitly mocks the model chain and asserts zero calls. Real Host authorization and live switch broadcasts are covered separately in `tests/integration/test-us59-ai-switch.sh`. The AI-generation-script path is covered by the existing mocked `test_generated_script_must_be_sandboxed` and the new seeded stage-order test, which finds a synthetic crash only after the mocked generated script produces an input. This explicitly satisfies mocked-stage evidence, not paid-model or real-generated-script Docker evidence.

### Unmet claims and next steps

- The earlier Docker run #553 provides the measured baseline table above. This commit's exact-SHA JSON/Markdown, aggregate counts and container events are delivered through the CI artifact and must be checked before approval. The original scenario matrix remains the set of expectations.
- Fixtures currently cover **Python**. Other supported languages require their own measured rows before claiming per-language coverage.
- A real execution-service 429 during search, direct container-start counts, and a combined Host-toggle-to-analysis end-to-end trace are **not independently measured** by this evaluator.
- If any measured row fails, retain the failure and its reason in the raw artifact and file an issue linked to the fixture, commit SHA, and reproduction command. Never hide a failure by changing budgets or fixture conditions.
- Prince should review this section, and Bhavya should confirm batch figures against the US-71 contract.

---

## T-24c — Tasks 4 & 5 Evaluation Report (Digvijay; #223)

**Author / Evaluator:** Task T-24c Engineer
**Evaluation Target:** Task 4 (US-73, US-74) & Task 5 (US-75, US-24, US-78)
**Evaluation Branch:** `docs/T-24c-evaluation-tasks-4-5`
**Tested Predecessor Commit:** `7d19ecf77f6f52ce8eec2869b1302e557010a31f` (Merged US-74 and US-78 on `origin/main`)
**Audit Commit:** `34b66cb`
**Pull Request Context:** Part of Issue #223 (Sprint 5 Consolidated Evaluation)

---

### 1. Environment and Commit Tested

| Component | Specification / Version | Classification / Operational Notes |
|---|---|---|
| **Repository** | `Yash-Oza-ui/collab-code-sandbox` | Active worktree |
| **Commit Evaluated** | `7d19ecf77f6f52ce8eec2869b1302e557010a31f` | Merged US-74 & US-78 on top of `origin/main` (`103f0c9`) |
| **Operating System** | Windows 11 Pro (x86_64 / AMD64) | Local development host |
| **Python Runtime** | Python 3.13.14 (Store distribution) | `py -3.13` launcher |
| **Test Framework** | pytest 8.3.3, anyio 4.15.1, pluggy 1.6.0 | 426 suite tests passing |
| **Web Framework** | FastAPI 0.115.x, Starlette 0.41.x, httpx 0.28.x | In-process ASGI `TestClient` |
| **Execution Environment** | In-process multi-threaded ASGI simulation | **Not external TCP network load testing** |
| **Docker Sandbox** | Docker Engine CLI / daemon | **BLOCKED — Not installed / unavailable on local host** |
| **Execution Service** | Spring Boot 3.3.x / Java 17 | Verified via recorded Surefire unit test reports |
| **Model Invocations** | Mocked `LLMClient` instances | **Zero paid calls** (100% mocked; no paid API tokens) |

---

### 2. Task 4 — Sanitizer Crash Parsing Matrix (US-73)

The sanitizer parsing matrix evaluates deterministic parsing of AddressSanitizer (ASan) and UndefinedBehaviorSanitizer (UBSan) diagnostics into exact `error_type` and `line_number` without invoking any external AI or model services (FR39.1, FR39.2, DR5, US-73).

> [!IMPORTANT]
> **Evaluation Path Distinction:**
> - **Parser Unit Test Status:** Evaluates production parser `parse_sanitizer_report()` in `ai-ml-service/app/sanitizer.py`.
> - **Docker Sandbox Execution Status:** Evaluates compiling and executing within the containerized sandbox. Because Docker is not installed on the local test host, container execution is recorded as **BLOCKED**.

| Test ID | Error Category | Language & Minimal Synthetic Fixture | Expected Type / Line | Observed Type / Line | Parser Unit Status | Docker Execution Status | Command | Evidence / Output |
|---|---|---|---|---|---|---|---|---|
| **SAN-01** | ASan: Heap Buffer Overflow | C++: `std::vector<int> v={1,2,3}; return v[5];` | `heap-buffer-overflow` / Line 5 | `heap-buffer-overflow` / Line 5 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-01]` | `summary="Detected heap-buffer-overflow at line 5."` |
| **SAN-02** | ASan: Stack Buffer Overflow | C: `char buf[8]; strcpy(buf, "long string");` | `stack-buffer-overflow` / Line 6 | `stack-buffer-overflow` / Line 6 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-02]` | `summary="Detected stack-buffer-overflow at line 6."` |
| **SAN-03** | ASan: Global Buffer Overflow | C++: `int g[5]; int main() { return g[10]; }` | `global-buffer-overflow` / Line 4 | `global-buffer-overflow` / Line 4 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-03]` | `summary="Detected global-buffer-overflow at line 4."` |
| **SAN-04** | ASan: Heap Use After Free | C++: `int* p = new int(1); delete p; return *p;` | `heap-use-after-free` / Line 6 | `heap-use-after-free` / Line 6 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-04]` | `summary="Detected heap-use-after-free at line 6."` |
| **SAN-05** | ASan: Double Free | C: `void* p = malloc(8); free(p); free(p);` | `double-free` / Line 6 | `double-free` / Line 6 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-05]` | `summary="Detected double-free at line 6."` |
| **SAN-06** | ASan: Stack Use After Return | C++: `int* f() { int x=1; return &x; }` | `stack-use-after-return` / Line 7 | `stack-use-after-return` / Line 7 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-06]` | `summary="Detected stack-use-after-return at line 7."` |
| **SAN-07** | ASan: Stack Use After Scope | C++: `int* p; { int x=1; p=&x; } return *p;` | `stack-use-after-scope` / Line 7 | `stack-use-after-scope` / Line 7 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-07]` | `summary="Detected stack-use-after-scope at line 7."` |
| **SAN-08** | ASan: Init Order Fiasco | C++: Cross-TU global static reference | `initialization-order-fiasco` / Line 12 | `initialization-order-fiasco` / Line 12 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-08]` | `summary="Detected initialization-order-fiasco at line 12."` |
| **SAN-09** | UBSan: Signed Int Overflow | C: `int x = INT_MAX; return x + 1;` | `signed-integer-overflow` / Line 5 | `signed-integer-overflow` / Line 5 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-09]` | `summary="Detected signed-integer-overflow at line 5."` |
| **SAN-10** | UBSan: Shift Out of Bounds | C: `int a = 1; return a << 32;` | `shift-out-of-bounds` / Line 4 | `shift-out-of-bounds` / Line 4 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-10]` | `summary="Detected shift-out-of-bounds at line 4."` |
| **SAN-11** | UBSan: Index Out of Bounds | C++: `int arr[5]; return arr[10];` | `index-out-of-bounds` / Line 3 | `index-out-of-bounds` / Line 3 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-11]` | `summary="Detected index-out-of-bounds at line 3."` |
| **SAN-12** | UBSan: Null Dereference | C: `int* p = NULL; return *p;` | `null-pointer-dereference` / Line 3 | `null-pointer-dereference` / Line 3 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-12]` | `summary="Detected null-pointer-dereference at line 3."` |
| **SAN-13** | UBSan: Division by Zero | C: `int zero = 0; return 100 / zero;` | `division-by-zero` / Line 3 | `division-by-zero` / Line 3 | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-13]` | `summary="Detected division-by-zero at line 3."` |
| **SAN-14** | Clean Execution | C++: `int main() { return 0; }` | `None` / `None` | `None` / `None` | **PASS** | N/A (clean run) | `pytest -k test_sanitizer_matrix_parsing[SAN-14]` | `summary=""`, clean execution yields no error |
| **SAN-15** | Non-Sanitizer Crash | C: `raise(SIGSEGV);` (no ASan diagnostics) | `None` / `None` | `None` / `None` | **PASS** | **BLOCKED** | `pytest -k test_sanitizer_matrix_parsing[SAN-15]` | `summary="Process exited with exit code 139 (no sanitizer finding)."` |
| **SAN-16** | Unsupported Language | Python submitted to crash explanation endpoint | HTTP 422 `UNSUPPORTED_LANGUAGE` | HTTP 422 `UNSUPPORTED_LANGUAGE` | **PASS** | N/A (API validation) | `pytest -k test_sanitizer_unsupported_language_rejection` | Response code 422 with structured error envelope |

---

### 3. Task 4 — Plain-Language Crash Explanation Evaluation (US-74)

Evaluated the plain-language crash explanation pipeline using a mocked LLM client with representative sanitizer crash diagnostics (FR13.1, FR39.3, FR40.2, DR5, US-74).

> [!NOTE]
> **Mocked Component Disclosure:**
> In accordance with safety rules (no paid LLM API calls), the outbound provider request is mocked using `AsyncMock`. The evaluation verifies prompt generation, deterministic summary inclusion, response parsing, sentence truncation, suggested fix extraction, and schema compliance. It does not measure external LLM hallucination rates or provider latency.

| Test ID | Verification Criteria | Expected Result | Observed Result | Status | Command | Evidence |
|---|---|---|---|---|---|---|
| **EXP-01** | Correct Crash Identification | Identifies error type and source line from summary | `error_type="heap-buffer-overflow"`, `line_number=5` | **PASS** | `pytest -k test_crash_explanation_identification_and_limits` | Response: `summary="Detected heap-buffer-overflow at line 5."` |
| **EXP-02** | 3-Sentence Short-Answer Limit | Enforces FR13.1 constraint (`<= 3` sentences) on a 5-sentence mock response | Truncates to exactly **3 sentences**; sentences 4 and 5 pruned | **PASS** | `pytest -k test_crash_explanation_identification_and_limits` | `len(split_sentences(explanation)) == 3`, sentences 4 and 5 absent |
| **EXP-03** | Suggested Fix Extraction | Produces actionable remediation advice | Non-empty fix string extracted from raw LLM output | **PASS** | `pytest -k test_crash_explanation_identification_and_limits` | `suggested_fix="Verify index bounds before accessing: if (index < v.size()) std::cout << v[index];"` |
| **EXP-04** | Response Schema Conformance | Matches T-18 v2 `CrashExplanationResponse` schema | Response contains `task`, `summary`, `error_type`, `line_number`, and `ai_step` envelope | **PASS** | `pytest -k test_crash_explanation_identification_and_limits` | HTTP 200 with schema-valid JSON envelope |
| **EXP-05** | Fallback on Provider Error | Skips AI step with `PROVIDER_ERROR` if LLM raises | `status="skipped"`, `error_code="PROVIDER_ERROR"`, deterministic summary preserved | **PASS** | `pytest -k test_fallback_provider_error` | `error_code="PROVIDER_ERROR"`, deterministic `error_type` intact |

---

### 4. Task 4 — Relevant-Code Isolation and Canary Marker Tests

To guarantee privacy and data minimization (FR40.2, US-74, US-76, NFR8.2), synthetic canary strings were embedded in a 50-line C++ file outside the active crash section (line 25):
- Top Canary: `CANARY_OUTSIDE_24C_A` (Line 1)
- Crashing Line: `int crash_val = buffer[idx];` (Line 25)
- Bottom Canary: `CANARY_SECRET_24C_B` (Line 50)

| Test ID | Target Property | Expected Prompt Content | Observed Prompt Content | Status | Command | Evidence |
|---|---|---|---|---|---|---|
| **CAN-01** | Top Canary Isolation | Top canary excluded from LLM prompt | `CANARY_OUTSIDE_24C_A` NOT present | **PASS** | `pytest -k test_canary_isolation_and_relevant_code_slicing` | `assert "CANARY_OUTSIDE_24C_A" not in prompt` |
| **CAN-02** | Bottom Canary Isolation | Bottom canary excluded from LLM prompt | `CANARY_SECRET_24C_B` NOT present | **PASS** | `pytest -k test_canary_isolation_and_relevant_code_slicing` | `assert "CANARY_SECRET_24C_B" not in prompt` |
| **CAN-03** | Relevant Code Containment | Relevant localized code slice present | `int crash_val = buffer[idx];` present | **PASS** | `pytest -k test_canary_isolation_and_relevant_code_slicing` | Crashing line located in sliced prompt window |
| **CAN-04** | Metadata Minimization | Raw ASan stack trace & container metadata excluded | `==2001==ERROR` and `#0 0x401233` NOT present | **PASS** | `pytest -k test_canary_isolation_and_relevant_code_slicing` | Prompt strictly contains localized code and deterministic summary |
| **CAN-05** | Telemetry Canary Isolation | Canaries absent from metrics and telemetry | Canaries absent from room usage and global totals | **PASS** | `pytest -k test_canary_isolation_and_relevant_code_slicing` | `assert canary not in str(get_room_usage())` |
| **CAN-06** | Logger Message Isolation | Canaries absent from server logs | Canaries absent from `caplog.records` | **PASS** | `pytest -k test_canary_isolation_and_relevant_code_slicing` | `assert canary not in " ".join(r.getMessage() for r in caplog.records)` |

---

### 5. Task 4 — Cache Behavior Evaluation

Evaluated caching behavior in `POST /v1/analyses/crash-explanation` (US-22, US-74, US-77 Stage 1).

| Test ID | Sequence Step | Cache State | Model Invocation Count | Observed Result | Status | Command | Evidence |
|---|---|---|---|---|---|---|---|
| **CACHE-01** | First Request (cold key) | Cache MISS | Increments by 1 | Model called, response generated and cached | **PASS** | `pytest -k test_crash_explanation_cache_hit_and_miss` | `model_call_count == 1`, `cache_hits == 0` |
| **CACHE-02** | Second Request (identical key) | Cache HIT | Remains unchanged (+0) | Cached explanation & fix returned instantly | **PASS** | `pytest -k test_crash_explanation_cache_hit_and_miss` | `model_call_count == 1`, `cache_hits == 1` |
| **CACHE-03** | Response Content Preservation | Cache HIT | N/A | Identical explanation and fix fields returned | **PASS** | `pytest -k test_crash_explanation_cache_hit_and_miss` | `resp2.json()["ai_step"] == resp1.json()["ai_step"]` |

---

### 6. Task 5 — AI Usage Counters Evaluation (US-75)

Evaluated counter tracking across multi-room synthetic workloads (FR40.1, US-75, NFR8.2).

**Controlled Input Sequence:**
- **Room A:** 3 model calls (100 tokens each), 2 cache hits, 1 fallback activation
- **Room B:** 2 model calls (200 tokens each), 1 cache hit, 2 fallback activations

| Test ID | Target Counter | Expected Count | Observed Count | Status | Command | Evidence |
|---|---|---|---|---|---|---|
| **CNT-01** | Room A Model Calls | 3 | 3 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `usage_a["model_calls"] == 3` |
| **CNT-02** | Room A Cache Hits | 2 | 2 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `usage_a["cache_hits"] == 2` |
| **CNT-03** | Room A Fallbacks | 1 | 1 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `usage_a["fallback_activations"] == 1` |
| **CNT-04** | Room A Token Usage | 300 | 300 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `usage_a["tokens_used"] == 300` |
| **CNT-05** | Room B Model Calls | 2 | 2 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `usage_b["model_calls"] == 2` |
| **CNT-06** | Room B Cache Hits | 1 | 1 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `usage_b["cache_hits"] == 1` |
| **CNT-07** | Room B Fallbacks | 2 | 2 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `usage_b["fallback_activations"] == 2` |
| **CNT-08** | Room B Token Usage | 400 | 400 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `usage_b["tokens_used"] == 400` |
| **CNT-09** | Global Total Model Calls | 5 | 5 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `total["total_model_calls"] == 5` |
| **CNT-10** | Global Total Cache Hits | 3 | 3 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `total["total_cache_hits"] == 3` |
| **CNT-11** | Global Total Fallbacks | 3 | 3 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `total["total_fallback_activations"] == 3` |
| **CNT-12** | Global Total Tokens | 700 | 700 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `total["total_tokens_used"] == 700` |
| **CNT-13** | Room Teardown Isolation | Clear Room A; Room B & Totals intact | Room A deleted; Room B has 2 calls; Total remains 5 | **PASS** | `pytest -k test_usage_counters_controlled_sequence_and_aggregation` | `clear_room("room-eval-a")` removes Room A only |

---

### 7. Task 5 — Monthly AI Cost Cap & Concurrent Reservations (US-24)

Evaluated monthly external AI cost cap enforcement, 80% budget threshold alerts, and atomic concurrent reservation behavior (NFR7.1, NFR7.2, NFR7.4, NFR7.5, US-24).
*Test Configuration:* Budget = `$1.00`, Token Cost = `$0.001` per token (1,000 tokens = `$1.00`).

| Test ID | Budget Stage | Cumulative Spend | Expected Behavior | Observed Behavior | Status | Command | Evidence |
|---|---|---|---|---|---|---|---|
| **CAP-01** | Below 80% Threshold | $0.70 (700 tokens) | Request admitted, alert flag `False` | Request admitted, spend `$0.70`, alert flag `False` | **PASS** | `pytest -k test_monthly_cost_cap_admission_and_rejection` | `tracker.alert_80_percent_triggered is False` |
| **CAP-02** | Crossing 80% Threshold | $0.85 (850 tokens) | Request admitted, alert log triggered once | Request admitted, spend `$0.85`, alert triggered | **PASS** | `pytest -k test_monthly_cost_cap_admission_and_rejection` | `AI_COST_CAP_ALERT: spend_usd=0.8500 budget_usd=1.0000` |
| **CAP-03** | Duplicate Alert Suppression | $0.95 (950 tokens) | No duplicate alert in same month | 0 additional alert log entries emitted | **PASS** | `pytest ai-ml-service/tests/test_cost_cap.py -k test_duplicate_alert` | Deduplication invariant preserved |
| **CAP-04** | At Budget Cap | $1.00 (1,000 tokens) | `is_cost_cap_reached() == True` | `is_cost_cap_reached() == True`, spend `$1.00` | **PASS** | `pytest -k test_monthly_cost_cap_admission_and_rejection` | `tracker.cost_cap_reached is True` |
| **CAP-05** | Sequential Rejection on Cap | $1.00 + new call | Reservation blocked with `CostCapReachedError` | Reservation raises `CostCapReachedError`; 0 model calls | **PASS** | `pytest -k test_monthly_cost_cap_admission_and_rejection` | Next outbound call rejected before provider dispatch |
| **CAP-06** | Concurrent Reservation Race | Budget headroom for 2 calls (10 threads under barrier) | Exactly 2 admitted, 8 rejected, no budget overshoot | Exactly 2 admitted, 8 rejected, active reserved = 200 tokens | **PASS** | `pytest -k test_concurrent_cost_cap_reservations_prevent_overshoot` | Atomic lock prevents concurrent over-allocation |

---

### 8. Task 5 — Fallback Behavior Evaluation (US-78)

Evaluated fallback behavior across `ai-ml-service` and `execution-service` (FallbackMessageMapper / T-18 Decision 10 / FR40.5).

> [!IMPORTANT]
> **Separation of Verification Evidence:**
> - **AI/ML Service Upstream Verification:** Asserts that when a fallback condition occurs, the AI step is cleanly skipped (`status="skipped"`), the deterministic analysis is returned intact, and the appropriate upstream `error_code` (`CONSENT_MISSING`, `AI_DISABLED`, `COST_CAP_REACHED`, `PROVIDER_ERROR`) is set.
> - **Execution-Service Downstream Message Mapping:** Maps upstream error codes to safe, student-friendly, user-facing fallback messages. The exact message strings are asserted in `execution-service/src/test/java/com/collabcode/execution/analysis/FallbackMessageMapperTest.java`, NOT in the AI/ML service.

#### AI/ML Service Upstream Error-Code Verification

| Test ID | Trigger Condition | Expected Error Code | Observed Status / Error Code | Deterministic Results Preserved | AI/ML Status | Command |
|---|---|---|---|---|---|---|
| **FB-01** | Consent missing (`consent=False`) | `CONSENT_MISSING` | `status="skipped"`, `error_code="CONSENT_MISSING"` | Yes (`error_type="heap-buffer-overflow"`, `line=5`) | **PASS** | `pytest ai-ml-service/tests/test_t24c_evaluation.py -k test_fallback_consent_missing` |
| **FB-02** | AI disabled by Host switch (US-59) | `AI_DISABLED` | `status="skipped"`, `error_code="AI_DISABLED"` *(API logic)* | Yes (`error_type="heap-buffer-overflow"`, `line=5`) | **PASS** *(API)*<br>**BLOCKED** *(US-59 UI)* | `pytest ai-ml-service/tests/test_t24c_evaluation.py -k test_fallback_ai_disabled` |
| **FB-03** | Monthly cost cap reached | `COST_CAP_REACHED` | `status="skipped"`, `error_code="COST_CAP_REACHED"` | Yes (`error_type="heap-buffer-overflow"`, `line=5`) | **PASS** | `pytest ai-ml-service/tests/test_t24c_evaluation.py -k test_monthly_cost_cap_admission_and_rejection` |
| **FB-04** | AI/ML service down / Provider error | `PROVIDER_ERROR` | `status="skipped"`, `error_code="PROVIDER_ERROR"` | Yes (`error_type="heap-buffer-overflow"`, `line=5`) | **PASS** | `pytest ai-ml-service/tests/test_t24c_evaluation.py -k test_fallback_provider_error` |

#### Execution-Service Fallback Message Mapping Verification (`FallbackMessageMapper.java`)

Exact user-facing fallback messages are asserted by `FallbackMessageMapperTest.java` in `execution-service/src/test/java/com/collabcode/execution/analysis/FallbackMessageMapperTest.java`:

| Upstream Error Code | Mapped User-Facing Fallback Message | Verification Target | Test Suite & Status |
|---|---|---|---|
| `CONSENT_MISSING` | *"AI analysis is unavailable because AI consent is turned off."* | `FallbackMessageMapper.MSG_CONSENT_MISSING` | `FallbackMessageMapperTest.testKnownErrorCodes` — **PASS** |
| `AI_DISABLED` | *"AI analysis is currently disabled."* | `FallbackMessageMapper.MSG_AI_DISABLED` | `FallbackMessageMapperTest.testKnownErrorCodes` — **PASS** |
| `COST_CAP_REACHED` | *"AI analysis is temporarily unavailable because the monthly AI limit has been reached."* | `FallbackMessageMapper.MSG_COST_CAP_REACHED` | `FallbackMessageMapperTest.testKnownErrorCodes` — **PASS** |
| `PROVIDER_ERROR` | *"AI analysis could not be completed right now."* | `FallbackMessageMapper.MSG_PROVIDER_ERROR` | `FallbackMessageMapperTest.testKnownErrorCodes` — **PASS** |
| `ROOM_RATE_LIMITED` | *"AI analysis is temporarily unavailable for this room. Please try again later."* | `FallbackMessageMapper.MSG_ROOM_RATE_LIMITED` | `FallbackMessageMapperTest.testKnownErrorCodes` — **PASS** |
| `RATE_LIMITED_PROVIDER` | *"AI analysis is temporarily unavailable. Please try again later."* | `FallbackMessageMapper.MSG_RATE_LIMITED_PROVIDER` | `FallbackMessageMapperTest.testKnownErrorCodes` — **PASS** |
| `PROVIDER_TIMEOUT` | *"AI analysis took too long and was skipped."* | `FallbackMessageMapper.MSG_PROVIDER_TIMEOUT` | `FallbackMessageMapperTest.testKnownErrorCodes` — **PASS** |
| `SERVICE_UNAVAILABLE` | *"AI analysis service is temporarily unavailable."* | `FallbackMessageMapper.MSG_SERVICE_UNAVAILABLE` | `FallbackMessageMapperTest.testKnownErrorCodes` — **PASS** |
| *(unknown / null)* | *"AI analysis could not be completed right now."* | Generic safe fallback (no internal leak) | `FallbackMessageMapperTest.testUnknownAndNullErrorCodes` — **PASS** |

#### End-to-End Fallback Integration Verification

| Test ID | Trigger Condition | Expected Result | Observed Result | Status | Command |
|---|---|---|---|---|---|
| **FB-05** | Non-Blocking Execution Preservation | Normal run output returned immediately; AI analysis runs asynchronously without blocking code execution | Run output returned with HTTP 200 without waiting for AI analysis | **PASS** | `tests/integration/test-ai-fallback-message.sh` |

---

### 9. Task 5 — Concurrent Multi-Room Load Evaluation & Stampede Analysis

A multi-room synthetic concurrency evaluation was conducted across 4 isolated rooms using 8 worker threads:
- **Simulation Setup:** 4 rooms (`room-load-alpha`, `room-load-beta`, `room-load-gamma`, `room-load-delta`), 8 worker threads in an in-process ASGI thread pool.
- **Stage 1 (Cold Cache):** 16 distinct requests across 4 rooms (4 per room) -> Expected: 16 model calls.
- **Stage 2 (Warm Cache):** 16 duplicate requests across 4 rooms (4 per room) -> Expected: 16 cache hits.
- **Stage 3 (Fallbacks):** 8 requests with `consent=False` (2 per room) -> Expected: 8 fallback activations.
- **Total Invocations:** 40 requests.

| Metric / Stage | Expected Count | Observed Count | Observed p50 Latency | Observed p95 Latency | Observed Max Latency | Status |
|---|---|---|---|---|---|---|
| **Cold Cache Requests (Model Calls)** | 16 | 16 | 37.42 ms | 47.51 ms | 47.51 ms | **PASS** |
| **Warm Cache Requests (Cache Hits)** | 16 | 16 | 25.77 ms | 40.16 ms | 40.16 ms | **PASS** |
| **Fallback Requests (`consent=False`)** | 8 | 8 | 23.54 ms | 25.42 ms | 25.42 ms | **PASS** |
| **Total Platform Requests** | 40 | 40 | — | — | — | **PASS** |
| **Rooms Tracked in Telemetry** | 4 | 4 | — | — | — | **PASS** |
| **Per-Room Counters Consistency** | 4 calls, 4 hits, 2 fallbacks per room | Exact match in all 4 rooms | — | — | — | **PASS** |

> [!NOTE]
> **Small-Sample Percentile Convention (P95 vs Max):**
> Percentiles are computed using the standard nearest-rank method ($0$-indexed integer rank: $\lfloor N \times 0.95 \rfloor$).
> For small sample sizes ($N \le 20$):
> - For $N = 16$ (Cold and Warm stages): $\text{rank} = \lfloor 16 \times 0.95 \rfloor = 15$, which corresponds to index 15 (the 16th and highest element, $s[-1]$).
> - For $N = 8$ (Fallback stage): $\text{rank} = \lfloor 8 \times 0.95 \rfloor = 7$, which corresponds to index 7 (the 8th and highest element, $s[-1]$).
> Consequently, under the nearest-rank convention for sample sizes $N=16$ and $N=8$, P95 equals the maximum observed latency by mathematical definition.

#### Cold-Cache Stampede Finding (Empirical Analysis)

When identical requests arrive simultaneously on an unpopulated (cold) cache before the first response completes, each concurrent thread experiences a cache miss and invokes the model.

To reliably exercise and measure this behavior without flakiness or deadlocks, `test_concurrent_cold_cache_stampede_behavior` synchronizes all 4 worker threads immediately before HTTP request dispatch using a 4-party barrier (`threading.Barrier(4, timeout=5.0)`):
- **Synchronized simultaneous burst:** 4 identical requests released from the barrier at the exact same instant.
- **Model calls observed:** 4 (all 4 threads experienced cache miss before any thread committed to the cache).
- **Cache hits observed:** 0 during the initial cold burst.
- **Counter integrity:** `UsageTracker` correctly and thread-safely recorded all 4 calls (200 tokens) with zero counter corruption or race condition.
- **Subsequent sequential request:** The 5th request (`wait_barrier=False`) was dispatched after cache population and hit the warm cache (0 additional model calls, 1 cache hit).
- **Test stability:** The barrier-synchronized test was executed across 15 consecutive iterations with a 100% pass rate and zero deadlocks.

> [!TIP]
> **Architectural Implication:**
> This behavior is expected in an in-memory cache without a single-flight mutex per key. For benchmarks isolating cache lookup latency from LLM latency, traffic must be staged or the cache pre-warmed.

#### UsageTracker Global State Isolation

To prevent test state leakage and guarantee test-order independence:
1. An `autouse=True` fixture (`isolate_tracker_and_cache`) in `test_t24c_evaluation.py` saves the original `_monthly_budget_override`, `_token_cost_override`, and `_clock_fn` values, resets all counters and clock before each test, and restores the original configuration values and clears cache upon teardown.
2. Individual tests that modify budget or token cost configuration (`test_monthly_cost_cap_admission_and_rejection` and `test_concurrent_cost_cap_reservations_prevent_overshoot`) enclose their test logic in `try...finally` blocks, explicitly restoring original tracker overrides and resetting counters even if an assertion fails midway.

---

### 10. Issues Discovered

1. **Host Docker Daemon Missing for C/C++ Container Sandboxes:**
   Live container execution requires a running Docker daemon to spawn isolated compiler containers (`-fsanitize=address,undefined -no-pie -g -O1`). Because Docker is not installed on this local Windows development environment, live container execution cannot run locally:
   - **Parser / Fixture unit tests:** Fully verified and PASSING via `pytest ai-ml-service/tests/test_sanitizer_parser.py` and `pytest ai-ml-service/tests/test_t24c_evaluation.py -k test_sanitizer_matrix_parsing` across all 10 synthetic ASan/UBSan fixtures.
   - **Compiler flag & limit configuration:** Verified and PASSING via `execution-service/src/test/java/com/collabcode/execution/runner/DockerRunnerSanitizerTest.java` (flags `-fsanitize=address,undefined -no-pie -g -O1`, memory limit 512MB).
   - **Docker runtime toolchain integration:** Verified in runtime image tests via `execution-service/runtime-images/tests/verify.sh` (Check #11, compiling and running `sanitizer_sample.cpp` and `sanitizer_sample.c`).
   - **Live container sandbox execution:** Blocked on local evaluation host due to missing Docker daemon; must run in a Docker-capable Linux CI runner.
2. **Cold-Cache Concurrent Stampede Window:**
   Because the in-memory cache does not employ single-flight / mutex-per-key deduplication during in-flight model queries, concurrent identical requests arriving simultaneously on an empty cache will each query the model. Counters remain strictly consistent, but duplicated LLM spend can occur in burst scenarios.
3. **US-59 Host AI Switch Availability:**
   US-59 (Host AI toggle switch UI) is not present in the current branch. The backend API gate (`ai_enabled=False`), counter tracking (`fallback_activations`), and frontend fallback mapping (`MSG_AI_DISABLED`) were verified, but the full end-to-end UI switch test remains blocked until US-59 is merged.
4. **In-Process ASGI Simulation Scope:**
   Concurrency was evaluated using FastAPI's ASGI `TestClient` over a multi-threaded Python worker pool with a mocked model delay. This validates internal application thread safety, locks, cache lookups, and counter increments, but it does not measure external TCP socket overhead, network latency, or reverse-proxy saturation.

---

### 11. Reproduction Instructions

To reproduce all evaluations deterministically:

```bash
# 1. Switch to evaluation branch
git checkout docs/T-24c-evaluation-tasks-4-5

# 2. Run the full pytest test suite (426 tests)
py -3.13 -m pytest ai-ml-service/tests

# 3. Run the evaluation test suite specifically (27 tests)
py -3.13 -m pytest ai-ml-service/tests/test_t24c_evaluation.py -v

# 4. Run the standalone evaluation runner script with detailed metrics
py -3.13 scripts/evaluate_t24c.py

# 5. Run execution-service FallbackMessageMapper unit tests (requires Java / Maven)
cd execution-service && ./mvnw test -Dtest=FallbackMessageMapperTest

# 6. Run runtime images sanitizer toolchain test (requires Linux with Docker daemon)
cd execution-service/runtime-images && bash tests/verify.sh
```

---

### 12. Limitations and Blocked Tests

| Item | Status | Root Blocker | Remediation Path |
|---|---|---|---|
| **Live Docker Sandbox Execution** | **BLOCKED** | Docker daemon not running in local Windows environment | Run `bash execution-service/runtime-images/tests/verify.sh` (Check #11) in a Linux CI runner with Docker daemon enabled, or execute execution-service sanitizer unit/integration tests (`./mvnw test -Dtest=DockerRunnerSanitizerTest`). |
| **US-59 Host AI Switch UI** | **BLOCKED** | Feature branch for US-59 not yet merged into working branch | Re-run UI toggle test once US-59 is merged. Backend API logic (`ai_enabled=False`) is fully tested and PASSING. |
| **Consolidated Evaluation Summary** | **PARTIALLY COMPLETED (PENDING T-24a)** | T-24a (Tasks 1 & 2) report must be completed and merged | Merge T-24a report into evaluation-report.md once Prince submits Task 1 & 2 results before final sprint closure. |

---

## Consolidated Summary Table (T-24c)

> *Pending verified measurements from all section owners (T-24a pending; T-24b and T-24c documented in sections above).*

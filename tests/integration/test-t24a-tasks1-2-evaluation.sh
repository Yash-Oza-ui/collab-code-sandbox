#!/usr/bin/env bash
# T-24a synthetic evaluation: Tasks 1 and 2 (complexity, verified fixes, slowdown, changed lines).
# Runs against the live Docker-backed ai-ml-service and execution-service stack.
set -euo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$dir/lib.sh"

if ! service_present ai-ml-service || ! service_present execution-service; then
  skip "t24a-evaluation" "Docker-backed services unavailable"
  exit 0
fi

AI_ML_SERVICE_URL="${AI_ML_SERVICE_URL:-$(service_url ai-ml-service)}"
EXECUTION_SERVICE_URL="${EXECUTION_SERVICE_URL:-$(service_url execution-service)}"
export AI_ML_SERVICE_URL EXECUTION_SERVICE_URL

status="$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 "$AI_ML_SERVICE_URL/health" || true)"
if [ "$status" != "200" ]; then
  if [ "${CI:-false}" = true ] || [ -n "${GITHUB_ACTIONS:-}" ]; then
    fail "t24a-evaluation" "ai-ml-service unavailable"
    exit 1
  fi
  skip "t24a-evaluation" "start tests/integration/up.sh first"
  exit 0
fi

if [ -z "${INTERNAL_API_TOKEN:-}" ]; then
  fail "t24a-evaluation" "no internal token for execution-service verification checks"
  exit 1
fi

sha="$(git -C "$REPO_ROOT" rev-parse HEAD)"
output="$REPO_ROOT/tests/integration/results/t24a-evaluation.json"
report_out="$REPO_ROOT/tests/integration/results/t24a-evaluation.md"
mkdir -p "$(dirname "$output")"

# Known tracked cross-service bug (#264: InternalRunController.runMeasurement omits exit_code/failure_kind)
# remains recorded as FAIL in the raw JSON and Markdown evidence while keeping CI green for other regressions.
known_bugs="t1_fix_not_verified_compile_err_stdout,t1_fix_not_verified_compile_err_silent"

if python3 "$REPO_ROOT/ai-ml-service/tests/t24a_evaluation.py" \
    --base-url "$AI_ML_SERVICE_URL" \
    --exec-url "$EXECUTION_SERVICE_URL" \
    --sha "$sha" \
    --out "$output" \
    --report-out "$report_out" \
    --allow-known-bug-ids "$known_bugs"; then
  pass "t24a-evaluation" "Docker Tasks 1 & 2 evidence generated"
else
  fail "t24a-evaluation" "unexpected evaluation failures; see $output"
  exit 1
fi

"""Internal container-execution client and measurement runner (US-64, US-65, T-18 Decision 7, §18).

This module coordinates repeated-run container executions with execution-service
through POST /internal/runs (purpose: "measurement") with authentication header X-Internal-Token.

Includes:
- MeasurementRunner interface (Protocol/ABC)
- StubMeasurementRunner for deterministic unit testing without Docker or external network
- HttpInternalRunClient for containerized executions through execution-service
"""

from abc import ABC, abstractmethod
import logging
import math
import re
from typing import Any, Optional
import uuid

import httpx
from pydantic import BaseModel, Field

from app.complexity import MeasurementItem
from app.config import settings

logger = logging.getLogger(__name__)

UUID_REGEX = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)


def to_uuid_string(val: str) -> str:
    """Ensure val conforms to UUID format (8-4-4-4-12 hex) as required by internal-run schema."""
    if val and UUID_REGEX.match(val):
        return val
    try:
        return str(uuid.UUID(val))
    except (ValueError, AttributeError, TypeError):
        if val:
            return str(uuid.uuid5(uuid.NAMESPACE_DNS, val))
        return str(uuid.uuid4())


class RunBudgetExceededError(Exception):
    """Raised when execution-service responds with HTTP 429 RUN_BUDGET_EXCEEDED (US-64, NFR14)."""

    def __init__(
        self,
        reason: str = "aggregate_time_budget",
        message: Optional[str] = None,
        retry_after_seconds: Optional[int] = 30,
        request_id: Optional[str] = None,
    ) -> None:
        self.code = "RUN_BUDGET_EXCEEDED"
        self.reason = reason
        self.retry_after_seconds = retry_after_seconds or 30
        self.request_id = request_id
        self.message = message or f"Repeated-run execution budget exceeded ({reason})."
        super().__init__(self.message)


class ExecutionServiceUnavailableError(Exception):
    """Raised when execution-service cannot be reached or returns an unavailable error."""

    def __init__(
        self,
        message: str,
        retry_after_seconds: Optional[int] = 5,
        code: str = "ROOM_SERVICE_UNAVAILABLE",
    ) -> None:
        self.code = code
        self.message = message
        self.retry_after_seconds = retry_after_seconds
        super().__init__(self.message)


class MeasurementRunItem(BaseModel):
    """A single input size run item from execution-service."""

    input: str
    runtimes_ms: list[float]
    output: Optional[str] = None
    exit_code: Optional[int] = None
    failure_kind: Optional[str] = None
    timed_out: bool = False
    oom_killed: bool = False
    failed: bool = False
    failure_reason: Optional[str] = None


class InternalMeasurementResult(BaseModel):
    """Aggregate result from repeated container execution."""

    request_id: str
    purpose: str = "measurement"
    completed_runs: list[MeasurementRunItem] = Field(default_factory=list)
    measurements: list[MeasurementItem] = Field(default_factory=list)
    timed_out: bool = False
    timed_out_size: Optional[int] = None
    refused: bool = False
    refusal_code: Optional[str] = None
    refusal_reason: Optional[str] = None
    retry_after_seconds: Optional[int] = None
    incomplete: bool = False
    incomplete_reason: Optional[str] = None
    failed: bool = False
    failure_reason: Optional[str] = None
    total_runs_completed: int = 0
    total_runs_requested: int = 0

    @property
    def can_estimate(self) -> bool:
        if self.refused or self.timed_out or self.incomplete or self.failed:
            return False
        return len(self.measurements) >= 3


class SanitizerReportResult(BaseModel):
    """Result from execution-service POST /internal/runs (purpose='sanitizer')."""

    status: str = "ok"
    exit_code: int = 0
    sanitizer_output: str = ""
    execution_time_ms: float = 0.0


def resolve_measurement_failure_reason(
    failure_kind: Optional[str] = None,
    oom_killed: bool = False,
    exit_code: Optional[int] = None,
    failure_reason: Optional[str] = None,
) -> str:
    """Return a concise, metadata-only failure summary for a measurement run item."""
    if failure_reason:
        return failure_reason
    if failure_kind == "compile_error":
        return "Compilation or syntax error reported."
    if oom_killed:
        return "Memory limit exceeded."
    if exit_code is not None and exit_code != 0:
        return f"Program exited with a non-zero status (exit code {exit_code})."
    return "Execution failed during measurement."


def evaluate_run_item_status(
    item: MeasurementRunItem,
    time_limit_ms: float = 5000.0,
) -> tuple[bool, bool, Optional[str]]:
    """Classify a MeasurementRunItem into (is_timed_out, is_failed, failure_reason).

    Explicit timeout metadata (timed_out or failure_kind == "timeout") takes precedence
    over failure flags because execution-service sets exit_code=124 and failed=True on
    timeouts; this preserves TIMEOUT classification rather than masking it as EXECUTION_FAILED.
    """
    runtimes_valid = all(math.isfinite(rt) and rt >= 0.0 for rt in item.runtimes_ms)
    is_timed_out = (
        bool(item.timed_out)
        or item.failure_kind == "timeout"
        or (runtimes_valid and any(rt >= time_limit_ms for rt in item.runtimes_ms))
    )
    is_failed = not is_timed_out and (
        bool(item.failed)
        or (item.exit_code is not None and item.exit_code != 0)
        or (item.failure_kind is not None and item.failure_kind != "timeout")
        or bool(item.oom_killed)
    )
    reason: Optional[str] = None
    if is_failed:
        reason = resolve_measurement_failure_reason(
            failure_kind=item.failure_kind,
            oom_killed=bool(item.oom_killed),
            exit_code=item.exit_code,
            failure_reason=item.failure_reason,
        )
    return is_timed_out, is_failed, reason


def _build_measurement_result_from_runs(
    request_id: str,
    completed_runs_raw: list[dict[str, Any]],
    inputs: list[str],
    repeats: int,
    default_output: Optional[str] = None,
) -> InternalMeasurementResult:
    """Parse raw completed_runs dictionaries into an InternalMeasurementResult.

    Per-item classification gives timeout metadata precedence over exit_code/failed flags
    (so exit_code=124, failed=True on a timeout stays timed_out=True, failed=False).
    Across distinct items, both aggregate flags (`timed_out` and `failed`) are recorded
    independently so callers can deterministically apply aggregate precedence
    (EXECUTION_FAILED > TIMEOUT > INCOMPLETE_MEASUREMENTS).
    """
    completed_run_items: list[MeasurementRunItem] = []
    measurements: list[MeasurementItem] = []
    timed_out = False
    first_timed_out_size: Optional[int] = None
    incomplete = False
    incomplete_reason: Optional[str] = None
    failed = False
    failure_reason: Optional[str] = None

    returned_inputs: set[str] = set()
    for item in completed_runs_raw:
        inp_str = str(item.get("input", ""))
        returned_inputs.add(inp_str)
        runtimes = [float(r) for r in item.get("runtimes_ms", [])]

        if "output" in item:
            item_out = item["output"]
            if item_out is None and "stdout" in item:
                item_out = item["stdout"]
        elif "stdout" in item:
            item_out = item["stdout"]
        else:
            item_out = default_output

        raw_item = MeasurementRunItem(
            input=inp_str,
            runtimes_ms=runtimes,
            output=item_out,
            exit_code=item.get("exit_code"),
            failure_kind=item.get("failure_kind"),
            timed_out=bool(item.get("timed_out")),
            oom_killed=bool(item.get("oom_killed")),
            failed=bool(item.get("failed")),
            failure_reason=item.get("failure_reason"),
        )
        item_timed_out, item_failed, item_failure_reason = evaluate_run_item_status(raw_item)

        if item_timed_out:
            timed_out = True
        if item_failed:
            failed = True
            if failure_reason is None:
                failure_reason = item_failure_reason

        completed_run_items.append(
            MeasurementRunItem(
                input=inp_str,
                runtimes_ms=runtimes,
                output=item_out,
                exit_code=raw_item.exit_code,
                failure_kind=raw_item.failure_kind,
                timed_out=item_timed_out,
                oom_killed=raw_item.oom_killed,
                failed=item_failed,
                failure_reason=item_failure_reason if item_failed else raw_item.failure_reason,
            )
        )

        # Check if any non-failing input has fewer repeats than requested
        if not item_failed and not item_timed_out and len(runtimes) < repeats:
            incomplete = True
            incomplete_reason = f"Incomplete repeats for input size '{inp_str}': expected {repeats}, received {len(runtimes)}."

        try:
            size = int(inp_str)
            measurements.append(MeasurementItem(input_size=size, runtimes_ms=runtimes))
            if item_timed_out and first_timed_out_size is None:
                first_timed_out_size = size
        except ValueError:
            pass

    # Check if any requested inputs were completely missing (unless aborted on failure/timeout)
    missing_inputs = [inp for inp in inputs if inp not in returned_inputs]
    if missing_inputs and not timed_out and not failed:
        incomplete = True
        incomplete_reason = f"Missing measurement results for input size(s): {', '.join(missing_inputs)}."

    return InternalMeasurementResult(
        request_id=request_id,
        purpose="measurement",
        completed_runs=completed_run_items,
        measurements=measurements,
        timed_out=timed_out,
        timed_out_size=first_timed_out_size,
        incomplete=incomplete,
        incomplete_reason=incomplete_reason,
        failed=failed,
        failure_reason=failure_reason,
        total_runs_completed=sum(len(item.runtimes_ms) for item in completed_run_items),
        total_runs_requested=len(inputs) * repeats,
    )


class MeasurementRunner(ABC):
    """Interface for measurement executions at geometric input sizes."""

    @abstractmethod
    async def run_measurement(
        self,
        request_id: str,
        room_id: str,
        language: str,
        code: str,
        inputs: list[str],
        repeats: int = 3,
    ) -> InternalMeasurementResult:
        """Run the program at the specified inputs and collect repeated execution runtimes."""
        pass

    async def run_sanitizer(
        self,
        request_id: str,
        room_id: str,
        language: str,
        code: str,
        stdin: str = "",
    ) -> SanitizerReportResult:
        """Run C/C++ code with sanitizers (ASan/UBSan) enabled via execution-service."""
        raise NotImplementedError("run_sanitizer is not implemented by this runner.")


class StubMeasurementRunner(MeasurementRunner):
    """Stub runner for deterministic unit testing (Sprint 3 early start / US-65 ACs).

    Never executes user code on the host; returns predefined or synthetic timings
    matching requested growth classes (constant, linear, quadratic, noisy), simulated timeouts,
    or budget refusals.
    """

    def __init__(
        self,
        growth_type: Optional[str] = None,
        base_time_ms: float = 1.0,
        timeout_sizes: Optional[set[str]] = None,
        refusal_code: Optional[str] = None,
        refusal_reason: Optional[str] = None,
        retry_after_seconds: Optional[int] = 30,
        predefined_runs: Optional[list[dict[str, Any]]] = None,
        incomplete_reason: Optional[str] = None,
        failed: bool = False,
        failure_reason: Optional[str] = None,
        default_output: Optional[str] = "",
        code_overrides: Optional[dict[str, dict[str, Any]]] = None,
        sanitizer_output: str = "SANITIZER_CLEAN",
        sanitizer_status: str = "ok",
        sanitizer_exit_code: int = 0,
    ) -> None:
        self.growth_type = growth_type
        self.base_time_ms = base_time_ms
        self.timeout_sizes = timeout_sizes or set()
        self.refusal_code = refusal_code
        self.refusal_reason = refusal_reason
        self.retry_after_seconds = retry_after_seconds
        self.predefined_runs = predefined_runs
        self.incomplete_reason = incomplete_reason
        self.failed = failed
        self.failure_reason = failure_reason
        self.default_output = default_output
        self.code_overrides = code_overrides or {}
        self.sanitizer_output = sanitizer_output
        self.sanitizer_status = sanitizer_status
        self.sanitizer_exit_code = sanitizer_exit_code
        self.call_count = 0
        self.total_runs_requested = 0
        self.last_request: Optional[dict[str, Any]] = None

    async def run_measurement(
        self,
        request_id: str,
        room_id: str,
        language: str,
        code: str,
        inputs: list[str],
        repeats: int = 3,
    ) -> InternalMeasurementResult:
        self.call_count += 1
        runs_requested = len(inputs) * repeats
        self.total_runs_requested += runs_requested
        self.last_request = {
            "request_id": request_id,
            "room_id": room_id,
            "language": language,
            "inputs": inputs,
            "repeats": repeats,
        }

        # Resolve any per-code behavior overrides for testing fixes vs original code
        override: dict[str, Any] = {}
        if self.code_overrides:
            for marker, ov in self.code_overrides.items():
                if marker in code:
                    override = ov
                    break

        failed = override.get("failed", self.failed)
        failure_reason = override.get("failure_reason", self.failure_reason)
        incomplete_reason = override.get("incomplete_reason", self.incomplete_reason)
        refusal_code = override.get("refusal_code", self.refusal_code)
        refusal_reason = override.get("refusal_reason", self.refusal_reason)
        retry_after = override.get("retry_after_seconds", self.retry_after_seconds)
        predefined_runs = override.get("predefined_runs", self.predefined_runs)
        timeout_sizes = override.get("timeout_sizes", self.timeout_sizes)
        growth_type = override.get("growth_type", self.growth_type)
        base_time_ms = override.get("base_time_ms", self.base_time_ms)
        output_val = override.get("output", self.default_output)

        # 0. Failure Simulation (compile error, crash)
        if failed:
            return InternalMeasurementResult(
                request_id=request_id,
                purpose="measurement",
                failed=True,
                failure_reason=failure_reason or "Code failed to compile or run.",
                total_runs_requested=runs_requested,
                total_runs_completed=0,
            )

        # 1. Incomplete Simulation
        if incomplete_reason:
            return InternalMeasurementResult(
                request_id=request_id,
                purpose="measurement",
                incomplete=True,
                incomplete_reason=incomplete_reason,
                total_runs_requested=runs_requested,
                total_runs_completed=0,
            )

        # 2. Budget Refusal Simulation (AC 5, US-64)
        if refusal_code == "RUN_BUDGET_EXCEEDED":
            reason = refusal_reason or "aggregate_time_budget"
            return InternalMeasurementResult(
                request_id=request_id,
                purpose="measurement",
                refused=True,
                refusal_code="RUN_BUDGET_EXCEEDED",
                refusal_reason=reason,
                retry_after_seconds=retry_after,
                total_runs_requested=runs_requested,
                total_runs_completed=0,
            )

        # 3. Predefined runs if provided
        if predefined_runs is not None:
            return _build_measurement_result_from_runs(
                request_id=request_id,
                completed_runs_raw=predefined_runs,
                inputs=inputs,
                repeats=repeats,
                default_output=output_val,
            )

        # 4. Synthetic Generation Based on growth_type
        completed_run_items: list[MeasurementRunItem] = []
        measurements: list[MeasurementItem] = []
        timed_out = False
        first_timed_out_size: Optional[int] = None
        # Default n=100 as base
        for inp_str in inputs:
            try:
                size = int(inp_str)
            except ValueError:
                size = 100

            # Check for simulated timeout
            if inp_str in timeout_sizes or str(size) in timeout_sizes:
                runtimes = [5000.0] * repeats
                timed_out = True
                if first_timed_out_size is None:
                    first_timed_out_size = size
            elif growth_type == "constant":
                # O(1) -> timings flat
                runtimes = [round(base_time_ms * (1.0 + (i * 0.02 - 0.02)), 3) for i in range(repeats)]
            elif growth_type == "linear":
                # O(n) -> time scales linearly with size / 100
                scale = size / 100.0
                runtimes = [round(base_time_ms * scale * (1.0 + (i * 0.02 - 0.02)), 3) for i in range(repeats)]
            elif growth_type == "quadratic":
                # O(n^2) -> time scales quadratically with (size / 100)^2
                scale = (size / 100.0) ** 2
                runtimes = [round(base_time_ms * scale * (1.0 + (i * 0.02 - 0.02)), 3) for i in range(repeats)]
            elif growth_type == "noisy":
                # High jitter to simulate poor fit (R^2 < 0.85)
                # Vary irregularly across repeats and sizes
                runtimes = [round(base_time_ms * ((size % 3 + 1) * 2.5 + i * 5.0), 3) for i in range(repeats)]
            else:
                # Default linear scaling
                scale = size / 100.0
                runtimes = [round(base_time_ms * scale, 3) for _ in range(repeats)]

            completed_run_items.append(MeasurementRunItem(input=inp_str, runtimes_ms=runtimes, output=output_val))
            measurements.append(MeasurementItem(input_size=size, runtimes_ms=runtimes))

        return InternalMeasurementResult(
            request_id=request_id,
            purpose="measurement",
            completed_runs=completed_run_items,
            measurements=measurements,
            timed_out=timed_out,
            timed_out_size=first_timed_out_size,
            total_runs_completed=len(inputs) * repeats,
            total_runs_requested=runs_requested,
        )

    async def run_sanitizer(
        self,
        request_id: str,
        room_id: str,
        language: str,
        code: str,
        stdin: str = "",
    ) -> SanitizerReportResult:
        self.call_count += 1
        return SanitizerReportResult(
            status=self.sanitizer_status,
            exit_code=self.sanitizer_exit_code,
            sanitizer_output=self.sanitizer_output,
            execution_time_ms=self.base_time_ms,
        )


class HttpInternalRunClient(MeasurementRunner):
    """HTTP client calling execution-service POST /internal/runs (T-18 Decision 7, §18).

    Enforces container isolation, queue sharing, per-request budget, and timeout rules
    implemented in execution-service (US-64, NFR14).
    """

    def __init__(self, base_url: Optional[str] = None, token: Optional[str] = None, timeout: Optional[float] = None) -> None:
        self.base_url = (base_url or getattr(settings, "EXECUTION_SERVICE_URL", "http://execution-service:8082")).rstrip("/")
        self.token = token or getattr(settings, "INTERNAL_API_TOKEN", "")
        self.timeout = timeout if timeout is not None else getattr(settings, "INTERNAL_RUN_TIMEOUT_SECONDS", 60.0)

    async def run_measurement(
        self,
        request_id: str,
        room_id: str,
        language: str,
        code: str,
        inputs: list[str],
        repeats: int = 3,
    ) -> InternalMeasurementResult:
        url = f"{self.base_url}/internal/runs"
        headers = {
            "Content-Type": "application/json",
            "X-Internal-Token": self.token,
        }
        # execution-service internal endpoint strictly requires request_id to conform to UUID format (8-4-4-4-12 hex)
        # per docs/schemas/internal-run-request.json.
        internal_request_id = to_uuid_string(request_id)
        payload = {
            "request_id": internal_request_id,
            "room_id": room_id,
            "purpose": "measurement",
            "language": language,
            "code": code,
            "inputs": inputs,
            "repeats": repeats,
        }

        async with httpx.AsyncClient(timeout=self.timeout) as client:
            try:
                resp = await client.post(url, json=payload, headers=headers)
            except (httpx.ConnectError, httpx.ConnectTimeout, httpx.NetworkError) as exc:
                logger.error(
                    "execution-service not reachable at %s (%s). Never returning synthetic measurements.",
                    self.base_url,
                    type(exc).__name__,
                )
                raise ExecutionServiceUnavailableError(
                    f"Execution service unavailable at {self.base_url} ({type(exc).__name__}). Measurements could not be performed."
                ) from exc
            except Exception as exc:
                logger.error("Failed to connect to execution-service internal endpoint: %s", type(exc).__name__)
                raise ExecutionServiceUnavailableError(
                    f"Failed to communicate with execution-service: {type(exc).__name__}"
                ) from exc

        # Check HTTP 429 RUN_BUDGET_EXCEEDED
        if resp.status_code == 429:
            body = resp.json()
            err = body.get("error", {})
            reason = err.get("reason", "aggregate_time_budget")
            retry_after = err.get("retry_after_seconds", 30)
            message = err.get("message", f"Repeated-run execution budget exceeded ({reason}).")
            logger.warning("Internal run refused with RUN_BUDGET_EXCEEDED: %s (reason: %s)", message, reason)
            return InternalMeasurementResult(
                request_id=request_id,
                purpose="measurement",
                refused=True,
                refusal_code="RUN_BUDGET_EXCEEDED",
                refusal_reason=reason,
                retry_after_seconds=retry_after,
                total_runs_requested=len(inputs) * repeats,
                total_runs_completed=0,
            )

        if resp.status_code == 503:
            body = {}
            try:
                body = resp.json()
            except Exception:
                pass
            err = body.get("error", {})
            err_msg = err.get("message", "Execution service queue is full or service unavailable.")
            retry = err.get("retry_after_seconds", 5)
            logger.warning("execution-service /internal/runs 503: %s", err_msg)
            raise ExecutionServiceUnavailableError(err_msg, retry_after_seconds=retry)

        if resp.status_code == 422:
            body = {}
            try:
                body = resp.json()
            except Exception:
                pass
            err = body.get("error", {})
            err_msg = err.get("message", "Execution service rejected measurement request.")
            err_code = err.get("code", "INVALID_REQUEST")
            logger.warning("execution-service /internal/runs 422: %s (%s)", err_msg, err_code)
            return InternalMeasurementResult(
                request_id=request_id,
                purpose="measurement",
                incomplete=True,
                incomplete_reason=f"Execution service could not process measurement: {err_msg}",
                total_runs_requested=len(inputs) * repeats,
                total_runs_completed=0,
            )

        if resp.status_code != 200:
            logger.warning("execution-service /internal/runs failed with status %d: %s", resp.status_code, resp.text[:200])
            raise ExecutionServiceUnavailableError(
                f"Execution service returned error status {resp.status_code}."
            )

        data = resp.json()
        completed_runs_raw = data.get("completed_runs", [])
        return _build_measurement_result_from_runs(
            request_id=request_id,
            completed_runs_raw=completed_runs_raw,
            inputs=inputs,
            repeats=repeats,
            default_output=None,
        )

    async def run_sanitizer(
        self,
        request_id: str,
        room_id: str,
        language: str,
        code: str,
        stdin: str = "",
    ) -> SanitizerReportResult:
        """Dispatch a sanitizer-enabled C/C++ execution via POST /internal/runs (US-73, US-74)."""
        url = f"{self.base_url}/internal/runs"
        headers = {
            "Content-Type": "application/json",
            "X-Internal-Token": self.token,
        }
        internal_request_id = to_uuid_string(request_id)
        payload = {
            "request_id": internal_request_id,
            "room_id": room_id,
            "purpose": "sanitizer",
            "language": language,
            "code": code,
            "stdin": stdin or "",
        }

        async with httpx.AsyncClient(timeout=self.timeout) as client:
            try:
                resp = await client.post(url, json=payload, headers=headers)
            except (httpx.ConnectError, httpx.ConnectTimeout, httpx.NetworkError) as exc:
                logger.error(
                    "execution-service not reachable at %s for sanitizer (%s).",
                    self.base_url,
                    type(exc).__name__,
                )
                raise ExecutionServiceUnavailableError(
                    f"Execution service unavailable at {self.base_url} ({type(exc).__name__}). Sanitizer check could not run."
                ) from exc
            except Exception as exc:
                logger.error("Failed to connect to execution-service sanitizer endpoint: %s", type(exc).__name__)
                raise ExecutionServiceUnavailableError(
                    f"Failed to communicate with execution-service: {type(exc).__name__}"
                ) from exc

        if resp.status_code == 429:
            body = resp.json()
            err = body.get("error", {})
            raise RunBudgetExceededError(
                reason=err.get("reason", "aggregate_time_budget"),
                message=err.get("message"),
                retry_after_seconds=err.get("retry_after_seconds", 30),
                request_id=request_id,
            )

        if resp.status_code == 503:
            body = {}
            try:
                body = resp.json()
            except Exception:
                pass
            err = body.get("error", {})
            raise ExecutionServiceUnavailableError(
                err.get("message", "Execution service queue is full or service unavailable."),
                retry_after_seconds=err.get("retry_after_seconds", 5),
            )

        if resp.status_code != 200:
            logger.warning("execution-service /internal/runs sanitizer failed with status %d", resp.status_code)
            raise ExecutionServiceUnavailableError(
                f"Execution service returned error status {resp.status_code}."
            )

        data = resp.json()
        report = data.get("sanitizer_report") or {}
        return SanitizerReportResult(
            status=str(report.get("status", "ok")),
            exit_code=int(report.get("exit_code", 0)),
            sanitizer_output=str(report.get("sanitizer_output", "")),
            execution_time_ms=float(report.get("execution_time_ms", 0.0)),
        )


_runner_instance: Optional[MeasurementRunner] = None


def get_measurement_runner() -> MeasurementRunner:
    """Return the active MeasurementRunner instance (HttpInternalRunClient by default)."""
    global _runner_instance
    if _runner_instance is None:
        if getattr(settings, "USE_STUB_RUNNER", False):
            _runner_instance = StubMeasurementRunner(growth_type="linear", base_time_ms=1.0)
        else:
            _runner_instance = HttpInternalRunClient()
    return _runner_instance


def set_measurement_runner(runner: Optional[MeasurementRunner]) -> None:
    """Inject a MeasurementRunner instance (e.g. StubMeasurementRunner in unit tests)."""
    global _runner_instance
    _runner_instance = runner

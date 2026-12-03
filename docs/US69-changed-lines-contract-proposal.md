# US-69 / FR37.3 — Changed Lines Contract Specification

**Status: Contract (PR #238) and `ai-ml-service` implementation (PR #239) merged on `main`. Open-mode multi-module `execution-service` dispatch and client-side Monaco line-highlight UI (`docs/US69-client-integration-handoff.md`) remain follow-up items; formal sign-offs from Digvijay Parmar, Femina Rathod, Bhavya Vekariya, and Het Kapadiya & Niranjan Panchal noted. Part of #220.**

## Summary & Privacy Invariant Rationale

Under US-68 (FR37, Sprint 5), the slowdown detection endpoint was implemented with `changed_lines: []` deferred to US-69. The original draft schema in `docs/schemas/slowdown-response.json` contained:
```json
"changed_lines": [ { "line": 2, "content": "    time.sleep(1.4)" } ]
```
**This original shape is not privacy-compliant:** returning or logging raw source-code line content violates project privacy invariants (NFR8.2, AC2). Raw code, line contents, diff text, tokens, or markers must never be persisted in room-scoped measurement memory, logged, or returned in telemetry/responses.

This proposal specifies the minimal contract changes required to safely support:
1. **Current line numbers to highlight** (1-based, pointing to the current editor version).
2. **Open mode module separation** (optional `module_id`).
3. **Removed-line count** (`removed_lines_count`).
4. **Availability status** (`comparison_available`).
5. **Human-readable comparison notes** (`comparison_note`, e.g., when no earlier normal run exists).

---

## Architectural Decision: Option B (Per-Line Hashes) vs Option A (Saved Versions)

### Option A Evaluation (Saved Versions)
- Investigation of `sync-service` (`RunRecord.java`, `SavedVersionSummary.java`, `ModuleRecord.java`, `ModuleService.java`, `InternalMessageController.java`) and `execution-service` (`HttpSavedVersionReader.java`, `StubSavedVersionReader.java`, `RunController.java`) confirms:
  - On `main`, `execution-service`'s `HttpSavedVersionReader` (`@Profile("!stub-permissions & !stub-snapshot")`) is implemented and calls `POST /internal/rooms/{room_id}/snapshot` (whereas `StubSavedVersionReader` is used only for `@Profile("stub-permissions | stub-snapshot")`).
  - `sync-service`'s `ModuleRecord` already stores `SavedVersion` history in memory, and `RunRecord` stores `saved_versions` metadata summaries (`module_id`, `name`, `version`, `saved_by`, `saved_at`) plus `files` (filenames only — no source code text).
  - **What is missing:** `sync-service`'s `POST /internal/rooms/{room_id}/snapshot` currently returns only the **latest** saved version (`readModuleSnapshot` / `readEntrySnapshot`) and exposes no endpoint or version parameter to retrieve an arbitrary historical `version` number referenced by an older `RunRecord`.
  - **Pair Mode Limitation:** `POST /internal/rooms/{room_id}/snapshot` rejects non-Open rooms (`422 INVALID_REQUEST`), and Option A **does not apply to Pair mode** because Pair-mode runs execute inline source (`source.kind == "inline"`) without saved module versions.
  - Furthermore, `POST /v1/analyses/slowdown` receives only `current_run` inline from `execution-service`, without historical version lookup plumbing.
- **Conclusion:** Option A cannot support Pair mode and would require adding historical version-by-number retrieval endpoints in `sync-service` and plumbing in `execution-service`.

### Option B Evaluation (Per-Line Cryptographic Hashes) — Selected
- For each qualifying **normal (non-slowdown)** run sharing the same `(room_id, input_hash)`:
  - `ai-ml-service` normalizes line endings (`\r\n` and `\r` normalized to `\n`, stripping line terminators per line) so cross-OS CRLF/LF differences do not cause false positives, UTF-8 encodes each line, and computes a SHA-256 cryptographic hash per line.
  - Only the ordered list of SHA-256 hashes is retained in room-scoped in-memory storage (`SlowdownStore`).
  - Raw source code is **never** retained in `SlowdownStore`.
- **Open-Mode vs. Pair-Mode Keying in `SlowdownStore`:**
  - All stored line hashes remain keyed under `(room_id, input_hash)` (matching US-68's slowdown baseline key — no separate baseline is introduced).
  - In **Pair mode** (or single-file runs without `module_id` / `modules`), `SlowdownStore` retains a single ordered hash list per `(room_id, input_hash)`. `changed_lines` items omit `module_id` or set `"module_id": null` (clients must treat both identically as single/primary editor mode).
  - In **Open mode** (when `current_run.modules` or `current_run.module_id` is provided), `SlowdownStore` maps `module_id -> list[str]` under `(room_id, input_hash)` for the latest normal run and diffs each submitted module strictly against its own prior normal-run hashes, emitting `"module_id": "<module_id>"` on each changed line item.
- On a flagged run (`is_slowdown == true`):
  - If a previous normal run's line hashes exist for `(room_id, input_hash)`, the service runs a deterministic line-diff algorithm (LCS) comparing previous hashes to current hashes.
  - Identifies 1-based line numbers in the **current code** that are added or modified.
  - Counts deleted lines and reports them via `removed_lines_count`.
- **Baseline preservation:** Flagged slowdown runs are **never** recorded into the baseline or the normal line-hash store, completely avoiding baseline poisoning.
- **Room lifecycle:** All stored hashes are keyed by `room_id` and are completely purged on `DELETE /v1/rooms/{room_id}/state` (FR32, US-56).

---

## Schema Changes

### 1. Request Schema (`docs/schemas/slowdown-request.json`)
Adds **optional** Open-mode properties inside `current_run` while keeping existing `"required": ["execution_time_ms", "peak_memory_mb", "code"]` unchanged for backward compatibility:
- `module_id` (`["string", "null"]`, optional): Open-mode identifier for the single submitted module in `current_run.code`.
- `modules` (`["array", "null"]`, optional): Array of `{ "module_id": string, "code": string }` objects for multi-module Open-mode runs (`additionalProperties: false`).
- **Upstream Rollout Note:** Currently, `execution-service` (`RunController.triggerAsyncAnalysis`) sends only `runSpec.getFiles().get(0).getContent()` as `current_run.code` without `module_id` or `modules`. Making these fields optional in `slowdown-request.json` keeps current `execution-service` traffic valid today while defining the exact request contract for coordinated `execution-service` Open-mode multi-module dispatch follow-up.

### 2. Response Schema (`docs/schemas/slowdown-response.json`)

#### `changed_lines`
Replaces `{ "line": int, "content": str }` with:
```json
{
  "type": "array",
  "items": {
    "type": "object",
    "properties": {
      "line": { "type": "integer", "minimum": 1 },
      "module_id": { "type": ["string", "null"] }
    },
    "required": ["line"],
    "additionalProperties": false
  }
}
```
> **Pair-Mode Note:** In Pair mode, `module_id` may be omitted (`{ "line": 2 }`) or set to `null` (`{ "line": 2, "module_id": null }`). Both satisfy the schema and must be treated identically by clients.

#### New Response Fields
| Field | Type | Schema Status | US-69 Service Behavior | Description |
|---|---|---|---|---|
| `removed_lines_count` | integer (>= 0) | Temporarily optional in `required` | Always emitted | Count of lines deleted since the previous normal run. Cannot be highlighted in current editor. |
| `comparison_available` | boolean | Temporarily optional in `required` | Always emitted | `true` if an earlier normal run existed and diff was computed; `false` otherwise. |
| `comparison_note` | string or null | Temporarily optional in `required` | Always emitted | Short status note (see exact rules below). |

> **Phased Rollout / Schema Compatibility Note:** `removed_lines_count`, `comparison_available`, and `comparison_note` are **temporarily omitted** from top-level `"required"` in `docs/schemas/slowdown-response.json` so existing pre-US-69 responses on `main` continue passing schema validation until the US-69 `ai-ml-service` implementation PR (#239) lands. **Tracked follow-up:** Once #239 is merged to `main`, move all three fields into top-level `"required"`.

### 3. Edge-Case & Delivery Rules

#### `comparison_note` Exact Rules
| Scenario | `comparison_available` | `changed_lines` | `removed_lines_count` | `comparison_note` |
|---|---|---|---|---|
| Unflagged run (`is_slowdown == false`: normal or baseline establishing) | `false` | `[]` | `0` | `null` |
| Flagged run with **no earlier normal run** (or diff skipped due to size/complexity bounds) | `false` | `[]` | `0` | `"No earlier normal run to compare."` (or size-limit note) |
| Flagged run with earlier normal run & **`removed_lines_count > 0`** (even when `changed_lines` is also non-empty) | `true` | Added/modified 1-based lines | $N \ge 1$ | `"1 line removed."` ($N=1$) or `"<N> lines removed."` ($N>1$) |
| Flagged run with earlier normal run & **`removed_lines_count == 0`** (including when `changed_lines` is also `[]` for identical code) | `true` | Added/modified 1-based lines (or `[]`) | `0` | `null` |

#### `message` vs. `result.comparison_note` on Fallback (`ai_step.status == "skipped"`)
When `ai_step.status == "skipped"`, `execution-service` (`AnalysisService`) wraps the response in a WebSocket `analysis-result` envelope with `status: "fallback"` and **replaces the top-level `message`** with the AI fallback string from `FallbackMessageMapper` (e.g., `"AI analysis skipped: user consent required."`). All deterministic fields — `changed_lines`, `removed_lines_count`, `comparison_available`, and `comparison_note` — are preserved inside `result`. Therefore, **clients MUST read `result.comparison_note` rather than top-level `message`** to display deleted-line or comparison-unavailable notes.

---

## Diffing Complexity & Memory Safety (Hirschberg Algorithm)

- **Prefix/Suffix Trimming:** Unchanged leading and trailing lines are trimmed in $O(N)$ time and $O(1)$ memory prior to diffing.
- **Hirschberg's Algorithm:** The trimmed core uses Hirschberg's divide-and-conquer LCS algorithm to compute the shortest edit script in $O(\min(m, n))$ space (linear memory), preventing unbounded dynamic programming matrix allocation.
- **Safety Caps:**
  - `MAX_INPUT_LINES = 10,000` (max raw lines in input files)
  - `MAX_DIFF_MATRIX_CELLS = 1,000,000` (max trimmed search space)
  - Files exceeding these bounds gracefully return `comparison_available: false` with an explanatory `comparison_note` and empty highlights, ensuring the service never crashes or exhausts memory.

---

## Upstream Integration & Open Mode Status

- **Pair Mode:** Full AI/ML backend support. Line highlights apply to the shared editor with `module_id: null` (or omitted).
- **Open Mode (Upstream Dependency):** `execution-service` (`RunController.triggerAsyncAnalysis`) currently passes only `runSpec.getFiles().get(0).getContent()` as `current_run.code`. To avoid inventing synthetic module identifiers, the AI/ML service emits `module_id: null` for primary module runs. The pure `diff_modules_changed_lines()` engine in `app/diff.py` is ready to consume multi-module inputs once `execution-service` adds multi-file dispatch in a future sprint.
- **Contract Approval:** Merged in PR #238 (`docs/US-69-changed-lines-contract`); AI/ML implementation tracked in PR #239.

---

## Response Examples

### 1. Slowdown Flagged with Changed Line (200 OK)
```json
{
  "request_id": "1c2d3e4f-5a6b-7c8d-9e0f-1a2b3c4d5e6f",
  "analysis_id": "2d3e4f5a-6b7c-8d9e-0f1a-2b3c4d5e6f7a",
  "task": "slowdown",
  "input_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "is_slowdown": true,
  "slowdown_factor": 14.2,
  "baseline": {
    "median_ms": 100.0,
    "mad_ms": 6.2,
    "sample_count": 7
  },
  "changed_lines": [
    {
      "line": 2
    }
  ],
  "removed_lines_count": 0,
  "comparison_available": true,
  "comparison_note": null,
  "message": "Execution runtime was 14.2x slower than normal baseline.",
  "ai_step": {
    "status": "ok",
    "error_code": null,
    "explanation": "Runtime regression caused by newly introduced blocking sleep call on line 2."
  }
}
```

### 2. Slowdown Flagged Without Earlier Normal Run (200 OK)
```json
{
  "request_id": "1c2d3e4f-5a6b-7c8d-9e0f-1a2b3c4d5e6f",
  "analysis_id": "2d3e4f5a-6b7c-8d9e-0f1a-2b3c4d5e6f7a",
  "task": "slowdown",
  "input_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "is_slowdown": true,
  "slowdown_factor": 10.0,
  "baseline": {
    "median_ms": 100.0,
    "mad_ms": 5.0,
    "sample_count": 3
  },
  "changed_lines": [],
  "removed_lines_count": 0,
  "comparison_available": false,
  "comparison_note": "No earlier normal run to compare.",
  "message": "Execution runtime was 10.0x slower than normal baseline. No earlier normal run to compare.",
  "ai_step": {
    "status": "skipped",
    "error_code": "CONSENT_MISSING",
    "explanation": null
  }
}
```

### 3. Normal Performance (Not a Slowdown, 200 OK)
```json
{
  "request_id": "1c2d3e4f-5a6b-7c8d-9e0f-1a2b3c4d5e6f",
  "analysis_id": "2d3e4f5a-6b7c-8d9e-0f1a-2b3c4d5e6f7a",
  "task": "slowdown",
  "input_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "is_slowdown": false,
  "slowdown_factor": 1.04,
  "baseline": {
    "median_ms": 100.0,
    "mad_ms": 6.2,
    "sample_count": 8
  },
  "changed_lines": [],
  "removed_lines_count": 0,
  "comparison_available": false,
  "comparison_note": null,
  "message": "Execution runtime is within normal parameters.",
  "ai_step": {
    "status": "ok",
    "error_code": null,
    "explanation": null
  }
}
```

### 4. Open Mode Multi-Module Regression with Deleted Lines (200 OK)
```json
{
  "request_id": "1c2d3e4f-5a6b-7c8d-9e0f-1a2b3c4d5e6f",
  "analysis_id": "2d3e4f5a-6b7c-8d9e-0f1a-2b3c4d5e6f7a",
  "task": "slowdown",
  "input_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "is_slowdown": true,
  "slowdown_factor": 11.5,
  "baseline": {
    "median_ms": 100.0,
    "mad_ms": 5.0,
    "sample_count": 6
  },
  "changed_lines": [
    {
      "line": 4,
      "module_id": "mod_5Lm8Np2Qr4St"
    }
  ],
  "removed_lines_count": 1,
  "comparison_available": true,
  "comparison_note": "1 line removed.",
  "message": "Execution runtime was 11.5x slower than normal baseline.",
  "ai_step": {
    "status": "ok",
    "error_code": null,
    "explanation": "Runtime regression caused by the nested loop added on line 4."
  }
}
```

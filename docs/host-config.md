# Host Configuration Reference (DR3, US-16)

> [!IMPORTANT]
> **Final per-host values are recorded ONLY after the deployment host is fixed
> and tested.** The values below are placeholder defaults. Every value must be
> overridden via environment variable or a host-specific profile file — never
> by editing Java/Python source.

## How to override a limit

### Spring Boot services (execution-service, sync-service)

Spring Boot automatically maps environment variables to properties:
- Property key: `app.execution.limits.wall-time-seconds`
- Environment variable: `APP_EXECUTION_LIMITS_WALL_TIME_SECONDS=3`

Set the env var in your host's `.env` file (git-ignored), or pass it to
`docker compose up` via the `environment:` block in `docker-compose.yml`.

### Python service (ai-ml-service)

Values are read from environment variables directly in `app/config.py`:
```
AI_MAX_TOKENS_PER_REQUEST=512 python -m uvicorn app.main:app
```
Or set them in `ai-ml-service/.env` (git-ignored, copied from `.env.example`).

---

## Full DR3 Configuration Table

| DR3 Ref  | Description                              | Owner service      | Config key / env var                              | Default     | Story (enforces) |
|----------|------------------------------------------|--------------------|---------------------------------------------------|-------------|-----------------|
| NFR4.1   | Wall-clock run limit                     | execution-service  | `APP_EXECUTION_LIMITS_WALL_TIME_SECONDS`          | `5`         | US-13 ✅         |
| NFR4.2   | Memory limit per container (MB)          | execution-service  | `APP_EXECUTION_LIMITS_MEMORY_MB`                  | `128`       | US-13 ✅         |
| NFR4.3   | Process/thread limit inside container    | execution-service  | `APP_EXECUTION_LIMITS_PIDS_LIMIT`                 | `64`        | US-13 ✅         |
| NFR4.4   | Max output cap (stdout+stderr, bytes)    | execution-service  | `APP_EXECUTION_LIMITS_MAX_OUTPUT_BYTES`           | `1048576`   | US-13 ✅         |
| NFR4.5   | Compile-stage timeout (seconds)          | execution-service  | `APP_EXECUTION_LIMITS_COMPILE_TIMEOUT_SECONDS`    | `10`        | US-13 ✅         |
| DR5      | Sanitizer / request body limit (bytes)   | execution-service  | `APP_EXECUTION_LIMITS_MAX_REQUEST_BODY_BYTES`     | `1048576`   | US-13 ✅         |
| FR16     | Max concurrent runs in queue             | execution-service  | `EXECUTION_MAX_QUEUE_LENGTH`                      | `10`        | US-11 ✅         |
| FR16     | Retry-After on QUEUE_FULL (seconds)      | execution-service  | `APP_EXECUTION_LIMITS_QUEUE_RETRY_AFTER_SECONDS`  | `5`         | US-11 ✅         |
| NFR14    | Aggregate repeated-run time budget (ms)  | execution-service  | `APP_EXECUTION_LIMITS_AGGREGATE_TIME_BUDGET_MS`   | `20000`     | US-64 ✅         |
| NFR14    | Max runs per repeated-run request        | execution-service  | `APP_EXECUTION_LIMITS_MAX_RUNS_PER_REQUEST`       | `10`        | US-64 ✅         |
| NFR14    | Retry-After on RUN_BUDGET_EXCEEDED (s)   | execution-service  | `APP_EXECUTION_LIMITS_BUDGET_RETRY_AFTER_SECONDS` | `30`        | US-64 ✅         |
| DR5      | Sanitizer container memory limit (MB)    | execution-service  | `APP_EXECUTION_LIMITS_SANITIZER_MEMORY_MB`        | `512`       | US-73 ✅         |
| NFR9     | Timeout for async AI/ML HTTP calls (s)   | execution-service  | `AI_ML_TIMEOUT_SECONDS`                           | `5`         | US-78 ✅         |
| NFR15    | Max members per room                     | sync-service       | `APP_ROOM_LIMITS_MAX_MEMBERS_PER_ROOM`            | `10`        | US-63 ✅         |
| NFR15 | Max modules per Open room (provisional) | sync-service | `APP_ROOM_LIMITS_MAX_MODULES_PER_ROOM` | `10` | US-63 ✅ |
| NFR15 | Max saved-module size in UTF-8 bytes, checked at save (provisional; `0` = no cap) | sync-service | `APP_ROOM_LIMITS_MAX_MODULE_SIZE_BYTES` | `1048576` | US-63 ✅ |
| FR31.2   | Host-leaves timeout (ms)                 | sync-service       | `APP_ROOM_LIMITS_HOST_LEAVES_TIMEOUT_MS`          | `30000`     | US-55 ✅         |
| FR31.2   | Host-leaves deadline sweep interval (ms) | sync-service       | `APP_ROOM_LIMITS_HOST_LEAVES_CHECK_INTERVAL_MS`   | `1000`      | US-55 ✅         |
| FR32     | Remote room-ended retry delay / sweep (ms)| sync-service      | `APP_ROOM_CLEANUP_RETRY_DELAY_MS` / `APP_ROOM_CLEANUP_CHECK_INTERVAL_MS` | `1000` / `500` | US-56 ✅ |
| NFR14    | Aggregate run time budget per session    | sync-service       | `APP_ROOM_LIMITS_AGGREGATE_RUN_BUDGET_MS`         | `0` (none)  | US-63 🔲         |
| NFR14    | Max runs per session                     | sync-service       | `APP_ROOM_LIMITS_MAX_RUNS_PER_SESSION`            | `0` (none)  | US-63 🔲         |
| FR15     | Run record retention (seconds, provisional) | sync-service | `APP_RUN_HISTORY_RETENTION_SECONDS` | `86400` (24h, provisional) | US-30 ✅ (period provisional) |
| FR15     | Run record sweep interval (ms) | sync-service | `APP_RUN_HISTORY_SWEEP_INTERVAL_MS` | `60000` | US-30 ✅ |
| FR34     | Audit log max entries per room           | sync-service       | `APP_AUDIT_LOG_MAX_ENTRIES`                       | `100`       | US-58 ✅ |
| FR31.2   | First Host-leaves deadline after a sync-service restart (ms); the longer of this and the Host-leaves timeout applies | sync-service | `APP_ROOM_RESTART_GRACE_MS` | `120000` | US-55 ✅ |
| FR10.1   | GitHub OAuth Client ID                   | sync-service       | `GITHUB_CLIENT_ID`                                | (none, set locally)| US-29 ✅  |
| FR10.1   | GitHub OAuth Client Secret               | sync-service       | `GITHUB_CLIENT_SECRET`                            | (none, set locally)| US-29 ✅  |
| FR10.1   | GitHub OAuth base / API / redirect URLs  | sync-service       | `APP_GITHUB_OAUTH_BASE_URL` / `API_BASE_URL` / `REDIRECT_URI` | `github.com` / `api.github.com` / (unset) | US-29 ✅ |
| FR10.1   | GitHub OAuth session & state TTL (s)     | sync-service       | `APP_GITHUB_SESSION_TTL_SECONDS` / `STATE_TTL_SECONDS` | `86400` / `600` | US-29 ✅ |
| FR10.2   | Max file import size (bytes)             | sync-service       | `APP_GITHUB_IMPORT_MAX_FILE_BYTES`                | `1048576`   | US-29 ✅         |
| FR10.2   | GitHub API request timeout (ms)          | sync-service       | `APP_GITHUB_IMPORT_TIMEOUT_MS`                    | `5000`      | US-29 ✅         |
| FR10.2   | Max imports per room per minute          | sync-service       | `APP_GITHUB_IMPORT_RATE_LIMIT_PER_MINUTE`         | `10`        | US-29 ✅         |
| FR37.2   | AI slowdown factor                       | ai-ml-service      | `AI_SLOWDOWN_FACTOR`                              | `1.0`       | US-77 ✅         |
| FR40.4   | LLM request timeout (seconds)            | ai-ml-service      | `LLM_TIMEOUT_SECONDS`                             | `10.0`      | US-16 ✅         |
| FR40.4   | Max tokens per AI request                | ai-ml-service      | `AI_MAX_TOKENS_PER_REQUEST`                       | `4096`      | US-24 ✅         |
| FR40.4   | Max input prompt length (chars)          | ai-ml-service      | `AI_MAX_PROMPT_LENGTH`                            | `4000`      | US-77 ✅         |
| FR40.3   | Optional local model toggle / URL / name | ai-ml-service      | `LOCAL_MODEL_ENABLED` / `LOCAL_MODEL_URL` / `LOCAL_MODEL_NAME` | `false` / (none) / `local-model` | US-77 ✅ |
| FR36.4   | Rules-first AI avoidance default         | ai-ml-service      | `RULES_FIRST_AI_AVOIDANCE`                        | `false`     | US-67 ✅         |
| FR40.2   | Relevant code section window/max/fallback| ai-ml-service      | `SECTION_WINDOW_LINES` / `SECTION_MAX_LINES` / `SECTION_FALLBACK_LINES` | `10` / `30` / `20` | US-76 ✅ |
| FR37.2   | Slowdown fold/outlier/samples/history    | ai-ml-service      | `SLOWDOWN_FACTOR_THRESHOLD` / `OUTLIER_THRESHOLD` / `MIN_SAMPLES` / `MAX_HISTORY` | `8.0` / `3.0` / `3` / `100` | US-68 ✅ |
| FR36.1   | Complexity base input / repeats / timeout / R² | ai-ml-service | `COMPLEXITY_BASE_INPUT_SIZE` / `DEFAULT_REPEATS` / `TIMEOUT_MS` / `R2_POOR_FIT_THRESHOLD` | `100` / `3` / `5000.0` / `0.85` | US-65 ✅ |
| FR36.3   | Optimization speedup noise margin (%)    | ai-ml-service      | `VERIFICATION_NOISE_MARGIN_PCT`                   | `5.0`       | US-66 ✅         |
| FR38     | Failing-input & minimizer caps           | ai-ml-service      | `FAILING_INPUT_MAX_RUNS` / `BUDGET_SECONDS` / `HTTP_TIMEOUT_SECONDS` / `SCRIPT_MAX_CHARS` / `MINIMIZER_MAX_ROUNDS` / `MINIMIZER_MAX_BATCHES` | `8` / `20` / `35` / `4000` / `8` / `12` | US-70 / US-72 ✅ |
| NFR5.3   | Hourly per-room AI request limit         | ai-ml-service      | `ROOM_HOURLY_LIMIT`                               | `20`        | US-22 ✅         |
| NFR7.2   | Monthly AI spend cap (USD) & token rate  | ai-ml-service      | `MONTHLY_BUDGET_USD` / `TOKEN_COST_PER_TOKEN`     | `10.0` / `0.0000035` | US-24 ✅ |

**Notes on AI limits (US-24):**
- `AI_MAX_TOKENS_PER_REQUEST`: Canonical configuration for maximum generation tokens per request (default `4096`). `LLM_MAX_OUTPUT_TOKENS` is supported as a backwards-compatible alias. Both provider request bodies and admission reservation estimates use this unified value.
- `MONTHLY_BUDGET_USD`: Must be a finite positive number (> 0, default `10.0`). Zero, negative, NaN, and infinity values are rejected at startup. Fail-closed budget enforcement: reaching budget strictly blocks all further paid AI calls.
- `ALERT_WEBHOOK_URL`: Optional HTTPS webhook URL for 80% monthly budget alerts (NFR7.4). Dispatched via a non-blocking background worker.

**sync-service database (`docs/decisions/persistence.md`):** these are connection settings, not limits.

| Env var | Default | Notes |
|---|---|---|
| `POSTGRES_PASSWORD` | none | Required. `docker compose` stops with an error until it is set in `.env`. Never commit it (NFR10). |
| `POSTGRES_USER` | `collab_sync` | Login role of sync-service. |
| `POSTGRES_DB` | `collab` | Database name. |
| `SPRING_DATASOURCE_URL` | `jdbc:postgresql://localhost:5432/collab` | `docker-compose.yml` sets `jdbc:postgresql://postgres:5432/${POSTGRES_DB}`. |

**Legend:** ✅ Enforced | 🟡 Entry created, enforcement in a future story | 🔲 Placeholder, story not yet started

---

## Worked example – lower wall-time for a low-power host

```bash
# .env on the deployment host
APP_EXECUTION_LIMITS_WALL_TIME_SECONDS=3
APP_EXECUTION_LIMITS_MEMORY_MB=64
APP_ROOM_LIMITS_MAX_MEMBERS_PER_ROOM=5
AI_MAX_TOKENS_PER_REQUEST=1024
```

Then start the stack:
```bash
docker compose --profile execution-service --profile sync-service --profile ai-ml-service up -d
```

No code change is needed. The services read the values on startup.

---

## Rules for final per-host values

1. **Do not commit host-specific values** to this repository. Use a git-ignored `.env` file on each host.
2. **Document final values** in a separate internal runbook after the deployment host is benchmarked.
3. **Re-run the full CI suite** after changing any value to ensure no test assumes a previous default.

### US-55 Host departure timeout

`APP_ROOM_LIMITS_HOST_LEAVES_TIMEOUT_MS` (default **30,000 ms**, provisional)
sets how long the Host may be disconnected before automatic closure. The
`APP_ROOM_LIMITS_HOST_LEAVES_CHECK_INTERVAL_MS` scheduler interval defaults to
**1,000 ms**. The latter controls scheduling precision, not the grace period.
The central `HostDepartureManager.closeRoom` retains the closed-room tombstone
for `4410` responses; US-56 will extend it to remove related data and document
the final tombstone retention policy in both PRs.

### US-29 GitHub OAuth and Public Repository Import

- `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`: GitHub OAuth application credentials
  configured with scopes `read:user` and `user:email` only. Kept strictly as environment
  variables and never committed (NFR10). If left unset, GitHub login is disabled while all
  other room features remain fully functional (FR10.1, FR14).
- `APP_GITHUB_IMPORT_MAX_FILE_BYTES`: Maximum size for an imported file (default **1,048,576 bytes** / 1 MiB).
  Files larger than this limit are rejected with `413 FILE_TOO_LARGE`.
- `APP_GITHUB_IMPORT_TIMEOUT_MS`: HTTP connection/read timeout for calls to `api.github.com` (default **5,000 ms**).
- `APP_GITHUB_IMPORT_RATE_LIMIT_PER_MINUTE`: Sliding window rate limit per room for import requests
  (default **10** requests per minute) to protect against abusive traffic.

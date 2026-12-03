# 🧩 Collab Code Sandbox — Collaborative Code Editor with Sandboxed Execution

**IT-314 Software Engineering | Group 32**

![Status](https://img.shields.io/badge/status-implemented-brightgreen)
![Course](https://img.shields.io/badge/course-IT--314-blue)

> Real-time collaborative code editor with CRDT-based live sync, two room modes (Pair & Open), Docker-sandboxed execution across five coursework languages, and consent-gated AI/ML code analysis.

---

## Overview

A web-based collaborative code editor where multiple users write code together in real time, see live cursors and presence, and run code safely inside isolated Docker containers. Execution results include stdout, stderr, exit code, wall-clock run time, and kernel peak memory metrics.

Rooms support two immutable modes chosen at creation:
- **Pair mode** (`teach_interview` or `debug_together` presets): one shared file with Host-controlled edit access, edit requests, Observer mode, run-permission controls, Host transfer, removal/re-admit, Audit Log, and ZIP export.
- **Open mode**: a multi-module workspace with per-module ownership, write-access grants, manual save versions, runnable/entry-file selection, saved-snapshot execution, private-by-default output with **Share to room**, and failing-module attribution.

An optional AI/ML layer (`ai-ml-service`) provides non-blocking empirical complexity estimation & verified optimization checks, slowdown regression detection with changed-line hashing, failing-input search & minimization (with **Save as Test Case**), and C/C++ ASan/UBSan crash explanations. Execution results always arrive first; paid AI calls follow a cheapest-method-first chain (cache -> deterministic rules -> optional local model -> paid LLM) gated by per-session user consent, the Host AI switch, hourly room limits, and a monthly spend cap.

For step-by-step live walkthroughs, see [docs/demo-script.md](docs/demo-script.md).

---

## Key Features

- 🔄 Real-time collaborative editing (Monaco Editor + Yjs CRDT) with live cursors, presence, and automatic reconnection
- 🤝 **Pair mode & Open mode** rooms with server-enforced edit permissions, Host controls, Audit Log, ZIP export, and optional GitHub OAuth / public repo import
- ▶️ Sandboxed Docker execution across **C++, Python, C, Java, and JavaScript** (`--network none`, non-root UID 1001, read-only filesystem, resource & queue/budget limits)
- 📊 Accurate run-stage timing and cgroup/rusage peak memory metrics, plus private-by-default Open-mode runs with **Share to room**
- 🤖 Non-blocking AI/ML analyses: empirical Big-O complexity & verified fixes, Median/MAD slowdown detection & changed-line highlights, failing-input search & minimization, and C/C++ ASan/UBSan crash explanations
- 🛡️ Privacy & cost controls: per-session user consent, Host AI switch, normalized code caching, relevant-code slicing, per-room hourly limits, and monthly USD spend cap

---

## Architecture

### High-Level User Journey

```mermaid
flowchart TD
    A["User creates Pair or Open room"] --> B["Shared Monaco editor + Yjs documents"]
    B --> C["CRDT edits, awareness & control events via sync-service (:8081)"]
    B --> D["Run request -> execution-service (:8082)"]
    D --> E["Permission & snapshot lookup via sync-service"]
    E --> F["Ephemeral Docker container executes code"]
    F --> G["Capture result/metrics and clean up container"]
    G --> H["Deliver run-result (room in Pair, runner in Open)"]
    H --> I["Async AI/ML analysis via ai-ml-service (:8000)"]
    I --> J["Separate analysis-result WebSocket follow-up (NFR9)"]
```

### Repository Structure & Services

| Path | Port | Purpose | Guide |
|---|---|---|---|
| `client/` | `3000` | React + TypeScript + Monaco + Yjs frontend | [client/README.md](client/README.md) |
| `sync-service/` | `8081` | Spring Boot WebSocket relay, room/role/module/run-record state, GitHub OAuth/import | [sync-service/README.md](sync-service/README.md) |
| `execution-service/` | `8082` | Spring Boot execution API, Docker sandbox runner, queue/budget gates, async analysis orchestrator | [execution-service/README.md](execution-service/README.md) |
| `ai-ml-service/` | `8000` | Python FastAPI service for complexity, slowdown, failing-input, crash explanation, and usage counters | [ai-ml-service/README.md](ai-ml-service/README.md) |
| `tests/integration/` | — | Docker Compose smoke & end-to-end integration test suite | [tests/integration/README.md](tests/integration/README.md) |
| `tests/load/` | — | T-22 WebSocket edit-sync latency & GC benchmark harness | [tests/load/README.md](tests/load/README.md) |
| `docs/` | — | Requirements v2, Backlog v2, API & AI/ML contracts, ADRs, host config, and [demo-script.md](docs/demo-script.md) | — |
| `.pre-commit-config.yaml` | — | Shared gitleaks secret-scanning pre-commit hook | — |

Platform features (room and owner state, removed-user block list, modules, saved tests, audit log, run records, GitHub login/import) live in `sync-service/`; AI consent, caching, rate limits, and cost cap stay in `ai-ml-service/`. See [docs/decisions/platform-home.md](docs/decisions/platform-home.md) and [docs/decisions/two-room-modes.md](docs/decisions/two-room-modes.md).

---

## 📄 Project documents

The version 2 requirement and backlog documents and their source documents. Version 1 files are kept unchanged beside them.

| Document | Where |
|---|---|
| Demo script (Pair, Open, AI/ML) | [docs/demo-script.md](docs/demo-script.md) |
| Requirements v2 | [docs/IT314_Group32_Requirements_v2_Final.md](docs/IT314_Group32_Requirements_v2_Final.md) |
| Backlog v2 | [docs/IT314_Group32_Backlog_v2_Final.md](docs/IT314_Group32_Backlog_v2_Final.md) |
| Change request CHG-01 | [docs/CHG_01.md](docs/CHG_01.md) |
| Elicitation round 2 | [docs/elicitation-round-2.md](docs/elicitation-round-2.md) |
| Stakeholders & elicitation | [docs/IT314_Group32_Stakeholders_Elicitation.md](docs/IT314_Group32_Stakeholders_Elicitation.md) |
| Service & AI/ML contracts | [docs/api-contracts.md](docs/api-contracts.md) · [docs/ai-ml-contract.md](docs/ai-ml-contract.md) |
| Host configuration (DR3) | [docs/host-config.md](docs/host-config.md) |
| Browser support matrix | [docs/browser-support.md](docs/browser-support.md) |
| AI/ML subsystem docs & evaluation | [ai-ml-service/docs/AI-ML-Service.md](ai-ml-service/docs/AI-ML-Service.md) · [ai-ml-service/docs/evaluation-report.md](ai-ml-service/docs/evaluation-report.md) |

### Decision records

| Record | Status |
|---|---|
| [Where platform features live (T-05)](docs/decisions/platform-home.md) | Accepted |
| [Two room modes (T-23)](docs/decisions/two-room-modes.md) | Accepted |
| [Persistent database for sync-service](docs/decisions/persistence.md) | Accepted |
| [Execution history retention (US-30)](docs/decisions/history-retention.md) | Provisional (24h default) |
| [Yjs GC for line attribution (T-21)](docs/decisions/t21-yjs-gc.md) | Proposed (`gc: true` kept) |
| [Line authors in Open rooms (US-53)](docs/decisions/us53-line-authors.md) | Proposed (drop FR30) |
| [Room data cleanup (US-56)](docs/decisions/us56-room-cleanup.md) | Implemented (notes open AI token hardening) |

---

## Tech Stack

| Layer | Tech |
|---|---|
| Frontend | React 19, TypeScript, Vite, Monaco Editor, Yjs (`y-websocket`, `y-monaco`), Vitest |
| Real-time Sync & Platform | Java 21 / Spring Boot 3, WebSockets, PostgreSQL 16 (see `docs/decisions/persistence.md`) |
| Execution & Sandbox Service | Java 21 / Spring Boot 3, self-managed Docker containers (`collab-sandbox-*` images) |
| AI/ML Service | Python 3.11+, FastAPI, NumPy, scikit-learn, Google Gemini / OpenAI HTTP client, pytest |

Endpoint paths, ports, and payloads follow [docs/api-contracts.md](docs/api-contracts.md) and [docs/ai-ml-contract.md](docs/ai-ml-contract.md). Judge0 and Piston are references only, not the runtime.

---

## Project Status

✅ **Core implementation complete across all four services** (`client`, `sync-service`, `execution-service`, `ai-ml-service`). Final documentation, live host benchmarking (`US-31`), and live cross-browser checks (`US-07`) are tracked in [Issues](https://github.com/Yash-Oza-ui/collab-code-sandbox/issues) and the **IT-314 Sprint Board**.

### Team Roles

| Team | Members |
|---|---|
| Frontend | Het Kapadiya, Niranjan Panchal, Chandan Luhar |
| Execution & Sandbox Engine | Jay Limbasiya, Quincy Vadi, Bhavya Vekariya, Yash Oza |
| AI/GenAI + ML | Digvijay Parmar, Chandan Luhar, Prince Gadara |
| Platform / Auth / DB / Infra / QA | Femina Rathod, Yash Oza |

---

## Getting Started (Full Stack)

```bash
git clone https://github.com/Yash-Oza-ui/collab-code-sandbox.git
cd collab-code-sandbox
cp .env.example .env   # set INTERNAL_API_TOKEN and optional LLM_API_KEY
```

1. **Build the 5 sandbox runtime images** (from repo root):
   ```bash
   docker build -t collab-sandbox-cpp:0.1.0        execution-service/runtime-images/cpp
   docker build -t collab-sandbox-python:0.2.0     execution-service/runtime-images/python
   docker build -t collab-sandbox-c:0.1.0          execution-service/runtime-images/c
   docker build -t collab-sandbox-java:0.1.0       execution-service/runtime-images/java
   docker build -t collab-sandbox-javascript:0.1.0 execution-service/runtime-images/javascript
   ```
2. **Start the backend services** (`sync-service` `:8081`, `execution-service` `:8082`, `ai-ml-service` `:8000`):
   ```bash
   EXECUTION_SPRING_PROFILES= bash tests/integration/up.sh
   bash tests/integration/smoke.sh
   ```
   *(Omitting `EXECUTION_SPRING_PROFILES=` keeps the `stub-permissions` profile active for legacy curl/integration scripts.)*
3. **Start the frontend** (`http://localhost:3000`):
   ```bash
   npm --prefix client ci
   npm --prefix client run dev
   ```
4. **Follow the live demo walkthrough:** [docs/demo-script.md](docs/demo-script.md).

Never commit API keys or real `.env` files. Follow the shared pre-commit setup below before contributing.

**Database password (once):** after `cp .env.example .env`, add a line `POSTGRES_PASSWORD=<long random value>` (for example the output of `openssl rand -hex 24`) to `.env`. Every `docker compose` command needs it. Setup, migrations and tests: [docs/decisions/persistence.md](docs/decisions/persistence.md), section 7.

### 🔐 Setup for teammates: secret scanning (do this once, before your first commit)

Every commit is scanned for secrets by [gitleaks](https://github.com/gitleaks/gitleaks) through a shared pre-commit hook (NFR10, US-32). The rules live in `.pre-commit-config.yaml`, so everyone uses the same version.

**1. Install pre-commit** (skip if `pre-commit --version` already works)

| OS | Command |
|---|---|
| Windows | `py -m pip install pre-commit` |
| macOS / Linux | `pip install pre-commit` (add `--break-system-packages` if pip refuses to install into the system Python) |

On Windows, if `pre-commit` is "not recognized" after installing, use `py -m pre_commit` in place of `pre-commit` in the commands below.

**2. Activate the hook in your clone** (run inside the repo folder)

```bash
git switch main
git pull --ff-only origin main
pre-commit install
pre-commit --version
```

The first commit after this takes a minute or two, because pre-commit downloads and builds gitleaks once. Later commits are fast.

**3. Check that it works**

```bash
pre-commit run --all-files
```

Expected: `Detect hardcoded secrets.....Passed`.

**What a blocked commit looks like**

If a staged change contains something that looks like a key, the commit is rejected and gitleaks prints the finding with the secret redacted:

```text
Detect hardcoded secrets.................................................Failed
- hook id: gitleaks
- exit code: 1

Finding:     api_key = "REDACTED"
Secret:      REDACTED
RuleID:      generic-api-key
File:        leak-test.txt
Line:        1

WRN leaks found: 1
```

When this happens:

1. Remove the secret from the file and load it from an environment variable instead. Put real values in a local `.env` file (already in `.gitignore`) and commit only a `.env.example` with placeholder values.
2. `git add` the fixed file and commit again.
3. If a real key ever reached GitHub, tell the team lead and **rotate the key**. Deleting it in a later commit is not enough, because it stays in history.

**Rules**

- Never use `git commit --no-verify` to get past the hook. A CI scan on pull requests is planned as a backstop (T-09).
- Before every PR, run `pre-commit run --all-files`.

---

## 🌿 Git Branch Naming Conventions

All team members must follow these branch naming rules. Use a short, descriptive name with hyphens and include the issue ID where applicable.

| Convention | Use | Example |
|---|---|---|
| `feature/<name>` | New features or core functionality | `feature/US-01-create-room` |
| `docs/<name>` | Documentation and team workbooks | `docs/T-06-api-contracts` |
| `fix/<name>` | Bug fixes or test failure fixes | `fix/US-02-sync-binding` |
| `test/<name>` | Test suite additions | `test/US-09-container-cleanup` |
| `refactor/<name>` | Code restructuring | `refactor/T-03-execution-service` |
| `ci/<name>` | CI/CD workflow updates | `ci/T-09-build-checks` |

For existing Sprint 1 issues, follow the branch names already stated in their **PR Instructions** to avoid confusion. The conventions above apply to new work and follow-ups.

> ❌ Direct pushes to `main` are forbidden. All changes must go through a Pull Request under the repository's branch-protection rules.

## ⚙️ How CI works

Every pull request to `main` runs the **CI** workflow (`.github/workflows/ci.yml`):

- One job per service folder: `client`, `sync-service`, `execution-service` and `ai-ml-service`. Each job builds and tests its folder.
- A folder that is still a placeholder (no `package.json`, `requirements.txt`/`pyproject.toml`, or `pom.xml`/`build.gradle` yet) is skipped with a notice and does not fail the run. The job switches on by itself as soon as that build file is merged.
- The final **`build-and-test`** job is the required status check on `main`. It is green only when every job above passed, so a failing test anywhere blocks the merge.
- Dependencies (npm, pip, Maven/Gradle) are cached to keep runs fast.

To see the result, open the **Checks** tab of your PR, or run `gh pr checks <pr-number>`. If a job is red, open it, fix the failure on your branch and push again; the checks re-run automatically.

## Contributing

1. Open your assigned issue and read the objective, acceptance criteria, your part, dependencies, and PR instructions. Comment `My part: ...` before starting.
2. Update your local `main` and create your issue branch:

   ```bash
   git switch main
   git pull --ff-only origin main
   git switch -c feature/US-01-create-room
   ```

3. Implement your part, run the required tests and secret scan, then commit and push.
4. Open a PR, attach the requested test evidence, and request the named reviewer. **One approval and a passing required CI build are needed before merging.**
5. For co-assigned issues, each person opens their own PR and follows the specified merge order. The partial PR uses `Part of #<GitHub issue number>`; only the completing PR uses `Closes #<GitHub issue number>`.

Keep **US-XX** (user story) and **T-XX** (technical task) IDs. Team labels are `Frontend` + `editor`, `Backend` + `execution-sandbox`, `ai-ml`, and `DevOps` + the relevant work-area label. Every current Sprint 1 issue has `sprint-1`, its EPIC, and its priority label.

Track work on the **IT-314 Sprint Board**. Discuss implementation and blockers in Slack `#dev`; post sprint updates in the team's sprint channel.

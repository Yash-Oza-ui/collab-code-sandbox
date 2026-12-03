# US-31: Edit Sync Latency and Room Limits on the Final Host

- **Status:** Proposal (US-31, #255)
- **Date of the runs:** 2026-12-03 (11:21–11:32 UTC for the harness runs, then the two-browser sample)
- **Requirements:** NFR1 (p95 edit latency under 200 ms under test set-up T1), NFR2 (2 to 5 users typically, up to 10 at most), NFR13 and CR13 (server-side edit-permission check), NFR15 (room limits), CR03 (development-machine and final-host measurement for every variant)
- **Harness:** `tests/load/harness.mjs` and `tests/load/cr13-compare.mjs` (T-22), used unchanged
- **Raw files:** `docs/us31-final-host/2026-12-03/` (the machine hostname was removed from every file; nothing else was changed)

## 1. What Was Measured

| Item | Value |
|---|---|
| Final host | The deployed `sync-service` on the team's Azure VM: Docker Compose, started by `tests/integration/up.sh` from the "Deploy Backend to Azure VM" workflow. The same backend serves the live client and the demo. |
| Code on the final host | `main` at `9a973f6` (#284). The deploy workflow run for that commit had completed before the first run. This includes PostgreSQL persistence (#279). |
| How the harness reached it | `--url <deployed-url>` over the public internet (HTTPS and WSS on port 8443) |
| Client machine (runs the harness) | Windows 11 laptop, Intel Core i7-12650H (16 logical processors), 15.7 GB RAM, Node.js v24.16.0. Nothing else (builds, servers, other load tests) ran on it during the final-host runs. |
| Edit-permission check | **ON** for every final-host run. The harness checks this against the server before each run (`edit_check_mode: "on"` in every file); it is not read from configuration. |
| Limits in force on the final host | People per room **10**, modules per Open room **10**, saved-module size **1,048,576 bytes**. See section 4 for how each value was confirmed on the host. |

The harness writes some fixed text into every result file that does not describe these runs: `limits_in_force` (written before US-63 merged), `disclaimer` ("Development-machine run"), and the `PENDING_US-63` label in `room_full_check`. That label means the extra join was accepted, which is expected below the limit (at 2 and 5 users). The numbers, `edit_check_mode`, `users`, `typists` and `ran_at` do describe the runs.

## 2. Results: Development Machine Next to Final Host

Development-machine rows are from `docs/us06-edit-sync-latency.md` (2026-11-20, AMD Ryzen 5 5600H, check ON). Final-host rows are from this issue. Target: p95 under 200 ms (NFR1).

| Variant | Users | Modules | Samples | p50 (ms) | p95 (ms) | Max (ms) | Target | NFR1 | Raw file | Machine |
|---|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| T1-P | 2 | 1 | 50 | 2.40 | 3.29 | 5.14 | < 200 ms | Met | `tests/load/results/T1-P-2.json` (US-06) | Development machine |
| T1-P | 2 | 1 | 50 | 32.68 | 49.80 | 59.21 | < 200 ms | **Met** | `final-T1-P-2.json` | Final host |
| T1-P | 5 | 1 | 200 | 3.03 | 5.22 | 14.99 | < 200 ms | Met | `tests/load/results/T1-P-5.json` (US-06) | Development machine |
| T1-P | 5 | 1 | 200 | 44.47 | 71.54 | 83.54 | < 200 ms | **Met** | `final-T1-P-5.json` | Final host |
| T1-P | 10 | 1 | 450 | 3.57 | 5.31 | 7.52 | < 200 ms | Met | `tests/load/results/T1-P-10.json` (US-06) | Development machine |
| T1-P | 10 | 1 | 450 | 40.66 | 52.19 | 61.63 | < 200 ms | **Met** | `final-T1-P-10.json` | Final host |
| T1-A | 2 | 1 | 100 | 2.23 | 3.52 | 5.69 | < 200 ms | Met | `tests/load/results/T1-A-2.json` (US-06) | Development machine |
| T1-A | 2 | 1 | 100 | 47.14 | 54.05 | 58.45 | < 200 ms | **Met** | `final-T1-A-2.json` | Final host |
| T1-A | 5 | 1 | 1000 | 5.33 | 8.96 | 15.02 | < 200 ms | Met | `tests/load/results/T1-A-5.json` (US-06) | Development machine |
| T1-A | 5 | 1 | 1000 | 36.86 | 47.46 | 58.02 | < 200 ms | **Met** | `final-T1-A-5.json` | Final host |
| T1-A | 10 | 1 | 4500 | 11.39 | 25.18 | 49.52 | < 200 ms | Met | `tests/load/results/T1-A-10.json` (US-06) | Development machine |
| T1-A | 10 | 1 | 4500 | 49.75 | 79.76 | 90.37 | < 200 ms | **Met** | `final-T1-A-10.json` | Final host |
| T1-O | 2 | 1 | 50 | 1.97 | 2.75 | 4.71 | < 200 ms | Met | `tests/load/results/T1-O-2.json` (US-06) | Development machine |
| T1-O | 2 | 1 | 50 | 52.00 | 73.56 | 79.80 | < 200 ms | **Met** | `final-T1-O-2.json` | Final host |
| T1-O | 5 | 3 | 300 | 3.14 | 5.83 | 7.73 | < 200 ms | Met | `tests/load/results/T1-O-5.json` (US-06) | Development machine |
| T1-O | 5 | 3 | 300 | 34.39 | 50.02 | 63.40 | < 200 ms | **Met** | `final-T1-O-5.json` | Final host |
| T1-O | 10 | 5 | 1250 | 5.49 | 9.73 | 13.42 | < 200 ms | Met | `tests/load/results/T1-O-10.json` (US-06) | Development machine |
| T1-O | 10 | 5 | 1250 | 35.72 | 51.66 | 64.22 | < 200 ms | **Met** | `final-T1-O-10.json` | Final host |

As in US-06, T1-O at 2 and 5 users used 1 and 3 modules, so that at least one user was a non-owner reader whose receipt could be measured.

**Repeats:** the rule is to repeat any run whose p95 is within 20% of 200 ms (160 ms or more). The highest final-host p95 was 79.76 ms (T1-A, 10 users), so no run needed repeating.

The final-host numbers are higher than the development-machine numbers mainly because every edit now crosses the public internet twice (typist to server, server to reader). Section 5 shows that the permission check itself adds no measurable time.

### T1-O With Ten Modules

| Run | Users | Modules | Typists | Samples | p50 (ms) | p95 (ms) | Max (ms) | NFR1 | Raw file |
|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `--modules 10` | 10 | 10 | 10 | 0 | – | – | – | Not measurable | `final-T1-O-10-modules10.json` |
| `--modules 9` (nearest measurable) | 10 | 9 | 9 | 450 | 45.57 | 65.53 | 72.98 | **Met** | `final-T1-O-10-modules9.json` |

With `--modules 10 --users 10`, all ten modules were requested and approved on the final host, so ten modules fit within the module limit. The harness gives each module to one user, so with ten users every user is an owner and no one is left to read. The harness measures latency only at readers, so this run has no samples. Changing the harness is not allowed for this issue. The nearest measurable case, nine modules with nine typists and one reader at ten users, met NFR1 with p95 65.53 ms. The module limit default of 10 therefore stays, and no host value was lowered.

## 3. Two-Browser Real Sample (Final Host)

This repeats `docs/us06-edit-sync-latency.md` section 2, using the live client (`collab-code-sandbox.vercel.app`) and the final-host sync-service over the real network, with the check ON.

- **Browser A (Host, sender):** a Chromium-based desktop browser window on the laptop. It replaced line 1 of the editor with `# p:<Date.now()>` through `monaco.editor` `applyEdits` 35 times, about every 250 ms (the median gap was 263–265 ms).
- **Browser B (reader, receiver):** Microsoft Edge 158 with its own profile, so it had a separate session and was a separate person in the room. It was on the same laptop, so both browsers used the same clock. When a probe appeared in `.monaco-editor .view-lines`, a `MutationObserver` recorded `Date.now() - sentMs`.
- Percentiles use the nearest rank. Raw values: `two-browser-pair.json`, `two-browser-open.json`.

| Mode | Samples | p50 (ms) | p95 (ms) | Max (ms) | Target | NFR1 | Development machine (US-06) p95 |
|---|---:|---:|---:|---:|---:|---|---:|
| Pair mode (Debug together, Host typing) | 35 | 59 | 81 | 88 | < 200 ms | **Met** | 69 |
| Open mode (Host typing in its own module `main.py`, B reading it live) | 35 | 53 | 72 | 74 | < 200 ms | **Met** | 57 |

## 4. Limits on the Final Host (NFR15, US-63)

| Limit | Value in force | How it was confirmed on the final host | Result |
|---|---:|---|---|
| People per room (`APP_ROOM_LIMITS_MAX_MEMBERS_PER_ROOM`) | 10 | All five 10-user harness runs: 10 people joined, and the eleventh join got `join-refused` `ROOM_FULL` (`room_full_check.status: "ENFORCED"`). At 2 and 5 users the extra join was accepted, as expected below the limit. `client/tests/integration/us63-room-limits.mjs` against the final host: eleventh join refused, a reconnect from the same session accepted and counted once, and the Host returning with the owner token accepted. | **Enforced** |
| Modules per Open room (`APP_ROOM_LIMITS_MAX_MODULES_PER_ROOM`) | 10 | Ten modules were requested and approved in `final-T1-O-10-modules10.json`. `us63-room-limits.mjs` against the final host: `LIMIT_REACHED` on creation and on approval past 10, and the refused request stays pending. | **Enforced** |
| Saved-module size (`APP_ROOM_LIMITS_MAX_MODULE_SIZE_BYTES`) | 1,048,576 bytes | `client/tests/integration/us63-module-size-limit.mjs` against the final host: a save of exactly the limit is stored, and one byte over is refused with `LIMIT_REACHED` while the old version stays. UTF-8 bytes are counted, not characters. | **Enforced** |

Both integration tests read the limit from the same setting names, and when unset they use the defaults (10 / 10 / 1,048,576). They passed against the final host with the defaults, so the host runs the default values. Logs: `integration-us63-room-limits.log`, `integration-us63-module-size-limit.log`.

## 5. Permission Check Cost (CR13)

The check-off server ran only on the development machine. It used the isolated `loadtest` profile (`SPRING_PROFILES_ACTIVE=loadtest`, `APP_LOADTEST_EDIT_CHECK_DISABLED=true`), built from the same `9a973f6`, with a throwaway local PostgreSQL 16.4 and Java 22.0.1. Its log showed the "LOAD-TEST MODE" warning once. The check-on local server ran without that profile, and its log showed no such warning. The final host ran only in the normal (check ON) configuration: the harness found the check ON before every final-host run.

**a) As the issue asks:** final host with the check on, compared with the development machine with the check off (`cr13-compare.mjs`):

| Variant (10 users) | Final host, check ON p95 (ms) | Dev machine, check OFF p95 (ms) | Difference p50 / p95 (ms) | NFR1 met with check ON | File |
|---|---:|---:|---:|---|---|
| T1-P | 52.19 | 5.25 | 37.55 / 46.94 | Yes | `cr13-T1-P-final-vs-local-off.json` |
| T1-A | 79.76 | 18.77 | 40.01 / 60.99 | Yes | `cr13-T1-A-final-vs-local-off.json` |
| T1-O | 51.66 | 12.37 | 31.65 / 39.29 | Yes | `cr13-T1-O-final-vs-local-off.json` |

This difference mixes two things: the cost of the check, and the network and host difference between a remote server and `localhost`. It is not the cost of the check alone.

**b) Same machine, check on and off:** the cost of the check alone. This uses the same development machine, the same build and the same database, with the check as the only difference:

| Variant (10 users) | Check ON p95 (ms) | Check OFF p95 (ms) | Check cost p50 / p95 (ms) | File |
|---|---:|---:|---:|---|
| T1-P | 5.74 | 5.25 | -0.02 / +0.49 | `cr13-T1-P-local-on-vs-off.json` |
| T1-A | 16.28 | 18.77 | -1.10 / -2.49 | `cr13-T1-A-local-on-vs-off.json` |
| T1-O | 8.54 | 12.37 | +0.87 / -3.83 | `cr13-T1-O-local-on-vs-off.json` |

The check cost is between -3.83 and +0.49 ms at p95, which is within run-to-run variation, so the check adds no measurable latency at T1 load. Each server first ran one warm-up run that is not counted. An earlier pass without the warm-up is kept in `local-first-pass/`: there the first run after start-up (T1-P, check OFF) had a JVM warm-up spike (max 73.29 ms), so it was run again.

## 6. Requirement Status

| Requirement | Status on the final host | Evidence |
|---|---|---|
| **NFR1** (p95 < 200 ms, T1) | **Met at every load:** 2, 5 and 10 users for T1-P, T1-A and T1-O, and T1-O with 9 modules at 10 users. Highest p95 79.76 ms. The two-browser sample also met it (p95 81 and 72 ms). | Sections 2 and 3 |
| **NFR2** (up to 10 users) | **Met:** the largest room size that meets NFR1 on the final host is **10**, the maximum the people limit allows, and the eleventh join is refused. | Sections 2 and 4 |
| **NFR13 / CR13** | **Verified:** NFR1 holds on the final host with the check ON, as the server confirmed in every run, and the check adds no measurable latency (section 5 b). | Sections 2 and 5 |
| **NFR15** | **Enforced on the final host** with people 10, modules 10 and module size 1,048,576 bytes. | Section 4 |
| **CR03** | Every variant now has a development-machine and a final-host measurement. | Section 2 |

One case is not measured: T1-O with ten modules at ten users, because the harness has no reader in that case (section 2). The nearest case, nine modules, was measured and met.

## 7. How to Reproduce

```bash
cd tests/load && npm install
U=<deployed-url>
node harness.mjs --variant T1-P --users 10 --edits 50 --edit-check on --url $U --out results/final-T1-P-10.json
node harness.mjs --variant T1-A --users 10 --edits 50 --edit-check on --url $U --out results/final-T1-A-10.json
node harness.mjs --variant T1-O --users 10 --edits 50 --modules 5 --edit-check on --url $U --out results/final-T1-O-10.json
# 2 and 5 users: same commands with --users 2 / --users 5 (T1-O: --modules 1 / --modules 3)
node harness.mjs --variant T1-O --users 10 --edits 50 --modules 10 --edit-check on --url $U --out results/final-T1-O-10-modules10.json
node harness.mjs --variant T1-O --users 10 --edits 50 --modules 9  --edit-check on --url $U --out results/final-T1-O-10-modules9.json

# limits against the final host
cd ../../client/tests/integration
SYNC_SERVICE_URL=$U node us63-room-limits.mjs
SYNC_SERVICE_URL=$U node us63-module-size-limit.mjs

# check off: development machine only, isolated loadtest profile, never on the final host
SPRING_PROFILES_ACTIVE=loadtest APP_LOADTEST_EDIT_CHECK_DISABLED=true SERVER_PORT=18081 java -jar sync-service/target/sync-service-0.0.1-SNAPSHOT.jar
node harness.mjs --variant T1-P --users 10 --edits 50 --edit-check off --url http://localhost:18081 --out results/local-T1-P-10-checks-off.json
node cr13-compare.mjs results/final-T1-P-10.json results/local-T1-P-10-checks-off.json
```

The local sync-service also needs `SPRING_DATASOURCE_URL`, `POSTGRES_USER` and `POSTGRES_PASSWORD` for a running PostgreSQL 16 (see `application.properties`). Repeat the check-off and compare steps for T1-A and T1-O.

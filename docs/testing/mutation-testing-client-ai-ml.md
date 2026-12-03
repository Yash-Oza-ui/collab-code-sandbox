# Mutation Testing Report: Client and AI/ML Service

IT314 Software Engineering — Group 32 (CollabCode), 3 December 2026  
Prepared by Chandan Luhar.

## Scope and environment

Mutation testing measures whether existing tests detect deliberately altered code. This report records the experiments in the supplied PDF and Mutation_Testing_Evidence ZIP; it does not introduce production or test changes.

- Recorded Client HEAD: `9a973f6a7d1d8a0f97d98e87dacc12414991afd6`.
- Client: Node.js 26.13.1, Vitest 4.1.11, StrykerJS 10.1.1; five selected TypeScript files.
- AI/ML: WSL Ubuntu, Python 3.11.18, pytest 8.3.3, Mutmut 3.10.0; configured `app/` scope. Separate Python HEAD was not recorded.

## Baseline

| Component | Passed | Failed | Skipped | Duration |
| --- | ---: | ---: | ---: | --- |
| Client | 456 | 0 | 0 | 14.98 s (50 files) |
| AI/ML | 576 | 0 | 3 | 7.81 s |

Client connection warnings and a Starlette deprecation warning remained. Installing missing jsonschema resolved an initial AI/ML baseline failure.

## Criteria and overall results

Killed means a test detected the mutation; survived means tests did not detect it; timeout means the runner exceeded its limit (not necessarily an assertion failure); no coverage/no tests means no associated test execution. Unchecked mutants are not counted as completed.

Overall score = 100 × (killed + timeout) / classified total. Covered score excludes no-coverage/no-tests mutants from the denominator. The AI/ML score is calculated using this convention, not a native Mutmut percentage.

| Run | Total | Killed | Survived | Timeout | No coverage/tests | Score |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Client command | 243 | 173 | 47 | 23 | 0* | 80.66% |
| Client Vitest | 243 | 142 | 77 | 7 | 17 | 61.32% |
| AI/ML full | 11484 | 5828 | 5436 | 68 | 152 | 51.34% |

*Command runner did not separately measure uncovered mutants.

Covered scores: Client Vitest 65.93% (149/226); AI/ML 52.03% (5896/11332). Strict killed-only rates: 58.44% and 50.75%, respectively. The scopes differ and these scores are not directly comparable component-wide quality measures.

## Client results

The attempted full Client run (11,516 generated mutants) was interrupted due to runtime. Only the completed five-file experiments are included.

| File | Total | Killed | Survived | Timeout | No coverage | Score |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| displayName.ts | 27 | 26 | 1 | 0 | 0 | 96.30% |
| lineAttribution.ts | 164 | 89 | 63 | 7 | 5 | 58.54% |
| roomId.ts | 6 | 5 | 1 | 0 | 0 | 83.33% |
| sessionId.ts | 23 | 7 | 5 | 0 | 11 | 30.43% |
| userColor.ts | 23 | 15 | 7 | 0 | 1 | 65.22% |
| Total | 243 | 142 | 77 | 7 | 17 | 61.32% |

| Configuration | Command | Vitest |
| --- | --- | --- |
| Coverage | Off | Per-test |
| Concurrency | 2 | 4 |
| Incremental | Not enabled in saved config | Enabled |
| Duration | 76 min 46 s | 9 min 02 s |
| Score | 80.66% | 61.32% |

Runtime decreased by 88.23% (8.50×). Multiple settings changed together, so this is not a controlled comparison or evidence of improved tests.

### Representative mutants

| File / ID / line | Mutation | Outcome | Proposed assertion |
| --- | --- | --- | --- |
| roomId.ts / 197 / 3 | Removed beginning-of-path regex anchor | Survived | Reject /prefix/room/demo |
| lineAttribution.ts / 125 / 80 | Removed trim from whitespace check | Survived | Whitespace-only line has no author |
| lineAttribution.ts / 177 / 106 | Math.max replaced by Math.min | NoCoverage | Latest of timestamps 2000 and 1000 is 2000 |
| sessionId.ts / 210 / 14 | Removed crypto.getRandomValues(bytes) | NoCoverage | Mock unavailable randomUUID and verify fallback bytes and UUID |
| userColor.ts / 230 / 9 | Amber palette literal replaced with empty string | Survived | Assert nonempty valid hex palette entries |

Killed examples: displayName.ts #3 (type check inversion), roomId.ts #199 (length quantifier removal), lineAttribution.ts #173 (null timestamp condition inversion), sessionId.ts #204 (UUID generation body removal).

## AI/ML results

All 11,484 generated mutants in the configured run have terminal outcomes. Individual result counts reconcile with the exported CI/CD statistics. Modules without generated mutants are not listed.

| Module (app/) | Total | Killed | Survived | Timeout | No tests | Score |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| cache.py | 1405 | 691 | 675 | 27 | 12 | 51.10% |
| chain.py | 1654 | 659 | 995 | 0 | 0 | 39.84% |
| complexity.py | 486 | 268 | 218 | 0 | 0 | 55.14% |
| config.py | 463 | 293 | 163 | 0 | 7 | 63.28% |
| counters.py | 785 | 611 | 163 | 2 | 9 | 78.09% |
| diff.py | 479 | 334 | 111 | 34 | 0 | 76.83% |
| failing_input.py | 535 | 295 | 240 | 0 | 0 | 55.14% |
| internal_runner.py | 920 | 466 | 440 | 0 | 14 | 50.65% |
| limiter.py | 81 | 42 | 8 | 0 | 31 | 51.85% |
| llm/client.py | 605 | 295 | 298 | 0 | 12 | 48.76% |
| llm/explainer.py | 302 | 151 | 115 | 0 | 36 | 50.00% |
| llm/prompts.py | 49 | 14 | 35 | 0 | 0 | 28.57% |
| minimizer.py | 286 | 118 | 167 | 1 | 0 | 41.61% |
| routers/analyses.py | 333 | 89 | 217 | 0 | 27 | 26.73% |
| rules/patterns.py | 679 | 373 | 306 | 0 | 0 | 54.93% |
| sanitizer.py | 151 | 79 | 72 | 0 | 0 | 52.32% |
| section.py | 523 | 236 | 283 | 4 | 0 | 45.89% |
| slowdown.py | 858 | 476 | 378 | 0 | 4 | 55.48% |
| verification.py | 890 | 338 | 552 | 0 | 0 | 37.98% |
| Total | 11484 | 5828 | 5436 | 68 | 152 | 51.34% |

Exported statistics report zero skipped, suspicious, interrupted and segmentation-fault outcomes. A dependency-change warning means the environment was not a pristine controlled repeat.

### Limiter pilot

The pilot followed resolution of a missing shared schema in the Mutmut working environment. Its outcomes match the full-run limiter results.

| Function | Killed | Survived | No tests |
| --- | ---: | ---: | ---: |
| __init__ | 3 | 1 | 0 |
| _cleanup_unlocked | 8 | 1 | 0 |
| check_and_reserve | 19 | 4 | 0 |
| is_rate_limited | 0 | 0 | 19 |
| record_call | 0 | 0 | 12 |
| get_count | 9 | 2 | 0 |
| clear_room | 3 | 0 | 0 |
| Total | 42 | 8 | 31 |

Overall 51.85%; covered 84.00% (42/50).

Representative identifiers (shortened): limiter check_and_reserve #2 survived, #1 killed; is_rate_limited #1 had no tests; routers.analyses _inspect_completed_runs #1 survived; rules.patterns _strip_c_family_comments_preserving_strings #1 killed. The archive contains identifiers and outcomes, not Python mutation diffs or killing-test names. Inspect exact changes locally with `mutmut show` and the full identifier.

## Findings and proposed improvements

| Priority | Finding | Proposed action |
| --- | --- | --- |
| High | Attribution: 63 of 77 Client survivors | Test mixed spans, whitespace, timestamps, deletion and tracker lifecycle |
| High | Session fallback: 11 uncovered | Mock missing randomUUID and assert fallback behavior |
| High | Chain: 995 survivors | Inspect diffs and strengthen expected outputs and edge cases |
| High | Verification: 552 survivors | Assert verification outcomes and error handling using controlled fixtures |
| Medium | Limiter: 31 no tests | Confirm active use and test relevant boundaries and state transitions |
| Medium | Timeouts | Distinguish genuine hangs from infrastructure timing |

Survivors may be equivalent, redundant or unobservable; no equivalent-mutant exclusions were made.

## Reproduction

Use a disposable checkout; the commands below describe the experiment and are not changes required by this PR.

### Client (PowerShell, repository root)

```powershell
cd client
npm ci
npm test
npm install -D @stryker-mutator/core@10.1.1
npm install -D @stryker-mutator/vitest-runner@10.1.1
# Restore client-focused/stryker.config.json from the evidence archive
npx stryker run
```

Reports: reports/mutation/mutation.json and mutation.html. For the initial run restore client-baseline/stryker.config.json instead. For a fresh controlled repeat disable incremental reuse and record the deviation.

### AI/ML (WSL, repository root)

```bash
cd ai-ml-service
uv python install 3.11
uv venv --python 3.11 --seed ~/.venvs/collab-mutation
source ~/.venvs/collab-mutation/bin/activate
uv pip install -r requirements.txt
uv pip install jsonschema==4.26.0 mutmut==3.10.0
python -m pytest -q
mkdir -p docs
cp -a ../docs/. docs/
```

Preserve any existing setup.cfg and configure locally:

```ini
[mutmut]
source_paths=app/
also_copy=
    docs/
```

The local schema copy resolves integration-test relative paths in the Mutmut workspace. Do not commit duplicated docs or generated mutants.

```bash
mutmut run "app.limiter.*"
mutmut run
mutmut results --all true > mutation-results.txt
mutmut export-cicd-stats
cat mutants/mutmut-cicd-stats.json
```

## Evidence inventory

Paths below are inside the supplied archive's mutation-evidence directory, not repository links. The raw archive and PDF are not committed in this documentation-only change.

| Path | Purpose |
| --- | --- |
| client-baseline/mutation.json, mutation.html, stryker.config.json | Initial command-run results and configuration |
| client-focused/mutation.json, mutation.html, stryker.config.json, mutation-run.txt | Optimized Client results and logs |
| ai-ml-baseline/baseline-tests.txt | Clean pytest baseline |
| ai-ml-baseline/limiter-run.txt, limiter-results.txt | Pilot |
| ai-ml-baseline/mutation-run.txt, selected-results.txt | Initial failed setup and unchecked mutants |
| ai-ml-full/mutation-results.txt, mutation-run.txt, mutmut-cicd-stats.json | Full AI/ML results and aggregate verification |

## Conclusion and limitations

The completed experiments classified 243 Client mutants and 11,484 AI/ML mutants. Both baselines passed without failures. The optimized Client score was 61.32% and the timeout-inclusive AI/ML score was 51.34%. Full Client mutation testing was not completed. No new tests, production fixes, or measured post-improvement scores are claimed. No separate fresh-run verification was performed, and Python mutation diffs were not supplied.

Source: IT314 Group 32 Mutation Testing Report (3 December 2026) and accompanying Mutation_Testing_Evidence ZIP. Aggregate counts were cross-checked against both Stryker JSON reports, individual Mutmut results and exported Mutmut statistics.

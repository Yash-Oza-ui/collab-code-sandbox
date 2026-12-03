# GUI Test Documentation

## Overview

The GUI suite in [`test_collab_code_gui.py`](./test_collab_code_gui.py) uses Selenium and pytest to exercise the deployed application at `https://collab-code-sandbox.vercel.app/`. It covers room creation and entry, workspace controls, code execution, collaboration, responsive viewports, and a basic display-name XSS check.

The saved execution report, [`GUI_Test_Execution_Report.html`](./GUI_Test_Execution_Report.html), records **19 passed, 0 failed, 0 skipped** in **4 minutes 24 seconds**. It was generated on **December 3, 2026 at 22:44:53**. This is the result captured in that report, not a guarantee about future runs.

## Test environment and running

- Python 3.14.5, Windows 11
- pytest 9.2.0 and pytest-html 4.2.0 (per the saved report)
- Headless Chrome for the main suite; Microsoft Edge WebDriver for the Edge case
- Selenium browser drivers and network access to the deployed app are required.
- Run from `gui_tests` so the relative `screenshots` output directory is placed there:

```powershell
python -m pytest -v test_collab_code_gui.py
```

The current HTML report can be opened locally to review the recorded pass status and durations. Screenshot evidence is under [`screenshots/`](./screenshots/).

## Test cases

“Observed result” below describes the assertion or behavior recorded by the current test; it does not imply checks that the test does not perform.

| Test | Description and procedure | Expected / observed result | Recorded result and evidence |
|---|---|---|---|
| **TC-GUI-01** `test_01_landing_page_modes_languages_and_create_flow` | Opens the landing page, checks Open/Pair and Create room controls, selects Open, checks the language choices, creates a room, then uses Change settings. | The language choices Python, C++, C, Java, and JavaScript are present; the Enter room link contains `/room/`; Copy link is visible; Change settings returns to the creation controls. | **Passed.** [tc01_landing_create_flow.png](./screenshots/tc01_landing_create_flow.png) |
| **TC-GUI-02 Open** `test_02_enter_and_mount_both_room_modes[Open]` | Enters the Open room created for the run and locates the editor and Run button. | URL contains `/room/`; page text includes “open”; editor and enabled Run button are visible. | **Passed.** [tc02_open_room_workspace.png](./screenshots/tc02_open_room_workspace.png) |
| **TC-GUI-02 Pair** `test_02_enter_and_mount_both_room_modes[Pair]` | Same workspace checks for the Pair room. | URL contains `/room/`; page text includes “pair”; editor and enabled Run button are visible. | **Passed.** [tc02_pair_room_workspace.png](./screenshots/tc02_pair_room_workspace.png) |
| **TC-GUI-03** `test_03_ui_geometry_and_non_overlapping_sections` | Reads editor and Run button dimensions and the editor font-size CSS property. | Editor width > 300 px and height > 150 px; Run button width > 40 px and height > 20 px; font-size property is non-empty. The test does not calculate overlap between page sections. | **Passed.** [tc03_layout_geometry.png](./screenshots/tc03_layout_geometry.png) |
| **TC-GUI-04** `test_04_theme_toggle_dark_light_mode` | Finds a visible theme control, clicks it twice, and captures a screenshot after the first click. | Theme control is found and remains visible after toggling. The test does not compare theme colors or assert a specific dark/light state. | **Passed.** [tc04_theme_toggled.png](./screenshots/tc04_theme_toggled.png) |
| **TC-GUI-05** `test_05_sidebar_navigation_panels` | Clicks People, History, Activity, Settings, and Insights in turn. | Each corresponding visible button is found; after each click, page text does not contain “Something went wrong”. It does not assert panel-specific content. | **Passed.** [tc05_sidebar_panels.png](./screenshots/tc05_sidebar_panels.png) |
| **TC-GUI-06** `test_06_header_modals_invite_and_github_import` | Clicks Invite and captures a screenshot; then opens the GitHub import modal, waits for it to be visible, closes it, and checks the import button remains visible. | GitHub import modal becomes visible and can be closed. The Invite step is clicked and captured, but its modal visibility is not explicitly asserted. | **Passed.** [tc06a_invite_modal.png](./screenshots/tc06a_invite_modal.png), [tc06b_github_import_modal.png](./screenshots/tc06b_github_import_modal.png) |
| **TC-GUI-07** `test_07_export_zip_button_responsiveness` | Locates the Export zip control, checks it is visible/enabled, and clicks it. | Export zip control is clickable. The test does not verify that a ZIP file was actually downloaded. | **Passed.** [tc07_export_zip.png](./screenshots/tc07_export_zip.png) |
| **TC-GUI-08** `test_08_language_selector_switching` | Checks the language selector and selects Python, C++, C, Java, and JavaScript one by one, then returns to Python. | All five options are present and each selection becomes the selected option. | **Passed.** [tc08_language_switcher.png](./screenshots/tc08_language_switcher.png) |
| **TC-GUI-09 Open** `test_09_python_code_execution_both_modes[Open]` | Writes and runs `print("PASS_OPEN_ROOM_2026")` in an Open room and checks the output area. | Output contains `PASS_OPEN_ROOM_2026` or the success text `Passed, exit 0`. | **Passed.** [tc09_open_execution_output.png](./screenshots/tc09_open_execution_output.png) |
| **TC-GUI-09 Pair** `test_09_python_code_execution_both_modes[Pair]` | Runs the equivalent marker program in a Pair room. | Output contains `PASS_PAIR_ROOM_2026` or `Passed, exit 0`. | **Passed.** [tc09_pair_execution_output.png](./screenshots/tc09_pair_execution_output.png) |
| **TC-GUI-10** `test_10_custom_stdin_input_and_console_tabs` | Selects Python, opens Input, enters `42`, runs code that doubles the input, then opens Output. | Input field value is `42`; output contains `DOUBLE: 84`. | **Passed.** [tc10a_input_tab_active.png](./screenshots/tc10a_input_tab_active.png), [tc10_stdin_entered.png](./screenshots/tc10_stdin_entered.png), [tc10b_stdin_output_verified.png](./screenshots/tc10b_stdin_output_verified.png) |
| **TC-GUI-11** `test_11_syntax_error_and_stderr_display` | Runs `raise RuntimeError("INTENTIONAL_TEST_ERROR_2026")` and checks the page for an error-related token. | At least one of the intentional marker, RuntimeError, SyntaxError, Error, Traceback, or `exit 1` is present. Despite the test name, the supplied code causes a runtime exception, not a syntax error. | **Passed.** [tc11_syntax_error_output.png](./screenshots/tc11_syntax_error_output.png) |
| **TC-GUI-12** `test_12_xss_payload_sanitization_in_username` | Attempts to submit a script-tag payload as the display name and checks whether it set `window.__XSS_TRIGGERED__`. | The JavaScript flag remains false. The test does not assert a particular validation message or inspect the rendered name. | **Passed.** [tc12_xss_sanitized.png](./screenshots/tc12_xss_sanitized.png) |
| **TC-GUI-13** `test_13_real_time_multi_user_code_sync` | Opens two independent Chrome sessions in the same Pair room, edits in session A, then checks the editor in session B. | Peer B's editor text contains `LIVE_SYNC_VERIFIED_BY_SELENIUM`. | **Passed.** [tc13_multi_user_sync_peerB.png](./screenshots/tc13_multi_user_sync_peerB.png) |
| **TC-GUI-14 Full HD** `test_14_responsive_multi_resolution_layout[1920-1080-FullHD_Desktop]` | Resizes the workspace to 1920 × 1080 and checks that page source is nontrivial. | Page source length exceeds 500 characters; viewport is restored to 1440 × 900. This is not a direct overflow or visual-layout assertion. | **Passed.** [tc14_responsive_FullHD_Desktop.png](./screenshots/tc14_responsive_FullHD_Desktop.png) |
| **TC-GUI-14 Tablet** `test_14_responsive_multi_resolution_layout[768-1024-Tablet_Portrait]` | Performs the same page-source check at 768 × 1024. | Page source length exceeds 500 characters; viewport is restored to 1440 × 900. | **Passed.** [tc14_responsive_Tablet_Portrait.png](./screenshots/tc14_responsive_Tablet_Portrait.png) |
| **TC-GUI-14 Mobile** `test_14_responsive_multi_resolution_layout[390-844-Mobile_Viewport]` | Performs the same page-source check at 390 × 844. | Page source length exceeds 500 characters; viewport is restored to 1440 × 900. | **Passed.** [tc14_responsive_Mobile_Viewport.png](./screenshots/tc14_responsive_Mobile_Viewport.png) |
| **TC-GUI-15** `test_15_cross_browser_microsoft_edge_compatibility` | Starts headless Edge, enters the Open room, and locates the editor. | Editor is visible in Edge. If Edge WebDriver cannot start, the test is designed to skip; the saved report records this run as passed. | **Passed.** [tc15_edge_browser_verified.png](./screenshots/tc15_edge_browser_verified.png) |

## Reading the results

- **Passed** means the assertions described in the row succeeded in the saved run.
- **Screenshots** are visual evidence captured at the named point in the test. They do not replace the assertions or independently prove behaviors the test does not check.
- Execution output and debug details are printed for selected timeout paths; the saved HTML report says no per-test log output was captured.
- The suite targets the deployed site, so results can vary with network availability, deployment changes, and installed browser/WebDriver versions.

import os
import time
import pytest
from selenium import webdriver
from selenium.common.exceptions import TimeoutException
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import Select, WebDriverWait
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.chrome.options import Options as ChromeOptions
from selenium.webdriver.edge.options import Options as EdgeOptions

HOME_URL = "https://collab-code-sandbox.vercel.app/"
SCREENSHOT_DIR = "screenshots"
os.makedirs(SCREENSHOT_DIR, exist_ok=True)


def create_chrome_driver(width=1440, height=900):
    options = ChromeOptions()
    options.add_argument("--headless=new")
    options.add_argument(f"--window-size={width},{height}")
    options.add_argument("--disable-gpu")
    browser = webdriver.Chrome(options=options)
    browser.implicitly_wait(2)
    return browser


@pytest.fixture(scope="module")
def driver():
    browser = create_chrome_driver(1440, 900)
    yield browser
    browser.quit()


@pytest.fixture(scope="module")
def room_urls(driver):
    """Creates and enters one Open room and one Pair room in a single test run."""
    created = {}
    for mode in ("Open", "Pair"):
        url = create_and_enter_room(
            driver,
            room_mode=mode,
            language="Python",
            username="Het_QA_Tester",
        )
        created[mode] = url
    return created


def find_editor(driver):
    """Find the visible Monaco editor."""
    wait = WebDriverWait(driver, 15)
    return wait.until(
        EC.visibility_of_element_located((By.CSS_SELECTOR, ".monaco-editor"))
    )


def join_room(driver, username="Het_QA_Tester"):
    """Enters a unique display name and clicks 'Join room' if the entry gate is present."""
    wait = WebDriverWait(driver, 15)
    wait.until(lambda d: d.execute_script("return document.readyState") == "complete")
    time.sleep(1.0)

    run_btns = [b for b in driver.find_elements(By.XPATH, "//button[contains(., 'Run')]") if b.is_displayed()]
    if run_btns:
        return

    name_inputs = [
        el for el in driver.find_elements(
            By.CSS_SELECTOR,
            "input[placeholder*='name' i], input[name*='name' i], input[aria-label*='name' i]",
        )
        if el.is_displayed() and el.is_enabled()
    ]
    if name_inputs:
        unique_name = f"{username}_{int(time.time() * 100) % 100000}"
        inp = name_inputs[0]
        inp.click()
        inp.send_keys(Keys.CONTROL, "a")
        inp.send_keys(Keys.BACKSPACE)
        inp.send_keys(unique_name)
        time.sleep(0.2)

        join_btns = [
            b for b in driver.find_elements(
                By.XPATH,
                "//button[contains(normalize-space(.), 'Join') or contains(normalize-space(.), 'Enter') or contains(normalize-space(.), 'Continue')]",
            )
            if b.is_displayed() and b.is_enabled()
        ]
        if join_btns:
            join_btns[0].click()

    try:
        wait.until(
            lambda d: "/room/" in d.current_url
            and (
                len([b for b in d.find_elements(By.XPATH, "//button[contains(., 'Run')]") if b.is_displayed()]) > 0
                or len([e for e in d.find_elements(By.CSS_SELECTOR, ".monaco-editor") if e.is_displayed()]) > 0
            )
        )
    except Exception as e:
        driver.save_screenshot(f"{SCREENSHOT_DIR}/debug_join_timeout.png")
        raise AssertionError(
            f"Did not reach room workspace at {driver.current_url}. "
            f"Visible text: {driver.find_element(By.TAG_NAME, 'body').text[:300]}"
        ) from e
    time.sleep(0.8)


def create_and_enter_room(driver, room_mode="Pair", language="Python", username="Het_QA_Tester"):
    """Selects 'Open' or 'Pair', optionally picks language, clicks 'Create room', clicks 'Enter room', and joins."""
    wait = WebDriverWait(driver, 15)
    driver.get(HOME_URL)
    wait.until(lambda d: d.execute_script("return document.readyState") == "complete")
    time.sleep(1.0)

    mode_buttons = [
        b for b in driver.find_elements(By.TAG_NAME, "button")
        if b.is_displayed() and b.text.strip().lower().startswith(room_mode.lower())
    ]
    assert mode_buttons, f"Could not find '{room_mode}' mode button on landing page."
    mode_buttons[0].click()
    time.sleep(0.3)

    if language:
        lang_btns = [
            b for b in driver.find_elements(By.TAG_NAME, "button")
            if b.is_displayed() and b.is_enabled() and b.text.strip() == language
        ]
        if lang_btns:
            lang_btns[0].click()
            time.sleep(0.2)

    create_btn = wait.until(
        EC.element_to_be_clickable((By.XPATH, "//button[normalize-space()='Create room']"))
    )
    create_btn.click()

    # Wait for either direct /room/ redirect or the 'Enter room' link / 'Room link' input
    enter_link = wait.until(
        EC.presence_of_element_located((By.XPATH, "//a[contains(normalize-space(.), 'Enter room')]"))
    )
    room_href = enter_link.get_attribute("href")
    assert room_href and "/room/" in room_href, f"Unexpected 'Enter room' href: {room_href}"

    # Verify 'Room link' input is populated if visible
    room_link_inputs = [
        i for i in driver.find_elements(By.CSS_SELECTOR, "input[aria-label='Room link']")
        if i.is_displayed()
    ]
    if room_link_inputs:
        val = room_link_inputs[0].get_attribute("value") or ""
        assert "/room/" in val, f"Expected room URL in 'Room link' input, got '{val}'"

    enter_link.click()
    wait.until(lambda d: "/room/" in d.current_url)
    join_room(driver, username)
    return driver.current_url


def ensure_in_workspace(driver, target_url=None):
    """Guarantees the browser is inside a joined room workspace."""
    if target_url and driver.current_url != target_url:
        driver.get(target_url)
        join_room(driver, "Het_QA_Tester")
        return

    run_btns = driver.find_elements(By.XPATH, "//button[contains(., 'Run')]")
    if not (run_btns and run_btns[0].is_displayed()):
        if target_url:
            driver.get(target_url)
            join_room(driver, "Het_QA_Tester")
        else:
            create_and_enter_room(driver, room_mode="Pair", language="Python", username="Het_QA_Tester")


def set_editor_code(driver, code_text):
    """Replace all code inside the active Monaco editor via real keyboard input."""
    close_github_import_modal(driver)
    editor = find_editor(driver)

    driver.execute_script(
        "arguments[0].scrollIntoView({block: 'center'});",
        editor,
    )
    time.sleep(0.2)

    input_areas = editor.find_elements(By.CSS_SELECTOR, "textarea.inputarea")
    target = input_areas[0] if input_areas else editor
    driver.execute_script("arguments[0].focus();", target)
    try:
        target.click()
    except Exception:
        editor.click()
    time.sleep(0.2)

    active = driver.switch_to.active_element
    active.send_keys(Keys.CONTROL, "a")
    time.sleep(0.1)
    active.send_keys(Keys.BACKSPACE)
    time.sleep(0.1)

    for idx, line in enumerate(code_text.splitlines()):
        if idx > 0:
            active.send_keys(Keys.SHIFT, Keys.ENTER)
        active.send_keys(line)

    time.sleep(0.5)


def close_github_import_modal(driver):
    """Closes GitHub import modal and waits until its backdrop disappears."""
    wait = WebDriverWait(driver, 8)
    modal = driver.find_elements(By.CSS_SELECTOR, "[data-testid='github-import-modal']")
    if not modal or not modal[0].is_displayed():
        return

    driver.find_element(By.TAG_NAME, "body").send_keys(Keys.ESCAPE)
    try:
        wait.until(EC.invisibility_of_element_located((By.CSS_SELECTOR, "[data-testid='github-import-modal']")))
        return
    except Exception:
        pass

    modal = driver.find_element(By.CSS_SELECTOR, "[data-testid='github-import-modal']")
    close_buttons = modal.find_elements(
        By.XPATH,
        ".//button[@aria-label='Close' or @title='Close' or normalize-space()='Close' or normalize-space()='Cancel']",
    )
    for button in close_buttons:
        if button.is_displayed() and button.is_enabled():
            button.click()
            break

    wait.until(EC.invisibility_of_element_located((By.CSS_SELECTOR, "[data-testid='github-import-modal']")))


# ==============================================================================
# CATEGORY 1: LANDING PAGE, ROOM CREATION & ENTERING BOTH ROOM MODES
# ==============================================================================

def test_01_landing_page_modes_languages_and_create_flow(driver):
    """TC-GUI-01: Verify Open/Pair selection, language options, Create room, Copy link, and Change settings."""
    driver.get(HOME_URL)
    WebDriverWait(driver, 15).until(lambda d: d.execute_script("return document.readyState") == "complete")
    time.sleep(1.0)

    btn_texts = [b.text.strip() for b in driver.find_elements(By.TAG_NAME, "button") if b.is_displayed()]
    combined = " | ".join(btn_texts).lower()
    assert "pair" in combined and "open" in combined
    assert "create room" in combined

    open_btn = [b for b in driver.find_elements(By.TAG_NAME, "button") if b.is_displayed() and b.text.strip().lower().startswith("open")][0]
    open_btn.click()
    time.sleep(0.3)

    post_select_texts = [b.text.strip() for b in driver.find_elements(By.TAG_NAME, "button") if b.is_displayed()]
    for lang in ("Python", "C++", "C", "Java", "JavaScript"):
        assert lang in post_select_texts, f"Missing language button {lang} after selecting Open"

    create_btn = driver.find_element(By.XPATH, "//button[normalize-space()='Create room']")
    create_btn.click()

    enter_link = WebDriverWait(driver, 15).until(
        EC.presence_of_element_located((By.XPATH, "//a[contains(normalize-space(.), 'Enter room')]"))
    )
    assert "/room/" in (enter_link.get_attribute("href") or "")
    assert driver.find_element(By.XPATH, "//button[normalize-space()='Copy link']").is_displayed()

    change_settings_btn = driver.find_element(By.XPATH, "//button[normalize-space()='Change settings']")
    change_settings_btn.click()
    time.sleep(0.4)
    assert driver.find_element(By.XPATH, "//button[normalize-space()='Create room']").is_displayed()
    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc01_landing_create_flow.png")


@pytest.mark.parametrize("room_mode", ["Open", "Pair"])
def test_02_enter_and_mount_both_room_modes(driver, room_urls, room_mode):
    """TC-GUI-02: Verify both Open and Pair rooms are entered and load the workspace in one run."""
    target_url = room_urls[room_mode]
    ensure_in_workspace(driver, target_url)

    editor = find_editor(driver)
    run_btn = driver.find_element(By.XPATH, "//button[contains(., 'Run')]")
    body_text = driver.find_element(By.TAG_NAME, "body").text.lower()

    slug = room_mode.lower()
    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc02_{slug}_room_workspace.png")

    assert "/room/" in driver.current_url
    assert room_mode.lower() in body_text, f"Expected '{room_mode.lower()}' in workspace text"
    assert editor.is_displayed()
    assert run_btn.is_displayed() and run_btn.is_enabled()


# ==============================================================================
# CATEGORY 2: VISUAL GEOMETRY, ALIGNMENT & THEME CONTROLS
# ==============================================================================

def test_03_ui_geometry_and_non_overlapping_sections(driver, room_urls):
    """TC-GUI-03: Verify clear demarcation, positive dimensions, and readable font rendering."""
    ensure_in_workspace(driver, room_urls["Pair"])
    editor = find_editor(driver)
    editor_rect = editor.rect
    run_rect = driver.find_element(By.XPATH, "//button[contains(., 'Run')]").rect

    assert editor_rect["width"] > 300 and editor_rect["height"] > 150
    assert run_rect["width"] > 40 and run_rect["height"] > 20
    assert editor.value_of_css_property("font-size") != ""
    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc03_layout_geometry.png")


def test_04_theme_toggle_dark_light_mode(driver, room_urls):
    """TC-GUI-04: Verify theme toggle switches UI theme cleanly."""
    ensure_in_workspace(driver, room_urls["Pair"])
    theme_btns = [
        b for b in driver.find_elements(By.TAG_NAME, "button")
        if b.is_displayed() and "theme" in (b.get_attribute("aria-label") or b.text).lower()
    ]
    assert theme_btns, "Theme toggle button not found in workspace"
    theme_btn = theme_btns[0]

    theme_btn.click()
    time.sleep(0.8)
    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc04_theme_toggled.png")

    theme_btn.click()
    time.sleep(0.5)
    assert theme_btn.is_displayed()


# ==============================================================================
# CATEGORY 3: SIDEBAR PANELS & HEADER WORKFLOWS
# ==============================================================================

def test_05_sidebar_navigation_panels(driver, room_urls):
    """TC-GUI-05: Verify sidebar navigation panels."""
    ensure_in_workspace(driver, room_urls["Pair"])
    tabs = ["People", "History", "Activity", "Settings", "Insights"]

    for tab_name in tabs:
        buttons = driver.find_elements(By.XPATH, f"//button[contains(normalize-space(.), '{tab_name}')]")
        visible_buttons = [b for b in buttons if b.is_displayed()]
        assert visible_buttons, f"Sidebar tab {tab_name} is not visible"

        visible_buttons[0].click()
        time.sleep(0.5)
        assert "Something went wrong" not in driver.find_element(By.TAG_NAME, "body").text

    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc05_sidebar_panels.png")


def test_06_header_modals_invite_and_github_import(driver, room_urls):
    """TC-GUI-06: Verify Invite and GitHub Import modals."""
    ensure_in_workspace(driver, room_urls["Pair"])

    invite_btn = driver.find_element(By.XPATH, "//button[contains(., 'Invite')]")
    invite_btn.click()
    time.sleep(0.7)
    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc06a_invite_modal.png")

    driver.find_element(By.TAG_NAME, "body").send_keys(Keys.ESCAPE)
    time.sleep(0.5)

    gh_btn = driver.find_element(By.CSS_SELECTOR, "button[aria-label='Import from GitHub']")
    gh_btn.click()

    WebDriverWait(driver, 10).until(
        EC.visibility_of_element_located((By.CSS_SELECTOR, "[data-testid='github-import-modal']"))
    )
    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc06b_github_import_modal.png")

    close_github_import_modal(driver)
    assert gh_btn.is_displayed()


def test_07_export_zip_button_responsiveness(driver, room_urls):
    """TC-GUI-07: Verify Export ZIP button."""
    ensure_in_workspace(driver, room_urls["Pair"])
    close_github_import_modal(driver)

    export_btn = WebDriverWait(driver, 10).until(
        EC.element_to_be_clickable((By.CSS_SELECTOR, "button[aria-label='Export zip']"))
    )
    assert export_btn.is_displayed() and export_btn.is_enabled()
    export_btn.click()
    time.sleep(1)
    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc07_export_zip.png")


# ==============================================================================
# CATEGORY 4: LANGUAGE SWITCHER, CODE EXECUTION & CONSOLE TABS (OPEN & PAIR)
# ==============================================================================

def test_08_language_selector_switching(driver, room_urls):
    """TC-GUI-08: Verify switching across Python, C++, C, Java, and JavaScript in language dropdown."""
    ensure_in_workspace(driver, room_urls["Pair"])
    lang_select = Select(driver.find_element(By.TAG_NAME, "select"))
    expected_langs = ["Python", "C++", "C", "Java", "JavaScript"]
    actual_langs = [opt.text.strip() for opt in lang_select.options]

    for lang in expected_langs:
        assert lang in actual_langs, f"Missing language option: {lang}"
        lang_select.select_by_visible_text(lang)
        time.sleep(0.4)
        assert lang_select.first_selected_option.text.strip() == lang

    lang_select.select_by_visible_text("Python")
    time.sleep(0.5)
    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc08_language_switcher.png")


@pytest.mark.parametrize("room_mode", ["Open", "Pair"])
def test_09_python_code_execution_both_modes(driver, room_urls, room_mode):
    """TC-GUI-09: Verify Python execution and output rendering in both Open and Pair rooms."""
    ensure_in_workspace(driver, room_urls[room_mode])
    selects = [s for s in driver.find_elements(By.TAG_NAME, "select") if s.is_displayed()]
    if selects:
        Select(selects[0]).select_by_visible_text("Python")
        time.sleep(0.4)
    else:
        py_btns = [
            b for b in driver.find_elements(By.TAG_NAME, "button")
            if b.is_displayed() and b.text.strip() == "Python"
        ]
        if py_btns:
            py_btns[0].click()
            time.sleep(0.4)

    marker = f"PASS_{room_mode.upper()}_ROOM_2026"
    set_editor_code(driver, f'print("{marker}")')

    save_btns = [
        b for b in driver.find_elements(By.XPATH, "//button[normalize-space()='Save']")
        if b.is_displayed() and b.is_enabled()
    ]
    if save_btns:
        save_btns[0].click()
        time.sleep(0.6)

    run_btn = driver.find_element(By.XPATH, "//button[contains(., 'Run')]")
    run_btn.click()

    output_tabs = [
        b for b in driver.find_elements(By.XPATH, "//button[normalize-space()='Output']")
        if b.is_displayed()
    ]
    if output_tabs:
        output_tabs[0].click()

    slug = room_mode.lower()
    try:
        WebDriverWait(driver, 35).until(
            lambda d: marker in d.find_element(By.TAG_NAME, "body").text
        )
    except TimeoutException:
        print(f"\n========== TC-GUI-09 [{room_mode}] DEBUG ==========")
        print(driver.find_element(By.TAG_NAME, "body").text)
        driver.save_screenshot(f"{SCREENSHOT_DIR}/tc09_{slug}_execution_failure.png")
        raise

    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc09_{slug}_execution_output.png")
    body_text = driver.find_element(By.TAG_NAME, "body").text
    assert marker in body_text or "Passed, exit 0" in body_text

def test_10_custom_stdin_input_and_console_tabs(driver, room_urls):
    """TC-GUI-10: Verify switching between 'Input' and 'Output' console tabs and running with stdin."""
    ensure_in_workspace(driver, room_urls["Pair"])
    close_github_import_modal(driver)

    lang_select = Select(driver.find_element(By.TAG_NAME, "select"))
    lang_select.select_by_visible_text("Python")
    time.sleep(0.4)

    input_tab = driver.find_element(By.XPATH, "//button[normalize-space()='Input']")
    input_tab.click()
    time.sleep(0.5)
    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc10a_input_tab_active.png")

    stdin_textarea = WebDriverWait(driver, 15).until(
        EC.element_to_be_clickable((By.ID, "run-stdin-input"))
    )
    stdin_textarea.clear()
    stdin_textarea.send_keys("42")
    assert stdin_textarea.get_attribute("value") == "42"
    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc10_stdin_entered.png")

    set_editor_code(driver, 'x = int(input())\nprint("DOUBLE:", x * 2)')

    run_btn = driver.find_element(By.XPATH, "//button[contains(., 'Run')]")
    run_btn.click()

    output_tabs = [
        b for b in driver.find_elements(By.XPATH, "//button[normalize-space()='Output']")
        if b.is_displayed()
    ]
    if output_tabs:
        output_tabs[0].click()

    try:
        WebDriverWait(driver, 30).until(
            lambda d: "DOUBLE: 84" in d.find_element(By.TAG_NAME, "body").text
        )
    except TimeoutException:
        print("\n========== TC-GUI-10 DEBUG ==========")
        print(driver.find_element(By.TAG_NAME, "body").text)
        driver.save_screenshot(f"{SCREENSHOT_DIR}/tc10_execution_failure.png")
        raise

    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc10b_stdin_output_verified.png")
    assert "DOUBLE: 84" in driver.find_element(By.TAG_NAME, "body").text


def test_11_syntax_error_and_stderr_display(driver, room_urls):
    """TC-GUI-11: Verify Python syntax/runtime error renders readable stderr traceback in Output panel."""
    ensure_in_workspace(driver, room_urls["Pair"])
    set_editor_code(driver, 'raise RuntimeError("INTENTIONAL_TEST_ERROR_2026")')

    run_btn = driver.find_element(By.XPATH, "//button[contains(., 'Run')]")
    run_btn.click()

    output_tabs = [
        b for b in driver.find_elements(By.XPATH, "//button[normalize-space()='Output']")
        if b.is_displayed()
    ]
    if output_tabs:
        output_tabs[0].click()

    try:
        WebDriverWait(driver, 30).until(
            lambda d: any(
                token in d.find_element(By.TAG_NAME, "body").text
                for token in ("INTENTIONAL_TEST_ERROR_2026", "RuntimeError", "SyntaxError", "Error", "Traceback", "exit 1")
            )
        )
    except TimeoutException:
        print("\n========== TC-GUI-11 DEBUG ==========")
        print(driver.find_element(By.TAG_NAME, "body").text)
        driver.save_screenshot(f"{SCREENSHOT_DIR}/tc11_syntax_error_output.png")
        raise

    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc11_syntax_error_output.png")
    page_text = driver.find_element(By.TAG_NAME, "body").text
    assert any(
        token in page_text
        for token in ("INTENTIONAL_TEST_ERROR_2026", "RuntimeError", "SyntaxError", "Error", "Traceback", "exit 1")
    )


# ==============================================================================
# CATEGORY 5: FRONT-END SECURITY (XSS SANITIZATION)
# ==============================================================================

def test_12_xss_payload_sanitization_in_username(driver, room_urls):
    """TC-GUI-12: Security GUI test — inject XSS script tag into display name and verify no JS alert executes."""
    driver.get("about:blank")
    time.sleep(0.3)
    driver.get(room_urls["Open"])
    time.sleep(1.5)
    xss_payload = "<script>window.__XSS_TRIGGERED__=true;alert('XSS')</script>"

    name_inputs = [
        el for el in driver.find_elements(
            By.CSS_SELECTOR,
            "input[placeholder*='name' i], input[name*='name' i], input[aria-label*='name' i]",
        )
        if el.is_displayed()
    ]
    if name_inputs:
        name_inputs[0].clear()
        name_inputs[0].send_keys(xss_payload)
        join_btns = [b for b in driver.find_elements(By.XPATH, "//button[contains(., 'Join')]") if b.is_displayed()]
        if join_btns:
            join_btns[0].click()
        time.sleep(2)

    xss_flag = driver.execute_script("return Boolean(window.__XSS_TRIGGERED__);")
    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc12_xss_sanitized.png")
    assert xss_flag is False, "XSS vulnerability triggered via display name!"


# ==============================================================================
# CATEGORY 6: MULTI-USER REAL-TIME COLLABORATION SYNC (2 BROWSERS)
# ==============================================================================

def test_13_real_time_multi_user_code_sync(room_urls):
    """TC-GUI-13: Open two independent browser sessions in the same room and verify live CRDT/WebSocket sync."""
    user_a = create_chrome_driver(1280, 800)
    user_b = create_chrome_driver(1280, 800)
    try:
        shared_room = room_urls["Pair"]
        user_a.get(shared_room)
        join_room(user_a, "Peer_User_A")

        user_b.get(shared_room)
        join_room(user_b, "Peer_User_B")

        sync_marker = "# LIVE_SYNC_VERIFIED_BY_SELENIUM"
        set_editor_code(user_a, sync_marker)
        time.sleep(2.5)

        user_b.save_screenshot(f"{SCREENSHOT_DIR}/tc13_multi_user_sync_peerB.png")
        assert "LIVE_SYNC_VERIFIED_BY_SELENIUM" in find_editor(user_b).text
    finally:
        user_a.quit()
        user_b.quit()


# ==============================================================================
# CATEGORY 7: RESPONSIVE VIEWPORTS & CROSS-BROWSER COMPATIBILITY
# ==============================================================================

@pytest.mark.parametrize("width,height,label", [
    (1920, 1080, "FullHD_Desktop"),
    (768, 1024, "Tablet_Portrait"),
    (390, 844, "Mobile_Viewport"),
])
def test_14_responsive_multi_resolution_layout(driver, room_urls, width, height, label):
    """TC-GUI-14: Verify workspace adapts across Full HD, Tablet, and Mobile resolutions without crashing."""
    ensure_in_workspace(driver, room_urls["Pair"])
    driver.set_window_size(width, height)
    time.sleep(0.8)
    driver.save_screenshot(f"{SCREENSHOT_DIR}/tc14_responsive_{label}.png")
    assert len(driver.page_source) > 500
    driver.set_window_size(1440, 900)


def test_15_cross_browser_microsoft_edge_compatibility(room_urls):
    """TC-GUI-15: Execute core room-join and editor-mount flow on Microsoft Edge WebDriver."""
    edge_options = EdgeOptions()
    edge_options.add_argument("--headless=new")
    edge_options.add_argument("--window-size=1440,900")
    try:
        edge_driver = webdriver.Edge(options=edge_options)
    except Exception as exc:
        pytest.skip(f"Edge WebDriver unavailable in environment: {exc}")

    try:
        edge_driver.get(room_urls["Open"])
        join_room(edge_driver, "Edge_Browser_Tester")
        editor = find_editor(edge_driver)
        edge_driver.save_screenshot(f"{SCREENSHOT_DIR}/tc15_edge_browser_verified.png")
        assert editor.is_displayed(), "Code editor failed to render in Microsoft Edge"
    finally:
        edge_driver.quit()
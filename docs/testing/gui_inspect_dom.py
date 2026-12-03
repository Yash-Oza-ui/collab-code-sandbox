import time
from urllib.parse import urljoin, urlparse
from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import WebDriverWait

HOME_URL = "https://collab-code-sandbox.vercel.app/"
HOME_HOST = urlparse(HOME_URL).netloc

options = Options()
options.add_argument("--headless=new")
options.add_argument("--window-size=1440,900")
options.add_argument("--disable-gpu")

driver = webdriver.Chrome(options=options)
wait = WebDriverWait(driver, 15)

visited_urls = set()
discovered_links = set()
inspected_signatures = set()


def get_same_origin_links():
    links = []
    for a in driver.find_elements(By.TAG_NAME, "a"):
        href = a.get_attribute("href")
        if not href:
            continue
        full_url = urljoin(driver.current_url, href)
        parsed = urlparse(full_url)
        if parsed.netloc == HOME_HOST and parsed.scheme in ("http", "https"):
            clean_url = full_url.split("#")[0]
            discovered_links.add(clean_url)
            links.append((a.text.strip(), clean_url))
    return links


def dump_state(stage_label, force=False):
    current_url = driver.current_url
    visited_urls.add(current_url)
    links = get_same_origin_links()

    buttons = [
        (
            b.text.strip(),
            b.get_attribute("aria-label"),
            b.get_attribute("data-testid"),
            b.is_enabled(),
        )
        for b in driver.find_elements(By.TAG_NAME, "button")
        if b.is_displayed()
    ]
    role_controls = [
        (
            el.tag_name,
            el.get_attribute("role"),
            el.text.strip()[:60],
            el.get_attribute("aria-label"),
            el.get_attribute("data-testid"),
        )
        for el in driver.find_elements(
            By.CSS_SELECTOR,
            "[role='button'], [role='tab'], [role='radio'], [role='menuitem'], [role='link']",
        )
        if el.is_displayed() and el.tag_name.lower() != "button"
    ]
    selects = [
        (
            s.get_attribute("id"),
            s.get_attribute("aria-label"),
            s.get_attribute("data-testid"),
            [opt.text.strip() for opt in s.find_elements(By.TAG_NAME, "option")][:10],
        )
        for s in driver.find_elements(By.TAG_NAME, "select")
        if s.is_displayed()
    ]
    inputs = [
        (
            i.get_attribute("id"),
            i.get_attribute("type"),
            i.get_attribute("placeholder"),
            i.get_attribute("aria-label"),
            i.get_attribute("data-testid"),
        )
        for i in driver.find_elements(By.TAG_NAME, "input")
        if i.is_displayed()
    ]
    textareas = [
        (
            t.get_attribute("id"),
            t.get_attribute("placeholder"),
            t.get_attribute("aria-label"),
            t.get_attribute("data-testid"),
        )
        for t in driver.find_elements(By.TAG_NAME, "textarea")
        if t.is_displayed()
    ]

    sig = (
        current_url,
        tuple((b[0], b[1], b[2]) for b in buttons),
        tuple((i[0], i[2], i[4]) for i in inputs),
        tuple((s[0], tuple(s[3])) for s in selects),
    )
    if not force and sig in inspected_signatures:
        print(f"\n[SKIPPED DUPLICATE STATE] {stage_label} ({current_url})")
        return current_url
    inspected_signatures.add(sig)

    print(f"\n==================== {stage_label} ====================")
    print("URL:", current_url)
    print("TITLE:", driver.title)
    print("LINKS:", links)
    print("BUTTONS:", buttons)
    print("ROLE_CONTROLS:", role_controls)
    print("SELECTS:", selects)
    print("INPUTS:", inputs)
    print("TEXTAREAS:", textareas)
    return current_url


def fill_name_and_join_if_prompted(username="Inspector_User"):
    time.sleep(0.8)
    name_inputs = [
        el for el in driver.find_elements(
            By.CSS_SELECTOR,
            "input[placeholder*='name' i], input[name*='name' i], input[aria-label*='name' i]",
        )
        if el.is_displayed() and el.is_enabled()
    ]
    if name_inputs:
        inp = name_inputs[0]
        inp.click()
        inp.send_keys(Keys.CONTROL, "a")
        inp.send_keys(Keys.BACKSPACE)
        inp.send_keys(username)
        dump_state("JOIN / NAME GATE", force=True)

        join_btns = [
            b for b in driver.find_elements(By.TAG_NAME, "button")
            if b.is_displayed()
            and b.is_enabled()
            and any(k in b.text.lower() for k in ("join", "enter", "continue", "start"))
        ]
        if join_btns:
            join_btns[0].click()
            time.sleep(1.5)


def create_and_inspect_room(mode_prefix):
    driver.get(HOME_URL)
    wait.until(lambda d: d.execute_script("return document.readyState") == "complete")
    time.sleep(1.2)
    dump_state(f"LANDING BEFORE {mode_prefix.upper()} ROOM")

    mode_btns = [
        b for b in driver.find_elements(By.TAG_NAME, "button")
        if b.is_displayed() and b.text.strip().lower().startswith(mode_prefix.lower())
    ]
    if mode_btns:
        mode_btns[0].click()
        time.sleep(0.4)
        dump_state(f"LANDING AFTER SELECTING {mode_prefix.upper()}")

    create_btns = [
        b for b in driver.find_elements(By.TAG_NAME, "button")
        if b.is_displayed() and b.is_enabled() and "create room" in b.text.lower()
    ]
    if create_btns:
        before_url = driver.current_url
        create_btns[0].click()
        try:
            wait.until(
                lambda d: d.current_url != before_url
                or len([i for i in d.find_elements(By.TAG_NAME, "input") if i.is_displayed()]) > 0
                or len([s for s in d.find_elements(By.TAG_NAME, "select") if s.is_displayed()]) > 0
            )
        except Exception:
            pass
        time.sleep(1.0)

    fill_name_and_join_if_prompted(f"QA_{mode_prefix}")
    time.sleep(1.2)
    room_url = dump_state(f"{mode_prefix.upper()} ROOM WORKSPACE", force=True)

    # Inspect visible tabs/buttons inside the room workspace without leaving the room
    room_buttons_snapshot = [
        b.text.strip() for b in driver.find_elements(By.TAG_NAME, "button")
        if b.is_displayed() and b.text.strip()
    ]
    for label in room_buttons_snapshot:
        low = label.lower()
        if any(skip in low for skip in ("create room", "sign in", "delete", "leave", "close")):
            continue
        if len(label) <= 25:
            matches = [
                b for b in driver.find_elements(By.TAG_NAME, "button")
                if b.is_displayed() and b.text.strip() == label
            ]
            if matches:
                try:
                    matches[0].click()
                    time.sleep(0.5)
                    dump_state(f"{mode_prefix.upper()} ROOM -> CLICKED '{label}'")
                    # Close any modal via Escape so workspace stays clean
                    driver.find_element(By.TAG_NAME, "body").send_keys(Keys.ESCAPE)
                    time.sleep(0.3)
                    if driver.current_url != room_url:
                        driver.get(room_url)
                        time.sleep(1.0)
                except Exception as err:
                    print(f"[ACTION NOTE] Could not click '{label}': {err}")

    return room_url


try:
    open_url = create_and_inspect_room("Open")
    pair_url = create_and_inspect_room("Pair")

    # Crawl any non-room same-origin links discovered during traversal
    for link in sorted(discovered_links):
        if link not in visited_urls and "/room/" not in link:
            driver.get(link)
            wait.until(lambda d: d.execute_script("return document.readyState") == "complete")
            time.sleep(1.2)
            dump_state(f"DISCOVERED LINK ({link})", force=True)

    print("\n==================== SUMMARY ====================")
    print("VISITED URLS:", sorted(visited_urls))
    print("DISCOVERED SAME-ORIGIN LINKS:", sorted(discovered_links))
    print("OPEN ROOM URL:", open_url)
    print("PAIR ROOM URL:", pair_url)
finally:
    driver.quit()
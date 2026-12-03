"""Unit tests targeting 100% line coverage for core infrastructure modules.

Covers edge branches in app/config.py, app/main.py, app/limiter.py,
app/counters.py, app/cache.py, and app/section.py.
"""

from datetime import datetime, timezone
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.cache import AnalysisCache, _normalize_c_style, _normalize_javascript, _normalize_python, normalize_code
from app.config import Settings
from app.counters import (
    UsageTracker,
    CostCapReachedError,
    get_monthly_spend,
    get_tracker,
    prune_stale_reservations,
    reserve_call,
    set_clock,
    set_tracker,
    shutdown_alert_webhook_worker,
    wait_for_alert_webhook,
)
from app.limiter import RoomRateLimiter
from app.main import app
from app.section import _find_braced_function_lines, _find_python_function_lines, extract_error_line_from_stderr, extract_relevant_section


client = TestClient(app, raise_server_exceptions=False)


# ============================================================================
# app/config.py
# ============================================================================

def test_config_invalid_float_budget_and_repr(monkeypatch):
    monkeypatch.setenv("MONTHLY_BUDGET_USD", "not-a-float")
    with pytest.raises(ValueError, match="MONTHLY_BUDGET_USD must be a valid float"):
        Settings()

    monkeypatch.setenv("MONTHLY_BUDGET_USD", "10.0")
    s = Settings()
    assert "Settings" in repr(s)
    assert str(s) == repr(s)


# ============================================================================
# app/main.py
# ============================================================================

def test_main_middleware_and_exception_handlers():
    # Unknown path triggers unknown-type fallback in middleware
    resp_404 = client.get("/does-not-exist")
    assert resp_404.status_code == 404

    # Non-JSON body on POST triggers 422 JSONDecodeError catch in validation handler
    resp_422 = client.post(
        "/v1/explain",
        content=b"{bad json",
        headers={"Content-Type": "application/json"},
    )
    assert resp_422.status_code == 422
    assert resp_422.json()["error"]["code"] == "INVALID_REQUEST"

    # Temporary route exercising CostCapReachedError handler, plain-string HTTPException, and 500 catch
    @app.get("/_test_cov_cost_cap")
    def _cov_cost_cap():
        raise CostCapReachedError()

    @app.get("/_test_cov_http_str")
    def _cov_http_str():
        raise HTTPException(status_code=418, detail="plain string error")

    @app.get("/_test_cov_unhandled")
    def _cov_unhandled():
        raise RuntimeError("boom")

    try:
        r_cap = client.get("/_test_cov_cost_cap")
        assert r_cap.status_code == 402
        assert r_cap.json()["error"]["code"] == "COST_CAP_REACHED"

        r_http = client.get("/_test_cov_http_str")
        assert r_http.status_code == 418
        assert r_http.json()["error"]["code"] == "HTTP_ERROR"
        assert r_http.json()["error"]["message"] == "plain string error"

        r_500 = client.get("/_test_cov_unhandled")
        assert r_500.status_code == 500
    finally:
        app.router.routes = [
            r for r in app.router.routes
            if getattr(r, "path", None) not in {
                "/_test_cov_cost_cap",
                "/_test_cov_http_str",
                "/_test_cov_unhandled",
            }
        ]


# ============================================================================
# app/limiter.py
# ============================================================================

def test_room_rate_limiter_all_helper_methods():
    limiter = RoomRateLimiter(window_seconds=60.0)
    assert limiter.check_and_reserve(None) is True
    assert limiter.check_and_reserve("room-a", limit=0) is False

    assert limiter.is_rate_limited(None) is False
    assert limiter.is_rate_limited("room-a", limit=0) is True
    assert limiter.is_rate_limited("room-a", limit=2, now=100.0) is False

    limiter.record_call(None)
    limiter.record_call("room-a", now=100.0)
    limiter.record_call("room-a", now=110.0)
    limiter.record_call("room-new", now=115.0)
    assert limiter.get_count(None) == 0
    assert limiter.get_count("room-a", now=120.0) == 2
    assert limiter.is_rate_limited("room-a", limit=2, now=120.0) is True
    assert limiter.get_count("room-a", now=200.0) == 0


# ============================================================================
# app/counters.py
# ============================================================================

def test_counters_webhook_and_module_wrappers():
    orig_tracker = get_tracker()
    tracker = UsageTracker(monthly_budget_usd=10.0, token_cost_per_token=0.001)
    set_tracker(tracker)
    try:
        set_clock(lambda: datetime(2026, 11, 1, 12, 0, tzinfo=timezone.utc))
        res = reserve_call(estimated_tokens=9000)
        assert tracker.get_active_reservations_count() == 1
        assert tracker.get_active_reservations_tokens() == 9000

        with patch("app.counters.settings.ALERT_WEBHOOK_URL", "http://127.0.0.1:9/hook"), patch(
            "app.counters._get_webhook_executor"
        ) as mock_exec:
            mock_exec.return_value.submit.side_effect = RuntimeError("pool closed")
            res.commit(tokens=8500, room_id="room-cov")

        # Test naive datetime clock normalization (line 244) and real shutdown_webhook_executor
        set_clock(lambda: datetime(2026, 11, 1, 12, 0))
        assert tracker.get_monthly_spend_usd() >= 0.0
        from app.counters import _get_webhook_executor
        _get_webhook_executor()
        shutdown_alert_webhook_worker(wait=True)

        assert get_monthly_spend() == pytest.approx(8.5)
        assert prune_stale_reservations(ttl_seconds=0.0) == 0

        # Test wait_for_alert_webhook swallowing future exceptions
        class _BadFuture:
            def result(self, timeout=None):
                raise RuntimeError("future failed")

        tracker._last_alert_future = _BadFuture()
        wait_for_alert_webhook(timeout=0.1)
    finally:
        set_clock(None)
        set_tracker(orig_tracker)


def test_counters_webhook_success_and_unused_branches():
    orig_tracker = get_tracker()
    tracker = UsageTracker(monthly_budget_usd=10.0, token_cost_per_token=0.001)
    set_tracker(tracker)
    try:
        res = reserve_call(estimated_tokens=100)
        assert tracker.prune_stale_reservations(ttl_seconds=3600.0) == 0
        res.release()
    finally:
        set_tracker(orig_tracker)


# ============================================================================
# app/cache.py
# ============================================================================

def test_cache_normalization_and_eviction_edge_cases():
    assert _normalize_python("") == ""
    # Python snippet ending without trailing newline triggers ENDMARKER flush
    assert "x = 1" in _normalize_python("x = 1")
    # Syntax error fallback with escaped quotes and # inside strings
    bad_py = 'def f(:\n  s = "abc \\" # keep" # strip\n'
    norm_bad = _normalize_python(bad_py)
    assert '# keep' in norm_bad
    assert '# strip' not in norm_bad

    # Java text block, C++ u8/uR/u8R raw & prefixed strings, JS template & regex escapes
    java_code = 'String t = """hi \\"there\\"\\n""";'
    assert '"""hi \\"there\\"\\n"""' in _normalize_c_style(java_code, language="java")

    cpp_code = (
        'auto a = u8"hello\\"world";\n'
        'auto b = uR"(raw)";\n'
        'auto c = u8R"(raw8)";\n'
        'auto d = "std\\"str";\n'
        'auto e = L\'\\n\';\n'
        'if (x) {} // end'
    )
    norm_cpp = _normalize_c_style(cpp_code, language="cpp")
    assert 'u8"hello\\"world"' in norm_cpp
    assert 'uR"(raw)"' in norm_cpp
    assert 'u8R"(raw8)"' in norm_cpp

    assert _normalize_javascript("") == ""
    js_code = (
        "const s = `hi\\`there`;\n"
        "const r = /a\\/b[\\]/]/g;\n"
        "const bad = /unterminated\n"
        "return\n++x;\n"
        "if (a instanceof b) { x = a in b; }\n"
        "const sym = a @ b;"
    )
    norm_js = _normalize_javascript(js_code)
    assert "`hi\\`there`" in norm_js
    assert "instanceof" in norm_js

    assert normalize_code("", "python") == ""
    assert normalize_code("int x = 1;", "rust") == "int x = 1;"
    assert "a in b" in _normalize_javascript("x = a in b;")
    assert "if(a)b();" == _normalize_c_style("if (a) b();", language="cpp")

    # Multi-line python ending without newline + JS ++ ASI + C++ last_closed_paren_was_control + _strip_comments_c_style
    from app.cache import _strip_comments_c_style
    assert "x = 1" in _normalize_python("if True:\n    x = 1")
    assert "a\n++x" == _normalize_javascript("a\n++x")
    assert "] in obj" in _normalize_javascript("a[0] in obj")
    assert _normalize_c_style("   ", language="cpp") == ""
    assert "int a = 1;" in _strip_comments_c_style("int a = 1; // comment", language="cpp")
    assert _normalize_c_style("if (x) { return; }", language="cpp") == "if(x){return;}"
    assert _normalize_javascript("if (x) /abc/g") == "if(x)/abc/g"

    # LRU eviction with max_entries=2 (different rooms and same room)
    cache = AnalysisCache(max_entries=2)
    cache.set("k1", {"v": 1}, room_id="r1")
    cache.set("k2", {"v": 2}, room_id="r1")
    cache.set("k3", {"v": 3}, room_id="r2")
    assert cache.get("k1", room_id="r1") is None
    assert cache.get("k3", room_id="r2") == {"v": 3}


# ============================================================================
# app/section.py
# ============================================================================

def test_section_stderr_and_function_extraction_edge_cases():
    assert extract_error_line_from_stderr("   ") is None
    assert extract_error_line_from_stderr("main.c:42:5: error: undeclared") == 42
    assert extract_error_line_from_stderr("at Main.run(Main.java:19)") == 19
    assert extract_error_line_from_stderr("at Object.<anonymous> (app.js:27:3)") == 27
    assert extract_error_line_from_stderr("Syntax error on line 88") == 88
    assert extract_error_line_from_stderr("fail:99 occurred") == 99

    # ValueError catches on int() conversion in stderr parser
    with patch("app.section.int", side_effect=ValueError("bad")):
        assert extract_error_line_from_stderr("main.cpp:10") is None
        assert extract_error_line_from_stderr('File "a.py", line 10') is None
        assert extract_error_line_from_stderr("main.c:10: error: x") is None
        assert extract_error_line_from_stderr("(Main.java:10)") is None
        assert extract_error_line_from_stderr("app.js:10:1") is None
        assert extract_error_line_from_stderr("line 10") is None
        assert extract_error_line_from_stderr(":10") is None

    # Python indent-based fallback when AST parse fails
    broken_py = "def broken_fn(:\n    x = 1\n\n    # comment\n    y = 2\nz = 3\n"
    assert _find_python_function_lines(broken_py, "broken_fn") == (1, 5)
    assert _find_python_function_lines("def other(:\n  pass", "missing") is None

    # Braced function scanner: no open brace, comments, escaped strings, unclosed brace
    assert _find_braced_function_lines("void f();", 0, ["void f();"]) is None
    tricky_cpp = (
        'void f() {\n'
        '  // line comment }\n'
        '  /* block } comment */\n'
        '  const char* s = "escaped \\"}";\n'
        '  return;\n'
    )
    assert _find_braced_function_lines(tricky_cpp, 0, tricky_cpp.splitlines()) == (1, 5)

    # extract_relevant_section edge cases: empty, whitespace-only, zero-line str subclass, long function truncated
    assert extract_relevant_section("", "python") == ""
    assert extract_relevant_section("\n", "python") == ""

    class _ZeroLinesStr(str):
        def splitlines(self, keepends=False):
            return []

    assert extract_relevant_section(_ZeroLinesStr("nonempty"), "python") == ""

    long_fn = "def big():\n" + "\n".join(f"    v{i} = {i}" for i in range(1, 50))
    sliced_near_end = extract_relevant_section(long_fn, "python", function_name="big", error_line=48, max_lines=10)
    assert len(sliced_near_end.splitlines()) == 10
    assert "v47" in sliced_near_end

    # Window around error_line near EOF clamped by max_lines
    many_lines = "\n".join(f"line_{i} = {i}" for i in range(1, 40))
    window_end = extract_relevant_section(many_lines, "python", error_line=38, window_lines=20, max_lines=10)
    assert len(window_end.splitlines()) == 10
    assert "line_39 = 39" in window_end

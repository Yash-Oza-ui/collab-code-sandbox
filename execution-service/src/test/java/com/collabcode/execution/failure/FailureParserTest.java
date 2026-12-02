package com.collabcode.execution.failure;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Optional;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Unit tests for deterministic failure output parsing across all five languages (FR28, DR4, US-51).
 */
class FailureParserTest {

    private final Set<String> workspace = Set.of("main.py", "helper.py", "mod_b.py",
            "main.js", "helper.js", "mod_b.js",
            "main.cpp", "helper.cpp", "mod_b.cpp",
            "main.c", "helper.c", "mod_b.c",
            "Main.java", "Helper.java", "ModB.java");

    // -----------------------------------------------------------------------
    // Python Tests
    // -----------------------------------------------------------------------

    @Test
    @DisplayName("Python: syntax error in module B names module B")
    void python_syntaxError_namesModuleB() {
        String stderr = """
                  File "helper.py", line 4
                    def broken(
                              ^
                SyntaxError: unexpected EOF while parsing
                """;
        Optional<String> res = FailureParser.parseFailingModule("python", "", stderr, workspace);
        assertThat(res).contains("helper.py");
    }

    @Test
    @DisplayName("Python: runtime traceback in helper.py called from main.py names helper.py (deepest frame)")
    void python_runtimeTraceback_namesDeepestFrame() {
        String stderr = """
                Traceback (most recent call last):
                  File "main.py", line 2, in <module>
                    print(add(2, "3"))
                  File "helper.py", line 2, in add
                    return a + b
                TypeError: unsupported operand type(s) for +: 'int' and 'str'
                """;
        Optional<String> res = FailureParser.parseFailingModule("python", "", stderr, workspace);
        assertThat(res).contains("helper.py");
    }

    @Test
    @DisplayName("Python: unselected module required by entry file names missing module (US-48)")
    void python_missingModule_namesUnselectedModule() {
        String stderr = """
                Traceback (most recent call last):
                  File "main.py", line 1, in <module>
                    import helper
                ModuleNotFoundError: No module named 'helper'
                """;
        Optional<String> res = FailureParser.parseFailingModule("python", "", stderr, workspace);
        assertThat(res).contains("helper.py");
    }

    @Test
    @DisplayName("Python: container/standard library path is ignored and returns empty")
    void python_libraryPath_isIgnored() {
        String stderr = """
                Traceback (most recent call last):
                  File "/usr/local/lib/python3.12/site-packages/external_lib.py", line 42, in run
                    raise RuntimeError("internal library failure")
                RuntimeError: internal library failure
                """;
        Optional<String> res = FailureParser.parseFailingModule("python", "", stderr, workspace);
        assertThat(res).isEmpty();
    }

    // -----------------------------------------------------------------------
    // JavaScript Tests
    // -----------------------------------------------------------------------

    @Test
    @DisplayName("JavaScript: syntax error in helper.js names helper.js")
    void js_syntaxError_namesHelperJs() {
        String stderr = """
                /sandbox/code/helper.js:2
                const broken = ;
                               ^

                SyntaxError: Unexpected token ';'
                    at wrapSafe (node:internal/modules/cjs/loader:1375:20)
                """;
        Optional<String> res = FailureParser.parseFailingModule("javascript", "", stderr, workspace);
        assertThat(res).contains("helper.js");
    }

    @Test
    @DisplayName("JavaScript: runtime error in helper.js called from main.js names helper.js (topmost user frame)")
    void js_runtimeError_namesHelperJs() {
        String stderr = """
                /sandbox/code/helper.js:2
                  throw new Error("Invalid helper calculation");
                  ^

                Error: Invalid helper calculation
                    at calculate (/sandbox/code/helper.js:2:9)
                    at Object.<anonymous> (/sandbox/code/main.js:2:1)
                    at Module._compile (node:internal/modules/cjs/loader:1469:14)
                """;
        Optional<String> res = FailureParser.parseFailingModule("javascript", "", stderr, workspace);
        assertThat(res).contains("helper.js");
    }

    @Test
    @DisplayName("JavaScript: missing unselected module names helper.js (US-48)")
    void js_missingModule_namesHelperJs() {
        String stderr = """
                node:internal/modules/cjs/loader:1252
                  throw err;
                  ^

                Error: Cannot find module './helper'
                Require stack:
                - /sandbox/code/main.js
                    at Module._resolveFilename (node:internal/modules/cjs/loader:1249:15)
                """;
        Optional<String> res = FailureParser.parseFailingModule("javascript", "", stderr, workspace);
        assertThat(res).contains("helper.js");
    }

    // -----------------------------------------------------------------------
    // C++ Tests
    // -----------------------------------------------------------------------

    @Test
    @DisplayName("C++: compile error in helper.cpp names helper.cpp (first error line)")
    void cpp_compileError_namesHelperCpp() {
        String stderr = """
                /sandbox/code/helper.cpp:5:10: error: 'undeclared_variable' was not declared in this scope
                    5 |   return undeclared_variable;
                      |          ^~~~~~~~~~~~~~~~~~~
                /sandbox/code/main.cpp:8:5: error: expected ';' before '}' token
                """;
        Optional<String> res = FailureParser.parseFailingModule("cpp", "", stderr, workspace);
        assertThat(res).contains("helper.cpp");
    }

    @Test
    @DisplayName("C++: ASan runtime error in helper.cpp called from main.cpp names helper.cpp")
    void cpp_asanCrash_namesHelperCpp() {
        String stderr = """
                =================================================================
                ==1==ERROR: AddressSanitizer: global-buffer-overflow on address 0x555555558060
                READ of size 4 at 0x555555558060 thread T0
                    #0 0x555555555234 in compute() /sandbox/code/helper.cpp:6:12
                    #1 0x55555555518b in main /sandbox/code/main.cpp:3:5
                """;
        Optional<String> res = FailureParser.parseFailingModule("cpp", "", stderr, workspace);
        assertThat(res).contains("helper.cpp");
    }

    @Test
    @DisplayName("C++: missing unselected module/header names helper.cpp (US-48)")
    void cpp_missingInclude_namesHelperCpp() {
        String stderr = """
                /sandbox/code/main.cpp:1:10: fatal error: helper.h: No such file or directory
                    1 | #include "helper.h"
                      |          ^~~~~~~~~~
                compilation terminated.
                """;
        Optional<String> res = FailureParser.parseFailingModule("cpp", "", stderr, workspace);
        assertThat(res).contains("helper.cpp");
    }

    // -----------------------------------------------------------------------
    // C Tests
    // -----------------------------------------------------------------------

    @Test
    @DisplayName("C: compile error in helper.c names helper.c")
    void c_compileError_namesHelperC() {
        String stderr = """
                /sandbox/code/helper.c:3:5: error: unknown type name 'invalid_type'
                    3 |     invalid_type x;
                      |     ^~~~~~~~~~~~
                """;
        Optional<String> res = FailureParser.parseFailingModule("c", "", stderr, workspace);
        assertThat(res).contains("helper.c");
    }

    @Test
    @DisplayName("C: ASan runtime crash in helper.c called from main.c names helper.c")
    void c_asanCrash_namesHelperC() {
        String stderr = """
                =================================================================
                ==1==ERROR: AddressSanitizer: SEGV on unknown address 0x000000000000
                    #0 0x55555555519c in helper_calc /sandbox/code/helper.c:4:5
                    #1 0x5555555551d0 in main /sandbox/code/main.c:3:5
                """;
        Optional<String> res = FailureParser.parseFailingModule("c", "", stderr, workspace);
        assertThat(res).contains("helper.c");
    }

    @Test
    @DisplayName("C: missing header for unselected module names helper.c (US-48)")
    void c_missingInclude_namesHelperC() {
        String stderr = """
                /sandbox/code/main.c:1:10: fatal error: helper.h: No such file or directory
                    1 | #include "helper.h"
                      |          ^~~~~~~~~~
                compilation terminated.
                """;
        Optional<String> res = FailureParser.parseFailingModule("c", "", stderr, workspace);
        assertThat(res).contains("helper.c");
    }

    // -----------------------------------------------------------------------
    // Java Tests
    // -----------------------------------------------------------------------

    @Test
    @DisplayName("Java: compile error in Helper.java names Helper.java")
    void java_compileError_namesHelperJava() {
        String stderr = """
                /sandbox/code/Helper.java:4: error: cannot find symbol
                    int x = missingVariable;
                            ^
                  symbol:   variable missingVariable
                  location: class Helper
                1 error
                """;
        Optional<String> res = FailureParser.parseFailingModule("java", "", stderr, workspace);
        assertThat(res).contains("Helper.java");
    }

    @Test
    @DisplayName("Java: runtime exception in Helper.java called from Main.java names Helper.java (topmost frame)")
    void java_runtimeException_namesHelperJava() {
        String stderr = """
                Exception in thread "main" java.lang.ArithmeticException: / by zero
                    at Helper.divide(Helper.java:4)
                    at Main.main(Main.java:3)
                """;
        Optional<String> res = FailureParser.parseFailingModule("java", "", stderr, workspace);
        assertThat(res).contains("Helper.java");
    }

    @Test
    @DisplayName("Java: missing unselected class names Helper.java (US-48)")
    void java_missingClass_namesHelperJava() {
        String stderr = """
                /sandbox/code/Main.java:2: error: cannot find symbol
                    Helper helper = new Helper();
                    ^
                  symbol:   class Helper
                  location: class Main
                1 error
                """;
        Optional<String> res = FailureParser.parseFailingModule("java", "", stderr, workspace);
        assertThat(res).contains("Helper.java");
    }

    // -----------------------------------------------------------------------
    // Edge Cases
    // -----------------------------------------------------------------------

    @Test
    @DisplayName("Output that names no workspace module gives empty")
    void noWorkspaceModule_returnsEmpty() {
        String stderr = "fatal error: undefined symbol 'foobar'\ncompilation failed.\n";
        Optional<String> res = FailureParser.parseFailingModule("cpp", "", stderr, workspace);
        assertThat(res).isEmpty();
    }

    @Test
    @DisplayName("Blank output gives empty")
    void blankOutput_returnsEmpty() {
        Optional<String> res = FailureParser.parseFailingModule("python", "", "", workspace);
        assertThat(res).isEmpty();
    }
}

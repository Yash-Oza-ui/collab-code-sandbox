package com.collabcode.execution.failure;

import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure deterministic parser that finds the failing module name from compile or runtime output (DR4, FR28, US-51).
 *
 * <p>Requirements:
 * <ul>
 *   <li>Supports all five DR1 languages: C++, Python, C, Java, JavaScript.</li>
 *   <li>Deterministic parsing: no AI, no guesswork.</li>
 *   <li>Compile stage: picks the first error line that points to a workspace module.</li>
 *   <li>Runtime uncaught exception:
 *       <ul>
 *         <li>Python: last frame of the traceback matching a workspace module.</li>
 *         <li>JavaScript / Node: topmost application frame matching a workspace module.</li>
 *         <li>Java: topmost application frame matching a workspace module.</li>
 *         <li>C / C++ (ASan / UBSan): topmost frame matching a workspace module.</li>
 *       </ul>
 *   </li>
 *   <li>Missing module (US-48): maps import / class / include references to workspace module names.</li>
 *   <li>Library / container paths (e.g. /usr/local/lib, node:internal, java.base): ignored.</li>
 *   <li>Returns {@link Optional#empty()} when no workspace module is named.</li>
 * </ul>
 */
public final class FailureParser {

    private FailureParser() {}

    // --- Python Regexes ---
    // Traceback frame: File "helper.py", line 4, in ...
    private static final Pattern PYTHON_FRAME = Pattern.compile(
            "File\\s+\"([^\"]+)\",\\s+line\\s+(\\d+)"
    );
    // Missing module: ModuleNotFoundError: No module named 'helper'
    private static final Pattern PYTHON_MISSING_MODULE = Pattern.compile(
            "(?:ModuleNotFoundError:\\s+No\\s+module\\s+named|ImportError:\\s+cannot\\s+import\\s+name\\s+.*?\\s+from|ImportError:\\s+No\\s+module\\s+named)\\s+['\"]?([a-zA-Z0-9_]+)['\"]?"
    );

    // --- JavaScript Regexes ---
    // Stack frame: at functionName (/sandbox/code/helper.js:2:9) or at /sandbox/code/helper.js:2:9
    private static final Pattern JS_FRAME = Pattern.compile(
            "\\bat\\s+(?:.*?\\()?(?:/sandbox/code/)?([^:()\\s]+):(\\d+):(\\d+)\\)?"
    );
    // Syntax error initial location: /sandbox/code/helper.js:2
    private static final Pattern JS_SYNTAX_LOCATION = Pattern.compile(
            "^(?:/sandbox/code/)?([a-zA-Z0-9_.-]+\\.js):(\\d+)",
            Pattern.MULTILINE
    );
    // Missing module: Error: Cannot find module './helper' or 'helper'
    private static final Pattern JS_MISSING_MODULE = Pattern.compile(
            "Cannot\\s+find\\s+module\\s+['\"](?:\\./)?([a-zA-Z0-9_.-]+)(?:\\.js)?['\"]"
    );

    // --- C / C++ Regexes ---
    // Compile error: /sandbox/code/helper.cpp:5:10: error: ...
    private static final Pattern C_CPP_COMPILE_ERROR = Pattern.compile(
            "^(?:/sandbox/code/)?([a-zA-Z0-9_.-]+\\.(?:cpp|cc|cxx|c|h|hpp)):(\\d+):(?:\\d+:)?\\s+(?:fatal\\s+)?error:",
            Pattern.MULTILINE
    );
    // Missing include: fatal error: helper.h: No such file or directory
    private static final Pattern C_CPP_MISSING_INCLUDE = Pattern.compile(
            "(?:fatal\\s+error:\\s+([a-zA-Z0-9_.-]+):\\s+No\\s+such\\s+file\\s+or\\s+directory|#include\\s+[\"<]([a-zA-Z0-9_.-]+)[\">])"
    );
    // ASan / UBSan frame: #0 0x... in ... /sandbox/code/helper.cpp:7
    private static final Pattern C_CPP_ASAN_FRAME = Pattern.compile(
            "(?:#\\d+\\s+0x[0-9a-fA-F]+\\s+in\\s+.*?|SUMMARY:\\s+AddressSanitizer:\\s+\\S+\\s+)(?:/sandbox/code/)?([a-zA-Z0-9_.-]+\\.(?:cpp|cc|cxx|c)):(\\d+)"
    );

    // --- Java Regexes ---
    // Compile error: /sandbox/code/Helper.java:4: error: ...
    private static final Pattern JAVA_COMPILE_ERROR = Pattern.compile(
            "^(?:/sandbox/code/)?([a-zA-Z0-9_.-]+\\.java):(\\d+):\\s+error:",
            Pattern.MULTILINE
    );
    // Missing symbol/class in compile error: symbol: class Helper
    private static final Pattern JAVA_MISSING_CLASS_COMPILE = Pattern.compile(
            "symbol:\\s+class\\s+([a-zA-Z0-9_]+)"
    );
    // Runtime stack frame: at Helper.divide(Helper.java:4)
    private static final Pattern JAVA_FRAME = Pattern.compile(
            "\\bat\\s+[a-zA-Z0-9_$.]+\\((?:/sandbox/code/)?([a-zA-Z0-9_.-]+\\.java):(\\d+)\\)"
    );
    // Runtime missing class: ClassNotFoundException: Helper or NoClassDefFoundError: Helper
    private static final Pattern JAVA_MISSING_CLASS_RUNTIME = Pattern.compile(
            "(?:ClassNotFoundException|NoClassDefFoundError):\\s+([a-zA-Z0-9_]+)"
    );

    /**
     * Deterministically parses compile or run output for a given language to find
     * the failing workspace module name.
     *
     * @param language the programming language (DR1: cpp, python, c, java, javascript)
     * @param stdout stdout text
     * @param stderr stderr text
     * @param workspaceModuleNames set or list of all known module names in the workspace
     * @return Optional containing the attributed module name, or empty if none matches
     */
    public static Optional<String> parseFailingModule(
            String language,
            String stdout,
            String stderr,
            Collection<String> workspaceModuleNames) {

        if (workspaceModuleNames == null || workspaceModuleNames.isEmpty()) {
            return Optional.empty();
        }

        // Fast lookup set for workspace module names
        Set<String> validNames = new HashSet<>(workspaceModuleNames);

        String combined = (stdout != null ? stdout : "") + "\n" + (stderr != null ? stderr : "");
        if (combined.isBlank()) {
            return Optional.empty();
        }

        String lang = language != null ? language.toLowerCase().trim() : "";

        return switch (lang) {
            case "python" -> parsePython(combined, validNames);
            case "javascript" -> parseJavaScript(combined, validNames);
            case "cpp" -> parseCpp(combined, validNames);
            case "c" -> parseC(combined, validNames);
            case "java" -> parseJava(combined, validNames);
            default -> Optional.empty();
        };
    }

    private static String extractBaseName(String rawPath) {
        if (rawPath == null) return "";
        String p = rawPath.replace('\\', '/').trim();
        int slash = p.lastIndexOf('/');
        return slash >= 0 ? p.substring(slash + 1) : p;
    }

    // -----------------------------------------------------------------------
    // Python parsing
    // -----------------------------------------------------------------------
    private static Optional<String> parsePython(String text, Set<String> validNames) {
        // 1. Check for unselected missing module (US-48): ModuleNotFoundError: No module named 'helper'
        Matcher missingMatcher = PYTHON_MISSING_MODULE.matcher(text);
        while (missingMatcher.find()) {
            String modName = missingMatcher.group(1);
            String candidate = modName + ".py";
            if (validNames.contains(candidate)) {
                return Optional.of(candidate);
            }
        }

        // 2. Python traceback: pick the LAST frame matching a workspace module (deepest call/throw site)
        Matcher frameMatcher = PYTHON_FRAME.matcher(text);
        String lastMatchingModule = null;
        while (frameMatcher.find()) {
            String base = extractBaseName(frameMatcher.group(1));
            if (validNames.contains(base)) {
                lastMatchingModule = base;
            }
        }

        return Optional.ofNullable(lastMatchingModule);
    }

    // -----------------------------------------------------------------------
    // JavaScript parsing
    // -----------------------------------------------------------------------
    private static Optional<String> parseJavaScript(String text, Set<String> validNames) {
        // 1. Check for unselected missing module (US-48): Cannot find module './helper'
        Matcher missingMatcher = JS_MISSING_MODULE.matcher(text);
        while (missingMatcher.find()) {
            String modName = missingMatcher.group(1);
            String candidate = modName.endsWith(".js") ? modName : modName + ".js";
            if (validNames.contains(candidate)) {
                return Optional.of(candidate);
            }
        }

        // 2. Syntax error initial location: /sandbox/code/helper.js:2
        Matcher syntaxMatcher = JS_SYNTAX_LOCATION.matcher(text);
        if (syntaxMatcher.find()) {
            String base = extractBaseName(syntaxMatcher.group(1));
            if (validNames.contains(base)) {
                return Optional.of(base);
            }
        }

        // 3. Stack trace: Node stack traces list innermost call at the TOP (first frame)
        Matcher frameMatcher = JS_FRAME.matcher(text);
        while (frameMatcher.find()) {
            String base = extractBaseName(frameMatcher.group(1));
            if (validNames.contains(base)) {
                return Optional.of(base);
            }
        }

        return Optional.empty();
    }

    // -----------------------------------------------------------------------
    // C++ parsing
    // -----------------------------------------------------------------------
    private static Optional<String> parseCpp(String text, Set<String> validNames) {
        // 1. Missing header / module (US-48): fatal error: helper.h: No such file or directory
        Matcher missingMatcher = C_CPP_MISSING_INCLUDE.matcher(text);
        while (missingMatcher.find()) {
            String inc = missingMatcher.group(1) != null ? missingMatcher.group(1) : missingMatcher.group(2);
            String base = extractBaseName(inc);
            // Check direct match (e.g. helper.h in workspace)
            if (validNames.contains(base)) {
                return Optional.of(base);
            }
            // If header was included without .cpp extension (helper.h -> helper.cpp)
            String stem = base.replaceAll("\\.[^.]+$", "");
            for (String ext : List.of(".cpp", ".cc", ".cxx", ".h", ".hpp")) {
                if (validNames.contains(stem + ext)) {
                    return Optional.of(stem + ext);
                }
            }
        }

        // 2. Compile error: pick FIRST compile error line
        Matcher compileMatcher = C_CPP_COMPILE_ERROR.matcher(text);
        while (compileMatcher.find()) {
            String base = extractBaseName(compileMatcher.group(1));
            if (validNames.contains(base)) {
                return Optional.of(base);
            }
        }

        // 3. ASan / UBSan runtime crash: pick top frame (#0 or first matching)
        Matcher asanMatcher = C_CPP_ASAN_FRAME.matcher(text);
        while (asanMatcher.find()) {
            String base = extractBaseName(asanMatcher.group(1));
            if (validNames.contains(base)) {
                return Optional.of(base);
            }
        }

        return Optional.empty();
    }

    // -----------------------------------------------------------------------
    // C parsing
    // -----------------------------------------------------------------------
    private static Optional<String> parseC(String text, Set<String> validNames) {
        // 1. Missing header / module (US-48): fatal error: helper.h: No such file or directory
        Matcher missingMatcher = C_CPP_MISSING_INCLUDE.matcher(text);
        while (missingMatcher.find()) {
            String inc = missingMatcher.group(1) != null ? missingMatcher.group(1) : missingMatcher.group(2);
            String base = extractBaseName(inc);
            if (validNames.contains(base)) {
                return Optional.of(base);
            }
            String stem = base.replaceAll("\\.[^.]+$", "");
            for (String ext : List.of(".c", ".h")) {
                if (validNames.contains(stem + ext)) {
                    return Optional.of(stem + ext);
                }
            }
        }

        // 2. Compile error: pick FIRST compile error line
        Matcher compileMatcher = C_CPP_COMPILE_ERROR.matcher(text);
        while (compileMatcher.find()) {
            String base = extractBaseName(compileMatcher.group(1));
            if (validNames.contains(base)) {
                return Optional.of(base);
            }
        }

        // 3. ASan / UBSan runtime crash
        Matcher asanMatcher = C_CPP_ASAN_FRAME.matcher(text);
        while (asanMatcher.find()) {
            String base = extractBaseName(asanMatcher.group(1));
            if (validNames.contains(base)) {
                return Optional.of(base);
            }
        }

        return Optional.empty();
    }

    // -----------------------------------------------------------------------
    // Java parsing
    // -----------------------------------------------------------------------
    private static Optional<String> parseJava(String text, Set<String> validNames) {
        // 1. Missing class in compile error (US-48): symbol: class Helper
        Matcher missingCompileMatcher = JAVA_MISSING_CLASS_COMPILE.matcher(text);
        while (missingCompileMatcher.find()) {
            String className = missingCompileMatcher.group(1);
            String candidate = className + ".java";
            if (validNames.contains(candidate)) {
                return Optional.of(candidate);
            }
        }

        // 2. Missing class in runtime exception (US-48): ClassNotFoundException: Helper
        Matcher missingRuntimeMatcher = JAVA_MISSING_CLASS_RUNTIME.matcher(text);
        while (missingRuntimeMatcher.find()) {
            String className = missingRuntimeMatcher.group(1);
            String candidate = className + ".java";
            if (validNames.contains(candidate)) {
                return Optional.of(candidate);
            }
        }

        // 3. Compile error: pick FIRST compile error line
        Matcher compileMatcher = JAVA_COMPILE_ERROR.matcher(text);
        while (compileMatcher.find()) {
            String base = extractBaseName(compileMatcher.group(1));
            if (validNames.contains(base)) {
                return Optional.of(base);
            }
        }

        // 4. Runtime stack frame: Java stack traces list topmost frame first (innermost throw site)
        Matcher frameMatcher = JAVA_FRAME.matcher(text);
        while (frameMatcher.find()) {
            String base = extractBaseName(frameMatcher.group(1));
            if (validNames.contains(base)) {
                return Optional.of(base);
            }
        }

        return Optional.empty();
    }
}

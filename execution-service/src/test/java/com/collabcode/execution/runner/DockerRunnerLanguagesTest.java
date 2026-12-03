package com.collabcode.execution.runner;

import com.collabcode.execution.budget.RunBudget;
import com.collabcode.execution.config.ExecutionLanguageProperties;
import com.collabcode.execution.config.ExecutionLimitsProperties;
import com.collabcode.execution.model.BatchRunSpec;
import com.collabcode.execution.model.RunFile;
import com.collabcode.execution.model.RunSpec;
import com.collabcode.execution.queue.RunQueueGate;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Unit tests for multi-language runner configuration and execution logic (DR1, US-14).
 * Verifies all 5 coursework languages in priority order: C++, Python, C, Java, JavaScript.
 */
class DockerRunnerLanguagesTest {

    private ExecutionLimitsProperties limits;
    private ExecutionLanguageProperties languageProperties;
    private DockerRunner runner;

    @BeforeEach
    void setUp() {
        limits = new ExecutionLimitsProperties();
        limits.setWallTimeSeconds(5);
        limits.setMemoryMb(128);
        limits.setPidsLimit(64);
        limits.setMaxOutputBytes(1024 * 1024);
        limits.setCompileTimeoutSeconds(10);
        limits.setMaxRequestBodyBytes(1024 * 1024);

        languageProperties = new ExecutionLanguageProperties();
        runner = new DockerRunner(limits, languageProperties);
    }

    @Test
    @DisplayName("All five DR1 languages are mapped to their pinned runtime images")
    void allFiveLanguagesMappedToPinnedImages() {
        Map<String, String> images = languageProperties.getImages();

        assertEquals("collab-sandbox-cpp:0.1.0", images.get("cpp"));
        assertEquals("collab-sandbox-python:0.2.0", images.get("python"));
        assertEquals("collab-sandbox-c:0.1.0", images.get("c"));
        assertEquals("collab-sandbox-java:0.1.0", images.get("java"));
        assertEquals("collab-sandbox-javascript:0.1.0", images.get("javascript"));

        assertTrue(languageProperties.isSupportedLanguage("cpp"));
        assertTrue(languageProperties.isSupportedLanguage("python"));
        assertTrue(languageProperties.isSupportedLanguage("c"));
        assertTrue(languageProperties.isSupportedLanguage("java"));
        assertTrue(languageProperties.isSupportedLanguage("javascript"));
    }

    @Test
    @DisplayName("Compiled vs interpreted languages are properly identified (NFR4.5)")
    void compiledVsInterpretedIdentification() {
        assertTrue(ExecutionLanguageProperties.isCompiledLanguage("cpp"));
        assertTrue(ExecutionLanguageProperties.isCompiledLanguage("c"));
        assertTrue(ExecutionLanguageProperties.isCompiledLanguage("java"));

        assertFalse(ExecutionLanguageProperties.isCompiledLanguage("python"));
        assertFalse(ExecutionLanguageProperties.isCompiledLanguage("javascript"));
        assertFalse(ExecutionLanguageProperties.isCompiledLanguage(null));
        assertFalse(ExecutionLanguageProperties.isCompiledLanguage("unknown"));
    }

    @Test
    @DisplayName("Unsupported language is rejected before container execution")
    void unsupportedLanguageRejected() {
        RunSpec spec = new RunSpec(
                "ruby",
                List.of(new RunFile("main.rb", "puts 1")),
                "main.rb",
                ""
        );

        ExecutionResult result = runner.execute(spec);

        assertEquals(2, result.getExitCode());
        assertEquals("non_zero_exit", result.getFailureKind());
        assertTrue(result.getStderr().contains("Unsupported language"));
    }

    @Test
    @DisplayName("Custom image overrides can be configured via ExecutionLanguageProperties (DR3)")
    void imageOverridesSupported() {
        languageProperties.setImages(Map.of("cpp", "custom-registry/cpp:1.0.0"));

        assertEquals("custom-registry/cpp:1.0.0", languageProperties.getImageForLanguage("cpp"));
        assertEquals("collab-sandbox-python:0.2.0", languageProperties.getImageForLanguage("python"));
    }

    @Test
    @DisplayName("Entry file not present in files list is rejected with validation error")
    void missingEntryFileRejected() {
        RunSpec spec = new RunSpec(
                "cpp",
                List.of(new RunFile("helper.cpp", "// helper")),
                "main.cpp",
                ""
        );

        ExecutionResult result = runner.execute(spec);

        assertEquals(2, result.getExitCode());
        assertTrue(result.getStderr().contains("Entry file was not included"));
    }

    @Test
    @DisplayName("Compilation timeout returns failure_kind 'timeout' and timed_out true")
    void compileStageTimeoutReportsTimeoutFailureKind() {
        DockerRunner timeoutRunner = new DockerRunner(limits, languageProperties) {
            @Override
            protected Process startCompileProcess(List<String> dockerArgs) {
                return new FakeProcess(false, 137, "compile timed out");
            }

            @Override
            protected void stopContainer(String containerName) {
                // No-op in test
            }
        };

        RunSpec spec = new RunSpec(
                "cpp",
                List.of(new RunFile("main.cpp", "int main() { return 0; }")),
                "main.cpp",
                ""
        );

        ExecutionResult result = timeoutRunner.execute(spec);

        assertTrue(result.isTimedOut(), "timed_out must be true on compilation timeout");
        assertEquals("timeout", result.getFailureKind(), "failure_kind must be 'timeout' when compile stage times out");
        assertEquals("Time limit exceeded", result.getMessage());
        assertEquals(124, result.getExitCode(), "exit_code must be 124 on timeout");
        assertNull(result.getFailingModule(), "failing_module must be null on timeout");
    }

    @Test
    @DisplayName("Compiler exiting non-zero returns failure_kind 'compile_error' and timed_out false")
    void compilerExitsNonZeroReportsCompileErrorFailureKind() {
        String compilerStderr = "/sandbox/code/main.cpp:1:1: error: expected unqualified-id\n";
        DockerRunner errorRunner = new DockerRunner(limits, languageProperties) {
            @Override
            protected Process startCompileProcess(List<String> dockerArgs) {
                return new FakeProcess(true, 1, compilerStderr);
            }

            @Override
            protected void stopContainer(String containerName) {
                // No-op in test
            }
        };

        RunSpec spec = new RunSpec(
                "cpp",
                List.of(new RunFile("main.cpp", "invalid c++ code")),
                "main.cpp",
                ""
        );

        ExecutionResult result = errorRunner.execute(spec);

        assertFalse(result.isTimedOut(), "timed_out must be false on compiler syntax error");
        assertEquals("compile_error", result.getFailureKind(), "failure_kind must be 'compile_error' when compiler exits non-zero");
        assertEquals("Compilation failed.", result.getMessage());
        assertEquals(1, result.getExitCode());
        assertEquals("main.cpp", result.getFailingModule());
        assertTrue(result.getStderr().contains("error: expected unqualified-id"));
    }

    private static class FakeProcess extends Process {
        private final boolean finishes;
        private final int exitCode;
        private final String stderrText;

        FakeProcess(boolean finishes, int exitCode, String stderrText) {
            this.finishes = finishes;
            this.exitCode = exitCode;
            this.stderrText = stderrText;
        }

        @Override
        public OutputStream getOutputStream() {
            return new ByteArrayOutputStream();
        }

        @Override
        public InputStream getInputStream() {
            return new ByteArrayInputStream(new byte[0]);
        }

        @Override
        public InputStream getErrorStream() {
            return new ByteArrayInputStream(stderrText.getBytes(StandardCharsets.UTF_8));
        }

        @Override
        public boolean waitFor(long timeout, TimeUnit unit) {
            return finishes;
        }

        @Override
        public int waitFor() {
            return exitCode;
        }

        @Override
        public int exitValue() {
            return exitCode;
        }

        @Override
        public void destroy() {}

        @Override
        public Process destroyForcibly() {
            return this;
        }

        @Override
        public boolean isAlive() {
            return !finishes;
        }
    }

    @Test
    @DisplayName("US-48: Multi-file compile and run commands work for all five DR1 languages")
    void multiFileCompileAndRunCommands_allFiveLanguages() {
        // C++
        RunSpec cppSpec = new RunSpec("cpp",
                List.of(new RunFile("main.cpp", ""), new RunFile("helper.cpp", ""), new RunFile("helper.h", "")),
                "main.cpp", "");
        List<String> cppCompile = runner.buildCompileCommand("cpp", cppSpec);
        assertTrue(cppCompile.contains("/sandbox/code/main.cpp"));
        assertTrue(cppCompile.contains("/sandbox/code/helper.cpp"));
        assertFalse(cppCompile.contains("/sandbox/code/helper.h"));
        assertTrue(cppCompile.contains("-I/sandbox/code"));
        assertTrue(cppCompile.contains("-pipe"));
        assertEquals(List.of("/sandbox/build/a.out"), runner.buildRunCommand("cpp", cppSpec));

        // C
        RunSpec cSpec = new RunSpec("c",
                List.of(new RunFile("main.c", ""), new RunFile("helper.c", "")),
                "main.c", "");
        List<String> cCompile = runner.buildCompileCommand("c", cSpec);
        assertTrue(cCompile.contains("/sandbox/code/main.c"));
        assertTrue(cCompile.contains("/sandbox/code/helper.c"));
        assertTrue(cCompile.contains("-pipe"));
        assertEquals(List.of("/sandbox/build/a.out"), runner.buildRunCommand("c", cSpec));

        // Java
        RunSpec javaSpec = new RunSpec("java",
                List.of(new RunFile("Main.java", ""), new RunFile("Helper.java", "")),
                "Main.java", "");
        List<String> javaCompile = runner.buildCompileCommand("java", javaSpec);
        assertTrue(javaCompile.contains("/sandbox/code/Main.java"));
        assertTrue(javaCompile.contains("/sandbox/code/Helper.java"));
        assertEquals(List.of("java", "-cp", "/sandbox/build", "Main"), runner.buildRunCommand("java", javaSpec));

        // Python
        RunSpec pySpec = new RunSpec("python",
                List.of(new RunFile("main.py", ""), new RunFile("helper.py", "")),
                "main.py", "");
        assertEquals(List.of("python", "/sandbox/code/main.py"), runner.buildRunCommand("python", pySpec));

        // JavaScript
        RunSpec jsSpec = new RunSpec("javascript",
                List.of(new RunFile("main.js", ""), new RunFile("helper.js", "")),
                "main.js", "");
        assertEquals(List.of("node", "/sandbox/code/main.js"), runner.buildRunCommand("javascript", jsSpec));
    }

    @Test
    @DisplayName("C++ compile container uses compileMemoryMb (1024m) while runtime keeps memoryMb (128m)")
    void cppCompileContainer_usesCompileMemoryAndHardenedFlags() {
        limits.setMemoryMb(128);
        limits.setCompileMemoryMb(1024);
        List<String> compileCmd = runner.buildCompileCommand("cpp", List.of(new RunFile("main.cpp", "")), false);

        List<String> compileDockerArgs = runner.buildCompileDockerArgs(
                "test-compile",
                Path.of("/tmp/ws"),
                Path.of("/tmp/ws/build"),
                "collab-sandbox-cpp:0.1.0",
                compileCmd,
                false
        );

        int memIdx = compileDockerArgs.indexOf("--memory");
        assertEquals("1024m", compileDockerArgs.get(memIdx + 1));
        int swapIdx = compileDockerArgs.indexOf("--memory-swap");
        assertEquals("1024m", compileDockerArgs.get(swapIdx + 1));
        assertTrue(compileDockerArgs.contains("--cap-drop=ALL"));
        assertTrue(compileDockerArgs.contains("--security-opt=no-new-privileges"));
        assertTrue(compileDockerArgs.contains("/tmp:rw,noexec,nosuid,size=64m"));

        List<String> runDockerArgs = runner.buildIsolatedContainerProcess(
                "test-run",
                Path.of("/tmp/ws"),
                Path.of("/tmp/ws/metrics"),
                Path.of("/tmp/ws/build"),
                "collab-sandbox-cpp:0.1.0",
                "cpp",
                List.of("/sandbox/build/a.out"),
                false
        ).command();
        int runMemIdx = runDockerArgs.indexOf("--memory");
        assertEquals("128m", runDockerArgs.get(runMemIdx + 1));
    }

    @Test
    @DisplayName("Batch C++ compile stage also uses compileMemoryMb instead of runtime memoryMb")
    void batchCppCompileStage_usesCompileMemoryMb() {
        limits.setMemoryMb(128);
        limits.setCompileMemoryMb(1024);
        limits.setMaxQueueLength(10);
        limits.setQueueRetryAfterSeconds(5);
        AtomicReference<List<String>> capturedArgs = new AtomicReference<>();

        DockerRunner batchCompileRunner = new DockerRunner(limits, languageProperties) {
            @Override
            protected Process startCompileProcess(List<String> dockerArgs) {
                capturedArgs.set(dockerArgs);
                return new FakeProcess(true, 1, "error: compile stopped");
            }

            @Override
            protected void stopContainer(String containerName) {}
        };

        BatchRunSpec batchSpec = new BatchRunSpec(
                "cpp",
                List.of(new RunFile("main.cpp", "#include <bits/stdc++.h>\nint main(){return 0;}")),
                "main.cpp",
                List.of("1", "2")
        );
        RunBudget budget = new RunBudget("req-batch-cpp", 5, 10_000, 30, new RunQueueGate(limits));

        List<ExecutionResult> results = batchCompileRunner.executeBatch(batchSpec, budget);
        assertEquals(2, results.size());
        assertEquals("compile_error", results.get(0).getFailureKind());
        List<String> dockerArgs = capturedArgs.get();
        assertNotNull(dockerArgs);
        assertEquals("1024m", dockerArgs.get(dockerArgs.indexOf("--memory") + 1));
    }

    @Test
    @DisplayName("Compile-stage OOM kill reports oomKilled=true and non_zero_exit per Decision 9")
    void compileStageOomKill_reportsOomKilledAndMemoryLimitExceeded() {
        String killedStderr = "g++: fatal error: Killed signal terminated program cc1plus\ncompilation terminated.\n";
        DockerRunner oomCompileRunner = new DockerRunner(limits, languageProperties) {
            @Override
            protected Process startCompileProcess(List<String> dockerArgs) {
                return new FakeProcess(true, 1, killedStderr);
            }

            @Override
            protected boolean inspectOomKilled(String containerName) {
                return true;
            }

            @Override
            protected void stopContainer(String containerName) {}
        };

        RunSpec spec = new RunSpec(
                "cpp",
                List.of(new RunFile("code.cpp", "#include <bits/stdc++.h>\nint main(){return 0;}")),
                "code.cpp",
                ""
        );

        ExecutionResult result = oomCompileRunner.execute(spec);
        assertTrue(result.isOomKilled());
        assertFalse(result.isTimedOut());
        assertEquals("non_zero_exit", result.getFailureKind());
        assertEquals("Memory limit exceeded", result.getMessage());
        assertEquals("code.cpp", result.getFailingModule());
    }

    @Test
    @DisplayName("Live Docker: C++ with <bits/stdc++.h> compiles and runs under 128m runtime limit (normal, sanitizer, and batch)")
    void liveDocker_cppBitsStdCpp_normalSanitizerAndBatch() {
        Assumptions.assumeTrue(dockerCommandSucceeds("info"), "Docker engine is unavailable");
        Assumptions.assumeTrue(
                dockerCommandSucceeds("image", "inspect", "collab-sandbox-cpp:0.1.0"),
                "collab-sandbox-cpp:0.1.0 image is unavailable"
        );

        String code = """
                #include <bits/stdc++.h>
                using namespace std;
                int main() {
                    int n = 0;
                    if (!(cin >> n)) n = 3;
                    map<string, vector<pair<int, long long>>> mp;
                    unordered_map<int, set<int>> um;
                    priority_queue<int> pq;
                    string s = "hello";
                    for (int i = 0; i < n; i++) {
                        pq.push(i);
                        mp[s].push_back({i, i * 1LL});
                        um[i].insert(i);
                    }
                    cout << pq.top() << endl;
                    return 0;
                }
                """;

        limits.setMemoryMb(128);
        limits.setCompileMemoryMb(1024);
        limits.setSanitizerMemoryMb(512);
        limits.setMaxQueueLength(10);
        limits.setQueueRetryAfterSeconds(5);

        ExecutionResult normal = runner.execute(new RunSpec("cpp", List.of(new RunFile("code.cpp", code)), "code.cpp", "5\n"));
        assertEquals(0, normal.getExitCode(), "Normal stderr: " + normal.getStderr());
        assertEquals("4", normal.getStdout().trim());
        assertFalse(normal.isOomKilled());
        assertNull(normal.getFailureKind());

        ExecutionResult sanitizer = runner.execute(new RunSpec(
                "cpp", List.of(new RunFile("code.cpp", code)), "code.cpp", "5\n", true, List.of("address", "undefined")));
        assertEquals(0, sanitizer.getExitCode(), "Sanitizer stderr: " + sanitizer.getStderr());
        assertEquals("4", sanitizer.getStdout().trim());
        assertFalse(sanitizer.isOomKilled());
        assertNull(sanitizer.getFailureKind());

        RunBudget budget = new RunBudget("req-live-cpp-batch", 5, 20_000, 30, new RunQueueGate(limits));
        List<ExecutionResult> batch = runner.executeBatch(new BatchRunSpec(
                "cpp", List.of(new RunFile("code.cpp", code)), "code.cpp", List.of("3\n", "6\n")), budget);
        assertEquals(2, batch.size());
        assertEquals(0, batch.get(0).getExitCode());
        assertEquals("2", batch.get(0).getStdout().trim());
        assertEquals(0, batch.get(1).getExitCode());
        assertEquals("5", batch.get(1).getStdout().trim());
    }

    @Test
    @DisplayName("Concurrent compilations are capped at maxConcurrentCompiles and release permits on completion or failure")
    void compileStage_capsConcurrentCompilesAndReleasesPermits() throws Exception {
        limits.setMaxConcurrentCompiles(2);
        AtomicInteger activeNow = new AtomicInteger(0);
        AtomicInteger peakActive = new AtomicInteger(0);
        CountDownLatch twoEntered = new CountDownLatch(2);
        CountDownLatch allowProceed = new CountDownLatch(1);

        DockerRunner concurrentRunner = new DockerRunner(limits, languageProperties) {
            @Override
            protected Process startCompileProcess(List<String> dockerArgs) {
                int current = activeNow.incrementAndGet();
                peakActive.accumulateAndGet(current, Math::max);
                twoEntered.countDown();
                try {
                    allowProceed.await(5, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return new FakeProcess(true, 1, "simulated compile failure") {
                    @Override
                    public int exitValue() {
                        activeNow.decrementAndGet();
                        return 1;
                    }
                };
            }

            @Override
            protected void stopContainer(String containerName) {}
        };

        assertEquals(2, concurrentRunner.getMaxConcurrentCompiles());

        int totalRequests = 5;
        ExecutorService pool = Executors.newFixedThreadPool(totalRequests);
        try {
            List<Future<ExecutionResult>> futures = new java.util.ArrayList<>();
            for (int i = 0; i < totalRequests; i++) {
                futures.add(pool.submit(() -> concurrentRunner.execute(new RunSpec(
                        "cpp",
                        List.of(new RunFile("main.cpp", "int main() { return 0; }")),
                        "main.cpp",
                        ""
                ))));
            }

            assertTrue(twoEntered.await(5, TimeUnit.SECONDS), "Two compiles should enter concurrently");
            // Give the remaining 3 threads a brief moment so any missing gate would overshoot 2.
            Thread.sleep(150);
            assertEquals(2, peakActive.get(), "Peak concurrent compiles must never exceed maxConcurrentCompiles");
            assertEquals(2, concurrentRunner.getActiveCompiles());

            allowProceed.countDown();
            for (Future<ExecutionResult> f : futures) {
                ExecutionResult res = f.get(10, TimeUnit.SECONDS);
                assertEquals("compile_error", res.getFailureKind());
            }
            assertEquals(0, concurrentRunner.getActiveCompiles(), "All compile permits must be released after failure");
        } finally {
            allowProceed.countDown();
            pool.shutdownNow();
        }
    }

    private static boolean dockerCommandSucceeds(String... args) {
        try {
            List<String> cmd = new java.util.ArrayList<>();
            cmd.add("docker");
            cmd.addAll(List.of(args));
            Process p = new ProcessBuilder(cmd)
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .redirectError(ProcessBuilder.Redirect.DISCARD)
                    .start();
            if (!p.waitFor(10, TimeUnit.SECONDS)) {
                p.destroyForcibly();
                return false;
            }
            return p.exitValue() == 0;
        } catch (Exception e) {
            return false;
        }
    }
}

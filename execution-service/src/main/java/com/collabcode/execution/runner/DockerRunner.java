package com.collabcode.execution.runner;

import com.collabcode.execution.budget.RunBudget;
import com.collabcode.execution.budget.RunBudgetExceededException;
import com.collabcode.execution.config.ExecutionLanguageProperties;
import com.collabcode.execution.config.ExecutionLimitsProperties;
import com.collabcode.execution.model.BatchRunSpec;
import com.collabcode.execution.model.RunFile;
import com.collabcode.execution.model.RunSpec;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Properties;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Executes RunSpecs for all supported languages in fresh, isolated Docker containers (DR1, US-14).
 * Supports execution metrics and peak memory tracking (US-10).
 *
 * Supported languages:
 *   1. C++ ("cpp")
 *   2. Python ("python")
 *   3. C ("c")
 *   4. Java ("java")
 *   5. JavaScript ("javascript")
 *
 * Compiled languages (C++, C, Java) compile in a compile stage (NFR4.5) and run in a run stage.
 * If compilation fails, a compile_error ExecutionResult is returned with compiler output in stderr.
 */
@Component
@Profile("!stub-runner")
public class DockerRunner implements CodeRunner {

    private static final String PYTHON_EXECUTABLE = "python";
    private static final String PYTHON_RUNNER_PATH = "/usr/local/bin/collab-sandbox-runner";
    private static final long CONTAINER_STARTUP_GRACE_SECONDS = 30;
    private static final int SIGKILL_EXIT_CODE = 137;
    private static final int OOM_FLAG_RECHECKS = 5;
    private static final long OOM_FLAG_RECHECK_DELAY_MS = 100;
    private static final double OOM_PEAK_FRACTION_OF_LIMIT = 0.9;

    record RunMetrics(double executionTimeMs, double peakMemoryMb, boolean timedOut) {}

    private final ExecutionLimitsProperties limits;
    private final ExecutionLanguageProperties languageProperties;

    public DockerRunner(ExecutionLimitsProperties limits) {
        this(limits, new ExecutionLanguageProperties());
    }

    @Autowired
    public DockerRunner(ExecutionLimitsProperties limits, ExecutionLanguageProperties languageProperties) {
        this.limits = limits;
        this.languageProperties = (languageProperties != null) ? languageProperties : new ExecutionLanguageProperties();
    }

    private record CapturedOutput(String text, boolean truncated) {}

    protected String createContainerName() {
        return "run-" + UUID.randomUUID();
    }

    /**
     * Builds and returns a {@link ProcessBuilder} for starting a container with all sandbox isolation
     * rules (NFR3.1-NFR3.4) and execution limits (NFR4) enforced in a single place (US-12).
     *
     * Isolation guarantees:
     * <ul>
     *   <li><b>NFR3.1: Network isolation</b> — {@code --network none} prevents any inbound or outbound traffic.</li>
     *   <li><b>NFR3.2: Non-root execution</b> — supervisor drops privileges to UID 1001 before executing code;
     *       container is hardened with {@code --cap-drop=ALL}, {@code --cap-add=SETUID}, {@code --cap-add=SETGID},
     *       and {@code --security-opt=no-new-privileges}.</li>
     *   <li><b>NFR3.3: Read-only filesystem</b> — {@code --read-only} root filesystem and {@code readonly} bind mount
     *       for the user's code workspace (/sandbox/code). Scratch space is constrained to a noexec, nosuid tmpfs (/tmp).</li>
     *   <li><b>NFR3.4: Host & cross-run isolation</b> — No host paths are mounted outside the run's ephemeral workspace;
     *       no container or run can reach another run's files or host directories.</li>
     *   <li><b>NFR4: Resource limits</b> — memory, memory-swap, and pids-limit strictly enforced.</li>
     * </ul>
     *
     * @param containerName unique container name for this execution
     * @param workspace run-specific temporary workspace directory containing code files
     * @param metricsDir run-specific temporary directory for supervisor execution metrics
     * @param buildDir optional compiled binary directory
     * @param image container image tag
     * @param language programming language of the run
     * @param commandAndArgs entry executable and arguments to run inside the container
     * @return configured ProcessBuilder ready to start
     */
    protected ProcessBuilder buildIsolatedContainerProcess(
            String containerName,
            Path workspace,
            Path metricsDir,
            Path buildDir,
            String image,
            String language,
            List<String> commandAndArgs
    ) {
        return buildIsolatedContainerProcess(
                containerName,
                workspace,
                metricsDir,
                buildDir,
                image,
                language,
                commandAndArgs,
                false
        );
    }

    protected ProcessBuilder buildIsolatedContainerProcess(
            String containerName,
            Path workspace,
            Path metricsDir,
            Path buildDir,
            String image,
            String language,
            List<String> commandAndArgs,
            boolean isSanitizer
    ) {
        List<String> command = new ArrayList<>();
        command.add("docker");
        command.add("run");
        command.add("--interactive");

        // NFR3.1: Network disabled
        command.add("--network");
        command.add("none");

        command.add("--name");
        command.add(containerName);

        // NFR3.2: Non-root security boundaries and capabilities
        if ("python".equals(language)) {
            // US-10: Python runner with cgroup metrics requires root supervisor with caps dropped to drop to UID 1001
            command.add("--cap-drop=ALL");
            command.add("--cap-add=SETUID");
            command.add("--cap-add=SETGID");
            command.add("--security-opt=no-new-privileges");
            command.add("--user");
            command.add("0:0");
        } else {
            command.add("--cap-drop=ALL");
            command.add("--security-opt=no-new-privileges");
            command.add("--user");
            command.add("1001:1001");
        }

        // NFR4 & DR5: Strict resource limits (sanitizer memory limit per DR3/DR5)
        int effectiveMemoryMb = isSanitizer ? limits.getSanitizerMemoryMb() : limits.getMemoryMb();
        command.add("--memory");
        command.add(effectiveMemoryMb + "m");
        command.add("--memory-swap");
        command.add(effectiveMemoryMb + "m");
        command.add("--pids-limit");
        command.add(String.valueOf(limits.getPidsLimit()));

        // NFR3.3: Read-only root filesystem and restricted scratch tmpfs
        command.add("--read-only");
        command.add("--tmpfs");
        command.add("/tmp:rw,noexec,nosuid,size=16m");

        // NFR3.3 & NFR3.4: Read-only code mount of ephemeral workspace, no host mounts
        command.add("--mount");
        command.add("type=bind,source=" + workspace.toAbsolutePath() + ",target=/sandbox/code,readonly");

        if (metricsDir != null) {
            command.add("--mount");
            command.add("type=bind,source=" + metricsDir.toAbsolutePath() + ",target=/sandbox/metrics");
        }

        if (buildDir != null) {
            command.add("--mount");
            command.add("type=bind,source=" + buildDir.toAbsolutePath() + ",target=/sandbox/build,readonly");
        }

        command.add(image);
        command.addAll(commandAndArgs);

        return new ProcessBuilder(command);
    }

    protected ProcessBuilder buildIsolatedContainerProcess(
            String containerName,
            Path workspace,
            Path metricsDir,
            String image,
            List<String> commandAndArgs
    ) {
        return buildIsolatedContainerProcess(
                containerName,
                workspace,
                metricsDir,
                null,
                image,
                "python",
                commandAndArgs
        );
    }

    protected Process startCompileProcess(List<String> dockerArgs) throws IOException {
        return new ProcessBuilder(dockerArgs).start();
    }

    @Override
    public ExecutionResult execute(RunSpec spec) {
        long start = System.nanoTime();
        String runId = UUID.randomUUID().toString();
        String containerName = createContainerName();
        String compileContainerName = containerName + "-compile";

        Path workspace = null;
        Path buildDir = null;
        Process process = null;
        Process compileProcess = null;
        boolean timedOut = false;
        boolean oomKilled = false;
        int exitCode = 1;

        AtomicLong outputBytes = new AtomicLong(0);
        AtomicBoolean outputTruncated = new AtomicBoolean(false);

        Double compileTimeMs = null;
        RunMetrics metrics = new RunMetrics(0.0, 0.0, false);

        try {
            validateLimits();

            String validationError = validateRunSpec(spec);
            if (validationError != null) {
                return failureResult(
                        validationError,
                        2,
                        "non_zero_exit",
                        0.0,
                        null,
                        null
                );
            }

            String language = spec.getLanguage().toLowerCase(Locale.ROOT);
            String image = languageProperties.getImageForLanguage(language);
            boolean isCompiled = ExecutionLanguageProperties.isCompiledLanguage(language);

            Path workspaceRoot = resolveWorkspaceRoot();
            Files.createDirectories(workspaceRoot);

            workspace = Files.createTempDirectory(
                    workspaceRoot,
                    "run-" + runId + "-"
            );

            // Allow non-root runtime user (1001) to access the workspace.
            setDirectoryPermissions(workspace);
            writeRunFiles(spec, workspace);

            Path metricsDir = workspace.resolve("metrics");
            Files.createDirectories(metricsDir);
            setDirectoryPermissions(metricsDir);

            if (isCompiled) {
                buildDir = workspace.resolve("build");
                Files.createDirectories(buildDir);
                setDirectoryPermissions(buildDir);

                // =================================================================
                // STAGE 1: COMPILE STAGE (NFR4.5)
                // =================================================================
                long compileStart = System.nanoTime();
                List<String> compileCommand = buildCompileCommand(language, spec);
                int compileMemoryMb = (spec != null && spec.isSanitizer())
                        ? limits.getSanitizerMemoryMb()
                        : limits.getMemoryMb();

                List<String> compileDockerArgs = new ArrayList<>(List.of(
                        "docker", "run",
                        "--interactive",
                        "--network", "none",
                        "--name", compileContainerName,
                        "--user", "1001:1001",
                        "--memory", compileMemoryMb + "m",
                        "--memory-swap", compileMemoryMb + "m",
                        "--pids-limit", String.valueOf(limits.getPidsLimit()),
                        "--read-only",
                        "--tmpfs", "/tmp:rw,noexec,nosuid,size=16m",
                        "--mount", "type=bind,source=" + workspace.toAbsolutePath() + ",target=/sandbox/code,readonly",
                        "--mount", "type=bind,source=" + buildDir.toAbsolutePath() + ",target=/sandbox/build,readonly=false",
                        image
                ));
                compileDockerArgs.addAll(compileCommand);

                compileProcess = startCompileProcess(compileDockerArgs);
                Process runningCompile = compileProcess;

                AtomicLong compileOutputBytes = new AtomicLong(0);
                AtomicBoolean compileOutputTruncated = new AtomicBoolean(false);

                CompletableFuture<CapturedOutput> compileStdoutFuture =
                        CompletableFuture.supplyAsync(() -> captureStream(
                                runningCompile.getInputStream(),
                                compileOutputBytes,
                                compileOutputTruncated
                        ));

                CompletableFuture<CapturedOutput> compileStderrFuture =
                        CompletableFuture.supplyAsync(() -> captureStream(
                                runningCompile.getErrorStream(),
                                compileOutputBytes,
                                compileOutputTruncated
                        ));

                boolean compileFinished = compileProcess.waitFor(
                        limits.getCompileTimeoutSeconds(),
                        TimeUnit.SECONDS
                );

                if (!compileFinished) {
                    stopContainer(compileContainerName);
                    if (compileProcess.isAlive()) {
                        compileProcess.destroyForcibly();
                        compileProcess.waitFor();
                    }
                }

                int compileExitCode = compileProcess.exitValue();
                CapturedOutput compileStderr = compileStderrFuture.get();
                compileStdoutFuture.get(); // Drain stdout

                compileTimeMs = elapsedMillis(compileStart);

                if (!compileFinished || compileExitCode != 0) {
                    boolean compileTimedOut = !compileFinished;
                    String failureKind = compileTimedOut ? "timeout" : "compile_error";
                    String message = compileTimedOut ? "Time limit exceeded" : "Compilation failed.";
                    String failingModule = compileTimedOut ? null : spec.getEntry();

                    return new ExecutionResult(
                            "",
                            compileStderr.text(),
                            compileTimedOut ? 124 : compileExitCode,
                            0.0,
                            0.0,
                            compileTimedOut,
                            false,
                            failureKind,
                            compileOutputTruncated.get(),
                            message,
                            compileTimeMs,
                            failingModule
                    );
                }
            }

            // =================================================================
            // STAGE 2: RUN STAGE
            // =================================================================
            long runStart = System.nanoTime();
            List<String> runCommand = buildRunCommand(language, spec);

            List<String> runArgs = new ArrayList<>();
            if ("python".equals(language)) {
                runArgs.add(PYTHON_EXECUTABLE);
                runArgs.add(PYTHON_RUNNER_PATH);
                runArgs.add(String.valueOf(limits.getWallTimeSeconds()));
                runArgs.add("/sandbox/code/" + spec.getEntry());
            } else {
                runArgs.addAll(runCommand);
            }

            ProcessBuilder builder = buildIsolatedContainerProcess(
                    containerName,
                    workspace,
                    metricsDir,
                    isCompiled ? buildDir : null,
                    image,
                    language,
                    runArgs,
                    spec != null && spec.isSanitizer()
            );
            process = builder.start();
            Process runningProcess = process;

            CompletableFuture<CapturedOutput> stdoutFuture =
                    CompletableFuture.supplyAsync(() -> captureStream(
                            runningProcess.getInputStream(),
                            outputBytes,
                            outputTruncated
                    ));

            CompletableFuture<CapturedOutput> stderrFuture =
                    CompletableFuture.supplyAsync(() -> captureStream(
                            runningProcess.getErrorStream(),
                            outputBytes,
                            outputTruncated
                    ));

            if (spec.getStdin() != null) {
                try {
                    process.getOutputStream().write(
                            spec.getStdin().getBytes(StandardCharsets.UTF_8)
                    );
                    process.getOutputStream().flush();
                } catch (IOException ignored) {
                    // Process may exit before consuming stdin.
                } finally {
                    try {
                        process.getOutputStream().close();
                    } catch (IOException ignored) {
                    }
                }
            } else {
                process.getOutputStream().close();
            }

            boolean finished = process.waitFor(
                    limits.getWallTimeSeconds() + CONTAINER_STARTUP_GRACE_SECONDS,
                    TimeUnit.SECONDS
            );

            boolean infrastructureTimeout = !finished;

            if (!finished) {
                stopContainer(containerName);
                if (!process.waitFor(5, TimeUnit.SECONDS)) {
                    process.destroyForcibly();
                    process.waitFor();
                }
            }

            exitCode = process.exitValue();
            metrics = readRunMetrics(workspace);

            // If metrics file did not provide execution time (e.g. non-python run), use elapsed time
            if (metrics.executionTimeMs() == 0.0 && finished) {
                metrics = new RunMetrics(elapsedMillis(runStart), metrics.peakMemoryMb(), metrics.timedOut());
            }

            if (infrastructureTimeout || metrics.timedOut()) {
                timedOut = true;
                exitCode = 124;
            } else if (exitCode == SIGKILL_EXIT_CODE) {
                oomKilled = confirmOomKill(containerName, metrics);
            } else {
                oomKilled = inspectOomKilled(containerName);
            }

            CapturedOutput stdout = stdoutFuture.get();
            CapturedOutput stderr = stderrFuture.get();

            boolean truncated = outputTruncated.get()
                    || stdout.truncated()
                    || stderr.truncated();

            String resultStderr = infrastructureTimeout
                    ? stderr.text() + "Docker runner did not finish within the container startup grace period.\n"
                    : stderr.text();

            String failureKind = classifyFailure(
                    language,
                    exitCode,
                    timedOut,
                    oomKilled,
                    resultStderr
            );

            String failingModule = "compile_error".equals(failureKind)
                    ? spec.getEntry()
                    : null;

            String message = resultMessage(
                    exitCode,
                    timedOut,
                    oomKilled,
                    failureKind,
                    outputTruncated.get()
            );

            return new ExecutionResult(
                    stdout.text(),
                    resultStderr,
                    exitCode,
                    metrics.executionTimeMs(),
                    metrics.peakMemoryMb(),
                    timedOut,
                    oomKilled,
                    failureKind,
                    truncated,
                    message,
                    compileTimeMs,
                    failingModule
            );

        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();

            return failureResult(
                    "Execution was interrupted.",
                    130,
                    "non_zero_exit",
                    0.0,
                    compileTimeMs,
                    null
            );

        } catch (Exception e) {
            String detail = e.getMessage() == null
                    ? e.getClass().getSimpleName()
                    : e.getMessage();

            return failureResult(
                    "Docker execution failed: " + detail,
                    125,
                    "non_zero_exit",
                    0.0,
                    compileTimeMs,
                    null
            );

        } finally {
            cleanupAfterExecution(compileProcess, compileContainerName, null);
            cleanupAfterExecution(process, containerName, workspace);
        }
    }

    @Override
    public List<ExecutionResult> executeBatch(BatchRunSpec spec, RunBudget budget) {
        String runId = UUID.randomUUID().toString();
        String containerName = createContainerName();
        String compileContainerName = containerName + "-compile";

        Path workspace = null;
        Path buildDir = null;
        Process containerProcess = null;
        Process compileProcess = null;

        Double compileTimeMs = null;
        List<ExecutionResult> results = new ArrayList<>();

        try {
            validateLimits();

            String validationError = validateBatchRunSpec(spec);
            if (validationError != null) {
                ExecutionResult errResult = failureResult(
                        validationError,
                        2,
                        "non_zero_exit",
                        0.0,
                        null,
                        null
                );
                int count = (spec != null && spec.getInputs() != null) ? spec.getInputs().size() : 1;
                for (int i = 0; i < count; i++) {
                    results.add(errResult);
                }
                return results;
            }

            String language = spec.getLanguage().toLowerCase(Locale.ROOT);
            String image = languageProperties.getImageForLanguage(language);
            boolean isCompiled = ExecutionLanguageProperties.isCompiledLanguage(language);

            Path workspaceRoot = resolveWorkspaceRoot();
            Files.createDirectories(workspaceRoot);
            workspace = Files.createTempDirectory(workspaceRoot, "run-" + runId + "-");
            setDirectoryPermissions(workspace);
            writeRunFiles(spec.getFiles(), workspace);

            Path metricsDir = workspace.resolve("metrics");
            Files.createDirectories(metricsDir);
            setDirectoryPermissions(metricsDir);

            if (isCompiled) {
                buildDir = workspace.resolve("build");
                Files.createDirectories(buildDir);
                setDirectoryPermissions(buildDir);

                long compileStart = System.nanoTime();
                List<String> compileCommand = buildCompileCommand(language, spec.getFiles(), false);
                int compileMemoryMb = limits.getMemoryMb();

                List<String> compileDockerArgs = new ArrayList<>(List.of(
                        "docker", "run",
                        "--interactive",
                        "--network", "none",
                        "--name", compileContainerName,
                        "--user", "1001:1001",
                        "--memory", compileMemoryMb + "m",
                        "--memory-swap", compileMemoryMb + "m",
                        "--pids-limit", String.valueOf(limits.getPidsLimit()),
                        "--read-only",
                        "--tmpfs", "/tmp:rw,noexec,nosuid,size=16m",
                        "--mount", "type=bind,source=" + workspace.toAbsolutePath() + ",target=/sandbox/code,readonly",
                        "--mount", "type=bind,source=" + buildDir.toAbsolutePath() + ",target=/sandbox/build,readonly=false",
                        image
                ));
                compileDockerArgs.addAll(compileCommand);

                compileProcess = startCompileProcess(compileDockerArgs);
                Process runningCompile = compileProcess;

                AtomicLong compileOutputBytes = new AtomicLong(0);
                AtomicBoolean compileOutputTruncated = new AtomicBoolean(false);

                CompletableFuture<CapturedOutput> compileStdoutFuture =
                        CompletableFuture.supplyAsync(() -> captureStream(
                                runningCompile.getInputStream(),
                                compileOutputBytes,
                                compileOutputTruncated
                        ));

                CompletableFuture<CapturedOutput> compileStderrFuture =
                        CompletableFuture.supplyAsync(() -> captureStream(
                                runningCompile.getErrorStream(),
                                compileOutputBytes,
                                compileOutputTruncated
                        ));

                boolean compileFinished = compileProcess.waitFor(
                        limits.getCompileTimeoutSeconds(),
                        TimeUnit.SECONDS
                );

                if (!compileFinished) {
                    stopContainer(compileContainerName);
                    if (compileProcess.isAlive()) {
                        compileProcess.destroyForcibly();
                        compileProcess.waitFor();
                    }
                }

                int compileExitCode = compileProcess.exitValue();
                CapturedOutput compileStderr = compileStderrFuture.get();
                compileStdoutFuture.get(); // Drain stdout

                compileTimeMs = elapsedMillis(compileStart);

                if (!compileFinished || compileExitCode != 0) {
                    boolean compileTimedOut = !compileFinished;
                    String failureKind = compileTimedOut ? "timeout" : "compile_error";
                    String message = compileTimedOut ? "Time limit exceeded" : "Compilation failed.";
                    String failingModule = compileTimedOut ? null : spec.getEntry();

                    ExecutionResult compileErrResult = new ExecutionResult(
                            "",
                            compileStderr.text(),
                            compileTimedOut ? 124 : compileExitCode,
                            0.0,
                            0.0,
                            compileTimedOut,
                            false,
                            failureKind,
                            compileOutputTruncated.get(),
                            message,
                            compileTimeMs,
                            failingModule
                    );
                    for (int i = 0; i < spec.getInputs().size(); i++) {
                        results.add(compileErrResult);
                    }
                    return results;
                }
            }

            // Start ONE container for the entire batch (FR5.1)
            List<String> idleCommand = List.of("sleep", "3600");
            ProcessBuilder builder = buildIsolatedContainerProcess(
                    containerName,
                    workspace,
                    metricsDir,
                    isCompiled ? buildDir : null,
                    image,
                    language,
                    idleCommand,
                    false
            );

            containerProcess = builder.start();
            waitForContainerRunning(containerName, containerProcess, 10);

            // Execute each test sequentially inside the single container (FR38.4, US-71)
            for (int i = 0; i < spec.getInputs().size(); i++) {
                String input = spec.getInputs().get(i);
                budget.checkBudgetBeforeNextRun();

                Path metricsFile = metricsDir.resolve("run-metrics.properties");
                try {
                    Files.deleteIfExists(metricsFile);
                } catch (IOException ignored) {}

                long runStart = System.nanoTime();
                List<String> execArgs = new ArrayList<>(List.of("docker", "exec", "--interactive"));
                if ("python".equals(language)) {
                    execArgs.add(containerName);
                    execArgs.add(PYTHON_EXECUTABLE);
                    execArgs.add(PYTHON_RUNNER_PATH);
                    execArgs.add(String.valueOf(limits.getWallTimeSeconds()));
                    execArgs.add("/sandbox/code/" + spec.getEntry());
                } else {
                    execArgs.add(containerName);
                    execArgs.addAll(buildRunCommand(language, spec.getEntry()));
                }

                Process execProcess = new ProcessBuilder(execArgs).start();
                AtomicLong outputBytes = new AtomicLong(0);
                AtomicBoolean outputTruncated = new AtomicBoolean(false);

                CompletableFuture<CapturedOutput> stdoutFuture =
                        CompletableFuture.supplyAsync(() -> captureStream(
                                execProcess.getInputStream(),
                                outputBytes,
                                outputTruncated
                        ));

                CompletableFuture<CapturedOutput> stderrFuture =
                        CompletableFuture.supplyAsync(() -> captureStream(
                                execProcess.getErrorStream(),
                                outputBytes,
                                outputTruncated
                        ));

                if (input != null) {
                    try {
                        execProcess.getOutputStream().write(input.getBytes(StandardCharsets.UTF_8));
                        execProcess.getOutputStream().flush();
                    } catch (IOException ignored) {
                    } finally {
                        try { execProcess.getOutputStream().close(); } catch (IOException ignored) {}
                    }
                } else {
                    execProcess.getOutputStream().close();
                }

                boolean finished = execProcess.waitFor(
                        limits.getWallTimeSeconds() + CONTAINER_STARTUP_GRACE_SECONDS,
                        TimeUnit.SECONDS
                );

                boolean execTimedOut = !finished;
                if (!finished) {
                    if (execProcess.isAlive()) {
                        execProcess.destroyForcibly();
                        execProcess.waitFor();
                    }
                }

                int exitCode = execProcess.exitValue();
                RunMetrics metrics = readRunMetrics(workspace);

                if (metrics.executionTimeMs() == 0.0 && finished) {
                    metrics = new RunMetrics(elapsedMillis(runStart), metrics.peakMemoryMb(), metrics.timedOut());
                }

                boolean timedOut = false;
                boolean oomKilled = false;

                if (execTimedOut || metrics.timedOut()) {
                    timedOut = true;
                    exitCode = 124;
                } else if (exitCode == SIGKILL_EXIT_CODE) {
                    oomKilled = confirmOomKill(containerName, metrics);
                }

                CapturedOutput stdout = stdoutFuture.get();
                CapturedOutput stderr = stderrFuture.get();

                boolean truncated = outputTruncated.get()
                        || stdout.truncated()
                        || stderr.truncated();

                String failureKind = classifyFailure(
                        language,
                        exitCode,
                        timedOut,
                        oomKilled,
                        stderr.text()
                );

                String message = resultMessage(
                        exitCode,
                        timedOut,
                        oomKilled,
                        failureKind,
                        outputTruncated.get()
                );

                ExecutionResult testResult = new ExecutionResult(
                        stdout.text(),
                        stderr.text(),
                        exitCode,
                        metrics.executionTimeMs(),
                        metrics.peakMemoryMb(),
                        timedOut,
                        oomKilled,
                        failureKind,
                        truncated,
                        message,
                        compileTimeMs,
                        null
                );

                budget.recordRun(testResult, Math.max(elapsedMillis(runStart), testResult.getExecutionTimeMs()));
                results.add(testResult);
            }

            return results;

        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException("Execution was interrupted.", e);
        } catch (RunBudgetExceededException e) {
            throw e;
        } catch (Exception e) {
            String detail = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
            throw new RuntimeException("Docker batch execution failed: " + detail, e);
        } finally {
            cleanupAfterExecution(compileProcess, compileContainerName, null);
            cleanupAfterExecution(containerProcess, containerName, workspace);
        }
    }

    protected void waitForContainerRunning(String containerName, Process containerProcess, long timeoutSeconds)
            throws IOException, InterruptedException {
        long deadline = System.currentTimeMillis() + (timeoutSeconds * 1000);
        while (System.currentTimeMillis() < deadline) {
            if (!containerProcess.isAlive()) {
                throw new IOException("Container failed to start (process exited with code " + containerProcess.exitValue() + ")");
            }
            Process inspect = new ProcessBuilder("docker", "inspect", "--format", "{{.State.Running}}", containerName)
                    .redirectError(ProcessBuilder.Redirect.DISCARD)
                    .start();
            if (inspect.waitFor(2, TimeUnit.SECONDS) && inspect.exitValue() == 0) {
                String out = new String(inspect.getInputStream().readAllBytes(), StandardCharsets.UTF_8).trim();
                if ("true".equalsIgnoreCase(out)) {
                    return;
                }
            }
            Thread.sleep(50);
        }
        throw new IOException("Container " + containerName + " did not become ready within " + timeoutSeconds + "s");
    }

    private static void setDirectoryPermissions(Path dir) throws IOException {
        if (!dir.toFile().setReadable(true, false)
                || !dir.toFile().setExecutable(true, false)) {
            throw new IOException("Unable to set workspace permissions");
        }
        // Best-effort world-writable for Linux non-root containers (no-op/ignored on Windows)
        dir.toFile().setWritable(true, false);
    }

    List<String> buildCompileCommand(String language, RunSpec spec) {
        return buildCompileCommand(
                language,
                spec != null ? spec.getFiles() : List.of(),
                spec != null && spec.isSanitizer()
        );
    }

    List<String> buildCompileCommand(String language, List<RunFile> files, boolean isSanitizer) {
        List<String> cmd = new ArrayList<>();
        switch (language) {
            case "cpp" -> {
                if (isSanitizer) {
                    cmd.addAll(List.of("g++", "-fsanitize=address,undefined", "-no-pie", "-g", "-O1", "-std=c++20", "-I/sandbox/code"));
                } else {
                    cmd.addAll(List.of("g++", "-O2", "-std=c++20", "-I/sandbox/code"));
                }
                for (RunFile file : files) {
                    String name = file.getName();
                    String lower = name.toLowerCase(Locale.ROOT);
                    if (lower.endsWith(".cpp") || lower.endsWith(".cc") || lower.endsWith(".cxx")) {
                        cmd.add("/sandbox/code/" + name);
                    }
                }
                cmd.addAll(List.of("-o", "/sandbox/build/a.out"));
            }
            case "c" -> {
                if (isSanitizer) {
                    cmd.addAll(List.of("gcc", "-fsanitize=address,undefined", "-no-pie", "-g", "-O1", "-std=c17", "-I/sandbox/code"));
                } else {
                    cmd.addAll(List.of("gcc", "-O2", "-std=c17", "-I/sandbox/code"));
                }
                for (RunFile file : files) {
                    String name = file.getName();
                    if (name.toLowerCase(Locale.ROOT).endsWith(".c")) {
                        cmd.add("/sandbox/code/" + name);
                    }
                }
                cmd.addAll(List.of("-o", "/sandbox/build/a.out", "-lm"));
            }
            case "java" -> {
                cmd.addAll(List.of("javac", "-d", "/sandbox/build"));
                for (RunFile file : files) {
                    String name = file.getName();
                    if (name.toLowerCase(Locale.ROOT).endsWith(".java")) {
                        cmd.add("/sandbox/code/" + name);
                    }
                }
            }
            default -> {
            }
        }
        return cmd;
    }

    List<String> buildRunCommand(String language, RunSpec spec) {
        return buildRunCommand(language, spec != null ? spec.getEntry() : null);
    }

    List<String> buildRunCommand(String language, String entry) {
        List<String> cmd = new ArrayList<>();
        switch (language) {
            case "cpp", "c" -> cmd.add("/sandbox/build/a.out");
            case "java" -> {
                String className = (entry != null && entry.endsWith(".java"))
                        ? entry.substring(0, entry.length() - ".java".length())
                        : (entry != null ? entry : "");
                cmd.addAll(List.of("java", "-cp", "/sandbox/build", className));
            }
            case "javascript" -> cmd.addAll(List.of("node", "/sandbox/code/" + entry));
            case "python" -> cmd.addAll(List.of("python", "/sandbox/code/" + entry));
            default -> throw new IllegalArgumentException("Unknown language: " + language);
        }
        return cmd;
    }

    private void cleanupAfterExecution(Process process, String containerName, Path workspace) {
        boolean interrupted = false;

        if (process != null) {
            interrupted |= waitForProcessUninterruptibly(
                    process,
                    2,
                    TimeUnit.SECONDS
            );

            if (process.isAlive()) {
                process.destroyForcibly();
                interrupted |= waitForProcessUninterruptibly(
                        process,
                        2,
                        TimeUnit.SECONDS
                );
            }
        }

        if (containerName != null) {
            interrupted |= runCleanupDockerCommand(
                    5,
                    TimeUnit.SECONDS,
                    "rm",
                    "-f",
                    containerName
            );
        }

        if (workspace != null) {
            try {
                if (Files.exists(workspace)) {
                    try (var stream = Files.walk(workspace)) {
                        stream.sorted(Comparator.reverseOrder())
                                .forEach(path -> {
                                    try {
                                        Files.deleteIfExists(path);
                                    } catch (IOException ignored) {
                                    }
                                });
                    }
                }
            } catch (IOException ignored) {
            }
        }

        if (interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    private boolean runCleanupDockerCommand(
            long timeout,
            TimeUnit unit,
            String... arguments
    ) {
        boolean interrupted = false;

        try {
            Process process = new ProcessBuilder(
                    buildDockerCommand(arguments)
            ).start();

            interrupted = waitForProcessUninterruptibly(process, timeout, unit);

            if (process.isAlive()) {
                process.destroyForcibly();
                interrupted |= waitForProcessUninterruptibly(
                        process,
                        timeout,
                        unit
                );
            }

        } catch (IOException ignored) {
        }

        return interrupted;
    }

    private List<String> buildDockerCommand(String... arguments) {
        List<String> command = new ArrayList<>();
        command.add("docker");
        command.addAll(List.of(arguments));
        return command;
    }

    private boolean waitForProcessUninterruptibly(
            Process process,
            long timeout,
            TimeUnit unit
    ) {
        boolean interrupted = false;
        long remainingNanos = unit.toNanos(timeout);
        long deadline = System.nanoTime() + remainingNanos;

        while (true) {
            try {
                process.waitFor(remainingNanos, TimeUnit.NANOSECONDS);
                return interrupted;

            } catch (InterruptedException e) {
                interrupted = true;
                remainingNanos = deadline - System.nanoTime();

                if (remainingNanos <= 0) {
                    return true;
                }
            }
        }
    }

    private String validateRunSpec(RunSpec spec) {
        if (spec == null) {
            return "Run specification must not be null.";
        }

        String language = spec.getLanguage();
        if (language == null || !languageProperties.isSupportedLanguage(language)) {
            return "Unsupported language. The configured runtime supports: "
                    + String.join(", ", languageProperties.getImages().keySet());
        }

        List<RunFile> files = spec.getFiles();
        if (files == null || files.isEmpty()) {
            return "At least one source file is required.";
        }

        Set<String> names = new HashSet<>();
        boolean entryFound = false;

        for (RunFile file : files) {
            if (file == null) {
                return "Source file entries must not be null.";
            }

            String name = file.getName();
            if (!isValidFileName(name)) {
                return "Invalid file name: " + name;
            }

            if (!names.add(name)) {
                return "Duplicate file name: " + name;
            }

            if (name.equals(spec.getEntry())) {
                entryFound = true;
            }
        }

        if (!entryFound) {
            return "Entry file was not included in the run specification: "
                    + spec.getEntry();
        }

        return null;
    }

    private boolean isValidFileName(String name) {
        return name != null
                && !name.isBlank()
                && !name.contains("/")
                && !name.contains("\\")
                && !name.contains("..")
                && name.indexOf('\0') < 0;
    }

    private String validateBatchRunSpec(BatchRunSpec spec) {
        if (spec == null) {
            return "Batch run specification must not be null.";
        }

        String language = spec.getLanguage();
        if (language == null || !languageProperties.isSupportedLanguage(language)) {
            return "Unsupported language. The configured runtime supports: "
                    + String.join(", ", languageProperties.getImages().keySet());
        }

        List<RunFile> files = spec.getFiles();
        if (files == null || files.isEmpty()) {
            return "At least one source file is required.";
        }

        Set<String> names = new HashSet<>();
        boolean entryFound = false;

        for (RunFile file : files) {
            if (file == null) {
                return "Source file entries must not be null.";
            }

            String name = file.getName();
            if (!isValidFileName(name)) {
                return "Invalid file name: " + name;
            }

            if (!names.add(name)) {
                return "Duplicate file name: " + name;
            }

            if (name.equals(spec.getEntry())) {
                entryFound = true;
            }
        }

        if (!entryFound) {
            return "Entry file was not included in the run specification: "
                    + spec.getEntry();
        }

        return null;
    }

    private void writeRunFiles(RunSpec spec, Path workspace) throws IOException {
        writeRunFiles(spec != null ? spec.getFiles() : List.of(), workspace);
    }

    private void writeRunFiles(List<RunFile> files, Path workspace) throws IOException {
        if (files == null) return;
        for (RunFile file : files) {
            Path filePath = workspace.resolve(file.getName());

            if (!filePath.normalize().startsWith(workspace)) {
                throw new SecurityException("Path traversal attempt: " + file.getName());
            }

            Files.writeString(
                    filePath,
                    file.getContent() == null ? "" : file.getContent(),
                    StandardCharsets.UTF_8
            );
        }
    }

    private String classifyFailure(
            String language,
            int exitCode,
            boolean timedOut,
            boolean oomKilled,
            String stderr
    ) {
        if (timedOut) {
            return "timeout";
        }

        if (exitCode == 0 && !oomKilled) {
            return null;
        }

        if (oomKilled) {
            return "non_zero_exit";
        }

        String lower = stderr == null ? "" : stderr.toLowerCase(Locale.ROOT);

        if ("python".equals(language)
                && (lower.contains("syntaxerror") || lower.contains("indentationerror"))) {
            return "compile_error";
        }

        if ("javascript".equals(language) && lower.contains("syntaxerror")) {
            return "compile_error";
        }

        return "non_zero_exit";
    }

    RunMetrics readRunMetrics(Path workspace) {
        if (workspace == null) {
            return new RunMetrics(0.0, 0.0, false);
        }

        Path metricsFile = workspace.resolve("metrics").resolve("run-metrics.properties");

        Properties properties = new Properties();
        try (InputStream input = Files.newInputStream(metricsFile)) {
            properties.load(input);
            double executionTimeMs = Double.parseDouble(
                    properties.getProperty("execution_time_ms", "0"));
            long peakMemoryBytes = Long.parseLong(
                    properties.getProperty("peak_memory_bytes", "0"));
            boolean timedOut = Boolean.parseBoolean(
                    properties.getProperty("timed_out", "false"));

            return new RunMetrics(
                    Math.max(0.0, executionTimeMs),
                    Math.max(0.0, peakMemoryBytes / (1024.0 * 1024.0)),
                    timedOut
            );
        } catch (IOException | NumberFormatException ignored) {
            return new RunMetrics(0.0, 0.0, false);
        }
    }

    private String resultMessage(
            int exitCode,
            boolean timedOut,
            boolean oomKilled,
            String failureKind,
            boolean truncated
    ) {
        if (truncated) {
            return "Output limit exceeded (1048576 bytes). Output was truncated.";
        }

        if (oomKilled) {
            return "Memory limit exceeded";
        }

        if (timedOut) {
            return "Time limit exceeded";
        }

        if ("compile_error".equals(failureKind)) {
            return "Compilation or syntax error reported.";
        }

        if (exitCode != 0) {
            return "Program exited with a non-zero status.";
        }

        return null;
    }

    private ExecutionResult failureResult(
            String message,
            int exitCode,
            String failureKind,
            double executionTimeMs,
            Double compileTimeMs,
            String failingModule
    ) {
        return new ExecutionResult(
                "",
                message + "\n",
                exitCode,
                executionTimeMs,
                0.0,
                false,
                false,
                failureKind,
                false,
                message,
                compileTimeMs,
                failingModule
        );
    }

    protected void stopContainer(String containerName) {
        Process stop = null;

        try {
            stop = new ProcessBuilder(
                    "docker",
                    "stop",
                    "--time",
                    "2",
                    containerName
            ).start();

            stop.waitFor(10, TimeUnit.SECONDS);

        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();

        } catch (IOException ignored) {
        }
    }

    private boolean confirmOomKill(String containerName, RunMetrics metrics) {
        for (int attempt = 0; attempt < OOM_FLAG_RECHECKS; attempt++) {
            try {
                Thread.sleep(OOM_FLAG_RECHECK_DELAY_MS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
            if (inspectOomKilled(containerName)) {
                return true;
            }
        }
        return metrics.peakMemoryMb() >= limits.getMemoryMb() * OOM_PEAK_FRACTION_OF_LIMIT;
    }

    private boolean inspectOomKilled(String containerName) {
        Process inspect = null;

        try {
            inspect = new ProcessBuilder(
                    "docker", "inspect",
                    "--format", "{{.State.OOMKilled}}",
                    containerName
            ).start();

            boolean finished = inspect.waitFor(5, TimeUnit.SECONDS);

            if (finished && inspect.exitValue() == 0) {
                String out = new String(
                        inspect.getInputStream().readAllBytes(),
                        StandardCharsets.UTF_8
                ).trim();

                return Boolean.parseBoolean(out);
            }

        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();

        } catch (IOException ignored) {
        }

        return false;
    }

    private CapturedOutput captureStream(
            InputStream stream,
            AtomicLong totalBytes,
            AtomicBoolean truncated
    ) {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] chunk = new byte[4096];

        try {
            int read;
            while ((read = stream.read(chunk)) != -1) {
                long current = totalBytes.get();

                if (current >= limits.getMaxOutputBytes()) {
                    truncated.set(true);
                    continue;
                }

                int toWrite = (int) Math.min(
                        read,
                        limits.getMaxOutputBytes() - current
                );

                buffer.write(chunk, 0, toWrite);
                totalBytes.addAndGet(toWrite);

                if (toWrite < read) {
                    truncated.set(true);
                }
            }

        } catch (IOException ignored) {
        }

        return new CapturedOutput(
                buffer.toString(StandardCharsets.UTF_8),
                truncated.get()
        );
    }

    private double elapsedMillis(long startNanos) {
        return (System.nanoTime() - startNanos) / 1_000_000.0;
    }

    private Path resolveWorkspaceRoot() {
        String configured = limits.getWorkspacesDir();
        return (configured != null && !configured.isBlank())
                ? Path.of(configured.trim())
                : Path.of("/tmp/collab-code-workspaces");
    }

    private void validateLimits() {
        if (limits.getMemoryMb() < 4) {
            throw new IllegalArgumentException(
                    "Configured memory limit too small: " + limits.getMemoryMb() + "MB"
            );
        }

        if (limits.getPidsLimit() < 1) {
            throw new IllegalArgumentException(
                    "Configured pids limit too small: " + limits.getPidsLimit()
            );
        }
    }
}

package com.collabcode.execution.failure;

import com.collabcode.execution.lookup.WorkspaceModuleLookup;
import com.collabcode.execution.model.FailureInfo;
import com.collabcode.execution.model.SavedSource;
import com.collabcode.execution.runner.ExecutionResult;
import com.collabcode.execution.snapshot.MemberInfo;
import com.collabcode.execution.snapshot.SnapshotModule;
import com.collabcode.execution.snapshot.SnapshotResult;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.util.*;

/**
 * Attributes an execution failure to a workspace module and its people (FR28, DR4, US-51).
 *
 * <p>Requirements:
 * <ul>
 *   <li>Only applies to failed Open mode runs (compile error, non-zero exit, uncaught exception).</li>
 *   <li>Returns {@code null} for successful runs, timeouts, OOM kills, and Pair mode.</li>
 *   <li>Matches output file names against all workspace modules, including unselected modules (US-48).</li>
 *   <li>Owner is the module's owner at the time the result is made.</li>
 *   <li>Last saver is the saved_by from the run snapshot; for unselected modules, it is the latest saver or null if never saved.</li>
 *   <li>Returns {@code null} if no workspace module can be deterministically pinned.</li>
 * </ul>
 */
@Component
public class FailureAttributor {

    private final WorkspaceModuleLookup workspaceModuleLookup;

    @Autowired
    public FailureAttributor(@Autowired(required = false) WorkspaceModuleLookup workspaceModuleLookup) {
        this.workspaceModuleLookup = workspaceModuleLookup;
    }

    /**
     * Resolves the {@link FailureInfo} for a failed run, or {@code null} if unpinned or not applicable.
     *
     * @param roomId room identifier
     * @param language the run language
     * @param result execution result from the runner
     * @param snapshot snapshot result for the run (may be null)
     * @param source saved source specification
     * @return populated {@link FailureInfo} or {@code null}
     */
    public FailureInfo attributeFailure(
            String roomId,
            String language,
            ExecutionResult result,
            SnapshotResult snapshot,
            SavedSource source) {

        if (result == null) {
            return null;
        }

        // Timeouts and OOM kills cannot be pinned to one module (AC5, Decision 9)
        if (result.isTimedOut() || result.isOomKilled()) {
            return null;
        }

        // Successful runs have failure: null (AC1)
        if (result.getExitCode() == 0 && result.getFailureKind() == null) {
            return null;
        }

        // Collect all candidate modules in the workspace
        Map<String, SnapshotModule> workspaceByName = new LinkedHashMap<>();

        // 1. Collect modules already in snapshot (included in run or preloaded workspace modules)
        if (snapshot != null && snapshot.getWorkspace_modules() != null) {
            for (SnapshotModule m : snapshot.getWorkspace_modules()) {
                if (m != null && m.getName() != null && !m.getName().isBlank()) {
                    workspaceByName.putIfAbsent(m.getName(), m);
                }
            }
        }

        if (snapshot != null && snapshot.getModules() != null) {
            for (SnapshotModule m : snapshot.getModules()) {
                if (m != null && m.getName() != null && !m.getName().isBlank()) {
                    workspaceByName.put(m.getName(), m);
                }
            }
        }

        // 2. Parse failing module name deterministically from output
        Optional<String> failingModuleNameOpt = FailureParser.parseFailingModule(
                language,
                result.getStdout(),
                result.getStderr(),
                workspaceByName.keySet()
        );

        // 3. If no module from the snapshot matched, check workspace lookup for unselected modules (US-48)
        if (failingModuleNameOpt.isEmpty() && workspaceModuleLookup != null && roomId != null && !roomId.isBlank()) {
            try {
                List<SnapshotModule> lookedUp = workspaceModuleLookup.lookupModules(roomId);
                if (lookedUp != null) {
                    for (SnapshotModule m : lookedUp) {
                        if (m != null && m.getName() != null && !m.getName().isBlank()) {
                            workspaceByName.putIfAbsent(m.getName(), m);
                        }
                    }
                }
                failingModuleNameOpt = FailureParser.parseFailingModule(
                        language,
                        result.getStdout(),
                        result.getStderr(),
                        workspaceByName.keySet()
                );
            } catch (Exception ignored) {
                // Fail closed / gracefully to existing candidates
            }
        }

        if (failingModuleNameOpt.isEmpty()) {
            // Check if ExecutionResult explicitly named a module (e.g. fallback from runner)
            String runnerTarget = result.getFailingModule();
            if (runnerTarget != null && workspaceByName.containsKey(runnerTarget)) {
                failingModuleNameOpt = Optional.of(runnerTarget);
            }
        }

        if (failingModuleNameOpt.isEmpty()) {
            return null; // Never guess a module (AC5)
        }

        String failingModuleName = failingModuleNameOpt.get();
        SnapshotModule matched = workspaceByName.get(failingModuleName);
        if (matched == null) {
            return null;
        }

        // Owner: the module's owner at the time the result is made (AC6)
        MemberInfo owner = matched.getOwner();

        // Last saver: the saved_by of the saved version in the snapshot that was run;
        // for a module not in the run snapshot, it is the module's latest saved version, or null if never saved (AC6)
        MemberInfo lastSavedBy = null;
        if (snapshot != null && snapshot.getModules() != null) {
            for (SnapshotModule runMod : snapshot.getModules()) {
                if (runMod.getName().equals(failingModuleName)) {
                    lastSavedBy = runMod.getSaved_by();
                    break;
                }
            }
        }
        if (lastSavedBy == null) {
            lastSavedBy = matched.getSaved_by();
        }

        return new FailureInfo(matched.getModule_id(), matched.getName(), owner, lastSavedBy);
    }
}

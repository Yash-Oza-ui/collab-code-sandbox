package com.collabcode.execution.failure;

import com.collabcode.execution.lookup.WorkspaceModuleLookup;
import com.collabcode.execution.model.FailureInfo;
import com.collabcode.execution.model.SavedSource;
import com.collabcode.execution.runner.ExecutionResult;
import com.collabcode.execution.snapshot.MemberInfo;
import com.collabcode.execution.snapshot.SnapshotModule;
import com.collabcode.execution.snapshot.SnapshotResult;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Tests for FailureAttributor (FR28, DR4, US-51).
 */
class FailureAttributorTest {

    private WorkspaceModuleLookup mockLookup;
    private FailureAttributor attributor;

    private MemberInfo ada;
    private MemberInfo lin;
    private MemberInfo bob;

    private SnapshotModule mainMod;
    private SnapshotModule helperMod;
    private SnapshotModule unselectedMod;

    @BeforeEach
    void setUp() {
        mockLookup = roomId -> List.of();
        attributor = new FailureAttributor(mockLookup);

        ada = new MemberInfo("m_ada", "Ada");
        lin = new MemberInfo("m_lin", "Lin");
        bob = new MemberInfo("m_bob", "Bob");

        mainMod = new SnapshotModule("mod_main", "main.py", "import helper\n", 4, ada, ada, "2026-11-01T10:12:00.000Z");
        helperMod = new SnapshotModule("mod_helper", "helper.py", "def add():\n", 2, ada, lin, "2026-11-01T10:14:00.000Z");
        unselectedMod = new SnapshotModule("mod_unsel", "unselected.py", "# unselected\n", 1, bob, bob, "2026-11-01T10:10:00.000Z");
    }

    @Test
    @DisplayName("Successful run gives failure: null (AC1)")
    void successRun_returnsNull() {
        ExecutionResult success = new ExecutionResult("hello\n", "", 0, 10.0, 5.0, false, false, null, false, null);
        SnapshotResult snap = new SnapshotResult("room-1", "main.py", List.of(mainMod, helperMod));
        SavedSource source = new SavedSource("saved", "entry", "all", null);

        FailureInfo res = attributor.attributeFailure("room-1", "python", success, snap, source);
        assertThat(res).isNull();
    }

    @Test
    @DisplayName("Timeout gives failure: null (AC5)")
    void timeout_returnsNull() {
        ExecutionResult timeout = new ExecutionResult("", "Time limit exceeded", 124, 5000.0, 5.0, true, false, "timeout", false, "Time limit exceeded");
        SnapshotResult snap = new SnapshotResult("room-1", "main.py", List.of(mainMod, helperMod));
        SavedSource source = new SavedSource("saved", "entry", "all", null);

        FailureInfo res = attributor.attributeFailure("room-1", "python", timeout, snap, source);
        assertThat(res).isNull();
    }

    @Test
    @DisplayName("OOM kill gives failure: null (AC5)")
    void oomKill_returnsNull() {
        ExecutionResult oom = new ExecutionResult("", "Killed", 137, 20.0, 128.0, false, true, "non_zero_exit", false, "Memory limit exceeded");
        SnapshotResult snap = new SnapshotResult("room-1", "main.py", List.of(mainMod, helperMod));
        SavedSource source = new SavedSource("saved", "entry", "all", null);

        FailureInfo res = attributor.attributeFailure("room-1", "python", oom, snap, source);
        assertThat(res).isNull();
    }

    @Test
    @DisplayName("Runtime exception in helper.py attributes to helper.py, its owner Ada and last saver Lin (FR28)")
    void python_runtimeException_attributesToHelper() {
        String stderr = """
                Traceback (most recent call last):
                  File "main.py", line 2, in <module>
                    print(add(2, "3"))
                  File "helper.py", line 2, in add
                    return a + b
                TypeError: unsupported operand type(s) for +: 'int' and 'str'
                """;
        ExecutionResult failure = new ExecutionResult("", stderr, 1, 41.0, 8.4, false, false, "non_zero_exit", false, null);
        SnapshotResult snap = new SnapshotResult("room-1", "main.py", List.of(mainMod, helperMod));
        SavedSource source = new SavedSource("saved", "entry", "all", null);

        FailureInfo res = attributor.attributeFailure("room-1", "python", failure, snap, source);
        assertThat(res).isNotNull();
        assertThat(res.getModule_id()).isEqualTo("mod_helper");
        assertThat(res.getName()).isEqualTo("helper.py");
        assertThat(res.getOwner().getMember_id()).isEqualTo("m_ada");
        assertThat(res.getOwner().getDisplay_name()).isEqualTo("Ada");
        assertThat(res.getLast_saved_by().getMember_id()).isEqualTo("m_lin");
        assertThat(res.getLast_saved_by().getDisplay_name()).isEqualTo("Lin");
    }

    @Test
    @DisplayName("Missing unselected module needed by entry file is attributed via workspace lookup (US-48)")
    void unselectedModule_attributedViaLookup() {
        String stderr = """
                Traceback (most recent call last):
                  File "main.py", line 1, in <module>
                    import unselected
                ModuleNotFoundError: No module named 'unselected'
                """;
        ExecutionResult failure = new ExecutionResult("", stderr, 1, 20.0, 5.0, false, false, "non_zero_exit", false, null);

        // Run snapshot only had main.py
        SnapshotResult snap = new SnapshotResult("room-1", "main.py", List.of(mainMod));
        snap.setWorkspace_modules(List.of(mainMod, helperMod, unselectedMod));
        SavedSource source = new SavedSource("saved", "entry", List.of("mod_main"), null);

        FailureInfo res = attributor.attributeFailure("room-1", "python", failure, snap, source);
        assertThat(res).isNotNull();
        assertThat(res.getModule_id()).isEqualTo("mod_unsel");
        assertThat(res.getName()).isEqualTo("unselected.py");
        assertThat(res.getOwner().getDisplay_name()).isEqualTo("Bob");
        assertThat(res.getLast_saved_by().getDisplay_name()).isEqualTo("Bob");
    }

    @Test
    @DisplayName("Unselected module not in snapshot is resolved via WorkspaceModuleLookup with owner and last_saved_by")
    void unselectedModule_resolvedViaWorkspaceLookupService() {
        FailureAttributor lookupAttributor = new FailureAttributor(
                roomId -> List.of(mainMod, helperMod, unselectedMod)
        );
        String stderr = """
                Traceback (most recent call last):
                  File "main.py", line 1, in <module>
                    from helper import add
                ModuleNotFoundError: No module named 'helper'
                """;
        ExecutionResult failure = new ExecutionResult("", stderr, 1, 20.0, 5.0, false, false, "non_zero_exit", false, null);
        SnapshotResult snap = new SnapshotResult("room-1", "main.py", List.of(mainMod));
        SavedSource source = new SavedSource("saved", "entry", List.of("mod_main"), null);

        FailureInfo res = lookupAttributor.attributeFailure("room-1", "python", failure, snap, source);
        assertThat(res).isNotNull();
        assertThat(res.getModule_id()).isEqualTo("mod_helper");
        assertThat(res.getName()).isEqualTo("helper.py");
        assertThat(res.getOwner().getMember_id()).isEqualTo("m_ada");
        assertThat(res.getOwner().getDisplay_name()).isEqualTo("Ada");
        assertThat(res.getLast_saved_by().getMember_id()).isEqualTo("m_lin");
        assertThat(res.getLast_saved_by().getDisplay_name()).isEqualTo("Lin");
    }

    @Test
    @DisplayName("Unselected never-saved module resolved via WorkspaceModuleLookup keeps last_saved_by: null")
    void unselectedNeverSavedModule_resolvedViaWorkspaceLookupWithNullLastSavedBy() {
        SnapshotModule unsaved = new SnapshotModule("mod_unsaved", "unsaved.py", "", 0, bob, null, null);
        FailureAttributor lookupAttributor = new FailureAttributor(
                roomId -> List.of(mainMod, unsaved)
        );
        String stderr = """
                Traceback (most recent call last):
                  File "main.py", line 1, in <module>
                    import unsaved
                ModuleNotFoundError: No module named 'unsaved'
                """;
        ExecutionResult failure = new ExecutionResult("", stderr, 1, 20.0, 5.0, false, false, "non_zero_exit", false, null);
        SnapshotResult snap = new SnapshotResult("room-1", "main.py", List.of(mainMod));
        SavedSource source = new SavedSource("saved", "entry", List.of("mod_main"), null);

        FailureInfo res = lookupAttributor.attributeFailure("room-1", "python", failure, snap, source);
        assertThat(res).isNotNull();
        assertThat(res.getModule_id()).isEqualTo("mod_unsaved");
        assertThat(res.getName()).isEqualTo("unsaved.py");
        assertThat(res.getOwner().getMember_id()).isEqualTo("m_bob");
        assertThat(res.getOwner().getDisplay_name()).isEqualTo("Bob");
        assertThat(res.getLast_saved_by()).isNull();
    }

    @Test
    @DisplayName("Module that was never saved has last_saved_by: null")
    void neverSavedModule_hasNullLastSavedBy() {
        SnapshotModule unsaved = new SnapshotModule("mod_unsaved", "unsaved.py", "", 0, bob, null, null);

        String stderr = """
                Traceback (most recent call last):
                  File "unsaved.py", line 1, in <module>
                    raise ValueError("oops")
                ValueError: oops
                """;
        ExecutionResult failure = new ExecutionResult("", stderr, 1, 15.0, 5.0, false, false, "non_zero_exit", false, null);
        SnapshotResult snap = new SnapshotResult("room-1", "main.py", List.of(mainMod, unsaved));
        SavedSource source = new SavedSource("saved", "entry", "all", null);

        FailureInfo res = attributor.attributeFailure("room-1", "python", failure, snap, source);
        assertThat(res).isNotNull();
        assertThat(res.getModule_id()).isEqualTo("mod_unsaved");
        assertThat(res.getName()).isEqualTo("unsaved.py");
        assertThat(res.getOwner().getDisplay_name()).isEqualTo("Bob");
        assertThat(res.getLast_saved_by()).isNull();
    }

    @Test
    @DisplayName("C++ compile error in helper.cpp attributes to helper.cpp")
    void cppCompileError_attributesToHelper() {
        SnapshotModule cppHelper = new SnapshotModule("mod_cpp", "helper.cpp", "", 1, lin, lin, "2026-11-01T10:00:00.000Z");
        SnapshotModule cppMain = new SnapshotModule("mod_cmain", "main.cpp", "", 1, ada, ada, "2026-11-01T10:00:00.000Z");

        String stderr = "/sandbox/code/helper.cpp:5:10: error: 'bad' was not declared in this scope\n";
        ExecutionResult failure = new ExecutionResult("", stderr, 1, 0.0, 0.0, false, false, "compile_error", false, null);
        SnapshotResult snap = new SnapshotResult("room-1", "main.cpp", List.of(cppMain, cppHelper));
        SavedSource source = new SavedSource("saved", "entry", "all", null);

        FailureInfo res = attributor.attributeFailure("room-1", "cpp", failure, snap, source);
        assertThat(res).isNotNull();
        assertThat(res.getName()).isEqualTo("helper.cpp");
        assertThat(res.getOwner().getDisplay_name()).isEqualTo("Lin");
    }

    @Test
    @DisplayName("Java NullPointerException in Helper.java attributes to Helper.java")
    void javaNpe_attributesToHelper() {
        SnapshotModule javaHelper = new SnapshotModule("mod_jhelp", "Helper.java", "", 1, lin, lin, "2026-11-01T10:00:00.000Z");
        SnapshotModule javaMain = new SnapshotModule("mod_jmain", "Main.java", "", 1, ada, ada, "2026-11-01T10:00:00.000Z");

        String stderr = """
                Exception in thread "main" java.lang.NullPointerException: Cannot invoke "String.length()" because "s" is null
                    at Helper.doSomething(Helper.java:5)
                    at Main.main(Main.java:3)
                """;
        ExecutionResult failure = new ExecutionResult("", stderr, 1, 50.0, 10.0, false, false, "non_zero_exit", false, null);
        SnapshotResult snap = new SnapshotResult("room-1", "Main.java", List.of(javaMain, javaHelper));
        SavedSource source = new SavedSource("saved", "entry", "all", null);

        FailureInfo res = attributor.attributeFailure("room-1", "java", failure, snap, source);
        assertThat(res).isNotNull();
        assertThat(res.getName()).isEqualTo("Helper.java");
        assertThat(res.getOwner().getDisplay_name()).isEqualTo("Lin");
    }
}

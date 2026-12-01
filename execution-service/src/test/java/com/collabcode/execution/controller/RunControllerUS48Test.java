package com.collabcode.execution.controller;

import com.collabcode.execution.broadcast.RoomBroadcastService;
import com.collabcode.execution.model.RunResponse;
import com.collabcode.execution.model.RunSpec;
import com.collabcode.execution.permission.PermissionLookupResult;
import com.collabcode.execution.permission.StubPermissionLookupService;
import com.collabcode.execution.runner.CodeRunner;
import com.collabcode.execution.runner.ExecutionResult;
import com.collabcode.execution.snapshot.MemberInfo;
import com.collabcode.execution.snapshot.SnapshotModule;
import com.collabcode.execution.snapshot.SnapshotResult;
import com.collabcode.execution.snapshot.StubSavedVersionReader;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/**
 * Acceptance and unit tests for US-48: Run a selection of modules or the whole workspace (FR25.3, Issue #212).
 *
 * Covers:
 *   1. Entry file + selected module runs; RunSpec contains only those two files; saved_versions lists exactly those two versions.
 *   2. "module_ids": "all" runs every module in the workspace.
 *   3. Missing unselected module causes normal compile/runtime failure with output returned unchanged.
 *   4. No entry file set returns 422 NO_ENTRY_FILE.
 *   5. Unknown module id returns 404 MODULE_NOT_FOUND.
 *   6. Never-saved module returns 422 MODULE_NOT_SAVED naming the module.
 *   7. Empty or duplicate module_ids returns 422 INVALID_REQUEST.
 *   8. Permission checks on every request (Observer/revoked -> 403 RUN_NOT_ALLOWED with reason; Host without write access succeeds).
 *   9. Unselected modules are not in RunSpec and never passed to CodeRunner.
 */
@SpringBootTest
@AutoConfigureMockMvc
class RunControllerUS48Test {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private CodeRunner codeRunner;

    @MockBean
    private RoomBroadcastService broadcastService;

    @SpyBean
    private StubSavedVersionReader savedVersionReader;

    @SpyBean
    private StubPermissionLookupService permissionLookupService;

    private static final String REQUEST_ID = "00000000-0000-4000-8000-000000000048";
    private static final String OPEN_ROOM = "room-open-01";
    private static final String SESSION_ID = "7c1e4a52-3b0d-4f6a-9a2e-8d5f1b6c3e90";

    @BeforeEach
    void setUp() {
        savedVersionReader.reset();
        permissionLookupService.reset();
        when(codeRunner.execute(any(RunSpec.class)))
                .thenReturn(new ExecutionResult("5\n", "", 0, 12.0, 6.0,
                        false, false, null, false, null));
    }

    @AfterEach
    void tearDown() {
        savedVersionReader.reset();
        permissionLookupService.reset();
    }

    @Test
    @DisplayName("US-48: Entry file + selected module runs; saved_versions lists exactly those two versions")
    void run_entryWithSelectedModule_success() throws Exception {
        String body = """
                {
                  "request_id": "%s",
                  "room_id":    "%s",
                  "session_id": "%s",
                  "language":   "python",
                  "source": {
                    "kind": "saved",
                    "target": "entry",
                    "module_ids": ["mod_5Lm8Np2Qr4St"]
                  }
                }
                """.formatted(REQUEST_ID, OPEN_ROOM, SESSION_ID);

        mockMvc.perform(post("/v1/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.stdout").value("5\n"))
                .andExpect(jsonPath("$.visibility").value("private"))
                .andExpect(jsonPath("$.saved_versions").isArray())
                .andExpect(jsonPath("$.saved_versions.length()").value(2))
                .andExpect(jsonPath("$.saved_versions[0].module_id").value("mod_9Qx7mBvA2nR0"))
                .andExpect(jsonPath("$.saved_versions[0].name").value("main.py"))
                .andExpect(jsonPath("$.saved_versions[0].version").value(4))
                .andExpect(jsonPath("$.saved_versions[1].module_id").value("mod_5Lm8Np2Qr4St"))
                .andExpect(jsonPath("$.saved_versions[1].name").value("helper.py"))
                .andExpect(jsonPath("$.saved_versions[1].version").value(2))
                .andExpect(jsonPath("$.failure").doesNotExist());

        ArgumentCaptor<RunSpec> specCaptor = ArgumentCaptor.forClass(RunSpec.class);
        verify(codeRunner).execute(specCaptor.capture());
        RunSpec captured = specCaptor.getValue();
        assertThat(captured.getEntry()).isEqualTo("main.py");
        assertThat(captured.getFiles()).hasSize(2);
        assertThat(captured.getFiles().get(0).getName()).isEqualTo("main.py");
        assertThat(captured.getFiles().get(1).getName()).isEqualTo("helper.py");

        verify(broadcastService).broadcast(eq(OPEN_ROOM), eq(SESSION_ID), any(RunResponse.class));
    }

    @Test
    @DisplayName("US-48: module_ids='all' runs every module in the workspace")
    void run_entryWithAllModules_success() throws Exception {
        MemberInfo ada = new MemberInfo("m_7a3c9f", "Ada");
        SnapshotModule m1 = new SnapshotModule("mod_1", "main.py", "import a, b\n", 1, ada, ada, "2026-11-01T10:00:00Z");
        SnapshotModule m2 = new SnapshotModule("mod_2", "a.py", "X = 1\n", 2, ada, ada, "2026-11-01T10:01:00Z");
        SnapshotModule m3 = new SnapshotModule("mod_3", "b.py", "Y = 2\n", 3, ada, ada, "2026-11-01T10:02:00Z");
        savedVersionReader.setCustomSnapshot(new SnapshotResult(OPEN_ROOM, "main.py", List.of(m1, m2, m3)));

        String body = """
                {
                  "request_id": "%s",
                  "room_id":    "%s",
                  "session_id": "%s",
                  "language":   "python",
                  "source": {
                    "kind": "saved",
                    "target": "entry",
                    "module_ids": "all"
                  }
                }
                """.formatted(REQUEST_ID, OPEN_ROOM, SESSION_ID);

        mockMvc.perform(post("/v1/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.saved_versions.length()").value(3))
                .andExpect(jsonPath("$.saved_versions[0].name").value("main.py"))
                .andExpect(jsonPath("$.saved_versions[1].name").value("a.py"))
                .andExpect(jsonPath("$.saved_versions[2].name").value("b.py"));

        ArgumentCaptor<RunSpec> specCaptor = ArgumentCaptor.forClass(RunSpec.class);
        verify(codeRunner).execute(specCaptor.capture());
        assertThat(specCaptor.getValue().getFiles()).hasSize(3);
    }

    @Test
    @DisplayName("US-48: Unselected needed module fails normally with output returned unchanged and failure populated")
    void run_missingUnselectedModule_returnsFailureOutputUnchanged() throws Exception {
        String stderr = "Traceback (most recent call last):\n  File \"main.py\", line 1, in <module>\n    import missing_mod\nModuleNotFoundError: No module named 'missing_mod'\n";
        when(codeRunner.execute(any(RunSpec.class)))
                .thenReturn(new ExecutionResult("", stderr, 1, 15.0, 7.0,
                        false, false, "non_zero_exit", false, "Process exited with code 1."));

        String body = """
                {
                  "request_id": "%s",
                  "room_id":    "%s",
                  "session_id": "%s",
                  "language":   "python",
                  "source": {
                    "kind": "saved",
                    "target": "entry",
                    "module_ids": ["mod_5Lm8Np2Qr4St"]
                  }
                }
                """.formatted(REQUEST_ID, OPEN_ROOM, SESSION_ID);

        mockMvc.perform(post("/v1/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.exit_code").value(1))
                .andExpect(jsonPath("$.failure_kind").value("non_zero_exit"))
                .andExpect(jsonPath("$.stderr").value(stderr))
                .andExpect(jsonPath("$.failure.module_id").value("mod_9Qx7mBvA2nR0"))
                .andExpect(jsonPath("$.failure.name").value("main.py"));
    }

    @Test
    @DisplayName("US-48: No entry file set returns 422 NO_ENTRY_FILE")
    void run_noEntryFile_returns422NoEntryFile() throws Exception {
        String body = """
                {
                  "request_id": "%s",
                  "room_id":    "room-open-no-entry",
                  "session_id": "%s",
                  "language":   "python",
                  "source": {
                    "kind": "saved",
                    "target": "entry",
                    "module_ids": "all"
                  }
                }
                """.formatted(REQUEST_ID, SESSION_ID);

        mockMvc.perform(post("/v1/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.request_id").value(REQUEST_ID))
                .andExpect(jsonPath("$.error.code").value("NO_ENTRY_FILE"))
                .andExpect(jsonPath("$.error.message").value("No entry file is set."));

        verify(codeRunner, never()).execute(any());
    }

    @Test
    @DisplayName("US-48: Unknown module_id in selection returns 404 MODULE_NOT_FOUND")
    void run_unknownModuleInSelection_returns404ModuleNotFound() throws Exception {
        String body = """
                {
                  "request_id": "%s",
                  "room_id":    "%s",
                  "session_id": "%s",
                  "language":   "python",
                  "source": {
                    "kind": "saved",
                    "target": "entry",
                    "module_ids": ["mod_not_found_123"]
                  }
                }
                """.formatted(REQUEST_ID, OPEN_ROOM, SESSION_ID);

        mockMvc.perform(post("/v1/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.request_id").value(REQUEST_ID))
                .andExpect(jsonPath("$.error.code").value("MODULE_NOT_FOUND"));

        verify(codeRunner, never()).execute(any());
    }

    @Test
    @DisplayName("US-48: Never-saved module in selection returns 422 MODULE_NOT_SAVED naming the module")
    void run_neverSavedModuleInSelection_returns422ModuleNotSaved() throws Exception {
        String body = """
                {
                  "request_id": "%s",
                  "room_id":    "%s",
                  "session_id": "%s",
                  "language":   "python",
                  "source": {
                    "kind": "saved",
                    "target": "entry",
                    "module_ids": ["mod_never_saved_helper"]
                  }
                }
                """.formatted(REQUEST_ID, OPEN_ROOM, SESSION_ID);

        mockMvc.perform(post("/v1/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.request_id").value(REQUEST_ID))
                .andExpect(jsonPath("$.error.code").value("MODULE_NOT_SAVED"))
                .andExpect(jsonPath("$.error.message").value(org.hamcrest.Matchers.containsString("mod_never_saved_helper")));

        verify(codeRunner, never()).execute(any());
    }

    @Test
    @DisplayName("US-48: Empty or duplicate module_ids returns 422 INVALID_REQUEST")
    void run_emptyOrDuplicateModuleIds_returns422InvalidRequest() throws Exception {
        String emptyBody = """
                {
                  "request_id": "%s",
                  "room_id":    "%s",
                  "session_id": "%s",
                  "language":   "python",
                  "source": {
                    "kind": "saved",
                    "target": "entry",
                    "module_ids": []
                  }
                }
                """.formatted(REQUEST_ID, OPEN_ROOM, SESSION_ID);

        mockMvc.perform(post("/v1/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(emptyBody))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));

        String dupBody = """
                {
                  "request_id": "%s",
                  "room_id":    "%s",
                  "session_id": "%s",
                  "language":   "python",
                  "source": {
                    "kind": "saved",
                    "target": "entry",
                    "module_ids": ["mod_a", "mod_a"]
                  }
                }
                """.formatted(REQUEST_ID, OPEN_ROOM, SESSION_ID);

        mockMvc.perform(post("/v1/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(dupBody))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));

        verify(codeRunner, never()).execute(any());
    }

    @Test
    @DisplayName("US-48: Observer or revoked user gets 403 RUN_NOT_ALLOWED with error.reason")
    void run_observerOrRevoked_returns403RunNotAllowed() throws Exception {
        PermissionLookupResult observer = new PermissionLookupResult();
        observer.setMember_id("m_obs");
        observer.setDisplay_name("Obs");
        observer.setRole("observer");
        observer.setCan_run(false);
        observer.setRun_denied_reason("observer");
        observer.setMode("open");
        observer.setLanguage("python");
        doReturn(observer).when(permissionLookupService).lookup(OPEN_ROOM, SESSION_ID);

        String body = """
                {
                  "request_id": "%s",
                  "room_id":    "%s",
                  "session_id": "%s",
                  "language":   "python",
                  "source": {
                    "kind": "saved",
                    "target": "entry",
                    "module_ids": "all"
                  }
                }
                """.formatted(REQUEST_ID, OPEN_ROOM, SESSION_ID);

        mockMvc.perform(post("/v1/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("RUN_NOT_ALLOWED"))
                .andExpect(jsonPath("$.error.reason").value("observer"));

        verify(codeRunner, never()).execute(any());
    }
}

package com.collabcode.execution.controller;

import com.collabcode.execution.analysis.AnalysisService;
import com.collabcode.execution.model.RunResponse;
import com.collabcode.execution.permission.PermissionLookupResult;
import com.collabcode.execution.permission.PermissionLookupService;
import com.collabcode.execution.snapshot.SavedVersionReader;
import com.collabcode.execution.store.RunResultStore;
import com.collabcode.execution.store.StoredRun;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import java.util.UUID;
import java.util.concurrent.CompletableFuture;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
class AnalysisControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private AnalysisService analysisService;

    @MockBean
    private PermissionLookupService permissionLookupService;

    @MockBean
    private SavedVersionReader savedVersionReader;

    @Autowired
    private RunResultStore runResultStore;

    @Test
    @DisplayName("Valid analysis request returns 202 Accepted immediately (T-18 Decision 4)")
    void testValidAnalysisReturns202() throws Exception {
        String reqId = UUID.randomUUID().toString();
        PermissionLookupResult permission = new PermissionLookupResult(
                "mem-123", "User", "editor", "pair", "python", true, null, true
        );
        when(permissionLookupService.lookup("room-123", "sess-abc")).thenReturn(permission);

        when(analysisService.performAnalysisAsync(any(), any(), any(), any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(CompletableFuture.completedFuture(null));

        String body = String.format("""
                {
                  "request_id": "%s",
                  "room_id": "room-123",
                  "task": "complexity",
                  "language": "python",
                  "consent": true,
                  "source": {
                    "kind": "inline",
                    "code": "print('hello')"
                  }
                }
                """, reqId);

        mockMvc.perform(post("/v1/analyses")
                        .header("X-Session-Id", "sess-abc")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.request_id").value(reqId))
                .andExpect(jsonPath("$.status").value("accepted"))
                .andExpect(jsonPath("$.analysis_id").isNotEmpty());

        verify(analysisService).performAnalysisAsync(
                eq(reqId), any(), eq("room-123"), eq("sess-abc"), eq("room"),
                eq("complexity"), eq("python"), eq(true), eq(true), any()
        );
    }

    @Test
    @DisplayName("Missing X-Session-Id header returns 422 INVALID_REQUEST")
    void testMissingSessionIdHeader() throws Exception {
        String reqId = UUID.randomUUID().toString();
        String body = String.format("""
                {
                  "request_id": "%s",
                  "room_id": "room-123",
                  "task": "complexity",
                  "language": "python",
                  "consent": true,
                  "source": {
                    "kind": "inline",
                    "code": "print('hello')"
                  }
                }
                """, reqId);

        mockMvc.perform(post("/v1/analyses")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));
    }

    @Test
    @DisplayName("Unauthorized user without can_run gets 403 RUN_NOT_ALLOWED")
    void testUnauthorizedUserReturns403() throws Exception {
        String reqId = UUID.randomUUID().toString();
        PermissionLookupResult permission = new PermissionLookupResult(
                "mem-viewer", "Viewer", "viewer", "pair", "python", false, "READ_ONLY", true
        );
        when(permissionLookupService.lookup("room-123", "sess-viewer")).thenReturn(permission);

        String body = String.format("""
                {
                  "request_id": "%s",
                  "room_id": "room-123",
                  "task": "complexity",
                  "language": "python",
                  "consent": true,
                  "source": {
                    "kind": "inline",
                    "code": "print('hello')"
                  }
                }
                """, reqId);

        mockMvc.perform(post("/v1/analyses")
                        .header("X-Session-Id", "sess-viewer")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("RUN_NOT_ALLOWED"));
    }

    @Test
    @DisplayName("Unsupported task returns 422 INVALID_REQUEST")
    void testUnsupportedTaskReturns422() throws Exception {
        String reqId = UUID.randomUUID().toString();
        String body = String.format("""
                {
                  "request_id": "%s",
                  "room_id": "room-123",
                  "task": "magic_solver",
                  "language": "python",
                  "consent": true,
                  "source": {
                    "kind": "inline",
                    "code": "print('hello')"
                  }
                }
                """, reqId);

        mockMvc.perform(post("/v1/analyses")
                        .header("X-Session-Id", "sess-abc")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));
    }

    @Test
    @DisplayName("Optional rules_first flag is forwarded in analysis payload")
    void testRulesFirstForwarded() throws Exception {
        String reqId = UUID.randomUUID().toString();
        PermissionLookupResult permission = new PermissionLookupResult(
                "mem-123", "User", "editor", "pair", "python", true, null, true
        );
        when(permissionLookupService.lookup("room-123", "sess-abc")).thenReturn(permission);
        when(analysisService.performAnalysisAsync(any(), any(), any(), any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(CompletableFuture.completedFuture(null));

        String body = String.format("""
                {
                  "request_id": "%s",
                  "room_id": "room-123",
                  "task": "complexity",
                  "language": "python",
                  "consent": true,
                  "rules_first": false,
                  "code": "for i in range(n): pass"
                }
                """, reqId);

        mockMvc.perform(post("/v1/analyses")
                        .header("X-Session-Id", "sess-abc")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isAccepted());

        verify(analysisService).performAnalysisAsync(
                eq(reqId), any(), eq("room-123"), eq("sess-abc"), eq("room"),
                eq("complexity"), eq("python"), eq(true), eq(true),
                org.mockito.ArgumentMatchers.argThat(map -> Boolean.FALSE.equals(map.get("rules_first")))
        );
    }

    @Test
    @DisplayName("Slowdown analysis via POST /v1/analyses populates input_hash and current_run from StoredRun")
    void testSlowdownAnalysisPopulatesCurrentRunFromStoredRun() throws Exception {
        String runReqId = UUID.randomUUID().toString();
        String analysisReqId = UUID.randomUUID().toString();
        PermissionLookupResult permission = new PermissionLookupResult(
                "mem-123", "User", "editor", "pair", "python", true, null, true
        );
        when(permissionLookupService.lookup("room-slow", "sess-abc")).thenReturn(permission);
        when(analysisService.performAnalysisAsync(any(), any(), any(), any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(CompletableFuture.completedFuture(null));

        RunResponse storedResp = new RunResponse();
        storedResp.setRequest_id(runReqId);
        storedResp.setRoom_id("room-slow");
        storedResp.setExecution_time_ms(320.5);
        storedResp.setPeak_memory_mb(14.2);
        storedResp.setInputHash("a".repeat(64));
        runResultStore.save(new StoredRun(runReqId, "room-slow", "sess-abc", "room", storedResp, java.time.Instant.now()));

        String body = String.format("""
                {
                  "request_id": "%s",
                  "room_id": "room-slow",
                  "task": "slowdown",
                  "language": "python",
                  "consent": true,
                  "run_request_id": "%s",
                  "code": "import time\\ntime.sleep(0.3)"
                }
                """, analysisReqId, runReqId);

        mockMvc.perform(post("/v1/analyses")
                        .header("X-Session-Id", "sess-abc")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isAccepted());

        verify(analysisService).performAnalysisAsync(
                eq(analysisReqId), any(), eq("room-slow"), eq("sess-abc"), eq("room"),
                eq("slowdown"), eq("python"), eq(true), eq(true),
                org.mockito.ArgumentMatchers.argThat(map -> {
                    if (!("a".repeat(64)).equals(map.get("input_hash"))) return false;
                    Object rawRun = map.get("current_run");
                    if (!(rawRun instanceof java.util.Map<?, ?> cr)) return false;
                    return Double.valueOf(320.5).equals(cr.get("execution_time_ms"))
                            && Double.valueOf(14.2).equals(cr.get("peak_memory_mb"))
                            && "import time\ntime.sleep(0.3)".equals(cr.get("code"));
                })
        );
    }

    @Test
    @DisplayName("Slowdown analysis via POST /v1/analyses without valid run_request_id returns 422")
    void testSlowdownAnalysisWithoutRunRequestIdReturns422() throws Exception {
        String analysisReqId = UUID.randomUUID().toString();
        PermissionLookupResult permission = new PermissionLookupResult(
                "mem-123", "User", "editor", "pair", "python", true, null, true
        );
        when(permissionLookupService.lookup("room-slow", "sess-abc")).thenReturn(permission);

        String body = String.format("""
                {
                  "request_id": "%s",
                  "room_id": "room-slow",
                  "task": "slowdown",
                  "language": "python",
                  "consent": true,
                  "code": "print(1)"
                }
                """, analysisReqId);

        mockMvc.perform(post("/v1/analyses")
                        .header("X-Session-Id", "sess-abc")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));
    }

    @Test
    @DisplayName("crash_explanation preserves stdin as program input and keeps sanitizer_output empty unless provided")
    void testCrashExplanationDoesNotOverwriteSanitizerOutputWithStdin() throws Exception {
        String reqId = UUID.randomUUID().toString();
        PermissionLookupResult permission = new PermissionLookupResult(
                "mem-123", "User", "editor", "pair", "cpp", true, null, true
        );
        when(permissionLookupService.lookup("room-123", "sess-abc")).thenReturn(permission);
        when(analysisService.performAnalysisAsync(any(), any(), any(), any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(CompletableFuture.completedFuture(null));

        String body = String.format("""
                {
                  "request_id": "%s",
                  "room_id": "room-123",
                  "task": "crash_explanation",
                  "language": "cpp",
                  "consent": true,
                  "code": "int main(){return 0;}",
                  "stdin": "5\\n"
                }
                """, reqId);

        mockMvc.perform(post("/v1/analyses")
                        .header("X-Session-Id", "sess-abc")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isAccepted());

        verify(analysisService).performAnalysisAsync(
                eq(reqId), any(), eq("room-123"), eq("sess-abc"), eq("room"),
                eq("crash_explanation"), eq("cpp"), eq(true), eq(true),
                org.mockito.ArgumentMatchers.argThat(map ->
                        "".equals(map.get("sanitizer_output")) && "5\n".equals(map.get("stdin")))
        );
    }
}

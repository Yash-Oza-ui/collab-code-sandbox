package com.collabcode.execution.analysis;

import com.collabcode.execution.broadcast.RoomBroadcastService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import java.net.ConnectException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

class AnalysisServiceTest {

    @Test
    void hostSwitchCannotBeOverriddenByUntrustedAnalysisFields() throws Exception {
        java.util.concurrent.atomic.AtomicReference<String> received = new java.util.concurrent.atomic.AtomicReference<>();
        com.sun.net.httpserver.HttpServer server = com.sun.net.httpserver.HttpServer.create(
                new java.net.InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/analyses/complexity", exchange -> {
            received.set(new String(exchange.getRequestBody().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
            byte[] response = "{\"request_id\":\"req-1\",\"analysis_id\":\"an-1\",\"task\":\"complexity\",\"ai_step\":{\"status\":\"skipped\",\"error_code\":\"AI_DISABLED\"}}"
                    .getBytes(java.nio.charset.StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, response.length);
            try (var out = exchange.getResponseBody()) { out.write(response); }
        });
        server.start();
        try {
            properties.setUrl("http://127.0.0.1:" + server.getAddress().getPort());
            AnalysisService actual = new AnalysisService(properties, broadcastService, objectMapper,
                    HttpClient.newHttpClient(), executorService);
            actual.performAnalysis("req-1", "an-1", "room-1", "sess-1", "private",
                    "complexity", "python", false, false,
                    java.util.Map.of("ai_enabled", true, "consent", true, "request_type", "crash_explanation"));
            var body = objectMapper.readTree(received.get());
            assertThat(body.get("ai_enabled").asBoolean()).isFalse();
            assertThat(body.get("consent").asBoolean()).isFalse();
            assertThat(body.get("request_type").asText()).isEqualTo("complexity");
        } finally { server.stop(0); }
    }


    @Test
    void freshSwitchSupplierRunsOnExecutorBeforeAiRequest() throws Exception {
        var requestStarted = new java.util.concurrent.CountDownLatch(1);
        var release = new java.util.concurrent.CountDownLatch(1);
        var completed = new java.util.concurrent.atomic.AtomicBoolean(false);
        var value = new java.util.concurrent.atomic.AtomicBoolean(true);
        @SuppressWarnings("unchecked")
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn("""
                {"request_id":"req-switch","analysis_id":"an-switch",
                 "ai_step":{"status":"skipped","error_code":"AI_DISABLED"}}
                """);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        var supplied = analysisService.performAnalysisWithFreshSwitchAsync(
                "req-switch", "an-switch", "room-switch", "session-switch",
                "room", "complexity", "python", true,
                () -> {
                    requestStarted.countDown();
                    try {
                        if (!release.await(3, java.util.concurrent.TimeUnit.SECONDS)) return false;
                    } catch (InterruptedException ex) {
                        Thread.currentThread().interrupt();
                        return false;
                    }
                    return value.get();
                },
                Collections.emptyMap());
        try {
            assertThat(requestStarted.await(1, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            assertThat(supplied.isDone()).isFalse();
            value.set(false);
            release.countDown();
            assertThat(supplied.get(3, java.util.concurrent.TimeUnit.SECONDS)
                    .getAi_step().getError_code()).isEqualTo("AI_DISABLED");
            verify(httpClient).send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class));
        } finally {
            release.countDown();
        }
    }


    private AnalysisProperties properties;
    private RoomBroadcastService broadcastService;
    private ObjectMapper objectMapper;
    private HttpClient httpClient;
    private ExecutorService executorService;
    private AnalysisService analysisService;

    @BeforeEach
    void setUp() {
        properties = new AnalysisProperties();
        properties.setUrl("http://ai-ml-service:8000");
        properties.setTimeoutSeconds(2);

        broadcastService = mock(RoomBroadcastService.class);
        objectMapper = new ObjectMapper();
        httpClient = mock(HttpClient.class);
        executorService = Executors.newSingleThreadExecutor();

        analysisService = new AnalysisService(properties, broadcastService, objectMapper, httpClient, executorService);
    }

    @ParameterizedTest
    @CsvSource({
            "CONSENT_MISSING, AI analysis is unavailable because AI consent is turned off.",
            "AI_DISABLED, AI analysis is currently disabled.",
            "COST_CAP_REACHED, AI analysis is temporarily unavailable because the monthly AI limit has been reached.",
            "ROOM_RATE_LIMITED, AI analysis is temporarily unavailable for this room. Please try again later.",
            "RATE_LIMITED_PROVIDER, AI analysis is temporarily unavailable. Please try again later.",
            "PROVIDER_ERROR, AI analysis could not be completed right now.",
            "PROVIDER_TIMEOUT, AI analysis took too long and was skipped."
    })
    @DisplayName("Blocked ai_step with known error codes emits fallback with safe message")
    void testBlockedAiStepKnownCodes(String errorCode, String expectedMsg) throws Exception {
        String jsonResponse = String.format("""
                {
                  "request_id": "req-1",
                  "analysis_id": "an-1",
                  "room_id": "room-1",
                  "task": "complexity",
                  "ai_step": {
                    "status": "skipped",
                    "error_code": "%s"
                  },
                  "growth_rate": 1.99,
                  "estimated_complexity": "O(n^2)",
                  "slow_patterns": [{"line": 4, "pattern": "nested_loops"}]
                }
                """, errorCode);

        @SuppressWarnings("unchecked")
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn(jsonResponse);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        AnalysisResultMessage result = analysisService.performAnalysis(
                "req-1", "an-1", "room-1", "sess-1", "room",
                "complexity", "python", false, true, Collections.emptyMap()
        );

        assertThat(result.getStatus()).isEqualTo("fallback");
        assertThat(result.getAi_step().getStatus()).isEqualTo("skipped");
        assertThat(result.getAi_step().getError_code()).isEqualTo(errorCode);
        assertThat(result.getMessage()).isEqualTo(expectedMsg);

        // Verify AI-free deterministic results are preserved
        assertThat(result.getResult()).containsKey("estimated_complexity");
        assertThat(result.getResult().get("estimated_complexity")).isEqualTo("O(n^2)");
        assertThat(result.getResult()).containsKey("slow_patterns");

        // Verify correlation identifiers
        assertThat(result.getRequest_id()).isEqualTo("req-1");
        assertThat(result.getAnalysis_id()).isEqualTo("an-1");
        assertThat(result.getRoom_id()).isEqualTo("room-1");

        // Verify broadcast was called
        verify(broadcastService, times(1)).broadcastAnalysisResult(
                eq("room-1"), eq("sess-1"), eq("room"), eq(result)
        );
    }

    @Test
    @DisplayName("Unknown error code in skipped ai_step falls back to safe generic message")
    void testUnknownErrorCodeFallback() throws Exception {
        String jsonResponse = """
                {
                  "request_id": "req-1",
                  "analysis_id": "an-1",
                  "room_id": "room-1",
                  "task": "complexity",
                  "ai_step": {
                    "status": "skipped",
                    "error_code": "STRANGE_INTERNAL_EXCEPTION_XYZ"
                  }
                }
                """;

        @SuppressWarnings("unchecked")
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn(jsonResponse);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        AnalysisResultMessage result = analysisService.performAnalysis(
                "req-1", "an-1", "room-1", "sess-1", "room",
                "complexity", "python", true, true, Collections.emptyMap()
        );

        assertThat(result.getStatus()).isEqualTo("fallback");
        assertThat(result.getMessage()).isEqualTo("AI analysis could not be completed right now.");
        assertThat(result.getMessage()).doesNotContain("STRANGE_INTERNAL_EXCEPTION_XYZ");
    }

    @Test
    @DisplayName("Connection failure (ai-ml-service unreachable) returns safe fallback without crashing")
    void testConnectionFailureReturnsFallback() throws Exception {
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenThrow(new ConnectException("Connection refused to http://ai-ml-service:8000"));

        AnalysisResultMessage result = analysisService.performAnalysis(
                "req-1", "an-1", "room-1", "sess-1", "room",
                "complexity", "python", true, true, Collections.emptyMap()
        );

        assertThat(result.getStatus()).isEqualTo("fallback");
        assertThat(result.getAi_step().getStatus()).isEqualTo("skipped");
        assertThat(result.getMessage()).isEqualTo("AI analysis service is temporarily unavailable.");
        assertThat(result.getMessage()).doesNotContain("Connection refused");
        assertThat(result.getMessage()).doesNotContain("ai-ml-service:8000");

        verify(broadcastService, times(1)).broadcastAnalysisResult(
                eq("room-1"), eq("sess-1"), eq("room"), eq(result)
        );
    }

    @Test
    @DisplayName("HttpTimeoutException triggers PROVIDER_TIMEOUT fallback within bounded wait")
    void testTimeoutReturnsFallback() throws Exception {
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenThrow(new HttpTimeoutException("request timed out after 2000 ms"));

        AnalysisResultMessage result = analysisService.performAnalysis(
                "req-1", "an-1", "room-1", "sess-1", "room",
                "complexity", "python", true, true, Collections.emptyMap()
        );

        assertThat(result.getStatus()).isEqualTo("fallback");
        assertThat(result.getAi_step().getStatus()).isEqualTo("skipped");
        assertThat(result.getAi_step().getError_code()).isEqualTo("PROVIDER_TIMEOUT");
        assertThat(result.getMessage()).isEqualTo("AI analysis took too long and was skipped.");
        assertThat(result.getMessage()).doesNotContain("2000 ms");

        verify(broadcastService, times(1)).broadcastAnalysisResult(
                eq("room-1"), eq("sess-1"), eq("room"), eq(result)
        );
    }

    @Test
    @DisplayName("500 Internal Server Error from upstream returns safe SERVICE_UNAVAILABLE fallback")
    void testUpstream500ReturnsFallback() throws Exception {
        @SuppressWarnings("unchecked")
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(500);
        when(response.body()).thenReturn("Internal error details with stack trace");
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        AnalysisResultMessage result = analysisService.performAnalysis(
                "req-1", "an-1", "room-1", "sess-1", "room",
                "complexity", "python", true, true, Collections.emptyMap()
        );

        assertThat(result.getStatus()).isEqualTo("fallback");
        assertThat(result.getMessage()).isEqualTo("AI analysis service is temporarily unavailable.");
        assertThat(result.getMessage()).doesNotContain("stack trace");
    }

    @Test
    @DisplayName("Audience routing matches run result visibility: Open mode sends to private session only")
    void testAudienceRoutingPrivateMode() throws Exception {
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenThrow(new ConnectException("Service unavailable"));

        analysisService.performAnalysis(
                "req-1", "an-1", "room-open-mode", "runner-session-123", "private",
                "complexity", "python", true, true, Collections.emptyMap()
        );

        verify(broadcastService, times(1)).broadcastAnalysisResult(
                eq("room-open-mode"),
                eq("runner-session-123"),
                eq("private"),
                any(AnalysisResultMessage.class)
        );
    }

    @Test
    @DisplayName("AI step success emits status ok and does not produce fallback")
    void testSuccessResult() throws Exception {
        String jsonResponse = """
                {
                  "request_id": "req-1",
                  "analysis_id": "an-1",
                  "room_id": "room-1",
                  "task": "complexity",
                  "status": "ok",
                  "ai_step": {
                    "status": "ok",
                    "error_code": null
                  },
                  "growth_rate": 1.99,
                  "estimated_complexity": "O(n^2)",
                  "message": "Complexity estimated as O(n^2)."
                }
                """;

        @SuppressWarnings("unchecked")
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn(jsonResponse);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        AnalysisResultMessage result = analysisService.performAnalysis(
                "req-1", "an-1", "room-1", "sess-1", "room",
                "complexity", "python", true, true, Collections.emptyMap()
        );

        assertThat(result.getStatus()).isEqualTo("ok");
        assertThat(result.getAi_step().getStatus()).isEqualTo("ok");
        assertThat(result.getAi_step().getError_code()).isNull();
        assertThat(result.getMessage()).isEqualTo("Complexity estimated as O(n^2).");
        assertThat(result.getResult()).containsKey("estimated_complexity");

        verify(broadcastService, times(1)).broadcastAnalysisResult(
                eq("room-1"), eq("sess-1"), eq("room"), eq(result)
        );
    }

    @Test
    @DisplayName("Skipped ai_step with null error_code preserves ok status and original message")
    void testSkippedAiStepWithoutErrorCodeStaysOk() throws Exception {
        String jsonResponse = """
                {
                  "request_id": "req-1",
                  "analysis_id": "an-1",
                  "room_id": "room-1",
                  "task": "complexity",
                  "ai_step": {
                    "status": "skipped",
                    "error_code": null
                  },
                  "growth_rate": 1.98,
                  "estimated_complexity": "O(n^2)",
                  "message": "Time complexity estimated as O(n^2)."
                }
                """;

        @SuppressWarnings("unchecked")
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn(jsonResponse);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        AnalysisResultMessage result = analysisService.performAnalysis(
                "req-1", "an-1", "room-1", "sess-1", "room",
                "complexity", "python", true, true, Collections.emptyMap()
        );

        assertThat(result.getStatus()).isEqualTo("ok");
        assertThat(result.getAi_step().getStatus()).isEqualTo("skipped");
        assertThat(result.getAi_step().getError_code()).isNull();
        assertThat(result.getMessage()).isEqualTo("Time complexity estimated as O(n^2).");
    }

    @Test
    @DisplayName("Verification metrics from ai_step and analysis_message are preserved in result payload")
    void testVerificationFieldsAndAnalysisMessagePreserved() throws Exception {
        String jsonResponse = """
                {
                  "request_id": "req-1",
                  "analysis_id": "an-1",
                  "room_id": "room-1",
                  "task": "complexity",
                  "ai_step": {
                    "status": "ok",
                    "error_code": null,
                    "suggested_fix": "print(n * n)",
                    "verified": true,
                    "verified_speedup_pct": 85.0,
                    "original_runtime_ms": 40.0,
                    "patch_runtime_ms": 6.0,
                    "verification_reason": "Verified improvement: 85.0% speedup."
                  },
                  "growth_rate": 2.0,
                  "estimated_complexity": "O(n^2)",
                  "message": "Time complexity estimated as O(n^2)."
                }
                """;

        @SuppressWarnings("unchecked")
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn(jsonResponse);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        AnalysisResultMessage result = analysisService.performAnalysis(
                "req-1", "an-1", "room-1", "sess-1", "room",
                "complexity", "python", true, true, Collections.emptyMap()
        );

        assertThat(result.getResult()).containsEntry("verified", true);
        assertThat(result.getResult()).containsEntry("original_runtime_ms", 40.0);
        assertThat(result.getResult()).containsEntry("patch_runtime_ms", 6.0);
        assertThat(result.getResult()).containsEntry("analysis_message", "Time complexity estimated as O(n^2).");
    }

    @Test
    @DisplayName("Default HttpClient uses HTTP/1.1 without h2c upgrade headers so Uvicorn accepts requests")
    void testDefaultHttpClientUsesHttp11WithoutH2cUpgrade() throws Exception {
        java.util.concurrent.atomic.AtomicReference<String> upgradeHeader = new java.util.concurrent.atomic.AtomicReference<>();
        java.util.concurrent.atomic.AtomicReference<String> protocol = new java.util.concurrent.atomic.AtomicReference<>();
        com.sun.net.httpserver.HttpServer server = com.sun.net.httpserver.HttpServer.create(
                new java.net.InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/analyses/complexity", exchange -> {
            upgradeHeader.set(exchange.getRequestHeaders().getFirst("Upgrade"));
            protocol.set(exchange.getProtocol());
            byte[] response = """
                    {"request_id":"req-h11","analysis_id":"an-h11","task":"complexity",
                     "estimated_complexity":"O(n)","growth_rate":1.0,
                     "message":"Time complexity estimated as O(n).",
                     "ai_step":{"status":"skipped","error_code":null}}
                    """.getBytes(java.nio.charset.StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, response.length);
            try (var out = exchange.getResponseBody()) { out.write(response); }
        });
        server.start();
        try {
            properties.setUrl("http://127.0.0.1:" + server.getAddress().getPort());
            AnalysisService defaultClientService = new AnalysisService(properties, broadcastService, objectMapper, null);
            AnalysisResultMessage result = defaultClientService.performAnalysis(
                    "req-h11", "an-h11", "room-1", "sess-1", "room",
                    "complexity", "python", false, true, Collections.emptyMap()
            );
            assertThat(upgradeHeader.get()).isNull();
            assertThat(protocol.get()).isEqualTo("HTTP/1.1");
            assertThat(result.getStatus()).isEqualTo("ok");
        } finally {
            server.stop(0);
        }
    }
}

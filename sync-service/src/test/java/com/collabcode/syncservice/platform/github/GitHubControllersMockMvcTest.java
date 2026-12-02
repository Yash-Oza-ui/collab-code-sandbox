package com.collabcode.syncservice.platform.github;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.collabcode.syncservice.module.ModuleRecord;
import com.collabcode.syncservice.module.ModuleService;
import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.OwnerTokens;
import com.collabcode.syncservice.room.Role;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.room.RoomIds;
import com.collabcode.syncservice.room.RoomMode;
import com.collabcode.syncservice.room.RoomService;
import com.collabcode.syncservice.room.RoomStore;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.Cookie;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSession;
import java.io.IOException;
import java.net.Authenticator;
import java.net.CookieHandler;
import java.net.ProxySelector;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpHeaders;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Fast in-memory MockMvc tests for {@link GitHubAuthController} and
 * {@link GitHubImportController} (US-29).
 */
class GitHubControllersMockMvcTest {

    private static final String MOCK_TOKEN = "mock-oauth-token-value";
    private static final String SAMPLE_CODE = "print('hello from github')\n";

    private final AtomicReference<String> fileBehavior = new AtomicReference<>("ok");
    private final AtomicInteger outboundCalls = new AtomicInteger();
    private final AtomicReference<HttpRequest> lastRequest = new AtomicReference<>();
    private final ObjectMapper om = new ObjectMapper();

    private MockMvc mockMvc;
    private RoomStore roomStore;
    private RoomService roomService;
    private ModuleService moduleService;
    private GitHubProperties props;

    @BeforeEach
    void setUp() {
        fileBehavior.set("ok");
        outboundCalls.set(0);
        lastRequest.set(null);

        props = new GitHubProperties();
        props.setClientId("mock-client-id");
        props.setClientSecret("mock-client-secret");
        props.setImportMaxFileBytes(200);
        props.setImportRateLimitPerMinute(3);

        GitHubSessionStore sessionStore = new GitHubSessionStore(props);
        GitHubImportRateLimiter rateLimiter = new GitHubImportRateLimiter(props);
        GitHubApiClient apiClient = new GitHubApiClient(props, new FakeHttpClient());

        roomStore = new RoomStore();
        roomService = new RoomService(roomStore);
        moduleService = new ModuleService(roomStore);

        GitHubAuthController authController = new GitHubAuthController(props, sessionStore, apiClient);
        GitHubImportController importController = new GitHubImportController(
                roomStore, roomService, moduleService, sessionStore, rateLimiter, apiClient);

        mockMvc = MockMvcBuilders.standaloneSetup(authController, importController).build();
    }

    @Test
    void oauthFlowSetsHttpOnlyCookieValidatesStateAndClearsOnLogout() throws Exception {
        // 1. Unauthenticated session returns false cleanly
        mockMvc.perform(get("/v1/auth/github/session"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(false))
                .andExpect(jsonPath("$.github_username").isEmpty());

        // 2. Login generates URL with exact scopes and OAUTH_STATE cookie
        MvcResult loginResult = mockMvc.perform(get("/v1/auth/github/login"))
                .andExpect(status().isOk())
                .andReturn();
        String authUrl = om.readTree(loginResult.getResponse().getContentAsString())
                .get("authorization_url").asText();
        assertThat(authUrl).contains("scope=read%3Auser%20user%3Aemail");
        assertThat(authUrl).doesNotContain("repo");
        Cookie stateCookie = loginResult.getResponse().getCookie("OAUTH_STATE");
        assertThat(stateCookie).isNotNull();
        assertThat(stateCookie.isHttpOnly()).isTrue();
        String state = extractQueryParam(authUrl, "state");

        // 3. Wrong state refused with 400 INVALID_STATE
        mockMvc.perform(get("/v1/auth/github/callback")
                        .param("code", "good-code")
                        .param("state", "wrong-state")
                        .cookie(stateCookie))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_STATE"));

        // 4. Missing OAUTH_STATE cookie refused with 400 INVALID_STATE
        mockMvc.perform(get("/v1/auth/github/callback")
                        .param("code", "good-code")
                        .param("state", state))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_STATE"));

        // 5. Valid callback succeeds, sets HttpOnly SESSION cookie, never returns token
        MvcResult cbResult = mockMvc.perform(get("/v1/auth/github/callback")
                        .param("code", "good-code")
                        .param("state", state)
                        .cookie(stateCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(true))
                .andExpect(jsonPath("$.github_username").value("octocat"))
                .andReturn();
        assertThat(cbResult.getResponse().getContentAsString()).doesNotContain(MOCK_TOKEN);
        Cookie sessionCookie = cbResult.getResponse().getCookie("SESSION");
        assertThat(sessionCookie).isNotNull();
        assertThat(sessionCookie.isHttpOnly()).isTrue();

        // 6. Replay of state fails
        mockMvc.perform(get("/v1/auth/github/callback")
                        .param("code", "good-code")
                        .param("state", state)
                        .cookie(stateCookie))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_STATE"));

        // 7. Authenticated session query succeeds
        mockMvc.perform(get("/v1/auth/github/session").cookie(sessionCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(true))
                .andExpect(jsonPath("$.github_username").value("octocat"));

        // 8. Authenticated import sends Bearer token
        String roomId = RoomIds.generate();
        String ownerToken = OwnerTokens.generate();
        roomStore.put(new Room(roomId, RoomMode.PAIR, "teach_interview", null, OwnerTokens.hash(ownerToken)));
        String hostSess = UUID.randomUUID().toString();
        roomService.join(roomId, hostSess, "Host", ownerToken);

        mockMvc.perform(post("/v1/rooms/" + roomId + "/import")
                        .header("X-Session-Id", hostSess)
                        .cookie(sessionCookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"url\":\"https://github.com/octocat/Hello-World/blob/main/main.py\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content").value(SAMPLE_CODE));
        assertThat(lastRequest.get().headers().firstValue("Authorization"))
                .contains("Bearer " + MOCK_TOKEN);

        // 9. Logout invalidates session
        mockMvc.perform(post("/v1/auth/github/logout").cookie(sessionCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(false));

        mockMvc.perform(get("/v1/auth/github/session").cookie(sessionCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(false));
    }

    @Test
    void importEnforcesSsrfPermissionsLimitsTimeoutAndRateLimit() throws Exception {
        String roomId = RoomIds.generate();
        String ownerToken = OwnerTokens.generate();
        roomStore.put(new Room(roomId, RoomMode.OPEN, null, "python", OwnerTokens.hash(ownerToken)));

        String hostSess = UUID.randomUUID().toString();
        Member host = roomService.join(roomId, hostSess, "Host", ownerToken).getMember();
        ModuleRecord module = moduleService.createApprovedModule(roomId, host, "main.py");

        String guestSess = UUID.randomUUID().toString();
        Member guest = roomService.join(roomId, guestSess, "Guest", null).getMember();

        // Non-writer refused on server with zero outbound calls
        mockMvc.perform(post("/v1/rooms/" + roomId + "/import")
                        .header("X-Session-Id", guestSess)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"url\":\"https://github.com/octocat/Hello-World/blob/main/main.py\",\"module_id\":\"" + module.moduleId() + "\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("NOT_MODULE_WRITER"));
        assertThat(outboundCalls.get()).isZero();

        // Observer refused
        roomService.changeRole(roomId, guest.getMemberId(), Role.OBSERVER);
        mockMvc.perform(post("/v1/rooms/" + roomId + "/import")
                        .header("X-Session-Id", guestSess)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"url\":\"https://github.com/octocat/Hello-World/blob/main/main.py\",\"module_id\":\"" + module.moduleId() + "\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("NOT_MODULE_WRITER"));
        assertThat(outboundCalls.get()).isZero();

        // Non-github.com URL refused with 422 and zero outbound calls
        mockMvc.perform(post("/v1/rooms/" + roomId + "/import")
                        .header("X-Session-Id", hostSess)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"url\":\"http://169.254.169.254/latest/meta-data/\",\"module_id\":\"" + module.moduleId() + "\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));
        assertThat(outboundCalls.get()).isZero();

        // Host succeeds without login (FR14), constructs api.github.com URL
        mockMvc.perform(post("/v1/rooms/" + roomId + "/import")
                        .header("X-Session-Id", hostSess)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"url\":\"https://github.com/octocat/Hello-World/blob/main/main.py\",\"module_id\":\"" + module.moduleId() + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.owner").value("octocat"))
                .andExpect(jsonPath("$.repo").value("Hello-World"))
                .andExpect(jsonPath("$.path").value("main.py"))
                .andExpect(jsonPath("$.content").value(SAMPLE_CODE));
        assertThat(lastRequest.get().uri().toString())
                .isEqualTo("https://api.github.com/repos/octocat/Hello-World/contents/main.py?ref=main");

        // Error mapping: private/missing (404) and oversized (413)
        fileBehavior.set("not_found");
        mockMvc.perform(post("/v1/rooms/" + roomId + "/import")
                        .header("X-Session-Id", hostSess)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"owner\":\"octocat\",\"repo\":\"private-repo\",\"path\":\"secret.py\",\"module_id\":\"" + module.moduleId() + "\"}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("REPOSITORY_NOT_FOUND"));

        fileBehavior.set("too_large");
        mockMvc.perform(post("/v1/rooms/" + roomId + "/import")
                        .header("X-Session-Id", hostSess)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"owner\":\"octocat\",\"repo\":\"Hello-World\",\"path\":\"big.py\",\"module_id\":\"" + module.moduleId() + "\"}"))
                .andExpect(status().isPayloadTooLarge())
                .andExpect(jsonPath("$.error.code").value("FILE_TOO_LARGE"));

        // 4th request in same room hits per-room rate limit (limit=3)
        mockMvc.perform(post("/v1/rooms/" + roomId + "/import")
                        .header("X-Session-Id", hostSess)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"owner\":\"octocat\",\"repo\":\"Hello-World\",\"path\":\"main.py\",\"module_id\":\"" + module.moduleId() + "\"}"))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.error.code").value("RATE_LIMITED"));
    }

    @Test
    void importMapsTimeoutAndGitHubRateLimitErrors() throws Exception {
        String roomId = RoomIds.generate();
        String ownerToken = OwnerTokens.generate();
        roomStore.put(new Room(roomId, RoomMode.PAIR, "debug_together", null, OwnerTokens.hash(ownerToken)));

        String hostSess = UUID.randomUUID().toString();
        roomService.join(roomId, hostSess, "Host", ownerToken);

        fileBehavior.set("rate_limit");
        mockMvc.perform(post("/v1/rooms/" + roomId + "/import")
                        .header("X-Session-Id", hostSess)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"owner\":\"octocat\",\"repo\":\"Hello-World\",\"path\":\"a.py\"}"))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.error.code").value("RATE_LIMITED"))
                .andExpect(jsonPath("$.error.retry_after_seconds").value(42));

        fileBehavior.set("timeout");
        mockMvc.perform(post("/v1/rooms/" + roomId + "/import")
                        .header("X-Session-Id", hostSess)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"owner\":\"octocat\",\"repo\":\"Hello-World\",\"path\":\"a.py\"}"))
                .andExpect(status().isGatewayTimeout())
                .andExpect(jsonPath("$.error.code").value("GATEWAY_TIMEOUT"));
    }

    @Test
    void unconfiguredOAuthKeepsSessionAndPublicImportWorkingAndNeverLogsSensitiveData() throws Exception {
        Logger githubLogger = (Logger) LoggerFactory.getLogger("com.collabcode.syncservice.platform.github");
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        githubLogger.addAppender(appender);

        try {
            props.setClientId("");
            props.setClientSecret("");

            // Login reports 503 when OAuth app is unconfigured, while session & import stay functional (FR14)
            mockMvc.perform(get("/v1/auth/github/login"))
                    .andExpect(status().isServiceUnavailable())
                    .andExpect(jsonPath("$.error.code").value("GITHUB_OAUTH_NOT_CONFIGURED"));

            mockMvc.perform(get("/v1/auth/github/session"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.authenticated").value(false));

            String roomId = RoomIds.generate();
            String ownerToken = OwnerTokens.generate();
            roomStore.put(new Room(roomId, RoomMode.PAIR, "teach_interview", null, OwnerTokens.hash(ownerToken)));
            String hostSess = UUID.randomUUID().toString();
            roomService.join(roomId, hostSess, "Host", ownerToken);

            mockMvc.perform(post("/v1/rooms/" + roomId + "/import")
                            .header("X-Session-Id", hostSess)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"owner\":\"octocat\",\"repo\":\"Hello-World\",\"path\":\"main.py\"}"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.content").value(SAMPLE_CODE));

            fileBehavior.set("not_found");
            mockMvc.perform(post("/v1/rooms/" + roomId + "/import")
                            .header("X-Session-Id", hostSess)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"owner\":\"octocat\",\"repo\":\"Hello-World\",\"path\":\"missing.py\"}"))
                    .andExpect(status().isNotFound());

            for (ILoggingEvent ev : appender.list) {
                String msg = ev.getFormattedMessage();
                assertThat(msg).doesNotContain(MOCK_TOKEN);
                assertThat(msg).doesNotContain("mock-client-secret");
                assertThat(msg).doesNotContain("octocat");
                assertThat(msg).doesNotContain("Hello-World");
                assertThat(msg).doesNotContain("hello from github");
            }
        } finally {
            githubLogger.detachAppender(appender);
        }
    }

    private static String extractQueryParam(String fullUrl, String key) {
        String query = URI.create(fullUrl).getRawQuery();
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0 && pair.substring(0, eq).equals(key)) {
                return pair.substring(eq + 1);
            }
        }
        return null;
    }

    private final class FakeHttpClient extends HttpClient {
        @Override
        @SuppressWarnings("unchecked")
        public <T> HttpResponse<T> send(HttpRequest request, HttpResponse.BodyHandler<T> handler) throws IOException {
            outboundCalls.incrementAndGet();
            lastRequest.set(request);
            String path = request.uri().getPath();

            if ("/login/oauth/access_token".equals(path)) {
                return (HttpResponse<T>) response(request, 200,
                        "{\"access_token\":\"" + MOCK_TOKEN + "\",\"token_type\":\"bearer\"}", Map.of());
            }
            if ("/user".equals(path)) {
                return (HttpResponse<T>) response(request, 200,
                        "{\"login\":\"octocat\",\"avatar_url\":\"https://avatars.example/u/1\"}", Map.of());
            }
            if (path.startsWith("/repos/")) {
                String mode = fileBehavior.get();
                if ("not_found".equals(mode)) {
                    return (HttpResponse<T>) response(request, 404, "{\"message\":\"Not Found\"}", Map.of());
                }
                if ("too_large".equals(mode)) {
                    String b64 = Base64.getEncoder().encodeToString("x".repeat(300).getBytes(StandardCharsets.UTF_8));
                    return (HttpResponse<T>) response(request, 200,
                            "{\"type\":\"file\",\"size\":300,\"encoding\":\"base64\",\"content\":\"" + b64 + "\"}", Map.of());
                }
                if ("rate_limit".equals(mode)) {
                    return (HttpResponse<T>) response(request, 403,
                            "{\"message\":\"API rate limit exceeded\"}",
                            Map.of("X-RateLimit-Remaining", List.of("0"), "Retry-After", List.of("42")));
                }
                if ("timeout".equals(mode)) {
                    throw new HttpTimeoutException("timed out");
                }
                String b64 = Base64.getEncoder().encodeToString(SAMPLE_CODE.getBytes(StandardCharsets.UTF_8));
                return (HttpResponse<T>) response(request, 200,
                        "{\"type\":\"file\",\"size\":" + SAMPLE_CODE.length()
                                + ",\"encoding\":\"base64\",\"content\":\"" + b64 + "\"}", Map.of());
            }
            throw new AssertionError("Unexpected outbound URI: " + request.uri());
        }

        private static HttpResponse<String> response(
                HttpRequest req, int status, String body, Map<String, List<String>> headers) {
            return new HttpResponse<>() {
                @Override public int statusCode() { return status; }
                @Override public HttpRequest request() { return req; }
                @Override public Optional<HttpResponse<String>> previousResponse() { return Optional.empty(); }
                @Override public HttpHeaders headers() { return HttpHeaders.of(headers, (k, v) -> true); }
                @Override public String body() { return body; }
                @Override public Optional<SSLSession> sslSession() { return Optional.empty(); }
                @Override public URI uri() { return req.uri(); }
                @Override public Version version() { return Version.HTTP_1_1; }
            };
        }

        @Override public Optional<CookieHandler> cookieHandler() { return Optional.empty(); }
        @Override public Optional<Duration> connectTimeout() { return Optional.empty(); }
        @Override public Redirect followRedirects() { return Redirect.NEVER; }
        @Override public Optional<ProxySelector> proxy() { return Optional.empty(); }
        @Override public SSLContext sslContext() { return null; }
        @Override public SSLParameters sslParameters() { return null; }
        @Override public Optional<Authenticator> authenticator() { return Optional.empty(); }
        @Override public Version version() { return Version.HTTP_1_1; }
        @Override public Optional<Executor> executor() { return Optional.empty(); }
        @Override public <T> CompletableFuture<HttpResponse<T>> sendAsync(HttpRequest r, HttpResponse.BodyHandler<T> h) {
            throw new UnsupportedOperationException();
        }
        @Override public <T> CompletableFuture<HttpResponse<T>> sendAsync(
                HttpRequest r, HttpResponse.BodyHandler<T> h, HttpResponse.PushPromiseHandler<T> p) {
            throw new UnsupportedOperationException();
        }
    }
}

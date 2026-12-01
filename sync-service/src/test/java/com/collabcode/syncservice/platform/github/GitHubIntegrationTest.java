package com.collabcode.syncservice.platform.github;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.collabcode.syncservice.module.ModuleRecord;
import com.collabcode.syncservice.module.ModuleService;
import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.Role;
import com.collabcode.syncservice.room.RoomService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Full Spring Boot integration tests for US-29 optional GitHub login and public
 * repository import against a local mocked GitHub HTTP server.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class GitHubIntegrationTest {

    private static final String MOCK_CLIENT_ID = "test-github-client-id";
    private static final String MOCK_CLIENT_SECRET = "test-github-client-secret";
    private static final String MOCK_ACCESS_TOKEN = "mock-oauth-token-never-expose";
    private static final String MOCK_USERNAME = "octocat";
    private static final String MOCK_FILE_CONTENT = "def solve(n):\n    return n * 2\n";

    private static HttpServer mockGitHub;
    private static int mockPort;
    private static final AtomicReference<String> nextFileMode = new AtomicReference<>("ok");
    private static final AtomicReference<String> lastAuthHeader = new AtomicReference<>();
    private static final AtomicInteger githubApiCalls = new AtomicInteger();

    static {
        try {
            mockGitHub = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            mockPort = mockGitHub.getAddress().getPort();

            mockGitHub.createContext("/login/oauth/access_token", exchange -> {
                String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                if (body.contains("\"code\":\"valid-code\"")) {
                    writeJson(exchange, 200,
                            "{\"access_token\":\"" + MOCK_ACCESS_TOKEN + "\",\"token_type\":\"bearer\",\"scope\":\"read:user,user:email\"}");
                } else {
                    writeJson(exchange, 200, "{\"error\":\"bad_verification_code\"}");
                }
            });

            mockGitHub.createContext("/user", exchange -> {
                String auth = exchange.getRequestHeaders().getFirst("Authorization");
                if (!("Bearer " + MOCK_ACCESS_TOKEN).equals(auth)) {
                    writeJson(exchange, 401, "{\"message\":\"Bad credentials\"}");
                    return;
                }
                writeJson(exchange, 200,
                        "{\"login\":\"" + MOCK_USERNAME + "\",\"avatar_url\":\"https://avatars.example/u/1\"}");
            });

            mockGitHub.createContext("/repos/", exchange -> {
                githubApiCalls.incrementAndGet();
                lastAuthHeader.set(exchange.getRequestHeaders().getFirst("Authorization"));

                String mode = nextFileMode.get();
                switch (mode) {
                    case "private_or_missing" ->
                            writeJson(exchange, 404, "{\"message\":\"Not Found\"}");
                    case "too_large" -> {
                        String big = "x".repeat(300);
                        String b64 = Base64.getEncoder().encodeToString(big.getBytes(StandardCharsets.UTF_8));
                        writeJson(exchange, 200,
                                "{\"type\":\"file\",\"size\":300,\"encoding\":\"base64\",\"content\":\"" + b64 + "\"}");
                    }
                    case "rate_limited" -> {
                        exchange.getResponseHeaders().add("X-RateLimit-Remaining", "0");
                        exchange.getResponseHeaders().add("Retry-After", "45");
                        writeJson(exchange, 403, "{\"message\":\"API rate limit exceeded\"}");
                    }
                    case "timeout" -> {
                        try {
                            Thread.sleep(1_200L);
                        } catch (InterruptedException ignored) {
                            Thread.currentThread().interrupt();
                        }
                        writeJson(exchange, 200, "{\"type\":\"file\",\"size\":0,\"encoding\":\"base64\",\"content\":\"\"}");
                    }
                    default -> {
                        String b64 = Base64.getEncoder().encodeToString(MOCK_FILE_CONTENT.getBytes(StandardCharsets.UTF_8));
                        writeJson(exchange, 200,
                                "{\"type\":\"file\",\"size\":" + MOCK_FILE_CONTENT.length()
                                        + ",\"encoding\":\"base64\",\"content\":\"" + b64 + "\"}");
                    }
                }
            });

            mockGitHub.start();
        } catch (IOException e) {
            throw new RuntimeException(e);
        }
    }

    @DynamicPropertySource
    static void registerProps(DynamicPropertyRegistry registry) {
        String base = "http://127.0.0.1:" + mockPort;
        registry.add("app.github.client-id", () -> MOCK_CLIENT_ID);
        registry.add("app.github.client-secret", () -> MOCK_CLIENT_SECRET);
        registry.add("app.github.oauth-base-url", () -> base);
        registry.add("app.github.api-base-url", () -> base);
        registry.add("app.github.import-max-file-bytes", () -> "200");
        registry.add("app.github.import-timeout-ms", () -> "600");
        registry.add("app.github.import-rate-limit-per-minute", () -> "50");
    }

    @AfterAll
    static void stopMock() {
        if (mockGitHub != null) {
            mockGitHub.stop(0);
        }
    }

    @Autowired
    private TestRestTemplate rest;

    @Autowired
    private RoomService roomService;

    @Autowired
    private ModuleService moduleService;

    @LocalServerPort
    private int port;

    private final ObjectMapper om = new ObjectMapper();

    @BeforeEach
    void resetState() {
        nextFileMode.set("ok");
        lastAuthHeader.set(null);
        githubApiCalls.set(0);
    }

    @Test
    void oauthLoginCallbackSessionAndLogoutLifecycle_withLogHygiene() throws Exception {
        Logger githubLogger = (Logger) LoggerFactory.getLogger("com.collabcode.syncservice.platform.github");
        ListAppender<ILoggingEvent> logAppender = new ListAppender<>();
        logAppender.start();
        githubLogger.addAppender(logAppender);

        try {
            // 1. Unauthenticated session returns false cleanly
            ResponseEntity<String> unauth = rest.getForEntity(url("/v1/auth/github/session"), String.class);
            assertThat(unauth.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(om.readTree(unauth.getBody()).get("authenticated").asBoolean()).isFalse();

            // 2. Login URL requests exact scopes read:user and user:email
            ResponseEntity<String> loginResp = rest.getForEntity(url("/v1/auth/github/login"), String.class);
            assertThat(loginResp.getStatusCode()).isEqualTo(HttpStatus.OK);
            String authUrl = om.readTree(loginResp.getBody()).get("authorization_url").asText();
            assertThat(authUrl).contains("client_id=" + MOCK_CLIENT_ID);
            assertThat(authUrl).contains("scope=read%3Auser%20user%3Aemail");
            assertThat(authUrl).doesNotContain("repo");
            assertThat(authUrl).doesNotContain("write");

            String stateCookie = extractCookie(loginResp.getHeaders().get(HttpHeaders.SET_COOKIE), "OAUTH_STATE");
            assertThat(stateCookie).isNotBlank();
            String stateParam = extractQueryParam(authUrl, "state");

            // 3. Wrong state is refused (400 INVALID_STATE)
            HttpHeaders badHeaders = new HttpHeaders();
            badHeaders.add(HttpHeaders.COOKIE, "OAUTH_STATE=" + stateCookie);
            ResponseEntity<String> badStateResp = rest.exchange(
                    url("/v1/auth/github/callback?code=valid-code&state=wrong-state"),
                    HttpMethod.GET, new HttpEntity<>(badHeaders), String.class);
            assertThat(badStateResp.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
            assertThat(om.readTree(badStateResp.getBody()).get("error").get("code").asText()).isEqualTo("INVALID_STATE");

            // 4. Valid state + cookie succeeds, sets HttpOnly SESSION cookie, never returns token
            HttpHeaders cbHeaders = new HttpHeaders();
            cbHeaders.add(HttpHeaders.COOKIE, "OAUTH_STATE=" + stateCookie);
            ResponseEntity<String> cbResp = rest.exchange(
                    url("/v1/auth/github/callback?code=valid-code&state=" + stateParam),
                    HttpMethod.GET, new HttpEntity<>(cbHeaders), String.class);
            assertThat(cbResp.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(cbResp.getBody()).doesNotContain(MOCK_ACCESS_TOKEN);
            JsonNode cbJson = om.readTree(cbResp.getBody());
            assertThat(cbJson.get("authenticated").asBoolean()).isTrue();
            assertThat(cbJson.get("github_username").asText()).isEqualTo(MOCK_USERNAME);

            List<String> setCookies = cbResp.getHeaders().get(HttpHeaders.SET_COOKIE);
            String sessionCookie = extractCookie(setCookies, "SESSION");
            assertThat(sessionCookie).isNotBlank();
            assertThat(String.join(";", setCookies)).contains("HttpOnly");

            // 5. Querying session returns authenticated user
            HttpHeaders sessHeaders = new HttpHeaders();
            sessHeaders.add(HttpHeaders.COOKIE, "SESSION=" + sessionCookie);
            ResponseEntity<String> sessResp = rest.exchange(
                    url("/v1/auth/github/session"),
                    HttpMethod.GET, new HttpEntity<>(sessHeaders), String.class);
            assertThat(sessResp.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(om.readTree(sessResp.getBody()).get("authenticated").asBoolean()).isTrue();
            assertThat(sessResp.getBody()).doesNotContain(MOCK_ACCESS_TOKEN);

            // 6. Authenticated import passes Bearer token to GitHub without exposing it
            CreatedRoom pairRoom = createPairRoom();
            HttpHeaders importHeaders = new HttpHeaders();
            importHeaders.setContentType(MediaType.APPLICATION_JSON);
            importHeaders.add("X-Session-Id", pairRoom.hostSessionId);
            importHeaders.add(HttpHeaders.COOKIE, "SESSION=" + sessionCookie);
            ResponseEntity<String> importResp = rest.postForEntity(
                    url("/v1/rooms/" + pairRoom.roomId + "/import"),
                    new HttpEntity<>("{\"url\":\"https://github.com/octocat/Hello-World/blob/main/solve.py\"}", importHeaders),
                    String.class);
            assertThat(importResp.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(lastAuthHeader.get()).isEqualTo("Bearer " + MOCK_ACCESS_TOKEN);
            assertThat(om.readTree(importResp.getBody()).get("content").asText()).isEqualTo(MOCK_FILE_CONTENT);

            // 7. Logout drops session immediately
            ResponseEntity<String> logoutResp = rest.exchange(
                    url("/v1/auth/github/logout"),
                    HttpMethod.POST, new HttpEntity<>(sessHeaders), String.class);
            assertThat(logoutResp.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(om.readTree(logoutResp.getBody()).get("authenticated").asBoolean()).isFalse();

            ResponseEntity<String> afterLogout = rest.exchange(
                    url("/v1/auth/github/session"),
                    HttpMethod.GET, new HttpEntity<>(sessHeaders), String.class);
            assertThat(om.readTree(afterLogout.getBody()).get("authenticated").asBoolean()).isFalse();

            // 8. Verify no secret, token, username, repo name, or file text was logged (NFR8.2)
            for (ILoggingEvent event : logAppender.list) {
                String msg = event.getFormattedMessage();
                assertThat(msg).doesNotContain(MOCK_ACCESS_TOKEN);
                assertThat(msg).doesNotContain(MOCK_CLIENT_SECRET);
                assertThat(msg).doesNotContain(MOCK_USERNAME);
                assertThat(msg).doesNotContain("Hello-World");
                assertThat(msg).doesNotContain("def solve");
            }
        } finally {
            githubLogger.detachAppender(logAppender);
        }
    }

    @Test
    void importSucceedsWithoutLoginAndRejectsNonGitHubUrlWithoutOutboundRequest() throws Exception {
        AtomicInteger evilCalls = new AtomicInteger();
        HttpServer evilServer = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        evilServer.createContext("/", ex -> {
            evilCalls.incrementAndGet();
            writeJson(ex, 200, "{\"secret\":\"leak\"}");
        });
        evilServer.start();

        try {
            CreatedRoom room = createPairRoom();
            HttpHeaders headers = new HttpHeaders();
            headers.setContentType(MediaType.APPLICATION_JSON);
            headers.add("X-Session-Id", room.hostSessionId);

            // SSRF target must be refused with 422 and zero requests made to it
            String evilUrl = "http://127.0.0.1:" + evilServer.getAddress().getPort() + "/secret";
            ResponseEntity<String> ssrfResp = rest.postForEntity(
                    url("/v1/rooms/" + room.roomId + "/import"),
                    new HttpEntity<>("{\"url\":\"" + evilUrl + "\"}", headers),
                    String.class);
            assertThat(ssrfResp.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_ENTITY);
            assertThat(om.readTree(ssrfResp.getBody()).get("error").get("code").asText()).isEqualTo("INVALID_REQUEST");
            assertThat(evilCalls.get()).isZero();
            assertThat(githubApiCalls.get()).isZero();

            // Normal unauthenticated public import succeeds (FR14 / FR10.1)
            ResponseEntity<String> okResp = rest.postForEntity(
                    url("/v1/rooms/" + room.roomId + "/import"),
                    new HttpEntity<>("{\"owner\":\"octocat\",\"repo\":\"Hello-World\",\"path\":\"solve.py\",\"ref\":\"main\"}", headers),
                    String.class);
            assertThat(okResp.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(lastAuthHeader.get()).isNull();
            assertThat(om.readTree(okResp.getBody()).get("content").asText()).isEqualTo(MOCK_FILE_CONTENT);
        } finally {
            evilServer.stop(0);
        }
    }

    @Test
    void importMapsPrivateRepoOversizedRateLimitAndTimeoutToContractErrors() throws Exception {
        CreatedRoom room = createPairRoom();
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        headers.add("X-Session-Id", room.hostSessionId);
        String body = "{\"url\":\"https://github.com/octocat/Hello-World/blob/main/solve.py\"}";

        nextFileMode.set("private_or_missing");
        ResponseEntity<String> notFound = rest.postForEntity(
                url("/v1/rooms/" + room.roomId + "/import"), new HttpEntity<>(body, headers), String.class);
        assertThat(notFound.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(om.readTree(notFound.getBody()).get("error").get("code").asText()).isEqualTo("REPOSITORY_NOT_FOUND");

        nextFileMode.set("too_large");
        ResponseEntity<String> tooLarge = rest.postForEntity(
                url("/v1/rooms/" + room.roomId + "/import"), new HttpEntity<>(body, headers), String.class);
        assertThat(tooLarge.getStatusCode()).isEqualTo(HttpStatus.PAYLOAD_TOO_LARGE);
        assertThat(om.readTree(tooLarge.getBody()).get("error").get("code").asText()).isEqualTo("FILE_TOO_LARGE");

        nextFileMode.set("rate_limited");
        ResponseEntity<String> rateLimited = rest.postForEntity(
                url("/v1/rooms/" + room.roomId + "/import"), new HttpEntity<>(body, headers), String.class);
        assertThat(rateLimited.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        JsonNode rlErr = om.readTree(rateLimited.getBody()).get("error");
        assertThat(rlErr.get("code").asText()).isEqualTo("RATE_LIMITED");
        assertThat(rlErr.get("retry_after_seconds").asInt()).isEqualTo(45);

        nextFileMode.set("timeout");
        ResponseEntity<String> timedOut = rest.postForEntity(
                url("/v1/rooms/" + room.roomId + "/import"), new HttpEntity<>(body, headers), String.class);
        assertThat(timedOut.getStatusCode()).isEqualTo(HttpStatus.GATEWAY_TIMEOUT);
        assertThat(om.readTree(timedOut.getBody()).get("error").get("code").asText()).isEqualTo("GATEWAY_TIMEOUT");
    }

    @Test
    void serverEnforcesWritePermissionsForObserverPairAndOpenModules() throws Exception {
        // Pair room: Participant without edit access and Observer are refused on server (NFR13)
        CreatedRoom pairRoom = createPairRoom();
        String guestSession = UUID.randomUUID().toString();
        Member guest = roomService.join(pairRoom.roomId, guestSession, "Guest", null).getMember();
        assertThat(guest.isCanEdit()).isFalse();

        HttpHeaders guestHeaders = new HttpHeaders();
        guestHeaders.setContentType(MediaType.APPLICATION_JSON);
        guestHeaders.add("X-Session-Id", guestSession);
        String importPayload = "{\"url\":\"https://github.com/octocat/Hello-World/blob/main/solve.py\"}";

        ResponseEntity<String> deniedPair = rest.postForEntity(
                url("/v1/rooms/" + pairRoom.roomId + "/import"),
                new HttpEntity<>(importPayload, guestHeaders), String.class);
        assertThat(deniedPair.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(om.readTree(deniedPair.getBody()).get("error").get("code").asText()).isEqualTo("NOT_MODULE_WRITER");
        assertThat(githubApiCalls.get()).isZero();

        // Grant edit access in Pair mode -> succeeds
        roomService.setEditAccess(pairRoom.roomId, guest.getMemberId(), true);
        ResponseEntity<String> allowedPair = rest.postForEntity(
                url("/v1/rooms/" + pairRoom.roomId + "/import"),
                new HttpEntity<>(importPayload, guestHeaders), String.class);
        assertThat(allowedPair.getStatusCode()).isEqualTo(HttpStatus.OK);

        // Demote to Observer -> refused
        roomService.changeRole(pairRoom.roomId, guest.getMemberId(), Role.OBSERVER);
        ResponseEntity<String> observerDenied = rest.postForEntity(
                url("/v1/rooms/" + pairRoom.roomId + "/import"),
                new HttpEntity<>(importPayload, guestHeaders), String.class);
        assertThat(observerDenied.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);

        // Open room: must have write access to target module
        CreatedRoom openRoom = createOpenRoom();
        Member openHost = roomService.findMemberBySession(openRoom.roomId, openRoom.hostSessionId);
        ModuleRecord mod = moduleService.createApprovedModule(openRoom.roomId, openHost, "main.py");
        String partSession = UUID.randomUUID().toString();
        Member part = roomService.join(openRoom.roomId, partSession, "Participant", null).getMember();

        HttpHeaders partHeaders = new HttpHeaders();
        partHeaders.setContentType(MediaType.APPLICATION_JSON);
        partHeaders.add("X-Session-Id", partSession);
        String openPayload = "{\"url\":\"https://github.com/octocat/Hello-World/blob/main/solve.py\",\"module_id\":\""
                + mod.moduleId() + "\"}";

        ResponseEntity<String> deniedOpen = rest.postForEntity(
                url("/v1/rooms/" + openRoom.roomId + "/import"),
                new HttpEntity<>(openPayload, partHeaders), String.class);
        assertThat(deniedOpen.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);

        moduleService.grantWriteAccess(openRoom.roomId, mod.moduleId(), openHost, openRoom.ownerToken, part.getMemberId());
        ResponseEntity<String> allowedOpen = rest.postForEntity(
                url("/v1/rooms/" + openRoom.roomId + "/import"),
                new HttpEntity<>(openPayload, partHeaders), String.class);
        assertThat(allowedOpen.getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    private record CreatedRoom(String roomId, String ownerToken, String hostSessionId) {}

    private CreatedRoom createPairRoom() throws Exception {
        return createRoom("{\"mode\":\"pair\",\"preset\":\"teach_interview\"}");
    }

    private CreatedRoom createOpenRoom() throws Exception {
        return createRoom("{\"mode\":\"open\",\"language\":\"python\"}");
    }

    private CreatedRoom createRoom(String json) throws Exception {
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        ResponseEntity<String> resp = rest.postForEntity(
                url("/v1/rooms"), new HttpEntity<>(json, headers), String.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        JsonNode root = om.readTree(resp.getBody());
        String roomId = root.get("room_id").asText();
        String ownerToken = root.get("owner_token").asText();
        String hostSessionId = UUID.randomUUID().toString();
        roomService.join(roomId, hostSessionId, "Host", ownerToken);
        return new CreatedRoom(roomId, ownerToken, hostSessionId);
    }

    private String url(String path) {
        return "http://localhost:" + port + path;
    }

    private static String extractCookie(List<String> setCookieHeaders, String name) {
        if (setCookieHeaders == null) {
            return null;
        }
        String prefix = name + "=";
        for (String header : setCookieHeaders) {
            if (header.startsWith(prefix)) {
                int semi = header.indexOf(';');
                return semi > 0 ? header.substring(prefix.length(), semi) : header.substring(prefix.length());
            }
        }
        return null;
    }

    private static String extractQueryParam(String fullUrl, String key) {
        String query = URI.create(fullUrl).getRawQuery();
        if (query == null) {
            return null;
        }
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0 && pair.substring(0, eq).equals(key)) {
                return pair.substring(eq + 1);
            }
        }
        return null;
    }

    private static void writeJson(com.sun.net.httpserver.HttpExchange exchange, int status, String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = exchange.getResponseBody()) {
            os.write(bytes);
        }
    }
}

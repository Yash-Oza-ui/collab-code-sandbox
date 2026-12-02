package com.collabcode.syncservice.platform.github;

import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.CookieValue;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Optional GitHub OAuth endpoints (US-29, V2.26, FR10.1, NFR10, NFR8.2).
 *
 * <p>Nothing requires login (FR14). Access tokens remain strictly in server memory
 * and are never returned to the client or written to logs.
 */
@RestController
@RequestMapping("/v1/auth/github")
public class GitHubAuthController {

    public static final String SESSION_COOKIE_NAME = "SESSION";
    public static final String STATE_COOKIE_NAME = "OAUTH_STATE";

    private final GitHubProperties properties;
    private final GitHubSessionStore sessionStore;
    private final GitHubApiClient apiClient;

    public GitHubAuthController(
            GitHubProperties properties,
            GitHubSessionStore sessionStore,
            GitHubApiClient apiClient) {
        this.properties = properties;
        this.sessionStore = sessionStore;
        this.apiClient = apiClient;
    }

    /**
     * Initiates GitHub OAuth authorization flow with {@code read:user user:email} scopes
     * and sets an HttpOnly state-binding cookie for CSRF verification.
     */
    @GetMapping("/login")
    public ResponseEntity<?> login() {
        if (!properties.isOAuthConfigured()) {
            return GitHubApiException.errorResponse(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "GITHUB_OAUTH_NOT_CONFIGURED",
                    "GitHub login is not configured on this server.",
                    null);
        }

        GitHubSessionStore.PendingState pending = sessionStore.createPendingState();
        String authorizationUrl = apiClient.buildAuthorizationUrl(pending.state());

        long stateMaxAge = Math.max(60L, properties.getStateTtlSeconds());
        ResponseCookie stateCookie = ResponseCookie.from(STATE_COOKIE_NAME, pending.bindingToken())
                .httpOnly(true)
                .sameSite("Lax")
                .path("/")
                .maxAge(stateMaxAge)
                .build();

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("authorization_url", authorizationUrl);

        return ResponseEntity.ok()
                .header(HttpHeaders.SET_COOKIE, stateCookie.toString())
                .body(body);
    }

    /**
     * Handles the OAuth callback, checks anti-CSRF state, exchanges code for token,
     * creates a server-side session, and sets an HttpOnly SESSION cookie.
     */
    @GetMapping("/callback")
    public ResponseEntity<?> callback(
            @RequestParam(value = "code", required = false) String code,
            @RequestParam(value = "state", required = false) String state,
            @RequestParam(value = "error", required = false) String oauthError,
            @CookieValue(value = STATE_COOKIE_NAME, required = false) String stateCookie) {

        ResponseCookie clearStateCookie = clearCookie(STATE_COOKIE_NAME);

        if (!sessionStore.consumePendingState(state, stateCookie)) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                    .header(HttpHeaders.SET_COOKIE, clearStateCookie.toString())
                    .body(GitHubApiException.errorResponse(
                            HttpStatus.BAD_REQUEST,
                            "INVALID_STATE",
                            "Invalid or expired OAuth state.",
                            null).getBody());
        }

        if (oauthError != null && !oauthError.isBlank()) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED)
                    .header(HttpHeaders.SET_COOKIE, clearStateCookie.toString())
                    .body(GitHubApiException.errorResponse(
                            HttpStatus.UNAUTHORIZED,
                            "AUTHENTICATION_FAILED",
                            "GitHub authentication was cancelled or denied.",
                            null).getBody());
        }

        if (code == null || code.isBlank()) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED)
                    .header(HttpHeaders.SET_COOKIE, clearStateCookie.toString())
                    .body(GitHubApiException.errorResponse(
                            HttpStatus.UNAUTHORIZED,
                            "AUTHENTICATION_FAILED",
                            "Missing GitHub authorization code.",
                            null).getBody());
        }

        if (!properties.isOAuthConfigured()) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .header(HttpHeaders.SET_COOKIE, clearStateCookie.toString())
                    .body(GitHubApiException.errorResponse(
                            HttpStatus.SERVICE_UNAVAILABLE,
                            "GITHUB_OAUTH_NOT_CONFIGURED",
                            "GitHub login is not configured on this server.",
                            null).getBody());
        }

        try {
            String accessToken = apiClient.exchangeCodeForToken(code.trim(), state.trim());
            GitHubApiClient.GitHubUserProfile profile = apiClient.fetchUserProfile(accessToken);
            GitHubSessionStore.GitHubSession session = sessionStore.createSession(
                    accessToken, profile.login(), profile.avatarUrl());

            long sessionMaxAge = Math.max(60L, properties.getSessionTtlSeconds());
            ResponseCookie sessionCookie = ResponseCookie.from(SESSION_COOKIE_NAME, session.sessionId())
                    .httpOnly(true)
                    .sameSite("Lax")
                    .path("/")
                    .maxAge(sessionMaxAge)
                    .build();

            return ResponseEntity.ok()
                    .header(HttpHeaders.SET_COOKIE, clearStateCookie.toString())
                    .header(HttpHeaders.SET_COOKIE, sessionCookie.toString())
                    .body(sessionBody(true, session.githubUsername(), session.avatarUrl()));
        } catch (GitHubApiException e) {
            return ResponseEntity.status(e.getStatus())
                    .header(HttpHeaders.SET_COOKIE, clearStateCookie.toString())
                    .body(e.toResponseEntity().getBody());
        }
    }

    /**
     * Returns current optional GitHub session state without exposing any token.
     */
    @GetMapping("/session")
    public ResponseEntity<Map<String, Object>> session(
            @CookieValue(value = SESSION_COOKIE_NAME, required = false) String sessionCookie) {
        GitHubSessionStore.GitHubSession session = sessionStore.getSession(sessionCookie);
        if (session == null) {
            return ResponseEntity.ok(sessionBody(false, null, null));
        }
        return ResponseEntity.ok(sessionBody(true, session.githubUsername(), session.avatarUrl()));
    }

    /**
     * Clears the server session, drops the stored GitHub token, and expires the cookie.
     */
    @PostMapping("/logout")
    public ResponseEntity<Map<String, Object>> logout(
            @CookieValue(value = SESSION_COOKIE_NAME, required = false) String sessionCookie) {
        sessionStore.invalidateSession(sessionCookie);
        ResponseCookie clearSession = clearCookie(SESSION_COOKIE_NAME);
        return ResponseEntity.ok()
                .header(HttpHeaders.SET_COOKIE, clearSession.toString())
                .body(sessionBody(false, null, null));
    }

    private static Map<String, Object> sessionBody(boolean authenticated, String username, String avatarUrl) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("authenticated", authenticated);
        body.put("github_username", username);
        body.put("avatar_url", avatarUrl);
        return body;
    }

    private static ResponseCookie clearCookie(String name) {
        return ResponseCookie.from(name, "")
                .httpOnly(true)
                .sameSite("Lax")
                .path("/")
                .maxAge(0)
                .build();
    }
}

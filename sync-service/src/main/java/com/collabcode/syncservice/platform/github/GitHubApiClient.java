package com.collabcode.syncservice.platform.github;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpHeaders;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * HTTP client for GitHub OAuth token exchange, profile lookup, and public
 * repository file fetch (US-29, CR05, NFR8.2).
 *
 * <p>Never follows redirects (SSRF defense), builds target URLs strictly from
 * configured base URLs and validated coordinates, and never logs tokens,
 * usernames, repository names, or file contents.
 */
@Component
public class GitHubApiClient {

    private static final Logger log = LoggerFactory.getLogger(GitHubApiClient.class);
    private static final String OAUTH_SCOPES = "read:user user:email";

    private final GitHubProperties properties;
    private final ObjectMapper objectMapper;
    private final HttpClient httpClient;

    @Autowired
    public GitHubApiClient(GitHubProperties properties) {
        this(properties, HttpClient.newBuilder()
                .followRedirects(HttpClient.Redirect.NEVER)
                .connectTimeout(Duration.ofMillis(Math.max(500, properties.getImportTimeoutMs())))
                .build());
    }

    GitHubApiClient(GitHubProperties properties, HttpClient httpClient) {
        this.properties = properties;
        this.objectMapper = new ObjectMapper();
        this.httpClient = httpClient;
    }

    public record GitHubUserProfile(String login, String avatarUrl) {
        @Override
        public String toString() {
            return "GitHubUserProfile[redacted]";
        }
    }

    public record FetchedFile(
            String owner,
            String repo,
            String path,
            String ref,
            long byteSize,
            String content) {
        @Override
        public String toString() {
            return "FetchedFile[redacted]";
        }
    }

    /**
     * Constructs the GitHub OAuth authorization URL requesting exclusively
     * {@code read:user} and {@code user:email} scopes (FR10.1).
     */
    public String buildAuthorizationUrl(String state) {
        StringBuilder sb = new StringBuilder();
        sb.append(properties.getOauthBaseUrl())
                .append("/login/oauth/authorize")
                .append("?client_id=").append(encode(properties.getClientId()))
                .append("&scope=").append(encode(OAUTH_SCOPES))
                .append("&state=").append(encode(state));
        if (properties.getRedirectUri() != null && !properties.getRedirectUri().isBlank()) {
            sb.append("&redirect_uri=").append(encode(properties.getRedirectUri()));
        }
        return sb.toString();
    }

    /**
     * Exchanges the OAuth authorization code for a GitHub access token.
     */
    public String exchangeCodeForToken(String code, String state) {
        Map<String, String> payload = new LinkedHashMap<>();
        payload.put("client_id", properties.getClientId());
        payload.put("client_secret", properties.getClientSecret());
        payload.put("code", code);
        payload.put("state", state);
        if (properties.getRedirectUri() != null && !properties.getRedirectUri().isBlank()) {
            payload.put("redirect_uri", properties.getRedirectUri());
        }

        String jsonBody;
        try {
            jsonBody = objectMapper.writeValueAsString(payload);
        } catch (IOException e) {
            throw new GitHubApiException(HttpStatus.INTERNAL_SERVER_ERROR, "INTERNAL_ERROR",
                    "Failed to encode OAuth token request.");
        }

        HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create(properties.getOauthBaseUrl() + "/login/oauth/access_token"))
                .timeout(requestTimeout())
                .header("Accept", "application/json")
                .header("Content-Type", "application/json")
                .header("User-Agent", "collab-code-sandbox")
                .POST(HttpRequest.BodyPublishers.ofString(jsonBody, StandardCharsets.UTF_8))
                .build();

        HttpResponse<String> response = send(request);
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            log.warn("GitHub OAuth token exchange failed with status {}", response.statusCode());
            throw new GitHubApiException(HttpStatus.UNAUTHORIZED, "AUTHENTICATION_FAILED",
                    "GitHub authentication failed.");
        }

        try {
            JsonNode root = objectMapper.readTree(response.body());
            if (root.hasNonNull("error")) {
                throw new GitHubApiException(HttpStatus.UNAUTHORIZED, "AUTHENTICATION_FAILED",
                        "GitHub authentication failed.");
            }
            String accessToken = root.path("access_token").asText("");
            if (accessToken.isBlank()) {
                throw new GitHubApiException(HttpStatus.UNAUTHORIZED, "AUTHENTICATION_FAILED",
                        "GitHub authentication failed.");
            }
            return accessToken;
        } catch (GitHubApiException e) {
            throw e;
        } catch (IOException e) {
            throw new GitHubApiException(HttpStatus.BAD_GATEWAY, "GITHUB_UNAVAILABLE",
                    "Invalid response from GitHub OAuth service.");
        }
    }

    /**
     * Fetches the authenticated user's public login and avatar URL from GitHub.
     */
    public GitHubUserProfile fetchUserProfile(String accessToken) {
        HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create(properties.getApiBaseUrl() + "/user"))
                .timeout(requestTimeout())
                .header("Accept", "application/vnd.github+json")
                .header("Authorization", "Bearer " + accessToken)
                .header("User-Agent", "collab-code-sandbox")
                .GET()
                .build();

        HttpResponse<String> response = send(request);
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            log.warn("GitHub user profile fetch failed with status {}", response.statusCode());
            throw new GitHubApiException(HttpStatus.UNAUTHORIZED, "AUTHENTICATION_FAILED",
                    "Failed to retrieve GitHub user profile.");
        }

        try {
            JsonNode root = objectMapper.readTree(response.body());
            String login = root.path("login").asText("");
            if (login.isBlank()) {
                throw new GitHubApiException(HttpStatus.UNAUTHORIZED, "AUTHENTICATION_FAILED",
                        "Failed to retrieve GitHub username.");
            }
            String avatarUrl = root.hasNonNull("avatar_url") ? root.get("avatar_url").asText() : null;
            return new GitHubUserProfile(login, avatarUrl);
        } catch (GitHubApiException e) {
            throw e;
        } catch (IOException e) {
            throw new GitHubApiException(HttpStatus.BAD_GATEWAY, "GITHUB_UNAVAILABLE",
                    "Invalid response from GitHub user API.");
        }
    }

    /**
     * Fetches a public file's text via {@code /repos/{owner}/{repo}/contents/{path}}.
     */
    public FetchedFile fetchPublicFile(GitHubRepoCoordinates coords, String optionalAccessToken) {
        String apiUrl = buildContentsUrl(coords);
        HttpRequest.Builder builder = HttpRequest.newBuilder()
                .uri(URI.create(apiUrl))
                .timeout(requestTimeout())
                .header("Accept", "application/vnd.github+json")
                .header("X-GitHub-Api-Version", "2022-11-28")
                .header("User-Agent", "collab-code-sandbox")
                .GET();
        if (optionalAccessToken != null && !optionalAccessToken.isBlank()) {
            builder.header("Authorization", "Bearer " + optionalAccessToken);
        }

        HttpResponse<String> response = send(builder.build());
        int status = response.statusCode();

        if (status == 200) {
            return parseFileResponse(coords, response.body());
        }
        if (status == 429 || isRateLimited403(status, response.headers(), response.body())) {
            int retryAfter = parseRetryAfterSeconds(response.headers());
            throw new GitHubApiException(
                    HttpStatus.TOO_MANY_REQUESTS,
                    "RATE_LIMITED",
                    "GitHub API rate limit exceeded. Please sign in with GitHub for higher rate limits or try again later.",
                    retryAfter);
        }
        if (status == 403 && isTooLarge403(response.body())) {
            long maxBytes = properties.getImportMaxFileBytes();
            throw new GitHubApiException(
                    HttpStatus.PAYLOAD_TOO_LARGE,
                    "FILE_TOO_LARGE",
                    "File size exceeds the maximum allowed import size (" + maxBytes + " bytes).");
        }
        if (status == 404 || status == 403 || status == 401) {
            throw new GitHubApiException(
                    HttpStatus.NOT_FOUND,
                    "REPOSITORY_NOT_FOUND",
                    "Repository or file not found on GitHub. Note: private repositories are not supported.");
        }

        log.warn("GitHub contents API returned unexpected status {}", status);
        throw new GitHubApiException(
                HttpStatus.BAD_GATEWAY,
                "GITHUB_UNAVAILABLE",
                "Unable to fetch file from GitHub at this time.");
    }

    private FetchedFile parseFileResponse(GitHubRepoCoordinates coords, String body) {
        JsonNode root;
        try {
            root = objectMapper.readTree(body);
        } catch (IOException e) {
            throw new GitHubApiException(HttpStatus.BAD_GATEWAY, "GITHUB_UNAVAILABLE",
                    "Invalid JSON returned by GitHub API.");
        }

        if (root.isArray() || !"file".equals(root.path("type").asText())) {
            throw new GitHubApiException(HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_REQUEST",
                    "Target path must point to a file, not a directory.");
        }

        long maxBytes = properties.getImportMaxFileBytes();
        long reportedSize = root.path("size").asLong(-1L);
        if (reportedSize > maxBytes) {
            throw new GitHubApiException(
                    HttpStatus.PAYLOAD_TOO_LARGE,
                    "FILE_TOO_LARGE",
                    "File size (" + reportedSize + " bytes) exceeds the maximum allowed import size (" + maxBytes + " bytes).");
        }

        String encoding = root.path("encoding").asText("");
        String rawContent = root.hasNonNull("content") ? root.get("content").asText() : null;
        if (rawContent == null) {
            throw new GitHubApiException(HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_REQUEST",
                    "GitHub response did not contain inline file content.");
        }

        byte[] decoded;
        if ("base64".equalsIgnoreCase(encoding)) {
            try {
                String compact = rawContent.replaceAll("\\s+", "");
                decoded = Base64.getDecoder().decode(compact);
            } catch (IllegalArgumentException e) {
                throw new GitHubApiException(HttpStatus.BAD_GATEWAY, "GITHUB_UNAVAILABLE",
                        "Failed to decode file content returned by GitHub.");
            }
        } else if (encoding.isBlank() || "utf-8".equalsIgnoreCase(encoding) || "utf8".equalsIgnoreCase(encoding)) {
            decoded = rawContent.getBytes(StandardCharsets.UTF_8);
        } else {
            throw new GitHubApiException(HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_REQUEST",
                    "Unsupported file content encoding from GitHub.");
        }

        if (decoded.length > maxBytes) {
            throw new GitHubApiException(
                    HttpStatus.PAYLOAD_TOO_LARGE,
                    "FILE_TOO_LARGE",
                    "File size (" + decoded.length + " bytes) exceeds the maximum allowed import size (" + maxBytes + " bytes).");
        }

        String text = new String(decoded, StandardCharsets.UTF_8);
        return new FetchedFile(
                coords.owner(),
                coords.repo(),
                coords.path(),
                coords.ref(),
                decoded.length,
                text);
    }

    private String buildContentsUrl(GitHubRepoCoordinates coords) {
        StringBuilder sb = new StringBuilder();
        sb.append(properties.getApiBaseUrl())
                .append("/repos/")
                .append(encode(coords.owner()))
                .append('/')
                .append(encode(coords.repo()))
                .append("/contents/");
        String[] segments = coords.path().split("/");
        for (int i = 0; i < segments.length; i++) {
            if (i > 0) {
                sb.append('/');
            }
            sb.append(encode(segments[i]));
        }
        if (coords.ref() != null && !coords.ref().isBlank()) {
            sb.append("?ref=").append(encode(coords.ref()));
        }
        return sb.toString();
    }

    private HttpResponse<String> send(HttpRequest request) {
        try {
            return httpClient.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        } catch (HttpTimeoutException e) {
            throw new GitHubApiException(HttpStatus.GATEWAY_TIMEOUT, "GATEWAY_TIMEOUT",
                    "GitHub API request timed out.");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new GitHubApiException(HttpStatus.BAD_GATEWAY, "GITHUB_UNAVAILABLE",
                    "GitHub request was interrupted.");
        } catch (IOException e) {
            throw new GitHubApiException(HttpStatus.BAD_GATEWAY, "GITHUB_UNAVAILABLE",
                    "Unable to reach GitHub at this time.");
        }
    }

    private Duration requestTimeout() {
        return Duration.ofMillis(Math.max(500, properties.getImportTimeoutMs()));
    }

    private static boolean isRateLimited403(int status, HttpHeaders headers, String body) {
        if (status != 403) {
            return false;
        }
        if ("0".equals(headers.firstValue("X-RateLimit-Remaining").orElse(""))) {
            return true;
        }
        return body != null && body.toLowerCase(Locale.ROOT).contains("rate limit");
    }

    private static boolean isTooLarge403(String body) {
        return body != null && body.toLowerCase(Locale.ROOT).contains("too_large");
    }

    private static int parseRetryAfterSeconds(HttpHeaders headers) {
        String retryAfter = headers.firstValue("Retry-After").orElse(null);
        if (retryAfter != null) {
            try {
                int parsed = Integer.parseInt(retryAfter.trim());
                if (parsed > 0) {
                    return parsed;
                }
            } catch (NumberFormatException ignored) {
                // Fallback below
            }
        }
        String reset = headers.firstValue("X-RateLimit-Reset").orElse(null);
        if (reset != null) {
            try {
                long epochSeconds = Long.parseLong(reset.trim());
                long diff = epochSeconds - Instant.now().getEpochSecond();
                if (diff > 0) {
                    return (int) Math.min(diff, 3600L);
                }
            } catch (NumberFormatException ignored) {
                // Fallback below
            }
        }
        return 60;
    }

    private static String encode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
    }
}

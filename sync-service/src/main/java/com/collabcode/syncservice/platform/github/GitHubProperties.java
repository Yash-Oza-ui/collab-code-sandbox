package com.collabcode.syncservice.platform.github;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

/**
 * Configuration properties for optional GitHub OAuth and public repository import
 * (US-29, FR10.1, FR10.2, DR3, NFR10).
 */
@Component
@ConfigurationProperties(prefix = "app.github")
public class GitHubProperties {

    private String clientId = "";
    private String clientSecret = "";
    private long importMaxFileBytes = 1_048_576L;
    private int importTimeoutMs = 5_000;
    private int importRateLimitPerMinute = 10;
    private String oauthBaseUrl = "https://github.com";
    private String apiBaseUrl = "https://api.github.com";
    private String redirectUri = "";
    private long sessionTtlSeconds = 86_400L;
    private long stateTtlSeconds = 600L;

    public String getClientId() {
        return clientId;
    }

    public void setClientId(String clientId) {
        this.clientId = clientId != null ? clientId.trim() : "";
    }

    public String getClientSecret() {
        return clientSecret;
    }

    public void setClientSecret(String clientSecret) {
        this.clientSecret = clientSecret != null ? clientSecret.trim() : "";
    }

    public long getImportMaxFileBytes() {
        return importMaxFileBytes;
    }

    public void setImportMaxFileBytes(long importMaxFileBytes) {
        this.importMaxFileBytes = importMaxFileBytes;
    }

    public int getImportTimeoutMs() {
        return importTimeoutMs;
    }

    public void setImportTimeoutMs(int importTimeoutMs) {
        this.importTimeoutMs = importTimeoutMs;
    }

    public int getImportRateLimitPerMinute() {
        return importRateLimitPerMinute;
    }

    public void setImportRateLimitPerMinute(int importRateLimitPerMinute) {
        this.importRateLimitPerMinute = importRateLimitPerMinute;
    }

    public String getOauthBaseUrl() {
        return oauthBaseUrl;
    }

    public void setOauthBaseUrl(String oauthBaseUrl) {
        this.oauthBaseUrl = stripTrailingSlash(oauthBaseUrl, "https://github.com");
    }

    public String getApiBaseUrl() {
        return apiBaseUrl;
    }

    public void setApiBaseUrl(String apiBaseUrl) {
        this.apiBaseUrl = stripTrailingSlash(apiBaseUrl, "https://api.github.com");
    }

    public String getRedirectUri() {
        return redirectUri;
    }

    public void setRedirectUri(String redirectUri) {
        this.redirectUri = redirectUri != null ? redirectUri.trim() : "";
    }

    public long getSessionTtlSeconds() {
        return sessionTtlSeconds;
    }

    public void setSessionTtlSeconds(long sessionTtlSeconds) {
        this.sessionTtlSeconds = sessionTtlSeconds;
    }

    public long getStateTtlSeconds() {
        return stateTtlSeconds;
    }

    public void setStateTtlSeconds(long stateTtlSeconds) {
        this.stateTtlSeconds = stateTtlSeconds;
    }

    public boolean isOAuthConfigured() {
        return clientId != null && !clientId.isBlank()
                && clientSecret != null && !clientSecret.isBlank();
    }

    private static String stripTrailingSlash(String value, String fallback) {
        if (value == null || value.isBlank()) {
            return fallback;
        }
        String trimmed = value.trim();
        while (trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        return trimmed;
    }
}

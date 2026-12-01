package com.collabcode.syncservice.platform.github;

import org.springframework.http.HttpStatus;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Parses and strictly validates public GitHub repository coordinates (US-29, CR05).
 *
 * <p>Prevents SSRF by accepting only {@code github.com} (or {@code raw.githubusercontent.com})
 * file URLs or validated {@code (owner, repo, path, ref)} coordinates. The caller uses
 * only the parsed components to construct an outbound request to {@code api.github.com}
 * and never fetches any client-supplied URL directly.
 */
public record GitHubRepoCoordinates(String owner, String repo, String path, String ref) {

    private static final Pattern OWNER_PATTERN =
            Pattern.compile("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$");
    private static final Pattern REPO_PATTERN =
            Pattern.compile("^[A-Za-z0-9._-]{1,100}$");
    private static final Set<String> ALLOWED_GITHUB_HOSTS =
            Set.of("github.com", "www.github.com");
    private static final String RAW_GITHUB_HOST = "raw.githubusercontent.com";

    /**
     * Parses either a public GitHub file URL or explicit coordinates.
     *
     * @throws GitHubApiException HTTP 422 INVALID_REQUEST on malformed input or non-GitHub hosts
     */
    public static GitHubRepoCoordinates parse(
            String url,
            String owner,
            String repo,
            String path,
            String ref) {
        if (url != null && !url.isBlank()) {
            return parseFromUrl(url.trim());
        }
        return validateCoordinates(owner, repo, path, ref);
    }

    private static GitHubRepoCoordinates parseFromUrl(String rawUrl) {
        URI uri;
        try {
            uri = new URI(rawUrl);
        } catch (URISyntaxException e) {
            throw invalid("Invalid GitHub URL.");
        }

        String scheme = uri.getScheme();
        if (scheme == null || !"https".equalsIgnoreCase(scheme)) {
            throw invalid("Only HTTPS github.com URLs are supported.");
        }
        if (uri.getUserInfo() != null || uri.getPort() != -1) {
            throw invalid("URL must not contain credentials or custom ports.");
        }
        String host = uri.getHost();
        if (host == null) {
            throw invalid("Only public github.com URLs are supported.");
        }
        String lowerHost = host.toLowerCase(Locale.ROOT);
        if (!ALLOWED_GITHUB_HOSTS.contains(lowerHost) && !RAW_GITHUB_HOST.equals(lowerHost)) {
            throw invalid("Only public github.com URLs are supported.");
        }

        String rawPath = uri.getRawPath();
        if (rawPath == null || rawPath.isBlank()
                || rawPath.contains("\\")
                || containsEncodedTraversal(rawPath)) {
            throw invalid("Invalid GitHub file path in URL.");
        }

        List<String> segments = splitCleanSegments(uri.getPath());
        if (RAW_GITHUB_HOST.equals(lowerHost)) {
            if (segments.size() < 4) {
                throw invalid("GitHub URL must point to a repository file.");
            }
            String parsedOwner = segments.get(0);
            String parsedRepo = segments.get(1);
            String parsedRef = segments.get(2);
            String parsedPath = String.join("/", segments.subList(3, segments.size()));
            return validateCoordinates(parsedOwner, parsedRepo, parsedPath, parsedRef);
        }

        // Standard GitHub file URL: https://github.com/{owner}/{repo}/blob/{ref}/{path...}
        if (segments.size() < 5) {
            throw invalid("GitHub URL must point to a file (e.g. https://github.com/owner/repo/blob/main/file.py).");
        }
        String kind = segments.get(2);
        if (!"blob".equals(kind) && !"raw".equals(kind)) {
            throw invalid("GitHub URL must reference a file (/blob/ or /raw/).");
        }
        String parsedOwner = segments.get(0);
        String parsedRepo = segments.get(1);
        String parsedRef = segments.get(3);
        String parsedPath = String.join("/", segments.subList(4, segments.size()));
        return validateCoordinates(parsedOwner, parsedRepo, parsedPath, parsedRef);
    }

    private static GitHubRepoCoordinates validateCoordinates(
            String owner,
            String repo,
            String path,
            String ref) {
        String cleanOwner = trimToNull(owner);
        String cleanRepo = trimToNull(repo);
        String cleanPath = trimLeadingSlashes(trimToNull(path));
        String cleanRef = trimToNull(ref);

        if (cleanOwner == null || !OWNER_PATTERN.matcher(cleanOwner).matches()) {
            throw invalid("Field 'owner' is missing or invalid.");
        }
        if (cleanRepo == null
                || !REPO_PATTERN.matcher(cleanRepo).matches()
                || ".".equals(cleanRepo)
                || "..".equals(cleanRepo)
                || cleanRepo.contains("..")) {
            throw invalid("Field 'repo' is missing or invalid.");
        }
        if (cleanPath == null
                || cleanPath.length() > 1024
                || cleanPath.contains("\\")
                || cleanPath.contains("?")
                || cleanPath.contains("#")
                || hasControlOrNull(cleanPath)) {
            throw invalid("Field 'path' is missing or invalid.");
        }
        List<String> pathSegments = splitCleanSegments(cleanPath);
        if (pathSegments.isEmpty()) {
            throw invalid("Field 'path' is missing or invalid.");
        }
        String normalizedPath = String.join("/", pathSegments);

        if (cleanRef != null) {
            if (cleanRef.length() > 256
                    || cleanRef.startsWith("/")
                    || cleanRef.contains("..")
                    || cleanRef.contains("\\")
                    || cleanRef.contains("?")
                    || cleanRef.contains("#")
                    || cleanRef.contains("@")
                    || hasWhitespaceOrControl(cleanRef)) {
                throw invalid("Field 'ref' is invalid.");
            }
        }

        return new GitHubRepoCoordinates(cleanOwner, cleanRepo, normalizedPath, cleanRef);
    }

    private static List<String> splitCleanSegments(String path) {
        if (path == null) {
            return List.of();
        }
        String trimmed = trimLeadingSlashes(path);
        if (trimmed.isEmpty()) {
            return List.of();
        }
        String[] parts = trimmed.split("/", -1);
        List<String> result = new ArrayList<>(parts.length);
        for (String part : parts) {
            if (part.isEmpty() || ".".equals(part) || "..".equals(part)) {
                throw invalid("Path contains invalid segments.");
            }
            result.add(part);
        }
        return result;
    }

    private static boolean containsEncodedTraversal(String rawPath) {
        String lower = rawPath.toLowerCase(Locale.ROOT);
        return lower.contains("%2e") || lower.contains("%5c") || lower.contains("%00");
    }

    private static boolean hasControlOrNull(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c < 0x20 || c == 0x7F) {
                return true;
            }
        }
        return false;
    }

    private static boolean hasWhitespaceOrControl(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (Character.isWhitespace(c) || c < 0x20 || c == 0x7F) {
                return true;
            }
        }
        return false;
    }

    private static String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static String trimLeadingSlashes(String value) {
        if (value == null) {
            return null;
        }
        int idx = 0;
        while (idx < value.length() && value.charAt(idx) == '/') {
            idx++;
        }
        return value.substring(idx);
    }

    private static GitHubApiException invalid(String message) {
        return new GitHubApiException(HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_REQUEST", message);
    }
}

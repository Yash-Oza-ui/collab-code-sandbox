package com.collabcode.syncservice.platform.github;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class GitHubRepoCoordinatesTest {

    @Test
    void parsesStandardGitHubBlobUrl() {
        GitHubRepoCoordinates coords = GitHubRepoCoordinates.parse(
                "https://github.com/octocat/Hello-World/blob/main/src/main.py",
                null, null, null, null);

        assertThat(coords.owner()).isEqualTo("octocat");
        assertThat(coords.repo()).isEqualTo("Hello-World");
        assertThat(coords.ref()).isEqualTo("main");
        assertThat(coords.path()).isEqualTo("src/main.py");
    }

    @Test
    void parsesRawGitHubContentUrl() {
        GitHubRepoCoordinates coords = GitHubRepoCoordinates.parse(
                "https://raw.githubusercontent.com/octocat/Hello-World/v1.0/README.md",
                null, null, null, null);

        assertThat(coords.owner()).isEqualTo("octocat");
        assertThat(coords.repo()).isEqualTo("Hello-World");
        assertThat(coords.ref()).isEqualTo("v1.0");
        assertThat(coords.path()).isEqualTo("README.md");
    }

    @Test
    void parsesExplicitCoordinatesWithOptionalRef() {
        GitHubRepoCoordinates coords = GitHubRepoCoordinates.parse(
                null, "octocat", "Hello-World", "/src/app.py", null);

        assertThat(coords.owner()).isEqualTo("octocat");
        assertThat(coords.repo()).isEqualTo("Hello-World");
        assertThat(coords.path()).isEqualTo("src/app.py");
        assertThat(coords.ref()).isNull();
    }

    @Test
    void rejectsNonGitHubHostsAndSsrfUrls() {
        String[] badUrls = {
                "https://evil.com/octocat/Hello-World/blob/main/a.py",
                "https://github.com.evil.com/octocat/Hello-World/blob/main/a.py",
                "http://127.0.0.1:8082/internal/secret",
                "http://169.254.169.254/latest/meta-data/",
                "https://localhost/octocat/repo/blob/main/a.py",
                "http://github.com/octocat/Hello-World/blob/main/a.py",
                "file:///etc/passwd",
                "https://github.com@evil.com/octocat/Hello-World/blob/main/a.py",
                "https://github.com:8443/octocat/Hello-World/blob/main/a.py"
        };

        for (String url : badUrls) {
            assertThatThrownBy(() -> GitHubRepoCoordinates.parse(url, null, null, null, null))
                    .isInstanceOf(GitHubApiException.class)
                    .satisfies(ex -> assertThat(((GitHubApiException) ex).getStatus())
                            .isEqualTo(HttpStatus.UNPROCESSABLE_ENTITY));
        }
    }

    @Test
    void rejectsPathTraversalInUrlOrCoordinates() {
        assertThatThrownBy(() -> GitHubRepoCoordinates.parse(
                "https://github.com/octocat/Hello-World/blob/main/../secret.txt",
                null, null, null, null))
                .isInstanceOf(GitHubApiException.class);

        assertThatThrownBy(() -> GitHubRepoCoordinates.parse(
                "https://github.com/octocat/Hello-World/blob/main/%2e%2e/secret.txt",
                null, null, null, null))
                .isInstanceOf(GitHubApiException.class);

        assertThatThrownBy(() -> GitHubRepoCoordinates.parse(
                null, "octocat", "..", "main.py", "main"))
                .isInstanceOf(GitHubApiException.class);

        assertThatThrownBy(() -> GitHubRepoCoordinates.parse(
                null, "octocat", "Hello-World", "src/../secret.py", "main"))
                .isInstanceOf(GitHubApiException.class);
    }
}

package com.collabcode.syncservice.platform.github;

import com.collabcode.syncservice.module.ModuleRecord;
import com.collabcode.syncservice.module.ModuleService;
import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.Role;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.room.RoomMode;
import com.collabcode.syncservice.room.RoomService;
import com.collabcode.syncservice.room.RoomStore;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.CookieValue;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Public GitHub repository import endpoint (US-29, V2.26, FR10.2, CR05, NFR13).
 *
 * <p>Lives in {@code sync-service} outside the execution sandbox (CR05), verifies
 * room membership and write permissions on the server (NFR13), prevents SSRF via
 * strict {@code github.com} parsing, and returns pure text data without storing or
 * executing imported code.
 */
@RestController
@RequestMapping("/v1")
public class GitHubImportController {

    private final RoomStore roomStore;
    private final RoomService roomService;
    private final ModuleService moduleService;
    private final GitHubSessionStore sessionStore;
    private final GitHubImportRateLimiter rateLimiter;
    private final GitHubApiClient apiClient;

    public GitHubImportController(
            RoomStore roomStore,
            RoomService roomService,
            ModuleService moduleService,
            GitHubSessionStore sessionStore,
            GitHubImportRateLimiter rateLimiter,
            GitHubApiClient apiClient) {
        this.roomStore = roomStore;
        this.roomService = roomService;
        this.moduleService = moduleService;
        this.sessionStore = sessionStore;
        this.rateLimiter = rateLimiter;
        this.apiClient = apiClient;
    }

    @PostMapping("/rooms/{roomId}/import")
    public ResponseEntity<?> importPublicFile(
            @PathVariable String roomId,
            @RequestHeader(value = "X-Session-Id", required = false) String sessionId,
            @CookieValue(value = GitHubAuthController.SESSION_COOKIE_NAME, required = false) String sessionCookie,
            @RequestBody(required = false) Map<String, Object> body) {

        Room room = roomStore.get(roomId);
        if (room == null) {
            return GitHubApiException.errorResponse(
                    HttpStatus.NOT_FOUND, "ROOM_NOT_FOUND", "Room not found.", null);
        }
        if (room.isClosed()) {
            return GitHubApiException.errorResponse(
                    HttpStatus.GONE, "ROOM_CLOSED", "Room has closed.", null);
        }
        if (sessionId == null || sessionId.isBlank()) {
            return GitHubApiException.errorResponse(
                    HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_REQUEST",
                    "Header 'X-Session-Id' is required.", null);
        }

        Member member = roomService.findMemberBySession(roomId, sessionId);
        if (member == null) {
            return GitHubApiException.errorResponse(
                    HttpStatus.NOT_FOUND, "SESSION_NOT_FOUND",
                    "Session has not joined the room.", null);
        }

        String moduleId = body == null ? null : stringField(body, "module_id");
        ResponseEntity<Map<String, Object>> permissionError = checkWritePermission(room, member, moduleId);
        if (permissionError != null) {
            return permissionError;
        }

        if (body == null) {
            return GitHubApiException.errorResponse(
                    HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_REQUEST",
                    "Request body is required.", null);
        }

        try {
            String url = stringField(body, "url");
            String owner = stringField(body, "owner");
            String repo = stringField(body, "repo");
            if (repo == null) {
                repo = stringField(body, "repository");
            }
            String path = stringField(body, "path");
            String ref = stringField(body, "ref");

            GitHubRepoCoordinates coords = GitHubRepoCoordinates.parse(url, owner, repo, path, ref);
            rateLimiter.checkAndConsume(roomId);

            GitHubSessionStore.GitHubSession authSession = sessionStore.getSession(sessionCookie);
            String accessToken = authSession != null ? authSession.accessToken() : null;

            GitHubApiClient.FetchedFile file = apiClient.fetchPublicFile(coords, accessToken);

            Map<String, Object> response = new LinkedHashMap<>();
            response.put("owner", file.owner());
            response.put("repo", file.repo());
            response.put("path", file.path());
            response.put("ref", file.ref());
            response.put("byte_size", file.byteSize());
            response.put("content", file.content());
            return ResponseEntity.ok(response);
        } catch (GitHubApiException e) {
            return e.toResponseEntity();
        }
    }

    private ResponseEntity<Map<String, Object>> checkWritePermission(Room room, Member member, String moduleId) {
        if (member.getRole() == Role.OBSERVER) {
            return GitHubApiException.errorResponse(
                    HttpStatus.FORBIDDEN, "NOT_MODULE_WRITER",
                    "Observers cannot import code.", null);
        }

        if (room.getMode() == RoomMode.PAIR) {
            if (!member.isCanEdit()) {
                return GitHubApiException.errorResponse(
                        HttpStatus.FORBIDDEN, "NOT_MODULE_WRITER",
                        "You do not have edit access in this room.", null);
            }
            return null;
        }

        // Open mode: check specific module write access if module_id is given,
        // or ensure caller can write to at least one approved module if workspace has modules.
        if (moduleId != null && !moduleId.isBlank()) {
            ModuleRecord module = moduleService.find(room.getRoomId(), moduleId);
            if (module == null || module.pending()) {
                return GitHubApiException.errorResponse(
                        HttpStatus.NOT_FOUND, "MODULE_NOT_FOUND",
                        "Module not found.", null);
            }
            if (!moduleService.canEdit(room.getRoomId(), moduleId, member)) {
                return GitHubApiException.errorResponse(
                        HttpStatus.FORBIDDEN, "NOT_MODULE_WRITER",
                        "You do not have write access to this module.", null);
            }
            return null;
        }

        List<ModuleRecord> approved = moduleService.getApprovedModules(room.getRoomId());
        if (!approved.isEmpty() && approved.stream().noneMatch(m -> m.canEdit(member.getMemberId()))) {
            return GitHubApiException.errorResponse(
                    HttpStatus.FORBIDDEN, "NOT_MODULE_WRITER",
                    "You do not have write access to any module in this room.", null);
        }
        return null;
    }

    private static String stringField(Map<String, Object> body, String key) {
        Object value = body.get(key);
        return value instanceof String s ? s : null;
    }
}

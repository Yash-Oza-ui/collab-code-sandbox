package com.collabcode.execution.lookup;

import com.collabcode.execution.snapshot.MemberInfo;
import com.collabcode.execution.snapshot.SnapshotModule;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
import org.springframework.web.util.UriComponentsBuilder;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Real HTTP workspace module lookup calling sync-service internal endpoint (US-51, US-48).
 * Asks: GET {SYNC_SERVICE_INTERNAL_URL}/internal/rooms/{roomId}/modules
 */
@Component
@Profile("!stub-permissions")
public class HttpWorkspaceModuleLookup implements WorkspaceModuleLookup {

    private static final Logger log = LoggerFactory.getLogger(HttpWorkspaceModuleLookup.class);

    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(3);
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(5);

    private final ObjectMapper objectMapper;
    private final String internalUrl;
    private final String internalToken;
    private final HttpClient httpClient;

    @Autowired
    public HttpWorkspaceModuleLookup(
            ObjectMapper objectMapper,
            @Value("${app.sync-service.internal-url:http://localhost:8081}") String internalUrl,
            @Value("${app.sync-service.internal-token:}") String internalToken) {
        this.objectMapper = objectMapper;
        this.internalUrl = internalUrl;
        this.internalToken = internalToken == null ? "" : internalToken;
        this.httpClient = HttpClient.newBuilder().connectTimeout(CONNECT_TIMEOUT).build();
    }

    @Override
    public List<SnapshotModule> lookupModules(String roomId) {
        if (roomId == null || roomId.isBlank()) {
            return Collections.emptyList();
        }

        try {
            URI uri = UriComponentsBuilder.fromUriString(internalUrl)
                    .pathSegment("internal", "rooms", roomId, "modules")
                    .build()
                    .encode()
                    .toUri();

            HttpRequest request = HttpRequest.newBuilder()
                    .uri(uri)
                    .timeout(REQUEST_TIMEOUT)
                    .header("X-Internal-Token", internalToken)
                    .GET()
                    .build();

            HttpResponse<String> response = httpClient.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() == 200) {
                return parseModules(response.body());
            } else {
                log.warn("Workspace module lookup returned status {} for room {}", response.statusCode(), roomId);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            log.warn("Workspace module lookup interrupted for room {}", roomId);
        } catch (IOException | RuntimeException e) {
            log.warn("Workspace module lookup failed for room {}: {}", roomId, e.getMessage());
        }

        return Collections.emptyList();
    }

    private List<SnapshotModule> parseModules(String body) {
        List<SnapshotModule> result = new ArrayList<>();
        try {
            JsonNode root = objectMapper.readTree(body);
            JsonNode modulesNode = root.has("modules") ? root.get("modules") : root;
            if (modulesNode != null && modulesNode.isArray()) {
                for (JsonNode m : modulesNode) {
                    String modId = m.hasNonNull("module_id") ? m.get("module_id").asText() : "";
                    String name = m.hasNonNull("name") ? m.get("name").asText() : "";
                    int version = m.hasNonNull("version") ? m.get("version").asInt() : 0;

                    MemberInfo owner = null;
                    if (m.hasNonNull("owner") && m.get("owner").isObject()) {
                        JsonNode o = m.get("owner");
                        owner = new MemberInfo(
                                o.hasNonNull("member_id") ? o.get("member_id").asText() : "",
                                o.hasNonNull("display_name") ? o.get("display_name").asText() : ""
                        );
                    }

                    MemberInfo lastSavedBy = null;
                    if (m.hasNonNull("last_saved_by") && m.get("last_saved_by").isObject()) {
                        JsonNode s = m.get("last_saved_by");
                        lastSavedBy = new MemberInfo(
                                s.hasNonNull("member_id") ? s.get("member_id").asText() : "",
                                s.hasNonNull("display_name") ? s.get("display_name").asText() : ""
                        );
                    }

                    String savedAt = m.hasNonNull("saved_at") ? m.get("saved_at").asText() : null;

                    result.add(new SnapshotModule(modId, name, "", version, owner, lastSavedBy, savedAt));
                }
            }
        } catch (Exception e) {
            log.warn("Failed to parse workspace modules response: {}", e.getMessage());
        }
        return result;
    }
}

package com.collabcode.syncservice.persistence;

import com.collabcode.syncservice.module.ModuleRecord;
import com.collabcode.syncservice.module.ModuleService;
import com.collabcode.syncservice.room.RoomService;
import com.collabcode.syncservice.room.RoomStore;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.client.standard.StandardWebSocketClient;
import org.springframework.web.socket.handler.AbstractWebSocketHandler;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Write-through failures (D1): when the database refuses a change, the change is
 * not applied in memory, the client gets a clear error (HTTP 503
 * PERSISTENCE_UNAVAILABLE or WebSocket close 1011), and neither the application
 * log nor the database server log contains row values (NFR8.2).
 *
 * <p>The failures are real database refusals: a row written straight to the
 * database (and not to memory) makes the next write break a unique constraint.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"CLIENT_ORIGIN=*", "INTERNAL_API_TOKEN=persistence-failure-test"})
@ExtendWith(OutputCaptureExtension.class)
class PersistenceFailureTest {

    @LocalServerPort
    int port;

    @Autowired
    RoomService roomService;

    @Autowired
    RoomStore roomStore;

    @Autowired
    ModuleService moduleService;

    @Autowired
    JdbcTemplate jdbc;

    private final HttpClient http = HttpClient.newHttpClient();
    private final ObjectMapper om = new ObjectMapper();

    /** Creates an Open python room through the API; returns {room_id, owner_token}. */
    private String[] createOpenRoom() throws Exception {
        HttpResponse<String> res = http.send(HttpRequest.newBuilder()
                .uri(URI.create("http://localhost:" + port + "/v1/rooms"))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString("{\"mode\":\"open\",\"language\":\"python\"}"))
                .build(), HttpResponse.BodyHandlers.ofString());
        assertThat(res.statusCode()).isEqualTo(201);
        JsonNode body = om.readTree(res.body());
        return new String[]{body.get("room_id").asText(), body.get("owner_token").asText()};
    }

    private long roomPk(String roomId) {
        return jdbc.queryForObject("SELECT id FROM sync.room WHERE room_id = ?", Long.class, roomId);
    }

    /** An active member that exists only in the database, holding the name key {@code key}. */
    private void insertDatabaseOnlyMember(String roomId, String memberId, String name, String key) {
        jdbc.update("INSERT INTO sync.room_member (room_pk, member_id, session_id_hash, display_name, "
                        + "display_name_key, role, can_edit, can_run) VALUES (?, ?, ?, ?, ?, 'participant', true, true)",
                roomPk(roomId), memberId, "f".repeat(64), name, key);
    }

    @Test
    @DisplayName("Join refused by the database: member not added in memory; log names only the constraint")
    void joinNotAppliedWhenDatabaseRefuses(CapturedOutput output) throws Exception {
        String[] room = createOpenRoom();
        String session = UUID.randomUUID().toString();
        insertDatabaseOnlyMember(room[0], "m_dbonly0000a", "Quokka", "quokka");

        assertThatThrownBy(() -> roomService.join(room[0], session, "QUOKKA", null))
                .isInstanceOf(PersistenceUnavailableException.class)
                .hasMessage("PERSISTENCE_UNAVAILABLE: addMember")
                .hasNoCause();

        assertThat(roomStore.get(room[0]).getMembers()).isEmpty();
        assertThat(output.getOut() + output.getErr())
                .contains("Persistence operation addMember failed (constraint=ux_room_member_active_name)")
                .doesNotContain("QUOKKA")
                .doesNotContain("quokka")
                .doesNotContain(session);
    }

    @Test
    @DisplayName("REST change refused by the database: HTTP 503 PERSISTENCE_UNAVAILABLE and no module in memory")
    void restChangeReturns503(CapturedOutput output) throws Exception {
        String[] room = createOpenRoom();
        String hostSession = UUID.randomUUID().toString();
        String hostId = roomService.join(room[0], hostSession, "Hana", room[1]).getMember().getMemberId();
        jdbc.update("INSERT INTO sync.module (room_pk, module_id, name, owner_member_id, pending) "
                + "VALUES (?, 'mod_dbonly_wombat', 'wombat.py', ?, false)", roomPk(room[0]), hostId);

        HttpResponse<String> res = http.send(HttpRequest.newBuilder()
                .uri(URI.create("http://localhost:" + port + "/v1/rooms/" + room[0] + "/modules"))
                .header("Content-Type", "application/json")
                .header("X-Session-Id", hostSession)
                .header("X-Owner-Token", room[1])
                .POST(HttpRequest.BodyPublishers.ofString("{\"name\":\"wombat.py\"}"))
                .build(), HttpResponse.BodyHandlers.ofString());

        assertThat(res.statusCode()).isEqualTo(503);
        JsonNode error = om.readTree(res.body()).get("error");
        assertThat(error.get("code").asText()).isEqualTo("PERSISTENCE_UNAVAILABLE");
        assertThat(error.get("message").asText())
                .isEqualTo("The change could not be saved, so it was not applied. Try again.");
        assertThat(moduleService.listApproved(room[0])).extracting(ModuleRecord::name).doesNotContain("wombat.py");
        assertThat(output.getOut() + output.getErr())
                .contains("Persistence operation saveModules failed (constraint=module_room_name_key)")
                .doesNotContain("wombat")
                .doesNotContain(room[1]);
    }

    @Test
    @DisplayName("WebSocket join refused by the database: the socket closes with 1011")
    void webSocketJoinClosesWith1011() throws Exception {
        String[] room = createOpenRoom();
        insertDatabaseOnlyMember(room[0], "m_dbonly0000b", "Numbat", "numbat");
        CompletableFuture<CloseStatus> closed = new CompletableFuture<>();
        WebSocketSession socket = new StandardWebSocketClient().execute(new AbstractWebSocketHandler() {
            @Override
            public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
                closed.complete(status);
            }
        }, "ws://localhost:" + port + "/ws/rooms/" + room[0] + "?session_id=" + UUID.randomUUID())
                .get(5, TimeUnit.SECONDS);
        socket.sendMessage(new TextMessage("{\"type\":\"join\",\"display_name\":\"Numbat\"}"));

        assertThat(closed.get(5, TimeUnit.SECONDS).getCode()).isEqualTo(1011);
        assertThat(roomStore.get(room[0]).getMembers()).isEmpty();
    }
}

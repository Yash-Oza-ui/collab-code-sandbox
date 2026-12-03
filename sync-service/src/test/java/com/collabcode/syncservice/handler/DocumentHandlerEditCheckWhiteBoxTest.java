package com.collabcode.syncservice.handler;

import com.collabcode.syncservice.module.ModuleRecord;
import com.collabcode.syncservice.module.ModuleService;
import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.OwnerTokens;
import com.collabcode.syncservice.room.Role;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.room.RoomMode;
import com.collabcode.syncservice.room.RoomRegistry;
import com.collabcode.syncservice.room.RoomService;
import com.collabcode.syncservice.room.RoomStore;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.web.socket.BinaryMessage;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketMessage;
import org.springframework.web.socket.WebSocketSession;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.atLeast;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * White-box tests for the edit-permission check in
 * {@link DocumentHandler#handleBinaryMessage} (CR13, T-17 V2.12), lines 340-364.
 *
 * <p>Each test drives one path of the control-flow graph in
 * docs/testing/white-box-unit-testing.md (decisions D1-D5). The collaborators are the
 * real in-memory services; only the WebSocket sessions are Mockito mocks, so the test
 * can see which frames were relayed and which edit-rejected reason was sent.
 */
class DocumentHandlerEditCheckWhiteBoxTest {

    private static final String PAIR_ROOM = "Zq8-Lw2Ef6Th0Yx4Rn7JbA";
    private static final String OPEN_ROOM = "k3Yc1t9Qx7mBvA2nR0sLpQ";
    private static final String UNKNOWN_ROOM = "Uu1-Uu2Uu3Uu4Uu5Uu6Uu7";
    private static final String PAIR_DOC = "main";

    /** Yjs sync(0) + update(2): a document change. */
    private static final byte[] UPDATE = {0x00, 0x02, 0x05, 0x05};
    /** Yjs sync(0) + step-1(0): a read-only state-vector request. */
    private static final byte[] STEP1 = {0x00, 0x00, 0x05};

    private RoomStore roomStore;
    private RoomService roomService;
    private ModuleService moduleService;
    private RoomRegistry registry;

    private final Member pairHost = new Member("m_ph", "s_ph", "Host", Role.HOST, true, true);
    private final Member pairGuest = new Member("m_pg", "s_pg", "Guest", Role.PARTICIPANT, false, true);
    private final Member openOwner = new Member("m_oo", "s_oo", "Owner", Role.PARTICIPANT, false, true);
    private final Member openReader = new Member("m_or", "s_or", "Reader", Role.PARTICIPANT, false, true);
    private final Member openObserver = new Member("m_ob", "s_ob", "Watcher", Role.OBSERVER, false, false);

    private String openModuleId;

    @BeforeEach
    void setUp() {
        roomStore = new RoomStore();
        roomService = new RoomService(roomStore);
        moduleService = new ModuleService(roomStore);
        registry = new RoomRegistry();

        Room pair = new Room(PAIR_ROOM, RoomMode.PAIR, "teach_interview", null, OwnerTokens.hash("t1"));
        pair.getMembers().put(pairHost.getMemberId(), pairHost);
        pair.getMembers().put(pairGuest.getMemberId(), pairGuest);
        roomStore.put(pair);

        Room open = new Room(OPEN_ROOM, RoomMode.OPEN, null, "python", OwnerTokens.hash("t2"));
        open.getMembers().put(openOwner.getMemberId(), openOwner);
        open.getMembers().put(openReader.getMemberId(), openReader);
        open.getMembers().put(openObserver.getMemberId(), openObserver);
        roomStore.put(open);

        ModuleRecord module = moduleService.createModule(OPEN_ROOM, openOwner.getMemberId(), "main.py", false);
        openModuleId = module.moduleId();
    }

    private DocumentHandler handler(boolean editCheckDisabled) {
        return new DocumentHandler(roomStore, roomService, moduleService, registry, registry,
                new ObjectMapper(), editCheckDisabled);
    }

    private static WebSocketSession session(String id, String roomId, String docId, String sessionId) {
        WebSocketSession s = mock(WebSocketSession.class);
        Map<String, Object> attrs = new HashMap<>();
        if (roomId != null) attrs.put(DocumentHandler.ATTR_ROOM_ID, roomId);
        if (docId != null) attrs.put(DocumentHandler.ATTR_DOC_ID, docId);
        attrs.put(DocumentHandler.ATTR_SESSION_ID, sessionId);
        when(s.getId()).thenReturn(id);
        when(s.isOpen()).thenReturn(true);
        when(s.getAttributes()).thenReturn(attrs);
        return s;
    }

    /** Sender doc socket + its control socket + one peer on the same doc. */
    private record Sockets(WebSocketSession sender, WebSocketSession control, WebSocketSession peer) {}

    private Sockets connect(String roomId, String docId, String senderSession) {
        WebSocketSession sender = session("doc-sender", roomId, docId, senderSession);
        WebSocketSession control = session("ctl-sender", null, null, senderSession);
        WebSocketSession peer = session("doc-peer", roomId, docId, "s_peer");
        registry.add(roomId, sender);
        registry.add(roomId, control);
        registry.add(roomId, peer);
        return new Sockets(sender, control, peer);
    }

    private static List<String> textsSentTo(WebSocketSession s) throws Exception {
        ArgumentCaptor<WebSocketMessage<?>> captor = ArgumentCaptor.forClass(WebSocketMessage.class);
        verify(s, atLeast(0)).sendMessage(captor.capture());
        return captor.getAllValues().stream()
                .filter(m -> m instanceof TextMessage)
                .map(m -> ((TextMessage) m).getPayload())
                .toList();
    }

    private static void assertRejected(Sockets s, String reason) throws Exception {
        verify(s.peer(), never()).sendMessage(any(BinaryMessage.class));
        assertThat(textsSentTo(s.control()))
                .anySatisfy(json -> assertThat(json)
                        .contains("\"type\":\"edit-rejected\"")
                        .contains("\"reason\":\"" + reason + "\""));
    }

    private static void assertRelayed(Sockets s) throws Exception {
        verify(s.peer()).sendMessage(any(BinaryMessage.class));
        assertThat(textsSentTo(s.control())).noneMatch(json -> json.contains("edit-rejected"));
    }

    @Test
    @DisplayName("P1 D1=F (check disabled): a non-editor's update is relayed in the load-test profile")
    void editCheckDisabled_relaysUpdateFromNonEditor() throws Exception {
        Sockets s = connect(PAIR_ROOM, PAIR_DOC, pairGuest.getSessionId());
        handler(true).handleBinaryMessage(s.sender(), new BinaryMessage(UPDATE));
        assertRelayed(s);
    }

    @Test
    @DisplayName("P2 D1=F (not a change): a read-only step-1 frame from a non-editor is relayed")
    void readOnlyFrame_isNotChecked() throws Exception {
        Sockets s = connect(PAIR_ROOM, PAIR_DOC, pairGuest.getSessionId());
        handler(false).handleBinaryMessage(s.sender(), new BinaryMessage(STEP1));
        assertRelayed(s);
    }

    @Test
    @DisplayName("P3 D2=F, D3=F: Pair room member with canEdit=true is relayed")
    void pairEditor_isRelayed() throws Exception {
        Sockets s = connect(PAIR_ROOM, PAIR_DOC, pairHost.getSessionId());
        handler(false).handleBinaryMessage(s.sender(), new BinaryMessage(UPDATE));
        assertRelayed(s);
    }

    @Test
    @DisplayName("P4 D2=F, D3=T, D4=F, D5=F: Pair room member without edit access gets no_edit_access")
    void pairNonEditor_isRejectedWithNoEditAccess() throws Exception {
        Sockets s = connect(PAIR_ROOM, PAIR_DOC, pairGuest.getSessionId());
        handler(false).handleBinaryMessage(s.sender(), new BinaryMessage(UPDATE));
        assertRejected(s, "no_edit_access");
    }

    @Test
    @DisplayName("P5 D2=T, D3=F: Open room module owner is relayed")
    void openModuleWriter_isRelayed() throws Exception {
        Sockets s = connect(OPEN_ROOM, openModuleId, openOwner.getSessionId());
        handler(false).handleBinaryMessage(s.sender(), new BinaryMessage(UPDATE));
        assertRelayed(s);
    }

    @Test
    @DisplayName("P6 D2=T, D3=T, D4=F, D5=T: Open room participant who is not a writer gets not_module_writer")
    void openNonWriter_isRejectedWithNotModuleWriter() throws Exception {
        Sockets s = connect(OPEN_ROOM, openModuleId, openReader.getSessionId());
        handler(false).handleBinaryMessage(s.sender(), new BinaryMessage(UPDATE));
        assertRejected(s, "not_module_writer");
    }

    @Test
    @DisplayName("P7 D2=T, D3=T, D4=T: Open room observer gets observer")
    void openObserver_isRejectedWithObserver() throws Exception {
        Sockets s = connect(OPEN_ROOM, openModuleId, openObserver.getSessionId());
        handler(false).handleBinaryMessage(s.sender(), new BinaryMessage(UPDATE));
        assertRejected(s, "observer");
    }

    @Test
    @DisplayName("P8 room==null and member==null: an unknown room/session is rejected with no_edit_access")
    void unknownRoomAndSession_isRejectedWithNoEditAccess() throws Exception {
        Sockets s = connect(UNKNOWN_ROOM, PAIR_DOC, "s_nobody");
        handler(false).handleBinaryMessage(s.sender(), new BinaryMessage(UPDATE));
        assertRejected(s, "no_edit_access");
    }

    @Test
    @DisplayName("P9 Open room, session not on the roster (member==null): rejected with not_module_writer")
    void openRoomUnknownSession_isRejectedWithNotModuleWriter() throws Exception {
        Sockets s = connect(OPEN_ROOM, openModuleId, "s_nobody");
        handler(false).handleBinaryMessage(s.sender(), new BinaryMessage(UPDATE));
        assertRejected(s, "not_module_writer");
    }
}

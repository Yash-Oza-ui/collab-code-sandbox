package com.collabcode.syncservice.controller;

import com.collabcode.syncservice.audit.AuditLogService;
import com.collabcode.syncservice.handler.ControlHandler;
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
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Fast in-memory unit tests for {@link ModuleController} (US-39, FR20.1, DR4).
 */
class ModuleControllerUnitTest {

    private MockMvc mvc;
    private RoomStore roomStore;
    private RoomRegistry roomRegistry;
    private RoomService roomService;
    private ModuleService moduleService;
    private Member host;
    private Member guest;
    private final List<Map<String, Object>> broadcasts = new ArrayList<>();

    private static final String OPEN_ROOM_ID = "openRoom1234567890123";
    private static final String PAIR_ROOM_ID = "pairRoom1234567890123";
    private static final String OWNER_TOKEN = "secret-owner-token";

    private static final String HOST_SESSION = "11111111-1111-4111-8111-111111111111";
    private static final String GUEST_SESSION = "22222222-2222-4222-8222-222222222222";
    private static final String OBSERVER_SESSION = "33333333-3333-4333-8333-333333333333";

    @BeforeEach
    void setUp() {
        broadcasts.clear();
        roomStore = new RoomStore();
        roomRegistry = new RoomRegistry();
        roomService = new RoomService(roomStore);
        moduleService = new ModuleService(roomStore);

        Room openRoom = new Room(OPEN_ROOM_ID, RoomMode.OPEN, null, "python", OwnerTokens.hash(OWNER_TOKEN));
        roomStore.put(openRoom);

        Room pairRoom = new Room(PAIR_ROOM_ID, RoomMode.PAIR, "teach_interview", null, OwnerTokens.hash(OWNER_TOKEN));
        roomStore.put(pairRoom);

        // Join host and guest to open room
        roomService.join(OPEN_ROOM_ID, HOST_SESSION, "Host", OWNER_TOKEN);
        roomService.join(OPEN_ROOM_ID, GUEST_SESSION, "Guest", null);
        roomService.join(OPEN_ROOM_ID, OBSERVER_SESSION, "Observer", null);
        host = roomService.findMemberBySession(OPEN_ROOM_ID, HOST_SESSION);
        guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        com.collabcode.syncservice.room.Member obs = roomService.findMemberBySession(OPEN_ROOM_ID, OBSERVER_SESSION);
        obs.setRole(com.collabcode.syncservice.room.Role.OBSERVER);

        // Join host to pair room
        roomService.join(PAIR_ROOM_ID, HOST_SESSION, "Host", OWNER_TOKEN);

        ControlHandler stubControlHandler = new ControlHandler(roomStore, roomService, roomRegistry) {
            @Override
            public void broadcastModuleUpdated(String roomId, Map<String, Object> moduleUpdatedMsg) {
                broadcasts.add(moduleUpdatedMsg);
            }
        };

        ModuleController controller = new ModuleController(roomStore, roomService, moduleService, stubControlHandler);
        mvc = MockMvcBuilders.standaloneSetup(controller).build();
    }

    @Test
    @DisplayName("Host direct creation creates approved module (201 Created, pending=false) and broadcasts module-updated")
    void hostDirectCreate_returns201_andBroadcasts() throws Exception {
        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN)
                        .content("{\"name\":\"main.py\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.name").value("main.py"))
                .andExpect(jsonPath("$.pending").value(false))
                .andExpect(jsonPath("$.runnable").value(true))
                .andExpect(jsonPath("$.is_entry").value(false))
                .andExpect(jsonPath("$.version").value(0))
                .andExpect(jsonPath("$.module_id").isString());

        assertThat(broadcasts).hasSize(1);
        assertThat(broadcasts.get(0).get("type")).isEqualTo("module-updated");
        assertThat(broadcasts.get(0).get("name")).isEqualTo("main.py");
        assertThat(broadcasts.get(0).get("pending")).isEqualTo(false);
        assertThat(broadcasts.get(0).get("deleted")).isEqualTo(false);
    }

    @Test
    @DisplayName("Participant creation request without owner token returns 202 Accepted (pending=true)")
    void participantRequest_returns202() throws Exception {
        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", GUEST_SESSION)
                        .content("{\"name\":\"solver.py\"}"))
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.name").value("solver.py"))
                .andExpect(jsonPath("$.pending").value(true));

        assertThat(broadcasts).hasSize(1);
        assertThat(broadcasts.get(0).get("pending")).isEqualTo(true);
    }

    @Test
    @DisplayName("Host approval transitions pending module to active (200 OK) and broadcasts")
    void hostApprove_returns200() throws Exception {
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        ModuleRecord pending = moduleService.requestCreate(OPEN_ROOM_ID, guest, "solver.py");

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + pending.moduleId() + "/approve")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN)
                        .content("{}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.module_id").value(pending.moduleId()))
                .andExpect(jsonPath("$.pending").value(false));

        assertThat(broadcasts).hasSize(1);
        assertThat(broadcasts.get(0).get("module_id")).isEqualTo(pending.moduleId());
        assertThat(broadcasts.get(0).get("pending")).isEqualTo(false);
    }

    @Test
    @DisplayName("List modules returns approved modules and excludes pending ones")
    void listModules_returnsApprovedOnly() throws Exception {
        Member host = roomService.findMemberBySession(OPEN_ROOM_ID, HOST_SESSION);
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);

        moduleService.createApprovedModule(OPEN_ROOM_ID, host, "main.py");
        moduleService.requestCreate(OPEN_ROOM_ID, guest, "pending.py");

        mvc.perform(get("/v1/rooms/" + OPEN_ROOM_ID + "/modules")
                        .header("X-Session-Id", HOST_SESSION))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].name").value("main.py"))
                .andExpect(jsonPath("$[0].pending").value(false));
    }

    @Test
    @DisplayName("Wrong extension for room language returns 422 INVALID_REQUEST")
    void wrongExtension_returns422() throws Exception {
        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", HOST_SESSION)
                        .content("{\"name\":\"Main.java\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"))
                .andExpect(jsonPath("$.error.message").exists());
    }

    @Test
    @DisplayName("Duplicate name returns 409 NAME_TAKEN")
    void duplicateName_returns409() throws Exception {
        Member host = roomService.findMemberBySession(OPEN_ROOM_ID, HOST_SESSION);
        moduleService.createApprovedModule(OPEN_ROOM_ID, host, "main.py");

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", HOST_SESSION)
                        .content("{\"name\":\"main.py\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.error.code").value("NAME_TAKEN"));
    }

    @Test
    @DisplayName("Directory traversal characters in name return 422 INVALID_REQUEST")
    void directoryTraversal_returns422() throws Exception {
        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", HOST_SESSION)
                        .content("{\"name\":\"../evil.py\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));
    }

    @Test
    @DisplayName("Pair mode room refuses list, create, and approve with 422 INVALID_REQUEST")
    void pairModeRoom_refusesCalls() throws Exception {
        // List
        mvc.perform(get("/v1/rooms/" + PAIR_ROOM_ID + "/modules")
                        .header("X-Session-Id", HOST_SESSION))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"))
                .andExpect(jsonPath("$.error.message").value("Pair mode rooms do not have modules."));

        // Create
        mvc.perform(post("/v1/rooms/" + PAIR_ROOM_ID + "/modules")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", HOST_SESSION)
                        .content("{\"name\":\"main.py\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));

        // Approve
        mvc.perform(post("/v1/rooms/" + PAIR_ROOM_ID + "/modules/mod_1234567890123456/approve")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN)
                        .content("{}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));
    }

    @Test
    @DisplayName("Missing or non-joined session returns 404 SESSION_NOT_FOUND")
    void nonJoinedSession_returns404() throws Exception {
        mvc.perform(get("/v1/rooms/" + OPEN_ROOM_ID + "/modules"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("SESSION_NOT_FOUND"));

        mvc.perform(get("/v1/rooms/" + OPEN_ROOM_ID + "/modules")
                        .header("X-Session-Id", "99999999-9999-4999-8999-999999999999"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("SESSION_NOT_FOUND"));
    }

    @Test
    @DisplayName("Unknown room returns 404 ROOM_NOT_FOUND")
    void unknownRoom_returns404() throws Exception {
        mvc.perform(get("/v1/rooms/nonExistentRoom00000000/modules")
                        .header("X-Session-Id", HOST_SESSION))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("ROOM_NOT_FOUND"));
    }

    @Test
    @DisplayName("Observer cannot request a module and returns 422 INVALID_REQUEST (FR21.1)")
    void observerRequest_returns422() throws Exception {
        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", OBSERVER_SESSION)
                        .content("{\"name\":\"obs.py\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"))
                .andExpect(jsonPath("$.error.message").value("Observers cannot request modules."));
    }

    @Test
    @DisplayName("Host approval with optional new owner succeeds and broadcasts (FR21.2)")
    void hostApprove_withNewOwner_succeeds() throws Exception {
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        Member host = roomService.findMemberBySession(OPEN_ROOM_ID, HOST_SESSION);
        ModuleRecord pending = moduleService.requestCreate(OPEN_ROOM_ID, guest, "reassign.py");

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + pending.moduleId() + "/approve")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN)
                        .content("{\"owner_member_id\":\"" + host.getMemberId() + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.module_id").value(pending.moduleId()))
                .andExpect(jsonPath("$.owner_member_id").value(host.getMemberId()))
                .andExpect(jsonPath("$.pending").value(false));

        assertThat(broadcasts).isNotEmpty();
        Map<String, Object> last = broadcasts.get(broadcasts.size() - 1);
        assertThat(last.get("owner_member_id")).isEqualTo(host.getMemberId());
        assertThat(last.get("pending")).isEqualTo(false);
    }

    @Test
    @DisplayName("Host approval with unknown member returns 404 MEMBER_NOT_FOUND (FR21.2)")
    void hostApprove_unknownMember_returns404() throws Exception {
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        ModuleRecord pending = moduleService.requestCreate(OPEN_ROOM_ID, guest, "bad-owner.py");

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + pending.moduleId() + "/approve")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN)
                        .content("{\"owner_member_id\":\"m_nonexistent\"}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("MEMBER_NOT_FOUND"));
    }

    @Test
    @DisplayName("Host approval with observer as owner returns 422 INVALID_REQUEST (FR21.2)")
    void hostApprove_observer_returns422() throws Exception {
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        Member obs = roomService.findMemberBySession(OPEN_ROOM_ID, OBSERVER_SESSION);
        ModuleRecord pending = moduleService.requestCreate(OPEN_ROOM_ID, guest, "obs-owner2.py");

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + pending.moduleId() + "/approve")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN)
                        .content("{\"owner_member_id\":\"" + obs.getMemberId() + "\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"))
                .andExpect(jsonPath("$.error.message").value("Observers cannot own modules."));
    }

    @Test
    @DisplayName("Non-Host approval returns 403 NOT_OWNER (T-10)")
    void nonHostApprove_returns403() throws Exception {
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        ModuleRecord pending = moduleService.requestCreate(OPEN_ROOM_ID, guest, "perm.py");

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + pending.moduleId() + "/approve")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", GUEST_SESSION)
                        .content("{}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("NOT_OWNER"));
    }

    @Test
    @DisplayName("Host decline removes module (200 OK) and broadcasts module-updated deleted=true (US-40)")
    void hostDecline_returns200_andBroadcastsDeleted() throws Exception {
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        ModuleRecord pending = moduleService.requestCreate(OPEN_ROOM_ID, guest, "todecline.py");
        broadcasts.clear();

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + pending.moduleId() + "/decline")
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.module_id").value(pending.moduleId()))
                .andExpect(jsonPath("$.status").value("declined"));

        assertThat(broadcasts).hasSize(1);
        assertThat(broadcasts.get(0).get("type")).isEqualTo("module-updated");
        assertThat(broadcasts.get(0).get("module_id")).isEqualTo(pending.moduleId());
        assertThat(broadcasts.get(0).get("deleted")).isEqualTo(true);
        assertThat(moduleService.find(OPEN_ROOM_ID, pending.moduleId())).isNull();
    }

    @Test
    @DisplayName("Host decline of non-pending module returns 422 INVALID_REQUEST")
    void decline_alreadyApproved_returns422() throws Exception {
        Member host = roomService.findMemberBySession(OPEN_ROOM_ID, HOST_SESSION);
        ModuleRecord approved = moduleService.createApprovedModule(OPEN_ROOM_ID, host, "approved.py");

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + approved.moduleId() + "/decline")
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"))
                .andExpect(jsonPath("$.error.message").value("Module is not pending approval."));
    }

    @Test
    @DisplayName("Non-Host decline returns 403 NOT_OWNER")
    void nonHostDecline_returns403() throws Exception {
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        ModuleRecord pending = moduleService.requestCreate(OPEN_ROOM_ID, guest, "no-auth-decline.py");

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + pending.moduleId() + "/decline")
                        .header("X-Session-Id", GUEST_SESSION))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("NOT_OWNER"));
    }

    @Test
    @DisplayName("List pending modules as Host returns pending list (US-40)")
    void listPending_asHost_returnsPendingModules() throws Exception {
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        moduleService.requestCreate(OPEN_ROOM_ID, guest, "pending-query.py");

        mvc.perform(get("/v1/rooms/" + OPEN_ROOM_ID + "/modules?pending=true")
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].name").value("pending-query.py"))
                .andExpect(jsonPath("$[0].pending").value(true));
    }

    @Test
    @DisplayName("List pending modules as non-Host returns 403 NOT_OWNER")
    void listPending_asNonHost_returns403() throws Exception {
        mvc.perform(get("/v1/rooms/" + OPEN_ROOM_ID + "/modules?pending=true")
                        .header("X-Session-Id", GUEST_SESSION))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("NOT_OWNER"));
    }

    @Test
    @DisplayName("Owner grants write access to participant (FR22.1)")
    void grantWriteAccess_asOwner_addsWriterAndBroadcasts() throws Exception {
        Member host = roomService.findMemberBySession(OPEN_ROOM_ID, HOST_SESSION);
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        ModuleRecord mod = moduleService.createApprovedModule(OPEN_ROOM_ID, host, "shared.py");

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/writers")
                        .header("X-Session-Id", HOST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"member_id\":\"" + guest.getMemberId() + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.module_id").value(mod.moduleId()))
                .andExpect(jsonPath("$.writers[0]").value(guest.getMemberId()));

        assertThat(broadcasts).isNotEmpty();
        Map<String, Object> last = broadcasts.get(broadcasts.size() - 1);
        assertThat(last.get("type")).isEqualTo("module-updated");
        assertThat((Iterable<?>) last.get("writers")).asList().contains(guest.getMemberId());
    }

    @Test
    @DisplayName("Host with token grants write access to Host on participant-owned module (FR22.1)")
    void grantWriteAccess_asHost_addsWriter() throws Exception {
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        Member host = roomService.findMemberBySession(OPEN_ROOM_ID, HOST_SESSION);
        ModuleRecord mod = moduleService.createModule(OPEN_ROOM_ID, guest.getMemberId(), "guest.py", false);

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/writers")
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"member_id\":\"" + host.getMemberId() + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.writers[0]").value(host.getMemberId()));
    }

    @Test
    @DisplayName("Non-owner non-Host cannot grant write access (403 NOT_MODULE_OWNER)")
    void grantWriteAccess_asNonOwnerNonHost_returns403() throws Exception {
        Member host = roomService.findMemberBySession(OPEN_ROOM_ID, HOST_SESSION);
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        ModuleRecord mod = moduleService.createApprovedModule(OPEN_ROOM_ID, host, "host-locked.py");

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/writers")
                        .header("X-Session-Id", GUEST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"member_id\":\"" + guest.getMemberId() + "\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("NOT_MODULE_OWNER"));
    }

    @Test
    @DisplayName("Host without token cannot grant write access on participant module (403 NOT_OWNER)")
    void grantWriteAccess_asHostWithoutToken_returns403() throws Exception {
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        Member host = roomService.findMemberBySession(OPEN_ROOM_ID, HOST_SESSION);
        ModuleRecord mod = moduleService.createModule(OPEN_ROOM_ID, guest.getMemberId(), "guest-mod.py", false);

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/writers")
                        .header("X-Session-Id", HOST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"member_id\":\"" + host.getMemberId() + "\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("NOT_OWNER"));
    }

    @Test
    @DisplayName("Grant write access in Pair mode returns 422 INVALID_REQUEST")
    void grantWriteAccess_pairMode_returns422() throws Exception {
        mvc.perform(post("/v1/rooms/" + PAIR_ROOM_ID + "/modules/mod_test/writers")
                        .header("X-Session-Id", HOST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"member_id\":\"m_any\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));
    }

    @Test
    @DisplayName("Owner revokes write access from participant (FR22.1)")
    void revokeWriteAccess_asOwner_removesWriterAndBroadcasts() throws Exception {
        Member host = roomService.findMemberBySession(OPEN_ROOM_ID, HOST_SESSION);
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        ModuleRecord mod = moduleService.createApprovedModule(OPEN_ROOM_ID, host, "shared2.py");
        mod.addWriter(guest.getMemberId());

        mvc.perform(delete("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/writers/" + guest.getMemberId())
                        .header("X-Session-Id", HOST_SESSION))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.writers").isEmpty());

        assertThat(broadcasts).isNotEmpty();
        Map<String, Object> last = broadcasts.get(broadcasts.size() - 1);
        assertThat(last.get("type")).isEqualTo("module-updated");
        assertThat((List<?>) last.get("writers")).isEmpty();
    }

    @Test
    @DisplayName("Cannot revoke write access from module owner (422 INVALID_REQUEST)")
    void revokeWriteAccess_fromOwner_returns422() throws Exception {
        Member host = roomService.findMemberBySession(OPEN_ROOM_ID, HOST_SESSION);
        ModuleRecord mod = moduleService.createApprovedModule(OPEN_ROOM_ID, host, "owner-cannot-lose.py");

        mvc.perform(delete("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/writers/" + host.getMemberId())
                        .header("X-Session-Id", HOST_SESSION))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));
    }

    @Test
    @DisplayName("Module owner can mark and unmark runnable (US-46, FR20.2)")
    void patch_ownerCanToggleRunnable() throws Exception {
        ModuleRecord mod = moduleService.createApprovedModule(OPEN_ROOM_ID, guest, "script.py");
        broadcasts.clear();

        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId())
                        .header("X-Session-Id", GUEST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"runnable\": false}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.module_id").value(mod.moduleId()))
                .andExpect(jsonPath("$.runnable").value(false));

        assertThat(broadcasts).hasSize(1);
        assertThat(broadcasts.get(0).get("type")).isEqualTo("module-updated");
        assertThat(broadcasts.get(0).get("runnable")).isEqualTo(false);

        // Unmark back to true
        broadcasts.clear();
        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId())
                        .header("X-Session-Id", GUEST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"runnable\": true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.runnable").value(true));

        assertThat(broadcasts).hasSize(1);
        assertThat(broadcasts.get(0).get("runnable")).isEqualTo(true);
    }

    @Test
    @DisplayName("Non-owner marking runnable returns 403 NOT_MODULE_OWNER (US-46, FR20.2)")
    void patch_nonOwnerSettingRunnable_returns403() throws Exception {
        ModuleRecord mod = moduleService.createApprovedModule(OPEN_ROOM_ID, guest, "script.py");

        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId())
                        .header("X-Session-Id", HOST_SESSION) // Host is not the module owner
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"runnable\": false}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("NOT_MODULE_OWNER"));
    }

    @Test
    @DisplayName("Host can set entry file and replacing it updates both modules (US-46, FR20.3)")
    void patch_hostCanSetAndReplaceEntryFile() throws Exception {
        ModuleRecord m1 = moduleService.createApprovedModule(OPEN_ROOM_ID, host, "main.py");
        ModuleRecord m2 = moduleService.createApprovedModule(OPEN_ROOM_ID, guest, "app.py");
        broadcasts.clear();

        // Host sets m1 as entry file
        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + m1.moduleId())
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_entry\": true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.module_id").value(m1.moduleId()))
                .andExpect(jsonPath("$.is_entry").value(true));

        assertThat(broadcasts).hasSize(1);
        assertThat(broadcasts.get(0).get("module_id")).isEqualTo(m1.moduleId());
        assertThat(broadcasts.get(0).get("is_entry")).isEqualTo(true);

        broadcasts.clear();
        // Host sets m2 as entry file -> replaces m1
        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + m2.moduleId())
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_entry\": true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.module_id").value(m2.moduleId()))
                .andExpect(jsonPath("$.is_entry").value(true));

        // Both broadcasts sent (m1 replaced with is_entry=false, m2 updated with is_entry=true)
        assertThat(broadcasts).hasSize(2);
        assertThat(broadcasts.get(0).get("module_id")).isEqualTo(m1.moduleId());
        assertThat(broadcasts.get(0).get("is_entry")).isEqualTo(false);
        assertThat(broadcasts.get(1).get("module_id")).isEqualTo(m2.moduleId());
        assertThat(broadcasts.get(1).get("is_entry")).isEqualTo(true);
    }

    @Test
    @DisplayName("Non-Host setting entry file returns 403 NOT_OWNER (US-46, FR20.3)")
    void patch_nonHostSettingEntry_returns403() throws Exception {
        ModuleRecord mod = moduleService.createApprovedModule(OPEN_ROOM_ID, guest, "app.py");

        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId())
                        .header("X-Session-Id", GUEST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_entry\": true}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("NOT_OWNER"));
    }

    @Test
    @DisplayName("PATCH unknown module returns 404 MODULE_NOT_FOUND (US-46)")
    void patch_unknownModule_returns404() throws Exception {
        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/mod_nonexistent123")
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_entry\": true}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("MODULE_NOT_FOUND"));
    }

    @Test
    @DisplayName("PATCH with zero or multiple fields returns 422 INVALID_REQUEST")
    void patch_invalidFieldCount_returns422() throws Exception {
        ModuleRecord mod = moduleService.createApprovedModule(OPEN_ROOM_ID, host, "main.py");

        // Zero valid fields
        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId())
                        .header("X-Session-Id", HOST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));

        // Multiple fields
        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId())
                        .header("X-Session-Id", HOST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"runnable\": true, \"is_entry\": true}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));
    }

    @Test
    @DisplayName("PATCH runnable on pending module returns 422 INVALID_REQUEST (US-46)")
    void patch_setRunnableOnPendingModule_returns422() throws Exception {
        ModuleRecord pending = moduleService.requestCreate(OPEN_ROOM_ID, guest, "pending_tool.py");
        broadcasts.clear();

        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + pending.moduleId())
                        .header("X-Session-Id", GUEST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"runnable\": true}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));

        assertThat(broadcasts).isEmpty();
    }

    @Test
    @DisplayName("PATCH is_entry on pending module returns 422 INVALID_REQUEST (US-46)")
    void patch_setEntryOnPendingModule_returns422() throws Exception {
        ModuleRecord pending = moduleService.requestCreate(OPEN_ROOM_ID, guest, "pending_entry.py");
        broadcasts.clear();

        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + pending.moduleId())
                        .header("X-Session-Id", HOST_SESSION)
                        .header("X-Owner-Token", OWNER_TOKEN)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"is_entry\": true}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));

        assertThat(broadcasts).isEmpty();
    }

    @Test
    @DisplayName("Repeated grant and revoke do not duplicate audit log entries")
    void repeatedGrantAndRevoke_recordsAuditOnlyWhenWriterSetChanges() throws Exception {
        AuditLogService mockAuditLog = org.mockito.Mockito.mock(AuditLogService.class);
        ControlHandler stubControlHandler = new ControlHandler(roomStore, roomService, roomRegistry) {
            @Override
            public void broadcastModuleUpdated(String roomId, Map<String, Object> moduleUpdatedMsg) {
                broadcasts.add(moduleUpdatedMsg);
            }
        };
        ModuleController controllerWithAudit = new ModuleController(roomStore, roomService, moduleService, stubControlHandler, mockAuditLog);
        MockMvc testMvc = MockMvcBuilders.standaloneSetup(controllerWithAudit).build();

        Member host = roomService.findMemberBySession(OPEN_ROOM_ID, HOST_SESSION);
        Member guest = roomService.findMemberBySession(OPEN_ROOM_ID, GUEST_SESSION);
        ModuleRecord mod = moduleService.createApprovedModule(OPEN_ROOM_ID, host, "audit-test.py");

        // 1. Initial grant -> calls auditLogService.record
        testMvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/writers")
                        .header("X-Session-Id", HOST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"member_id\":\"" + guest.getMemberId() + "\"}"))
                .andExpect(status().isOk());

        org.mockito.Mockito.verify(mockAuditLog, org.mockito.Mockito.times(1))
                .record(org.mockito.ArgumentMatchers.eq(OPEN_ROOM_ID),
                        org.mockito.ArgumentMatchers.eq("write_access"),
                        org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.eq(guest.getMemberId()),
                        org.mockito.ArgumentMatchers.eq("can_write"),
                        org.mockito.ArgumentMatchers.eq(false),
                        org.mockito.ArgumentMatchers.eq(true),
                        org.mockito.ArgumentMatchers.any());

        // 2. Repeated grant -> must NOT call auditLogService.record again
        testMvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/writers")
                        .header("X-Session-Id", HOST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"member_id\":\"" + guest.getMemberId() + "\"}"))
                .andExpect(status().isOk());

        org.mockito.Mockito.verify(mockAuditLog, org.mockito.Mockito.times(1))
                .record(org.mockito.ArgumentMatchers.eq(OPEN_ROOM_ID),
                        org.mockito.ArgumentMatchers.eq("write_access"),
                        org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.eq(guest.getMemberId()),
                        org.mockito.ArgumentMatchers.eq("can_write"),
                        org.mockito.ArgumentMatchers.eq(false),
                        org.mockito.ArgumentMatchers.eq(true),
                        org.mockito.ArgumentMatchers.any());

        // 3. Initial revoke -> calls auditLogService.record
        testMvc.perform(delete("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/writers/" + guest.getMemberId())
                        .header("X-Session-Id", HOST_SESSION))
                .andExpect(status().isOk());

        org.mockito.Mockito.verify(mockAuditLog, org.mockito.Mockito.times(1))
                .record(org.mockito.ArgumentMatchers.eq(OPEN_ROOM_ID),
                        org.mockito.ArgumentMatchers.eq("write_access"),
                        org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.eq(guest.getMemberId()),
                        org.mockito.ArgumentMatchers.eq("can_write"),
                        org.mockito.ArgumentMatchers.eq(true),
                        org.mockito.ArgumentMatchers.eq(false),
                        org.mockito.ArgumentMatchers.any());

        // 4. Repeated revoke -> must NOT call auditLogService.record again
        testMvc.perform(delete("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/writers/" + guest.getMemberId())
                        .header("X-Session-Id", HOST_SESSION))
                .andExpect(status().isOk());

        org.mockito.Mockito.verify(mockAuditLog, org.mockito.Mockito.times(1))
                .record(org.mockito.ArgumentMatchers.eq(OPEN_ROOM_ID),
                        org.mockito.ArgumentMatchers.eq("write_access"),
                        org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.any(),
                        org.mockito.ArgumentMatchers.eq(guest.getMemberId()),
                        org.mockito.ArgumentMatchers.eq("can_write"),
                        org.mockito.ArgumentMatchers.eq(true),
                        org.mockito.ArgumentMatchers.eq(false),
                        org.mockito.ArgumentMatchers.any());
    }

    @Test
    @DisplayName("US-63: save over the size limit is 409 LIMIT_REACHED naming the limit; nothing saved or broadcast")
    void us63_saveOverSizeLimit_returns409_andKeepsPreviousVersion() throws Exception {
        org.springframework.test.util.ReflectionTestUtils.setField(moduleService, "maxModuleSizeBytes", 8L);
        ModuleRecord mod = moduleService.createModule(OPEN_ROOM_ID, host.getMemberId(), "big.py", false);

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/save")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", HOST_SESSION)
                        .content("{\"text\":\"12345678\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1));
        broadcasts.clear();

        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/save")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Session-Id", HOST_SESSION)
                        .content("{\"text\":\"123456789\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.error.code").value("LIMIT_REACHED"))
                .andExpect(jsonPath("$.error.message").value(
                        "This module is too large to save. The module size limit is 8 bytes. "
                                + "Make it smaller and save again."));

        assertThat(mod.version()).isEqualTo(1);
        assertThat(mod.savedText()).isEqualTo("12345678");
        assertThat(broadcasts).isEmpty();
    }

    @Test
    @DisplayName("US-41: owner renames module (200 OK), preserves module_id, and broadcasts module-updated; non-owner/Host get 403 NOT_MODULE_OWNER")
    void patch_renameModule_enforcesOwnerAndRules() throws Exception {
        ModuleRecord mod = moduleService.createApprovedModule(OPEN_ROOM_ID, guest, "alpha.py");
        moduleService.createApprovedModule(OPEN_ROOM_ID, host, "taken.py");

        // Host (non-owner) is refused with 403 NOT_MODULE_OWNER
        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId())
                        .header("X-Session-Id", HOST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"beta.py\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("NOT_MODULE_OWNER"));

        // Taken name is refused with 409 NAME_TAKEN
        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId())
                        .header("X-Session-Id", GUEST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"taken.py\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.error.code").value("NAME_TAKEN"));

        // Wrong extension is refused with 422 INVALID_REQUEST
        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId())
                        .header("X-Session-Id", GUEST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"bad.js\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));

        // Owner renames successfully
        mvc.perform(patch("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId())
                        .header("X-Session-Id", GUEST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"beta.py\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.module_id").value(mod.moduleId()))
                .andExpect(jsonPath("$.name").value("beta.py"));

        assertThat(broadcasts).hasSize(1);
        assertThat(broadcasts.get(0)).containsEntry("type", "module-updated");
        assertThat(broadcasts.get(0)).containsEntry("name", "beta.py");
        assertThat(broadcasts.get(0)).containsEntry("deleted", false);
    }

    @Test
    @DisplayName("US-41: owner deletes entry module (204 No Content), broadcasts deleted=true, and clears entry file")
    void deleteModule_enforcesOwnerAndBroadcastsDeleted() throws Exception {
        ModuleRecord mod = moduleService.createApprovedModule(OPEN_ROOM_ID, guest, "entry.py");
        moduleService.setEntry(OPEN_ROOM_ID, mod.moduleId(), host, OWNER_TOKEN, true);

        // Host (non-owner) is refused with 403 NOT_MODULE_OWNER
        mvc.perform(delete("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId())
                        .header("X-Session-Id", HOST_SESSION))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("NOT_MODULE_OWNER"));

        // Owner deletes successfully
        mvc.perform(delete("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId())
                        .header("X-Session-Id", GUEST_SESSION))
                .andExpect(status().isNoContent());

        assertThat(moduleService.find(OPEN_ROOM_ID, mod.moduleId())).isNull();
        assertThat(moduleService.findEntryModule(OPEN_ROOM_ID)).isNull();
        assertThat(broadcasts).hasSize(1);
        assertThat(broadcasts.get(0)).containsEntry("type", "module-updated");
        assertThat(broadcasts.get(0)).containsEntry("module_id", mod.moduleId());
        assertThat(broadcasts.get(0)).containsEntry("deleted", true);
    }

    @Test
    @DisplayName("US-41: owner transfers module (200 OK), enforces single owner, rejects Observer/unknown/non-owner")
    void transferModule_enforcesOwnerAndTargetRules() throws Exception {
        ModuleRecord mod = moduleService.createApprovedModule(OPEN_ROOM_ID, guest, "owned.py");
        Member obs = roomService.findMemberBySession(OPEN_ROOM_ID, OBSERVER_SESSION);

        // Host (non-owner) cannot transfer
        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/transfer")
                        .header("X-Session-Id", HOST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"to_member_id\":\"" + guest.getMemberId() + "\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("NOT_MODULE_OWNER"));

        // Unknown target -> 404 MEMBER_NOT_FOUND
        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/transfer")
                        .header("X-Session-Id", GUEST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"to_member_id\":\"m_unknown\"}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("MEMBER_NOT_FOUND"));

        // Observer target -> 422 INVALID_REQUEST
        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/transfer")
                        .header("X-Session-Id", GUEST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"to_member_id\":\"" + obs.getMemberId() + "\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));

        // Valid transfer from guest to host
        mvc.perform(post("/v1/rooms/" + OPEN_ROOM_ID + "/modules/" + mod.moduleId() + "/transfer")
                        .header("X-Session-Id", GUEST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"to_member_id\":\"" + host.getMemberId() + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.owner_member_id").value(host.getMemberId()));

        assertThat(mod.ownerMemberId()).isEqualTo(host.getMemberId());
        assertThat(mod.canEdit(guest.getMemberId())).isFalse();
        assertThat(broadcasts).hasSize(1);
        assertThat(broadcasts.get(0)).containsEntry("type", "module-updated");
        assertThat(broadcasts.get(0)).containsEntry("owner_member_id", host.getMemberId());
    }

    @Test
    @DisplayName("US-41: Pair mode refuses rename, delete, and transfer with 422 INVALID_REQUEST")
    void pairMode_refusesManageEndpoints() throws Exception {
        mvc.perform(patch("/v1/rooms/" + PAIR_ROOM_ID + "/modules/main")
                        .header("X-Session-Id", HOST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"other.py\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));

        mvc.perform(delete("/v1/rooms/" + PAIR_ROOM_ID + "/modules/main")
                        .header("X-Session-Id", HOST_SESSION))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));

        mvc.perform(post("/v1/rooms/" + PAIR_ROOM_ID + "/modules/main/transfer")
                        .header("X-Session-Id", HOST_SESSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"to_member_id\":\"" + host.getMemberId() + "\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"));
    }
}

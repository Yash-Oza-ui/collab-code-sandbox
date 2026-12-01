package com.collabcode.syncservice.module;

import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.OwnerTokens;
import com.collabcode.syncservice.room.Role;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.room.RoomMode;
import com.collabcode.syncservice.room.RoomStore;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import java.nio.charset.StandardCharsets;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class SaveModuleTest {

    private RoomStore roomStore;
    private ModuleService moduleService;

    private static final String OPEN_ROOM_ID = "openRoom1234567890123";
    private static final String PAIR_ROOM_ID = "pairRoom1234567890123";
    private static final String OWNER_TOKEN = "test-secret-token";

    private final Member host = new Member("m_host", "s_host", "Host", Role.HOST, false, true);
    private final Member owner = new Member("m_owner", "s_owner", "Alice", Role.PARTICIPANT, false, true);
    private final Member writer = new Member("m_writer", "s_writer", "Bob", Role.PARTICIPANT, false, true);
    private final Member reader = new Member("m_reader", "s_reader", "Carol", Role.PARTICIPANT, false, true);
    private final Member observer = new Member("m_obs", "s_obs", "Dan", Role.OBSERVER, false, false);

    @BeforeEach
    void setUp() {
        roomStore = new RoomStore();
        moduleService = new ModuleService(roomStore);

        Room openRoom = new Room(OPEN_ROOM_ID, RoomMode.OPEN, null, "python", OwnerTokens.hash(OWNER_TOKEN));
        openRoom.getMembers().put(host.getMemberId(), host);
        openRoom.getMembers().put(owner.getMemberId(), owner);
        openRoom.getMembers().put(writer.getMemberId(), writer);
        openRoom.getMembers().put(reader.getMemberId(), reader);
        openRoom.getMembers().put(observer.getMemberId(), observer);
        roomStore.put(openRoom);

        Room pairRoom = new Room(PAIR_ROOM_ID, RoomMode.PAIR, "debug_together", "python", OwnerTokens.hash(OWNER_TOKEN));
        pairRoom.getMembers().put(host.getMemberId(), host);
        roomStore.put(pairRoom);
    }

    @Test
    void ownerAndWriterCanSaveAndVersionsRiseMonotonically() {
        ModuleRecord mod = moduleService.createModule(OPEN_ROOM_ID, owner.getMemberId(), "solver.py", false);
        moduleService.grantWriteAccess(OPEN_ROOM_ID, mod.moduleId(), owner, null, writer.getMemberId());

        assertThat(mod.version()).isZero();
        assertThat(mod.dirty()).isFalse();

        assertThat(moduleService.markDirty(OPEN_ROOM_ID, mod.moduleId())).isTrue();
        assertThat(moduleService.markDirty(OPEN_ROOM_ID, mod.moduleId())).isFalse();
        assertThat(mod.dirty()).isTrue();

        ModuleRecord v1 = moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), owner, "print(1)\n");
        assertThat(v1.version()).isEqualTo(1);
        assertThat(v1.dirty()).isFalse();
        assertThat(v1.savedText()).isEqualTo("print(1)\n");
        assertThat(v1.savedByMemberId()).isEqualTo(owner.getMemberId());
        assertThat(v1.savedByDisplayName()).isEqualTo("Alice");
        assertThat(v1.savedAt()).isNotNull();

        assertThat(moduleService.markDirty(OPEN_ROOM_ID, mod.moduleId())).isTrue();
        ModuleRecord v2 = moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), writer, "print(2)\n");
        assertThat(v2.version()).isEqualTo(2);
        assertThat(v2.dirty()).isFalse();
        assertThat(v2.savedText()).isEqualTo("print(2)\n");
        assertThat(v2.savedByMemberId()).isEqualTo(writer.getMemberId());
        assertThat(v2.savedByDisplayName()).isEqualTo("Bob");
        assertThat(v2.savedVersions()).hasSize(2);
    }

    @Test
    void readerObserverAndHostWithoutWriteAccessAreRefused() {
        ModuleRecord mod = moduleService.createModule(OPEN_ROOM_ID, owner.getMemberId(), "main.py", false);

        assertThatThrownBy(() -> moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), reader, "x"))
                .isInstanceOf(SecurityException.class)
                .hasMessage("NOT_MODULE_WRITER");

        assertThatThrownBy(() -> moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), observer, "x"))
                .isInstanceOf(SecurityException.class)
                .hasMessage("NOT_MODULE_WRITER");

        assertThatThrownBy(() -> moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), host, "x"))
                .isInstanceOf(SecurityException.class)
                .hasMessage("NOT_MODULE_WRITER");

        assertThat(mod.version()).isZero();
    }

    @Test
    void missingModuleAndPairModeAreRefusedAndRoomDeleteClearsSavedVersions() {
        assertThatThrownBy(() -> moduleService.saveModule(OPEN_ROOM_ID, "mod_does_not_exist", owner, "x"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("MODULE_NOT_FOUND");

        assertThatThrownBy(() -> moduleService.saveModule(PAIR_ROOM_ID, "mod_any", host, "x"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("PAIR_MODE_NO_MODULES");

        ModuleRecord mod = moduleService.createModule(OPEN_ROOM_ID, owner.getMemberId(), "app.py", false);
        moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), owner, "saved");
        assertThat(mod.savedVersions()).hasSize(1);

        moduleService.deleteByRoom(OPEN_ROOM_ID);
        assertThat(moduleService.find(OPEN_ROOM_ID, mod.moduleId())).isNull();
    }

    // ---- US-63 (NFR15): module size limit, checked at the save -------------

    @Test
    void us63_defaultSizeLimitIsOneMebibyte() {
        assertThat(moduleService.maxModuleSizeBytes()).isEqualTo(1_048_576L);
    }

    @Test
    void us63_saveAtTheLimitIsAcceptedAndOneByteOverIsRefusedLeavingPreviousVersion() {
        ReflectionTestUtils.setField(moduleService, "maxModuleSizeBytes", 10L);
        ModuleRecord mod = moduleService.createModule(OPEN_ROOM_ID, owner.getMemberId(), "limit.py", false);

        ModuleRecord v1 = moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), owner, "0123456789");
        assertThat(v1.version()).isEqualTo(1);
        assertThat(v1.savedText()).isEqualTo("0123456789");
        var savedAt = v1.savedAt();

        assertThat(moduleService.markDirty(OPEN_ROOM_ID, mod.moduleId())).isTrue();

        assertThatThrownBy(() -> moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), owner, "0123456789A"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("LIMIT_REACHED");

        // The previous saved version stays exactly as it was, and the dot stays on.
        assertThat(mod.version()).isEqualTo(1);
        assertThat(mod.savedText()).isEqualTo("0123456789");
        assertThat(mod.savedVersions()).hasSize(1);
        assertThat(mod.savedByMemberId()).isEqualTo(owner.getMemberId());
        assertThat(mod.savedAt()).isEqualTo(savedAt);
        assertThat(mod.dirty()).isTrue();
    }

    @Test
    void us63_sizeIsCountedInUtf8BytesNotCharacters() {
        ReflectionTestUtils.setField(moduleService, "maxModuleSizeBytes", 4L);
        ModuleRecord mod = moduleService.createModule(OPEN_ROOM_ID, owner.getMemberId(), "utf8.py", false);

        String twoChars = "éé";      // 2 characters, 4 UTF-8 bytes
        String threeChars = "ééé"; // 3 characters, 6 UTF-8 bytes
        assertThat(twoChars.getBytes(StandardCharsets.UTF_8)).hasSize(4);

        assertThat(moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), owner, twoChars).version()).isEqualTo(1);
        assertThatThrownBy(() -> moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), owner, threeChars))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("LIMIT_REACHED");
        assertThat(mod.savedText()).isEqualTo(twoChars);
    }

    @Test
    void us63_configuredSizeLimitChangesBehaviourWithoutCodeChange() {
        ModuleRecord mod = moduleService.createModule(OPEN_ROOM_ID, owner.getMemberId(), "config.py", false);

        ReflectionTestUtils.setField(moduleService, "maxModuleSizeBytes", 3L);
        assertThatThrownBy(() -> moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), owner, "abcd"))
                .hasMessage("LIMIT_REACHED");

        ReflectionTestUtils.setField(moduleService, "maxModuleSizeBytes", 4L);
        assertThat(moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), owner, "abcd").version()).isEqualTo(1);

        ReflectionTestUtils.setField(moduleService, "maxModuleSizeBytes", 0L); // 0 turns the check off
        assertThat(moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), owner, "abcdefgh").version()).isEqualTo(2);
    }

    @Test
    void us63_permissionIsCheckedBeforeSizeSoNonWritersLearnNothingAboutTheLimit() {
        ReflectionTestUtils.setField(moduleService, "maxModuleSizeBytes", 1L);
        ModuleRecord mod = moduleService.createModule(OPEN_ROOM_ID, owner.getMemberId(), "perm.py", false);

        assertThatThrownBy(() -> moduleService.saveModule(OPEN_ROOM_ID, mod.moduleId(), reader, "too long"))
                .isInstanceOf(SecurityException.class)
                .hasMessage("NOT_MODULE_WRITER");
    }

    @Test
    void us63_limitIsPerModuleSoOneOversizedSaveDoesNotAffectAnotherModuleOrRoom() {
        ReflectionTestUtils.setField(moduleService, "maxModuleSizeBytes", 5L);
        Room otherRoom = new Room("otherRoom123456789012", RoomMode.OPEN, null, "python", OwnerTokens.hash(OWNER_TOKEN));
        otherRoom.getMembers().put(owner.getMemberId(), owner);
        roomStore.put(otherRoom);

        ModuleRecord big = moduleService.createModule(OPEN_ROOM_ID, owner.getMemberId(), "big.py", false);
        ModuleRecord small = moduleService.createModule(OPEN_ROOM_ID, owner.getMemberId(), "small.py", false);
        ModuleRecord elsewhere = moduleService.createModule("otherRoom123456789012", owner.getMemberId(), "x.py", false);

        assertThatThrownBy(() -> moduleService.saveModule(OPEN_ROOM_ID, big.moduleId(), owner, "123456"))
                .hasMessage("LIMIT_REACHED");
        assertThat(moduleService.saveModule(OPEN_ROOM_ID, small.moduleId(), owner, "12345").version()).isEqualTo(1);
        assertThat(moduleService.saveModule("otherRoom123456789012", elsewhere.moduleId(), owner, "12345").version())
                .isEqualTo(1);
        assertThat(big.version()).isZero();
    }
}

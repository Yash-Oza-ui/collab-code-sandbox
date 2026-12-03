package com.collabcode.syncservice.module;

import com.collabcode.syncservice.room.Member;
import com.collabcode.syncservice.room.OwnerTokens;
import com.collabcode.syncservice.room.Role;
import com.collabcode.syncservice.room.Room;
import com.collabcode.syncservice.room.RoomMode;
import com.collabcode.syncservice.room.RoomStore;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * White-box tests for {@link ModuleService#saveModule} and {@link ModuleService#canEdit}.
 *
 * <p>SaveModuleTest already covers the writer, permission and size-limit paths. JaCoCo
 * showed that the guard clauses D1 (caller == null, line 639), D3 (module pending,
 * line 646) and D5 (text == null, line 652) were never true, and that one branch outcome
 * at each of lines 598 and 602 of {@code canEdit} was never taken; the null-member and
 * unknown-module cases below cover them. Every refused save must
 * leave the module exactly as it was (version, saved text, dirty flag).
 */
class SaveModuleWhiteBoxTest {

    private static final String ROOM = "openRoomWb34567890123";

    private RoomStore roomStore;
    private ModuleService moduleService;

    private final Member owner = new Member("m_owner", "s_owner", "Alice", Role.PARTICIPANT, false, true);

    @BeforeEach
    void setUp() {
        roomStore = new RoomStore();
        moduleService = new ModuleService(roomStore);
        Room room = new Room(ROOM, RoomMode.OPEN, null, "python", OwnerTokens.hash("tok"));
        room.getMembers().put(owner.getMemberId(), owner);
        roomStore.put(room);
    }

    @Test
    @DisplayName("D1 T: a null caller is refused with SESSION_NOT_FOUND")
    void nullCaller_isRefused() {
        ModuleRecord mod = moduleService.createModule(ROOM, owner.getMemberId(), "main.py", false);

        assertThatThrownBy(() -> moduleService.saveModule(ROOM, mod.moduleId(), null, "x = 1\n"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("SESSION_NOT_FOUND");
        assertThat(mod.version()).isZero();
    }

    @Test
    @DisplayName("D3 T: a module still waiting for Host approval cannot be saved (MODULE_PENDING)")
    void pendingModule_isRefused() {
        ModuleRecord pending = moduleService.createModule(ROOM, owner.getMemberId(), "draft.py", true);

        assertThatThrownBy(() -> moduleService.saveModule(ROOM, pending.moduleId(), owner, "x = 1\n"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("MODULE_PENDING");
        assertThat(pending.version()).isZero();
        assertThat(pending.savedVersions()).isEmpty();
    }

    @Test
    @DisplayName("D5 T: null text is refused with INVALID_REQUEST and the previous version is kept")
    void nullText_isRefusedAndPreviousVersionKept() {
        ModuleRecord mod = moduleService.createModule(ROOM, owner.getMemberId(), "main.py", false);
        moduleService.saveModule(ROOM, mod.moduleId(), owner, "v1\n");
        moduleService.markDirty(ROOM, mod.moduleId());

        assertThatThrownBy(() -> moduleService.saveModule(ROOM, mod.moduleId(), owner, null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("INVALID_REQUEST");
        assertThat(mod.version()).isEqualTo(1);
        assertThat(mod.savedText()).isEqualTo("v1\n");
        assertThat(mod.dirty()).isTrue();
    }

    @Test
    @DisplayName("D6 F (limit 0): with the size limit disabled a 2 MiB save is accepted")
    void zeroSizeLimit_meansNoLimit() {
        ReflectionTestUtils.setField(moduleService, "maxModuleSizeBytes", 0L);
        ModuleRecord mod = moduleService.createModule(ROOM, owner.getMemberId(), "big.py", false);
        String text = "a".repeat(2 * 1024 * 1024);

        ModuleRecord saved = moduleService.saveModule(ROOM, mod.moduleId(), owner, text);

        assertThat(saved.version()).isEqualTo(1);
        assertThat(saved.savedText()).hasSize(2 * 1024 * 1024);
    }

    @Test
    @DisplayName("canEdit: null member, unknown module and module owner")
    void canEdit_nullMemberUnknownModuleAndOwner() {
        ModuleRecord mod = moduleService.createModule(ROOM, owner.getMemberId(), "main.py", false);

        assertThat(moduleService.canEdit(ROOM, mod.moduleId(), null)).isFalse();
        assertThat(moduleService.canEdit(ROOM, "no-such-module-id-0000", owner)).isFalse();
        assertThat(moduleService.canEdit(ROOM, mod.moduleId(), owner)).isTrue();
    }
}

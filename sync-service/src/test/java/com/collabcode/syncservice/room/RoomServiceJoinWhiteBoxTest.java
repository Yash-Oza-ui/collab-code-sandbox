package com.collabcode.syncservice.room;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * White-box tests for {@link RoomService#join(String, String, String, String, boolean)}.
 *
 * <p>The existing RoomServiceTest already drives most paths of the join CFG
 * (docs/testing/white-box-unit-testing.md). JaCoCo showed branch outcomes that no
 * test reached at line 92 (D1, 3 of 4 taken) and line 124 (D6, 1 of 2 taken). The tests
 * below drive both ways D1 can be true (unknown room, closed room), a member limit of 0
 * ({@code maxMembersPerRoom > 0} false) and the limit's boundary values. The third
 * missed outcome, at line 137, cannot be reached (see roleTernary_bothOutcomes_andCanRunAlwaysTrue).
 */
class RoomServiceJoinWhiteBoxTest {

    private static final String ROOM_ID = "Wb1-Jn2Ts3Rm4Id5Xx6Yy7";

    private RoomStore store;
    private RoomService service;

    @BeforeEach
    void setUp() {
        store = new RoomStore();
        service = new RoomService(store);
    }

    private Room pairRoom() {
        Room room = new Room(ROOM_ID, RoomMode.PAIR, "teach_interview", null, OwnerTokens.hash("secret"));
        store.put(room);
        return room;
    }

    @Test
    @DisplayName("D1 T (room == null): unknown room id is refused with ROOM_CLOSED")
    void unknownRoom_isRefusedWithRoomClosed() {
        JoinOutcome outcome = service.join("No-Such-Room-000000000", "sess-1", "Ann", null);

        assertThat(outcome.isJoined()).isFalse();
        assertThat(outcome.getRefusedReason()).isEqualTo("ROOM_CLOSED");
    }

    @Test
    @DisplayName("D1 T (room.isClosed()): closed room is refused with ROOM_CLOSED, roster unchanged")
    void closedRoom_isRefusedWithRoomClosed_evenForHostToken() {
        Room room = pairRoom();
        assertThat(service.join(ROOM_ID, "sess-host", "Host", "secret").isJoined()).isTrue();
        room.close();

        JoinOutcome guest = service.join(ROOM_ID, "sess-guest", "Guest", null);
        JoinOutcome host = service.join(ROOM_ID, "sess-host-2", "Host2", "secret");

        assertThat(guest.getRefusedReason()).isEqualTo("ROOM_CLOSED");
        assertThat(host.getRefusedReason()).isEqualTo("ROOM_CLOSED");
        assertThat(service.roster(ROOM_ID)).hasSize(1);
    }

    @Test
    @DisplayName("D6 F (max == 0): a limit of 0 disables the member cap")
    void zeroMemberLimit_meansNoCap() {
        ReflectionTestUtils.setField(service, "maxMembersPerRoom", 0);
        pairRoom();

        for (int i = 0; i < 15; i++) {
            JoinOutcome outcome = service.join(ROOM_ID, "sess-" + i, "User" + i, i == 0 ? "secret" : null);
            assertThat(outcome.isJoined()).as("join #%d", i).isTrue();
        }
        assertThat(service.roster(ROOM_ID)).hasSize(15);
    }

    @Test
    @DisplayName("D6 boundary: with a cap of 3, size 2 joins (size < max) and size 3 is refused (size == max)")
    void memberCap_boundaryValues() {
        ReflectionTestUtils.setField(service, "maxMembersPerRoom", 3);
        pairRoom();
        assertThat(service.join(ROOM_ID, "s0", "U0", "secret").isJoined()).isTrue();
        assertThat(service.join(ROOM_ID, "s1", "U1", null).isJoined()).isTrue();

        assertThat(service.join(ROOM_ID, "s2", "U2", null).isJoined()).isTrue();      // size 2 < 3
        JoinOutcome refused = service.join(ROOM_ID, "s3", "U3", null);               // size 3 == 3
        assertThat(refused.getRefusedReason()).isEqualTo("ROOM_FULL");
        assertThat(service.roster(ROOM_ID)).hasSize(3);
    }

    @Test
    @DisplayName("D8 both outcomes: owner token gives HOST, no token gives PARTICIPANT; canRun is true for both")
    void roleTernary_bothOutcomes_andCanRunAlwaysTrue() {
        pairRoom();
        Member host = service.join(ROOM_ID, "s-h", "Host", "secret").getMember();
        Member guest = service.join(ROOM_ID, "s-g", "Guest", null).getMember();

        assertThat(host.getRole()).isEqualTo(Role.HOST);
        assertThat(guest.getRole()).isEqualTo(Role.PARTICIPANT);
        // Line 137 (canRun = role != OBSERVER): join() only ever assigns HOST or PARTICIPANT,
        // so the OBSERVER outcome of this condition cannot be reached from join().
        assertThat(host.isCanRun()).isTrue();
        assertThat(guest.isCanRun()).isTrue();
    }
}

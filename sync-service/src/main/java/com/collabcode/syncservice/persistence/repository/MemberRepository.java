package com.collabcode.syncservice.persistence.repository;

import com.collabcode.syncservice.persistence.entity.MemberEntity;
import com.collabcode.syncservice.persistence.entity.MemberKey;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.Instant;
import java.util.List;

/** Access to {@code sync.room_member}. */
public interface MemberRepository extends JpaRepository<MemberEntity, MemberKey> {

    /**
     * Every member row of a room, removed ones included: the start-up load keeps the
     * active and blocked ones and uses the rest only to name the last saver (FR28).
     */
    List<MemberEntity> findByRoomPkOrderByMemberIdAsc(Long roomPk);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update MemberEntity m set m.role = :role, m.canEdit = :canEdit, m.canRun = :canRun "
            + "where m.roomPk = :roomPk and m.memberId = :memberId and m.removedAt is null")
    int updateRights(@Param("roomPk") Long roomPk, @Param("memberId") String memberId,
                     @Param("role") String role, @Param("canEdit") boolean canEdit, @Param("canRun") boolean canRun);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update MemberEntity m set m.removedAt = :removedAt, m.blocked = true "
            + "where m.roomPk = :roomPk and m.memberId = :memberId and m.removedAt is null")
    int markRemovedAndBlocked(@Param("roomPk") Long roomPk, @Param("memberId") String memberId,
                              @Param("removedAt") Instant removedAt);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update MemberEntity m set m.blocked = false "
            + "where m.roomPk = :roomPk and m.memberId = :memberId and m.blocked = true")
    int unblock(@Param("roomPk") Long roomPk, @Param("memberId") String memberId);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update MemberEntity m set m.blocked = false where m.roomPk = :roomPk and m.blocked = true")
    int unblockAll(@Param("roomPk") Long roomPk);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("delete from MemberEntity m where m.roomPk = :roomPk")
    int deleteByRoomPk(@Param("roomPk") Long roomPk);
}

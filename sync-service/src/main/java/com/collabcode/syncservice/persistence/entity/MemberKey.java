package com.collabcode.syncservice.persistence.entity;

import java.io.Serializable;
import java.util.Objects;

/** Composite key of {@code sync.room_member}: a member id is unique inside its room. */
public class MemberKey implements Serializable {

    private Long roomPk;
    private String memberId;

    protected MemberKey() {
    }

    public MemberKey(Long roomPk, String memberId) {
        this.roomPk = roomPk;
        this.memberId = memberId;
    }

    @Override
    public boolean equals(Object o) {
        return o instanceof MemberKey k && Objects.equals(roomPk, k.roomPk) && Objects.equals(memberId, k.memberId);
    }

    @Override
    public int hashCode() {
        return Objects.hash(roomPk, memberId);
    }
}

package com.collabcode.syncservice.persistence;

import com.collabcode.syncservice.room.Role;

/** The role and permission columns of one active {@code room_member} row. */
public record MemberRights(String memberId, Role role, boolean canEdit, boolean canRun) {
}

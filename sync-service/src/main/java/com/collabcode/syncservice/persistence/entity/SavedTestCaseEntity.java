package com.collabcode.syncservice.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/** Row of {@code sync.saved_test_case}: a member's saved minimised input (FR38.2, US-72). */
@Entity
@Table(name = "saved_test_case", schema = "sync")
public class SavedTestCaseEntity {

    @Id
    @Column(name = "id", nullable = false)
    private UUID id;

    @Column(name = "room_pk", nullable = false)
    private Long roomPk;

    @Column(name = "member_id", nullable = false, length = 32)
    private String memberId;

    @Column(name = "input", nullable = false, columnDefinition = "text")
    private String input;

    @Column(name = "failure_type", nullable = false, length = 12)
    private String failureType;

    @Column(name = "language", nullable = false, length = 10)
    private String language;

    @Column(name = "expected_output", columnDefinition = "text")
    private String expectedOutput;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    protected SavedTestCaseEntity() {
    }

    public SavedTestCaseEntity(UUID id, Long roomPk, String memberId, String input, String failureType,
                               String language, String expectedOutput, Instant createdAt) {
        this.id = id;
        this.roomPk = roomPk;
        this.memberId = memberId;
        this.input = input;
        this.failureType = failureType;
        this.language = language;
        this.expectedOutput = expectedOutput;
        this.createdAt = createdAt;
    }

    public UUID getId() { return id; }
    public Long getRoomPk() { return roomPk; }
    public String getMemberId() { return memberId; }
    public String getInput() { return input; }
    public String getFailureType() { return failureType; }
    public String getLanguage() { return language; }
    public String getExpectedOutput() { return expectedOutput; }
    public Instant getCreatedAt() { return createdAt; }
}

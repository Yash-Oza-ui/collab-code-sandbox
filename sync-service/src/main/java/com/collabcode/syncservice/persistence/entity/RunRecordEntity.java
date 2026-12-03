package com.collabcode.syncservice.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.Instant;

/**
 * Row of {@code sync.run_record} (FR29, US-52). Holds no code, no stdin and no
 * session id: file names, an input hash and measurements only.
 */
@Entity
@Table(name = "run_record", schema = "sync")
public class RunRecordEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "room_pk", nullable = false)
    private Long roomPk;

    @Column(name = "runner_member_id", length = 32)
    private String runnerMemberId;

    @Column(name = "runner_display_name", nullable = false, length = 50)
    private String runnerDisplayName;

    @Column(name = "ran_at", nullable = false)
    private Instant ranAt;

    @Column(name = "language", nullable = false, length = 10)
    private String language;

    @JdbcTypeCode(SqlTypes.ARRAY)
    @Column(name = "files", nullable = false, columnDefinition = "text[]")
    private String[] files;

    @Column(name = "input_hash", nullable = false, length = 64)
    private String inputHash;

    @Column(name = "execution_time_ms", nullable = false)
    private double executionTimeMs;

    @Column(name = "peak_memory_mb", nullable = false)
    private double peakMemoryMb;

    protected RunRecordEntity() {
    }

    public RunRecordEntity(Long roomPk, String runnerMemberId, String runnerDisplayName, Instant ranAt,
                           String language, String[] files, String inputHash,
                           double executionTimeMs, double peakMemoryMb) {
        this.roomPk = roomPk;
        this.runnerMemberId = runnerMemberId;
        this.runnerDisplayName = runnerDisplayName;
        this.ranAt = ranAt;
        this.language = language;
        this.files = files;
        this.inputHash = inputHash;
        this.executionTimeMs = executionTimeMs;
        this.peakMemoryMb = peakMemoryMb;
    }

    public Long getId() { return id; }
    public Long getRoomPk() { return roomPk; }
    public String getRunnerMemberId() { return runnerMemberId; }
    public String getRunnerDisplayName() { return runnerDisplayName; }
    public Instant getRanAt() { return ranAt; }
    public String getLanguage() { return language; }
    public String[] getFiles() { return files; }
    public String getInputHash() { return inputHash; }
    public double getExecutionTimeMs() { return executionTimeMs; }
    public double getPeakMemoryMb() { return peakMemoryMb; }
}

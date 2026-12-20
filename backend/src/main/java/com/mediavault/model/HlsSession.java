package com.mediavault.model;

import java.nio.file.Path;
import java.time.Instant;

public class HlsSession {

    private final String id;
    private final String videoId;
    private final String variantKey;
    private final Path directory;
    private final Path playlistPath;
    private final Instant createdAt;

    private volatile Instant lastAccessedAt;
    private volatile Process process;
    private volatile boolean stopped;

    public HlsSession(String id, String videoId, String variantKey, Path directory) {
        this.id = id;
        this.videoId = videoId;
        this.variantKey = variantKey == null ? "" : variantKey;
        this.directory = directory;
        this.playlistPath = directory.resolve("index.m3u8");
        this.createdAt = Instant.now();
        this.lastAccessedAt = Instant.now();
    }

    public String getId() {
        return id;
    }

    public String getVideoId() {
        return videoId;
    }

    public String getVariantKey() {
        return variantKey;
    }

    public Path getDirectory() {
        return directory;
    }

    public Path getPlaylistPath() {
        return playlistPath;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getLastAccessedAt() {
        return lastAccessedAt;
    }

    public void updateLastAccessedAt() {
        this.lastAccessedAt = Instant.now();
    }

    public Process getProcess() {
        return process;
    }

    public void setProcess(Process process) {
        this.process = process;
    }

    public boolean isStopped() {
        return stopped;
    }

    public void markStopped() {
        this.stopped = true;
    }

    public boolean isProcessRunning() {
        return process != null && process.isAlive();
    }

    public boolean isConversionSuccessful() {
        return process != null
                && !process.isAlive()
                && process.exitValue() == 0;
    }
}
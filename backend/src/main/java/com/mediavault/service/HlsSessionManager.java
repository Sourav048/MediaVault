package com.mediavault.service;

import com.mediavault.model.HlsSession;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

@Service
public class HlsSessionManager {

    private final ConcurrentHashMap<String, HlsSession> sessions =
            new ConcurrentHashMap<>();

    private final Path baseDirectory = Path.of(
            System.getProperty("java.io.tmpdir"),
            "mediavault-hls"
    );

    private static final int MAX_ACTIVE_SESSIONS = 2;

    private static final Duration MAX_INACTIVE_TIME =
            Duration.ofMinutes(10);

    public synchronized HlsSession createSession(String videoId) {
        return createSession(videoId, "");
    }

    public synchronized HlsSession createSession(String videoId, String variantKey) {
        String normalizedVariant = variantKey == null ? "" : variantKey;

        for (HlsSession session : List.copyOf(sessions.values())) {

            if (session.getVideoId().equals(videoId)
                    && !session.isStopped()) {

                if (normalizedVariant.equals(session.getVariantKey())) {
                    if (session.isProcessRunning()) {
                        session.updateLastAccessedAt();
                        return session;
                    }

                    if (session.isConversionSuccessful()
                            && Files.isRegularFile(session.getPlaylistPath())
                            && fileHasContent(session.getPlaylistPath())) {

                        session.updateLastAccessedAt();
                        return session;
                    }
                }

                removeSession(session.getId());
            }
        }

        if (sessions.size() >= MAX_ACTIVE_SESSIONS) {
            throw new IllegalStateException(
                    "Another video conversion is active. "
                    + "Please stop that playback first."
            );
        }

        try {

            Files.createDirectories(baseDirectory);

            String sessionId = UUID.randomUUID().toString();

            Path directory = baseDirectory.resolve(sessionId);

            Files.createDirectories(directory);

            HlsSession session = new HlsSession(
                    sessionId,
                    videoId,
                    normalizedVariant,
                    directory
            );

            sessions.put(sessionId, session);

            return session;

        } catch (IOException e) {

            throw new RuntimeException(
                    "Could not create HLS session", e
            );
        }
    }

    public Optional<HlsSession> getSession(String sessionId) {
        return Optional.ofNullable(sessions.get(sessionId));
    }

    public void touchSession(String sessionId) {

        HlsSession session = sessions.get(sessionId);

        if (session != null && !session.isStopped()) {
            session.updateLastAccessedAt();
        }
    }

    public synchronized void removeSession(String sessionId) {

        HlsSession session = sessions.remove(sessionId);

        if (session == null) {
            return;
        }

        session.markStopped();

        stopProcess(session);

        deleteDirectory(session.getDirectory());
    }

    @Scheduled(fixedDelay = 60000)
    public void cleanupExpiredSessions() {

        Instant expirationTime =
                Instant.now().minus(MAX_INACTIVE_TIME);

        sessions.forEach((id, session) -> {

            if (session.getLastAccessedAt().isBefore(expirationTime)) {
                removeSession(id);
            }
        });
    }

    private boolean fileHasContent(Path path) {

        try {
            return Files.size(path) > 0;
        } catch (IOException e) {
            return false;
        }
    }

    private void stopProcess(HlsSession session) {

        Process process = session.getProcess();

        if (process == null || !process.isAlive()) {
            return;
        }

        process.destroy();

        try {

            if (!process.waitFor(2, TimeUnit.SECONDS)) {
                process.destroyForcibly();
                process.waitFor(2, TimeUnit.SECONDS);
            }

        } catch (InterruptedException e) {

            process.destroyForcibly();
            Thread.currentThread().interrupt();
        }
    }

    private void deleteDirectory(Path directory) {

        if (!Files.exists(directory)) {
            return;
        }

        try (var paths = Files.walk(directory)) {

            paths.sorted(Comparator.reverseOrder())
                    .forEach(path -> {

                        try {
                            Files.deleteIfExists(path);
                        } catch (IOException e) {
                            System.err.println(
                                    "Could not delete HLS file: " + path
                            );
                        }
                    });

        } catch (IOException e) {
            System.err.println(
                    "Could not clean HLS directory: " + e.getMessage()
            );
        }
    }
}
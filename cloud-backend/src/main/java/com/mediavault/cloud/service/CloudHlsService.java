package com.mediavault.cloud.service;

import com.mediavault.cloud.model.CloudVideo;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

@Service
public class CloudHlsService implements DisposableBean {
    private static final long SESSION_IDLE_MS = 4 * 60 * 1000L;
    private static final Pattern SAFE_SEGMENT = Pattern.compile("^[A-Za-z0-9._-]+\\.ts$");

    public static class HlsSession {
        public final String sessionId;
        public final Path directory;
        public final Process process;
        public final int height;
        public final double startSeconds;
        public volatile long lastAccessedMs;

        HlsSession(String sessionId, Path directory, Process process, int height, double startSeconds) {
            this.sessionId = sessionId;
            this.directory = directory;
            this.process = process;
            this.height = height;
            this.startSeconds = startSeconds;
            this.lastAccessedMs = System.currentTimeMillis();
        }
    }

    private record TierSpec(int height, int maxLong, int maxShort, String vBitrate, String maxRate, String bufSize, String aBitrate) {}

    private final Map<String, HlsSession> sessions = new ConcurrentHashMap<>();
    private final ScheduledExecutorService reaper = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "mv-cloud-hls-reaper");
        t.setDaemon(true);
        return t;
    });

    public CloudHlsService() {
        reaper.scheduleAtFixedRate(this::cleanupExpired, 60, 60, TimeUnit.SECONDS);
    }

    public synchronized HlsSession startSession(CloudVideo video, String signedVideoUrl, int requestedHeight, double startSeconds, int audioStreamIndex) {
        // Keep RAM safe on constrained hosts: stop any previous active HLS transcode before starting a new one.
        stopAll();

        TierSpec spec = resolveTier(requestedHeight);
        double safeStart = Math.max(0, startSeconds);
        String sessionId = UUID.randomUUID().toString().replace("-", "").substring(0, 12);

        Path dir = null;
        Process process = null;
        try {
            dir = Files.createTempDirectory("mv-cloud-hls-" + sessionId + "-");

            boolean portrait = video.getVideoHeight() > video.getVideoWidth() && video.getVideoWidth() > 0;
            int boxW = portrait ? spec.maxShort : spec.maxLong;
            int boxH = portrait ? spec.maxLong : spec.maxShort;
            String scaleFilter = String.format(
                    Locale.ROOT,
                    "scale=w=min(iw\\,%d):h=min(ih\\,%d):force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2",
                    boxW, boxH
            );

            List<String> cmd = new ArrayList<>();
            cmd.add("ffmpeg");
            cmd.addAll(List.of("-y", "-hide_banner", "-loglevel", "error"));
            if (safeStart > 0.5) {
                cmd.addAll(List.of("-ss", String.format(Locale.ROOT, "%.2f", safeStart)));
            }
            cmd.addAll(List.of("-i", signedVideoUrl, "-map", "0:v:0"));
            if (audioStreamIndex >= 0) {
                cmd.addAll(List.of("-map", "0:" + audioStreamIndex + "?"));
            } else {
                cmd.addAll(List.of("-map", "0:a:0?"));
            }
            cmd.addAll(List.of(
                    "-vf", scaleFilter,
                    "-c:v", "libx264",
                    "-preset", "ultrafast",
                    "-tune", "zerolatency",
                    "-profile:v", "baseline",
                    "-pix_fmt", "yuv420p",
                    "-threads", "1",
                    "-b:v", spec.vBitrate,
                    "-maxrate", spec.maxRate,
                    "-bufsize", spec.bufSize,
                    "-g", "48",
                    "-sc_threshold", "0",
                    "-c:a", "aac",
                    "-b:a", spec.aBitrate,
                    "-ac", "2",
                    "-avoid_negative_ts", "make_zero",
                    "-f", "hls",
                    "-hls_time", "4",
                    "-hls_list_size", "40",
                    "-hls_flags", "delete_segments",
                    "-hls_segment_filename", dir.resolve("seg_%05d.ts").toString(),
                    dir.resolve("playlist.m3u8").toString()
            ));

            process = new ProcessBuilder(cmd)
                    .redirectError(ProcessBuilder.Redirect.DISCARD)
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .start();

            HlsSession session = new HlsSession(sessionId, dir, process, spec.height, safeStart);
            sessions.put(sessionId, session);
            return session;
        } catch (IOException e) {
            if (process != null) process.destroyForcibly();
            deleteDirQuietly(dir);
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "Could not start quality stream.");
        }
    }

    public byte[] readPlaylist(String sessionId) {
        HlsSession session = sessions.get(sessionId);
        if (session == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "HLS session expired.");
        }
        session.lastAccessedMs = System.currentTimeMillis();

        Path playlist = session.directory.resolve("playlist.m3u8");
        if (!Files.exists(playlist)) {
            if (!session.process.isAlive() && session.process.exitValue() != 0) {
                stopSession(sessionId);
                throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "Transcode failed.");
            }
            return null;
        }

        try {
            byte[] data = Files.readAllBytes(playlist);
            String text = new String(data, StandardCharsets.UTF_8);
            if (!text.contains(".ts")) {
                return null;
            }
            return data;
        } catch (IOException e) {
            return null;
        }
    }

    public byte[] readSegment(String sessionId, String filename) {
        if (filename == null || !SAFE_SEGMENT.matcher(filename).matches()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        HlsSession session = sessions.get(sessionId);
        if (session == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
        session.lastAccessedMs = System.currentTimeMillis();

        Path seg = session.directory.resolve(filename).normalize();
        if (!seg.startsWith(session.directory) || !Files.exists(seg)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
        try {
            return Files.readAllBytes(seg);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
    }

    public synchronized void stopSession(String sessionId) {
        if (sessionId == null || sessionId.isBlank()) return;
        HlsSession session = sessions.remove(sessionId);
        if (session != null) {
            destroySession(session);
        }
    }

    private synchronized void stopAll() {
        List<String> keys = new ArrayList<>(sessions.keySet());
        for (String key : keys) {
            stopSession(key);
        }
    }

    private synchronized void cleanupExpired() {
        long now = System.currentTimeMillis();
        List<String> expired = new ArrayList<>();
        for (Map.Entry<String, HlsSession> entry : sessions.entrySet()) {
            if (now - entry.getValue().lastAccessedMs > SESSION_IDLE_MS) {
                expired.add(entry.getKey());
            }
        }
        for (String key : expired) {
            stopSession(key);
        }
    }

    @Override
    public void destroy() {
        reaper.shutdownNow();
        stopAll();
    }

    private void destroySession(HlsSession session) {
        try {
            if (session.process != null && session.process.isAlive()) {
                session.process.destroyForcibly();
                session.process.waitFor(2, TimeUnit.SECONDS);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception ignored) {
        }
        deleteDirQuietly(session.directory);
    }

    private void deleteDirQuietly(Path dir) {
        if (dir == null || !Files.exists(dir)) return;
        try (Stream<Path> walk = Files.walk(dir)) {
            walk.sorted(Comparator.reverseOrder()).forEach(p -> {
                try { Files.deleteIfExists(p); } catch (IOException ignored) {}
            });
        } catch (IOException ignored) {
        }
    }

    private TierSpec resolveTier(int height) {
        if (height >= 1440) return new TierSpec(1440, 2560, 1440, "4500k", "5500k", "9000k", "128k");
        if (height >= 1080) return new TierSpec(1080, 1920, 1080, "2800k", "3500k", "5600k", "128k");
        if (height >= 720) return new TierSpec(720, 1280, 720, "1500k", "1900k", "3000k", "128k");
        if (height >= 480) return new TierSpec(480, 854, 480, "850k", "1100k", "1700k", "96k");
        if (height >= 360) return new TierSpec(360, 640, 360, "500k", "650k", "1000k", "96k");
        if (height >= 240) return new TierSpec(240, 426, 240, "280k", "380k", "560k", "64k");
        return new TierSpec(144, 256, 144, "140k", "200k", "280k", "64k");
    }
}

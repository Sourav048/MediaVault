package com.mediavault.service;

import com.mediavault.model.Video;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Optional;
import java.util.concurrent.TimeUnit;

@Service
public class ThumbnailService {

    private final VideoService videoService;

    @Value("${mediavault.ffmpeg-path}")
    private String ffmpegPath;

    @Value("${mediavault.allowed-root}")
    private String allowedRoot;

    @Value("${mediavault.thumbnail-dir}")
    private String thumbnailDirectory;

    public ThumbnailService(VideoService videoService) {
        this.videoService = videoService;
    }

    public synchronized Optional<Path> getThumbnail(String videoId) {

        try {
            Optional<Video> optionalVideo = videoService.getVideoById(videoId);

            if (optionalVideo.isEmpty()) {
                return Optional.empty();
            }

            Video video = optionalVideo.get();

            Path root = Paths.get(allowedRoot).toAbsolutePath().normalize();
            Path videoPath = Paths.get(video.getFilePath()).toAbsolutePath().normalize();

            // Prevent access outside the registered media root.
            if (!videoPath.startsWith(root) || !Files.isRegularFile(videoPath)) {
                return Optional.empty();
            }

            Path thumbnailDir = Paths.get(thumbnailDirectory);
            Files.createDirectories(thumbnailDir);

            Path thumbnailPath = thumbnailDir.resolve(videoId + ".jpg");

            // Reuse an existing thumbnail.
            if (Files.isRegularFile(thumbnailPath)
                    && Files.size(thumbnailPath) > 0) {
                return Optional.of(thumbnailPath);
            }

            double dur = video.getDurationSeconds();
            String seekTimestamp = "00:00:02";
            if (dur > 20.0) {
                long seekSec = Math.min(90L, Math.max(5L, Math.round(dur * 0.1)));
                long hh = seekSec / 3600;
                long mm = (seekSec % 3600) / 60;
                long ss = seekSec % 60;
                seekTimestamp = String.format("%02d:%02d:%02d", hh, mm, ss);
            }

            ProcessBuilder builder = new ProcessBuilder(
                    ffmpegPath,
                    "-hide_banner",
                    "-loglevel", "error",
                    "-threads", "1",
                    "-filter_threads", "1",
                    "-ss", seekTimestamp,
                    "-i", videoPath.toString(),
                    "-frames:v", "1",
                    "-vf", "scale=480:-2",
                    "-q:v", "5",
                    "-y",
                    thumbnailPath.toString()
            );

            builder.redirectOutput(ProcessBuilder.Redirect.DISCARD);
            builder.redirectError(ProcessBuilder.Redirect.DISCARD);

            Process process = builder.start();

            boolean completed = process.waitFor(45, TimeUnit.SECONDS);

            if (!completed) {
                process.destroyForcibly();
                Files.deleteIfExists(thumbnailPath);
                return Optional.empty();
            }

            if (process.exitValue() != 0
                    || !Files.isRegularFile(thumbnailPath)
                    || Files.size(thumbnailPath) == 0) {

                Files.deleteIfExists(thumbnailPath);
                return Optional.empty();
            }

            return Optional.of(thumbnailPath);

        } catch (IOException | InterruptedException e) {
            Thread.currentThread().interrupt();

            return Optional.empty();
        }
    }
}
package com.mediavault.service;

import com.mediavault.model.Video;
import com.mediavault.repository.MediaFolderRepository;
import com.mediavault.repository.VideoRepository;

import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.nio.file.Path;
import java.io.IOException;
import java.util.Set;
import java.util.List;
import java.util.HashSet;
import java.util.Locale;
import java.util.stream.Stream;

@Service
public class VideoScannerService {

    private final MediaFolderRepository folderRepository;
    private final VideoRepository videoRepository;

    private static final Set<String> VIDEO_EXTENSIONS = Set.of(
            "mp4", "mkv", "avi", "mov", "webm",
            "mpeg", "mpg", "3gp", "wmv", "flv", "m4v"
    );

    public VideoScannerService(
            MediaFolderRepository folderRepository,
            VideoRepository videoRepository) {

        this.folderRepository = folderRepository;
        this.videoRepository = videoRepository;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void scanOnStartup() {
        System.out.println("MediaVault: Starting automatic library synchronization...");
        scanRegisteredFolders();
    }

    private boolean isVideoFile(Path file) {

        String filename = file.getFileName().toString();
        int lastDot = filename.lastIndexOf(".");

        if (lastDot == -1) {
            return false;
        }

        String extension = filename.substring(lastDot + 1)
                .toLowerCase(Locale.ROOT);

        return VIDEO_EXTENSIONS.contains(extension);
    }

    public synchronized void scanRegisteredFolders() {

        Set<String> discoveredFiles = new HashSet<>();
        List<Path> successfullyScannedRoots = new java.util.ArrayList<>();

        var folders = folderRepository.findAll();

        for (var folder : folders) {

            Path root = Path.of(folder.getPath())
                    .toAbsolutePath()
                    .normalize();

            System.out.println("Scanning folder: " + root);

            if (!java.nio.file.Files.isDirectory(root)
                    || !java.nio.file.Files.isReadable(root)) {

                System.err.println("Skipping unavailable folder: " + root);
                continue;
            }

            try (Stream<Path> paths = java.nio.file.Files.walk(root)) {

                List<Path> files = paths
                        .filter(java.nio.file.Files::isRegularFile)
                        .filter(this::isVideoFile)
                        .toList();

                // Only mark this root successful after its complete scan.
                successfullyScannedRoots.add(root);

                for (Path file : files) {

                    Path normalized = file.toAbsolutePath().normalize();

                    discoveredFiles.add(
                            normalized.toString().toLowerCase(Locale.ROOT)
                    );

                    saveVideoMetadata(normalized, folder.getName());
                }

            } catch (IOException | java.io.UncheckedIOException e) {

                // Never remove database records after an incomplete scan.
                System.err.println("Could not complete scan: " + root);
            }
        }

        removeMissingVideos(discoveredFiles, successfullyScannedRoots);

        System.out.println("MediaVault: Library synchronization completed.");
    }

    private void removeMissingVideos(
            Set<String> discoveredFiles,
            List<Path> successfullyScannedRoots) {

        int removed = 0;

        for (Video video : videoRepository.findAll()) {

            if (video.getFilePath() == null) {
                continue;
            }

            try {

                Path videoPath = Path.of(video.getFilePath())
                        .toAbsolutePath()
                        .normalize();

                boolean belongsToScannedRoot =
                        successfullyScannedRoots.stream()
                                .anyMatch(videoPath::startsWith);

                if (!belongsToScannedRoot) {
                    continue;
                }

                String normalizedPath = videoPath.toString()
                        .toLowerCase(Locale.ROOT);

                if (!discoveredFiles.contains(normalizedPath)) {

                    videoRepository.delete(video);
                    removed++;

                    System.out.println(
                            "Removed missing video record: " + video.getTitle()
                    );
                }

            } catch (RuntimeException e) {
                System.err.println(
                        "Could not verify video record: " + video.getId()
                );
            }
        }

        System.out.println("Removed stale records: " + removed);
    }

    private void saveVideoMetadata(Path videoPath, String category) {

        try {

            String filePath = videoPath.toString();

            Video video = videoRepository.findByFilePath(filePath)
                    .orElseGet(Video::new);

            String filename = videoPath.getFileName().toString();
            int lastDot = filename.lastIndexOf(".");

            String title = lastDot == -1
                    ? filename
                    : filename.substring(0, lastDot);

            video.setTitle(title);
            video.setOriginalFilename(filename);
            video.setFilePath(filePath);
            video.setCategory(category);
            video.setSize(java.nio.file.Files.size(videoPath));

            String contentType =
                    java.nio.file.Files.probeContentType(videoPath);

            video.setContentType(
                    contentType != null
                            ? contentType
                            : "application/octet-stream"
            );

            video.setLastModified(
                    java.nio.file.Files.getLastModifiedTime(videoPath)
                            .toInstant()
            );

            if (video.getAddedAt() == null) {
                video.setAddedAt(Instant.now());
            }

            videoRepository.save(video);

        } catch (IOException e) {

            System.err.println("Could not read video: " + videoPath);
        }
    }
}
package com.mediavault.service;

import com.mediavault.model.Video;
import com.mediavault.repository.MediaFolderRepository;
import com.mediavault.repository.VideoRepository;
import com.mediavault.util.SubtitleUtils;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Path;
import java.time.Instant;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

@Service
public class VideoScannerService {

    private final MediaFolderRepository folderRepository;
    private final VideoRepository videoRepository;
    private final MetadataLookupService metadataLookupService;
    private final ObjectMapper objectMapper = new ObjectMapper();

    @Value("${mediavault.ffprobe-path:ffprobe}")
    private String ffprobePath;

    @Value("${mediavault.allowed-root:}")
    private String allowedRoot;

    @Value("${mediavault.thumbnail-dir}")
    private String thumbnailDirectory;

    private static final Set<String> VIDEO_EXTENSIONS = Set.of(
            "mp4", "mkv", "avi", "mov", "webm",
            "mpeg", "mpg", "3gp", "wmv", "flv", "m4v"
    );

    private static final Set<String> SUBTITLE_EXTENSIONS = Set.of("srt", "vtt");

    private static final Pattern EPISODE_PATTERN_SE =
            Pattern.compile("^(.*?)[.\\s_-]+[Ss](\\d{1,2})[Ee](\\d{1,3})\\b");
    private static final Pattern EPISODE_PATTERN_X =
            Pattern.compile("^(.*?)[.\\s_-]+(\\d{1,2})x(\\d{1,2})\\b");
    private static final Pattern YEAR_PATTERN =
            Pattern.compile("\\b(19\\d{2}|20\\d{2}|2100)\\b");
    private static final Pattern BRACKETS_PATTERN =
            Pattern.compile("\\[[^\\]]*]|\\([^)]*\\)");
    private static final Pattern CUTOFF_PATTERN =
            Pattern.compile("(?i)\\b(19\\d{2}|20\\d{2}|2160p|1080p|1080i|720p|480p|4k|uhd|hdr|hdr10|dv|dolby|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|hdrip|dvdrip|dvd|remux|x264|x265|h264|h265|hevc|avc|av1|aac|ac3|dts|dts-hd|flac|truehd|atmos|repack|proper|yts|rarbg|yify|nogrp|cinephiles)\\b");

    public VideoScannerService(
            MediaFolderRepository folderRepository,
            VideoRepository videoRepository,
            MetadataLookupService metadataLookupService) {

        this.folderRepository = folderRepository;
        this.videoRepository = videoRepository;
        this.metadataLookupService = metadataLookupService;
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
        Map<String, Optional<Map<String, Object>>> lookupCache = new HashMap<>();

        Path allowedRootPath = (allowedRoot != null && !allowedRoot.isBlank())
                ? Path.of(allowedRoot).toAbsolutePath().normalize()
                : null;

        var folders = folderRepository.findAll();

        for (var folder : folders) {

            Path root = Path.of(folder.getPath())
                    .toAbsolutePath()
                    .normalize();

            System.out.println("Scanning folder: " + root);

            if (!java.nio.file.Files.exists(root)) {
                if (allowedRootPath != null
                        && java.nio.file.Files.isDirectory(allowedRootPath)
                        && root.startsWith(allowedRootPath)
                        && !root.equals(allowedRootPath)) {
                    System.out.println("Removing deleted registered folder: " + root);
                    successfullyScannedRoots.add(root);
                    folderRepository.delete(folder);
                    continue;
                }
                System.err.println("Skipping unavailable folder: " + root);
                continue;
            }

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

                    saveVideoMetadata(normalized, folder.getName(), lookupCache);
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

                    cleanupVideoAssets(video);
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

    private void saveVideoMetadata(
            Path videoPath,
            String folderCategory,
            Map<String, Optional<Map<String, Object>>> lookupCache) {

        try {

            String filePath = videoPath.toString();

            Video video = videoRepository.findByFilePath(filePath)
                    .orElseGet(Video::new);

            String filename = videoPath.getFileName().toString();
            ParsedMediaName parsed = parseFilename(filename);

            video.setOriginalFilename(filename);
            video.setFilePath(filePath);
            video.setSize(java.nio.file.Files.size(videoPath));

            if (!video.isMetadataEdited()) {
                video.setTitle(parsed.title());
                video.setSeriesTitle(parsed.seriesTitle());
                video.setSeasonNumber(parsed.seasonNumber());
                video.setEpisodeNumber(parsed.episodeNumber());
                video.setReleaseYear(parsed.releaseYear());
                String resolvedCategory = (folderCategory != null && !folderCategory.isBlank()
                        && !"Uncategorized".equalsIgnoreCase(folderCategory.trim()))
                        ? folderCategory.trim()
                        : parsed.category();
                video.setCategory(resolvedCategory);

                if (video.getPosterUrl() == null || video.getPosterUrl().isBlank()) {
                    boolean isSeries = "Series".equalsIgnoreCase(resolvedCategory)
                            || (parsed.seriesTitle() != null && !parsed.seriesTitle().isBlank());
                    String lookupQuery = (parsed.seriesTitle() != null && !parsed.seriesTitle().isBlank())
                            ? parsed.seriesTitle()
                            : parsed.title();
                    String lookupType = isSeries ? "series" : "movie";
                    String cacheKey = lookupType + "::" + lookupQuery.toLowerCase(Locale.ROOT) + "::" + parsed.releaseYear();
                    Optional<Map<String, Object>> match = lookupCache.computeIfAbsent(
                            cacheKey,
                            k -> metadataLookupService.findBestMatch(lookupQuery, lookupType, parsed.releaseYear())
                    );
                    if (match.isPresent()) {
                        Map<String, Object> info = match.get();
                        String poster = String.valueOf(info.getOrDefault("posterUrl", ""));
                        if (poster.startsWith("https://")) {
                            video.setPosterUrl(poster);
                        }
                        if (video.getDescription() == null || video.getDescription().isBlank()) {
                            String desc = String.valueOf(info.getOrDefault("description", ""));
                            if (!desc.isBlank()) {
                                video.setDescription(desc);
                            }
                        }
                        if (video.getReleaseYear() == null && info.get("releaseYear") instanceof Integer y) {
                            video.setReleaseYear(y);
                        }
                    }
                }
            } else if (video.getCategory() == null || video.getCategory().isBlank()) {
                video.setCategory((folderCategory != null && !folderCategory.isBlank())
                        ? folderCategory.trim()
                        : parsed.category());
            }

            if (video.getVideoWidth() <= 0 || video.getDurationSeconds() <= 0) {
                probeTechnicalMetadata(video, videoPath);
            }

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

            Video savedVideo = videoRepository.save(video);
            attachSidecarSubtitles(savedVideo, videoPath);

        } catch (IOException e) {

            System.err.println("Could not read video: " + videoPath);
        }
    }

    private void attachSidecarSubtitles(Video video, Path videoPath) {
        if (video == null || video.getId() == null || thumbnailDirectory == null || thumbnailDirectory.isBlank()) {
            return;
        }
        Path parentDir = videoPath.getParent();
        if (parentDir == null || !java.nio.file.Files.isDirectory(parentDir)) {
            return;
        }

        String videoName = videoPath.getFileName().toString();
        int dotIdx = videoName.lastIndexOf('.');
        String videoBase = dotIdx > 0 ? videoName.substring(0, dotIdx) : videoName;
        String videoBaseLower = videoBase.toLowerCase(Locale.ROOT);

        List<Path> candidateSubs = new java.util.ArrayList<>();
        boolean singleVideoInParent = countVideosInDirectory(parentDir) <= 1;

        collectSubtitleMatches(parentDir, videoBaseLower, false, candidateSubs);
        for (String subFolderName : List.of("Subs", "subs", "Subtitles", "subtitles")) {
            Path subFolder = parentDir.resolve(subFolderName);
            if (java.nio.file.Files.isDirectory(subFolder)) {
                collectSubtitleMatches(subFolder, videoBaseLower, singleVideoInParent, candidateSubs);
                try (Stream<Path> nested = java.nio.file.Files.list(subFolder)) {
                    nested.filter(java.nio.file.Files::isDirectory).forEach(dir -> {
                        String dirLower = dir.getFileName().toString().toLowerCase(Locale.ROOT);
                        if (singleVideoInParent || dirLower.equals(videoBaseLower) || dirLower.startsWith(videoBaseLower)) {
                            collectSubtitleMatches(dir, videoBaseLower, true, candidateSubs);
                        }
                    });
                } catch (IOException ignored) {
                }
            }
        }

        List<Video.SubtitleTrack> current = video.getSubtitles() == null
                ? new java.util.ArrayList<>()
                : new java.util.ArrayList<>(video.getSubtitles());

        boolean changed = false;

        // Remove sidecar tracks whose source file was deleted on disk
        var iter = current.iterator();
        while (iter.hasNext()) {
            Video.SubtitleTrack existing = iter.next();
            String src = existing.getSourcePath();
            if (src != null && !src.isBlank()) {
                try {
                    if (!java.nio.file.Files.isRegularFile(Path.of(src))) {
                        deletePathIfInsideThumbDir(existing.getFilePath());
                        iter.remove();
                        changed = true;
                    }
                } catch (RuntimeException ignored) {
                }
            }
        }

        Set<String> existingSources = new HashSet<>();
        for (Video.SubtitleTrack track : current) {
            if (track.getSourcePath() != null && !track.getSourcePath().isBlank()) {
                existingSources.add(Path.of(track.getSourcePath()).toAbsolutePath().normalize().toString().toLowerCase(Locale.ROOT));
            }
        }

        Path thumbRoot = Path.of(thumbnailDirectory).toAbsolutePath().normalize();
        Path subDir = thumbRoot.resolve("subtitles").resolve(video.getId()).normalize();

        for (Path subFile : candidateSubs) {
            Path normalizedSub = subFile.toAbsolutePath().normalize();
            String key = normalizedSub.toString().toLowerCase(Locale.ROOT);
            if (existingSources.contains(key)) {
                continue;
            }
            try {
                long subSize = java.nio.file.Files.size(normalizedSub);
                if (subSize == 0 || subSize > 10L * 1024 * 1024) {
                    continue;
                }
                byte[] vttBytes = SubtitleUtils.convertToVttBytes(java.nio.file.Files.readAllBytes(normalizedSub));
                if (!subDir.startsWith(thumbRoot)) {
                    continue;
                }
                java.nio.file.Files.createDirectories(subDir);
                String subId = java.util.UUID.randomUUID().toString().substring(0, 8);
                Path dest = subDir.resolve(subId + ".vtt").normalize();
                if (!dest.startsWith(subDir)) {
                    continue;
                }
                java.nio.file.Files.write(dest, vttBytes);

                String subFilename = normalizedSub.getFileName().toString();
                int sDot = subFilename.lastIndexOf('.');
                String subBase = sDot > 0 ? subFilename.substring(0, sDot) : subFilename;
                String suffix = extractSubtitleSuffix(subBase, videoBase);
                String lang = SubtitleUtils.inferLanguageCode(suffix);
                String label = SubtitleUtils.formatLabel(suffix, lang);

                Video.SubtitleTrack track = new Video.SubtitleTrack();
                track.setId(subId);
                track.setLabel(label);
                track.setLanguage(lang);
                track.setFilePath(dest.toString());
                track.setSourcePath(normalizedSub.toString());
                current.add(track);
                existingSources.add(key);
                changed = true;
            } catch (IOException ignored) {
            }
        }

        if (changed) {
            video.setSubtitles(current);
            videoRepository.save(video);
        }
    }

    private int countVideosInDirectory(Path dir) {
        try (Stream<Path> list = java.nio.file.Files.list(dir)) {
            return (int) list.filter(java.nio.file.Files::isRegularFile)
                    .filter(this::isVideoFile)
                    .limit(2)
                    .count();
        } catch (IOException e) {
            return 2;
        }
    }

    private void collectSubtitleMatches(
            Path dir,
            String videoBaseLower,
            boolean acceptAllInDir,
            List<Path> out) {
        try (Stream<Path> list = java.nio.file.Files.list(dir)) {
            list.filter(java.nio.file.Files::isRegularFile)
                    .filter(this::isSubtitleFile)
                    .sorted()
                    .forEach(file -> {
                        if (acceptAllInDir) {
                            out.add(file);
                            return;
                        }
                        String name = file.getFileName().toString();
                        int dot = name.lastIndexOf('.');
                        String baseLower = (dot > 0 ? name.substring(0, dot) : name).toLowerCase(Locale.ROOT);
                        if (baseLower.equals(videoBaseLower)) {
                            out.add(file);
                        } else if (baseLower.startsWith(videoBaseLower) && baseLower.length() > videoBaseLower.length()) {
                            char next = baseLower.charAt(videoBaseLower.length());
                            if (next == '.' || next == '_' || next == '-' || next == ' ') {
                                out.add(file);
                            }
                        }
                    });
        } catch (IOException ignored) {
        }
    }

    private boolean isSubtitleFile(Path file) {
        String name = file.getFileName().toString();
        int dot = name.lastIndexOf('.');
        if (dot == -1) return false;
        return SUBTITLE_EXTENSIONS.contains(name.substring(dot + 1).toLowerCase(Locale.ROOT));
    }

    private String extractSubtitleSuffix(String subBase, String videoBase) {
        if (subBase.equalsIgnoreCase(videoBase)) {
            return "";
        }
        if (subBase.toLowerCase(Locale.ROOT).startsWith(videoBase.toLowerCase(Locale.ROOT))) {
            return subBase.substring(videoBase.length()).replaceAll("^[._\\-\\s]+", "");
        }
        return subBase;
    }

    private void cleanupVideoAssets(Video video) {
        deletePathIfInsideThumbDir(video.getCustomThumbnailPath());
        if (video.getSubtitles() != null) {
            for (Video.SubtitleTrack sub : video.getSubtitles()) {
                deletePathIfInsideThumbDir(sub.getFilePath());
            }
        }
        if (video.getId() != null && thumbnailDirectory != null && !thumbnailDirectory.isBlank()) {
            try {
                Path thumbDir = Path.of(thumbnailDirectory).toAbsolutePath().normalize();
                java.nio.file.Files.deleteIfExists(thumbDir.resolve(video.getId() + ".jpg").normalize());
            } catch (Exception ignored) {
            }
        }
    }

    private void deletePathIfInsideThumbDir(String filePathStr) {
        if (filePathStr == null || filePathStr.isBlank() || thumbnailDirectory == null || thumbnailDirectory.isBlank()) {
            return;
        }
        try {
            Path thumbDir = Path.of(thumbnailDirectory).toAbsolutePath().normalize();
            Path targetPath = Path.of(filePathStr).toAbsolutePath().normalize();
            if (targetPath.startsWith(thumbDir)) {
                java.nio.file.Files.deleteIfExists(targetPath);
            }
        } catch (Exception ignored) {
        }
    }

    private void probeTechnicalMetadata(Video video, Path videoPath) {
        if (ffprobePath == null || ffprobePath.isBlank()) {
            return;
        }
        Process probe = null;
        try {
            probe = new ProcessBuilder(
                    ffprobePath,
                    "-v", "error",
                    "-show_entries", "format=duration:stream=codec_type,width,height",
                    "-of", "json",
                    videoPath.toString()
            ).redirectError(ProcessBuilder.Redirect.DISCARD).start();

            byte[] outBytes;
            try (InputStream is = probe.getInputStream()) {
                outBytes = is.readAllBytes();
            }

            if (!probe.waitFor(15, TimeUnit.SECONDS) || probe.exitValue() != 0) {
                return;
            }

            JsonNode root = objectMapper.readTree(
                    new String(outBytes, java.nio.charset.StandardCharsets.UTF_8));
            JsonNode formatNode = root.get("format");
            if (formatNode != null && formatNode.has("duration") && !formatNode.get("duration").isNull()) {
                double dur = formatNode.get("duration").asDouble(0);
                if (dur > 0) {
                    video.setDurationSeconds(dur);
                }
            }

            JsonNode streams = root.get("streams");
            if (streams != null && streams.isArray()) {
                for (JsonNode stream : streams) {
                    if (stream.has("codec_type")
                            && "video".equals(stream.get("codec_type").asString())) {
                        int w = stream.has("width") ? stream.get("width").asInt(0) : 0;
                        int h = stream.has("height") ? stream.get("height").asInt(0) : 0;
                        if (w > 0 && h > 0) {
                            video.setVideoWidth(w);
                            video.setVideoHeight(h);
                        }
                        break;
                    }
                }
            }
        } catch (Exception e) {
            if (e instanceof InterruptedException) {
                Thread.currentThread().interrupt();
            }
        } finally {
            if (probe != null) {
                probe.destroyForcibly();
            }
        }
    }

    private ParsedMediaName parseFilename(String filename) {
        int lastDot = filename.lastIndexOf('.');
        String base = lastDot == -1 ? filename : filename.substring(0, lastDot);

        Integer releaseYear = null;
        Matcher yearMatcher = YEAR_PATTERN.matcher(base.replace('.', ' ').replace('_', ' '));
        while (yearMatcher.find()) {
            int parsed = Integer.parseInt(yearMatcher.group(1));
            if (parsed >= 1900 && parsed <= 2100) {
                releaseYear = parsed;
            }
        }

        Matcher epMatcher = EPISODE_PATTERN_SE.matcher(base);
        if (!epMatcher.find()) {
            epMatcher = EPISODE_PATTERN_X.matcher(base);
            if (!epMatcher.find()) {
                epMatcher = null;
            }
        }

        if (epMatcher != null) {
            String seriesTitle = epMatcher.group(1)
                    .replaceAll("[._]+", " ")
                    .replaceAll("\\s+", " ")
                    .trim();
            int seasonNumber = Integer.parseInt(epMatcher.group(2));
            int episodeNumber = Integer.parseInt(epMatcher.group(3));
            String cleanTitle = String.format(
                    Locale.ROOT,
                    "%s S%02dE%02d",
                    seriesTitle,
                    seasonNumber,
                    episodeNumber
            ).trim();
            return new ParsedMediaName(
                    cleanTitle,
                    seriesTitle,
                    seasonNumber,
                    episodeNumber,
                    releaseYear,
                    "Series"
            );
        }

        String cleaned = BRACKETS_PATTERN.matcher(base).replaceAll(" ")
                .replaceAll("[._]+", " ")
                .replaceAll("\\s+", " ")
                .trim();

        Matcher cutoffMatcher = CUTOFF_PATTERN.matcher(cleaned);
        while (cutoffMatcher.find()) {
            if (cutoffMatcher.start() > 2) {
                cleaned = cleaned.substring(0, cutoffMatcher.start());
                break;
            }
        }

        cleaned = cleaned.replaceAll("[-–\\s]+$", "")
                .replaceAll("\\s+", " ")
                .trim();

        String rawTitle = cleaned.length() >= 2
                ? cleaned
                : base.replaceAll("[._]+", " ").replaceAll("\\s+", " ").trim();
        if (rawTitle.isEmpty()) {
            rawTitle = base;
        }

        return new ParsedMediaName(rawTitle, "", null, null, releaseYear, "Movies");
    }

    private record ParsedMediaName(
            String title,
            String seriesTitle,
            Integer seasonNumber,
            Integer episodeNumber,
            Integer releaseYear,
            String category
    ) {
    }
}

package com.mediavault.controller;

import com.mediavault.dto.PublicVideoDto;
import com.mediavault.model.LocalSettings;
import com.mediavault.model.Video;
import com.mediavault.repository.LocalSettingsRepository;
import com.mediavault.service.MetadataLookupService;
import com.mediavault.service.ThumbnailService;
import com.mediavault.service.VideoService;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileStore;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

@RestController
@RequestMapping("/api/videos")
public class VideoController {

    private static final String STORAGE_SETTINGS_ID = "local-storage";
    private static final Pattern SRT_TIMESTAMP = Pattern.compile("(\\d{2}:\\d{2}:\\d{2}),(\\d{3})");
    private static final MediaType VTT_MEDIA_TYPE = MediaType.parseMediaType("text/vtt;charset=UTF-8");

    private final VideoService videoService;
    private final ThumbnailService thumbnailService;
    private final LocalSettingsRepository settingsRepository;
    private final MetadataLookupService metadataLookupService;
    private final String allowedRoot;
    private final String thumbnailDirectory;

    public VideoController(
            VideoService videoService,
            ThumbnailService thumbnailService,
            LocalSettingsRepository settingsRepository,
            MetadataLookupService metadataLookupService,
            @Value("${mediavault.allowed-root}") String allowedRoot,
            @Value("${mediavault.thumbnail-dir}") String thumbnailDirectory) {

        this.videoService = videoService;
        this.thumbnailService = thumbnailService;
        this.settingsRepository = settingsRepository;
        this.metadataLookupService = metadataLookupService;
        this.allowedRoot = allowedRoot;
        this.thumbnailDirectory = thumbnailDirectory;
    }

    @GetMapping
    public List<PublicVideoDto> getAllVideos() {
        return videoService.getAllVideos()
                .stream()
                .map(PublicVideoDto::from)
                .toList();
    }

    @GetMapping("/{id}")
    public ResponseEntity<PublicVideoDto> getVideoById(
            @PathVariable String id) {

        return videoService.getVideoById(id)
                .map(PublicVideoDto::from)
                .map(ResponseEntity::ok)
                .orElse(ResponseEntity.notFound().build());
    }

    @GetMapping("/storage")
    public Map<String, Object> getStorageSummary() {
        return buildStorageSummary();
    }

    @PostMapping("/storage/quota")
    public Map<String, Object> updateStorageQuota(
            @RequestBody(required = false) Map<String, Object> body) {
        Object rawGb = body == null ? null : body.get("quotaGb");
        double quotaGb;
        try {
            quotaGb = rawGb instanceof Number n
                    ? n.doubleValue()
                    : Double.parseDouble(String.valueOf(rawGb));
        } catch (Exception e) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Enter a valid storage limit in GB (or 0 to use full drive capacity)."
            );
        }

        if (!Double.isFinite(quotaGb) || quotaGb < 0 || quotaGb > 1_000_000) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Storage limit must be 0 (full drive) or up to 1,000,000 GB."
            );
        }

        if (quotaGb == 0) {
            settingsRepository.deleteById(STORAGE_SETTINGS_ID);
        } else {
            long quotaBytes = Math.max(1L, Math.round(quotaGb * 1_073_741_824.0));
            settingsRepository.save(new LocalSettings(STORAGE_SETTINGS_ID, quotaBytes));
        }
        return buildStorageSummary();
    }

    private Map<String, Object> buildStorageSummary() {
        List<Video> videos = videoService.getAllVideos();
        long videoCount = videos.size();
        long videoBytes = videos.stream()
                .mapToLong(v -> Math.max(0L, v.getSize()))
                .sum();

        long driveTotalBytes = 0L;
        long driveUsableBytes = 0L;
        String driveName = "Local Drive";
        String rootStr = allowedRoot == null ? "" : allowedRoot;

        try {
            Path rootPath = Paths.get(rootStr).toAbsolutePath().normalize();
            Path target = Files.exists(rootPath) ? rootPath : rootPath.getRoot();
            if (target != null && Files.exists(target)) {
                FileStore store = Files.getFileStore(target);
                driveTotalBytes = Math.max(0L, store.getTotalSpace());
                driveUsableBytes = Math.max(0L, store.getUsableSpace());
                String storeName = store.name();
                String fsType = store.type();
                Path driveRoot = rootPath.getRoot();
                String rootLabel = driveRoot == null ? "" : driveRoot.toString();
                if (storeName != null && !storeName.isBlank()) {
                    driveName = rootLabel.isBlank()
                            ? storeName
                            : rootLabel + " (" + storeName + ")";
                } else if (!rootLabel.isBlank()) {
                    driveName = rootLabel + (fsType != null && !fsType.isBlank() ? " (" + fsType + ")" : "");
                }
            }
        } catch (Exception ignored) {
        }

        long driveUsedBytes = Math.max(0L, driveTotalBytes - driveUsableBytes);
        long configuredQuota = settingsRepository.findById(STORAGE_SETTINGS_ID)
                .map(LocalSettings::getQuotaBytes)
                .filter(q -> q > 0)
                .orElse(0L);

        boolean customLimitActive = configuredQuota > 0
                && (driveTotalBytes <= 0 || configuredQuota < driveTotalBytes);

        long quotaBytes = customLimitActive
                ? configuredQuota
                : (driveTotalBytes > 0 ? driveTotalBytes : Math.max(videoBytes, 1L));

        long usedBytes = customLimitActive ? videoBytes : driveUsedBytes;
        long remainingBytes = customLimitActive
                ? Math.min(
                        driveTotalBytes > 0 ? driveUsableBytes : Long.MAX_VALUE,
                        Math.max(0L, quotaBytes - videoBytes)
                )
                : driveUsableBytes;

        double usedPercent = quotaBytes > 0
                ? Math.min(100.0, (usedBytes * 100.0) / quotaBytes)
                : 0.0;

        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("provider", "Laptop Storage");
        summary.put("driveName", driveName);
        summary.put("rootPath", rootStr);
        summary.put("quotaBytes", quotaBytes);
        summary.put("driveTotalBytes", driveTotalBytes);
        summary.put("driveUsedBytes", driveUsedBytes);
        summary.put("driveUsableBytes", driveUsableBytes);
        summary.put("customLimitActive", customLimitActive);
        summary.put("usedBytes", usedBytes);
        summary.put("remainingBytes", remainingBytes);
        summary.put("videoBytes", videoBytes);
        summary.put("videoCount", videoCount);
        summary.put("usedPercent", Math.round(usedPercent * 10.0) / 10.0);
        return summary;
    }

    @PostMapping(value = "/{id}/update", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public PublicVideoDto updateVideoMetadata(
            @PathVariable String id,
            @RequestParam(defaultValue = "") String title,
            @RequestParam(defaultValue = "") String description,
            @RequestParam(defaultValue = "Uncategorized") String category,
            @RequestParam(defaultValue = "") String seriesTitle,
            @RequestParam(required = false) Integer seasonNumber,
            @RequestParam(required = false) Integer episodeNumber,
            @RequestParam(required = false) Integer releaseYear,
            @RequestParam(defaultValue = "") String posterUrl,
            @RequestParam(defaultValue = "false") boolean clearPoster,
            @RequestParam(value = "thumbnail", required = false) MultipartFile thumbnail) throws IOException {

        Video video = videoService.getVideoById(id)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));

        String cleanTitle = title == null ? "" : title.trim();
        if (!cleanTitle.isEmpty()) {
            video.setTitle(cleanTitle);
        }
        video.setDescription(description == null ? "" : description.trim());
        video.setCategory((category == null || category.isBlank()) ? "Uncategorized" : category.trim());
        video.setSeriesTitle(seriesTitle == null ? "" : seriesTitle.trim());
        video.setSeasonNumber(seasonNumber != null && seasonNumber > 0 ? seasonNumber : null);
        video.setEpisodeNumber(episodeNumber != null && episodeNumber > 0 ? episodeNumber : null);
        video.setReleaseYear(releaseYear != null && releaseYear >= 1900 && releaseYear <= 2100 ? releaseYear : null);
        video.setMetadataEdited(true);

        if (thumbnail != null && !thumbnail.isEmpty()) {
            if (thumbnail.getSize() > 10L * 1024 * 1024) {
                throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "Poster image is limited to 10 MB.");
            }
            Path thumbDir = Paths.get(thumbnailDirectory).toAbsolutePath().normalize();
            Files.createDirectories(thumbDir);
            String filename = "custom-" + video.getId() + "-" + System.currentTimeMillis() + ".jpg";
            Path dest = thumbDir.resolve(filename).normalize();
            if (!dest.startsWith(thumbDir)) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid thumbnail path.");
            }
            Files.write(dest, thumbnail.getBytes());
            deletePathIfInsideThumbDir(video.getCustomThumbnailPath());
            video.setCustomThumbnailPath(dest.toString());
            video.setPosterUrl("");
        } else if (clearPoster) {
            deletePathIfInsideThumbDir(video.getCustomThumbnailPath());
            video.setCustomThumbnailPath(null);
            video.setPosterUrl("");
        } else if (posterUrl != null && !posterUrl.isBlank()) {
            String trimmedUrl = posterUrl.trim();
            if (!trimmedUrl.startsWith("https://")) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Poster URL must start with https://");
            }
            deletePathIfInsideThumbDir(video.getCustomThumbnailPath());
            video.setCustomThumbnailPath(null);
            video.setPosterUrl(trimmedUrl);
        }

        return PublicVideoDto.from(videoService.saveVideo(video));
    }

    @GetMapping("/{id}/subtitles")
    public List<Map<String, Object>> getSubtitles(@PathVariable String id) {
        Video video = videoService.getVideoById(id)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (video.getSubtitles() == null) {
            return List.of();
        }
        return video.getSubtitles().stream()
                .map(s -> Map.<String, Object>of(
                        "id", s.getId(),
                        "label", (s.getLabel() == null || s.getLabel().isBlank()) ? "Subtitles" : s.getLabel(),
                        "language", s.getLanguage() == null ? "und" : s.getLanguage(),
                        "url", "/api/videos/" + id + "/subtitles/" + s.getId()
                ))
                .toList();
    }

    @PostMapping(value = "/{id}/subtitles", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<Map<String, Object>> uploadSubtitle(
            @PathVariable String id,
            @RequestParam("file") MultipartFile file,
            @RequestParam(defaultValue = "") String label,
            @RequestParam(defaultValue = "und") String language) throws IOException {
        Video video = videoService.getVideoById(id)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (file.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a .srt or .vtt subtitle file.");
        }
        if (file.getSize() > 10L * 1024 * 1024) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "Subtitle file is limited to 10 MB.");
        }

        String orig = file.getOriginalFilename() == null ? "Subtitles" : file.getOriginalFilename();
        String finalLabel = label.isBlank() ? orig.replaceFirst("\\.[^.]+$", "").trim() : label.trim();
        if (finalLabel.isEmpty()) finalLabel = "Subtitles";
        String finalLang = language.isBlank() ? "und" : language.trim().toLowerCase(Locale.ROOT);

        byte[] vttBytes = convertToVttBytes(file.getBytes());
        String subId = UUID.randomUUID().toString().substring(0, 8);
        Path subDir = Paths.get(thumbnailDirectory, "subtitles", video.getId()).toAbsolutePath().normalize();
        Path thumbRoot = Paths.get(thumbnailDirectory).toAbsolutePath().normalize();
        if (!subDir.startsWith(thumbRoot)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid subtitle directory.");
        }
        Files.createDirectories(subDir);
        Path subPath = subDir.resolve(subId + ".vtt").normalize();
        if (!subPath.startsWith(subDir)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid subtitle path.");
        }
        Files.write(subPath, vttBytes);

        Video.SubtitleTrack track = new Video.SubtitleTrack();
        track.setId(subId);
        track.setLabel(finalLabel);
        track.setLanguage(finalLang);
        track.setFilePath(subPath.toString());

        List<Video.SubtitleTrack> list = video.getSubtitles() == null
                ? new ArrayList<>()
                : new ArrayList<>(video.getSubtitles());
        list.add(track);
        video.setSubtitles(list);
        videoService.saveVideo(video);

        return ResponseEntity.status(HttpStatus.CREATED).body(Map.of(
                "id", subId,
                "label", finalLabel,
                "language", finalLang,
                "url", "/api/videos/" + video.getId() + "/subtitles/" + subId
        ));
    }

    @GetMapping("/{id}/subtitles/{subId}")
    public ResponseEntity<byte[]> getSubtitle(@PathVariable String id, @PathVariable String subId) throws IOException {
        Video video = videoService.getVideoById(id)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        Video.SubtitleTrack sub = (video.getSubtitles() == null ? List.<Video.SubtitleTrack>of() : video.getSubtitles())
                .stream()
                .filter(s -> subId.equals(s.getId()))
                .findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));

        Path thumbRoot = Paths.get(thumbnailDirectory).toAbsolutePath().normalize();
        Path subPath = Paths.get(sub.getFilePath()).toAbsolutePath().normalize();
        if (!subPath.startsWith(thumbRoot) || !Files.isRegularFile(subPath)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }

        return ResponseEntity.ok()
                .contentType(VTT_MEDIA_TYPE)
                .cacheControl(CacheControl.maxAge(1, TimeUnit.HOURS).cachePublic())
                .body(Files.readAllBytes(subPath));
    }

    @DeleteMapping("/{id}/subtitles/{subId}")
    public ResponseEntity<Void> deleteSubtitle(@PathVariable String id, @PathVariable String subId) {
        Video video = videoService.getVideoById(id)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        List<Video.SubtitleTrack> list = video.getSubtitles() == null
                ? List.of()
                : video.getSubtitles();
        Video.SubtitleTrack target = list.stream()
                .filter(s -> subId.equals(s.getId()))
                .findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));

        deletePathIfInsideThumbDir(target.getFilePath());
        List<Video.SubtitleTrack> updated = new ArrayList<>(list);
        updated.removeIf(s -> subId.equals(s.getId()));
        video.setSubtitles(updated);
        videoService.saveVideo(video);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/{id}/progress")
    public Map<String, Object> saveProgress(
            @PathVariable String id,
            @RequestBody(required = false) Map<String, Object> body) {
        Video video = videoService.getVideoById(id)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));

        double progressSeconds = 0.0;
        double durationSeconds = 0.0;
        if (body != null && body.get("progressSeconds") instanceof Number n) {
            progressSeconds = Math.max(0.0, n.doubleValue());
        }
        if (body != null && body.get("durationSeconds") instanceof Number n) {
            durationSeconds = Math.max(0.0, n.doubleValue());
        }
        video.setWatchProgressSeconds(progressSeconds);
        video.setLastWatchedAt(progressSeconds > 0 ? Instant.now() : null);
        if (video.getDurationSeconds() <= 0 && durationSeconds > 0) {
            video.setDurationSeconds(durationSeconds);
        }
        videoService.saveVideo(video);

        Map<String, Object> res = new LinkedHashMap<>();
        res.put("id", video.getId());
        res.put("watchProgressSeconds", video.getWatchProgressSeconds());
        res.put("lastWatchedAt", video.getLastWatchedAt());
        return res;
    }

    @PostMapping("/{id}/watchlist")
    public Map<String, Object> toggleWatchlist(
            @PathVariable String id,
            @RequestBody(required = false) Map<String, Object> body) {
        Video video = videoService.getVideoById(id)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));

        boolean next = body != null && body.get("watchlist") instanceof Boolean b
                ? b
                : !video.isWatchlist();
        video.setWatchlist(next);
        videoService.saveVideo(video);
        return Map.of("id", video.getId(), "watchlist", video.isWatchlist());
    }

    @GetMapping("/metadata/search")
    public List<Map<String, Object>> searchOnlineMetadata(
            @RequestParam String query,
            @RequestParam(defaultValue = "all") String type) {
        return metadataLookupService.search(query, type);
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> deleteVideo(@PathVariable String id) {

        Optional<Video> existing = videoService.getVideoById(id);
        if (existing.isEmpty()) {
            return ResponseEntity.notFound().build();
        }

        Video video = existing.get();
        deletePathIfInsideThumbDir(video.getCustomThumbnailPath());
        if (video.getSubtitles() != null) {
            for (Video.SubtitleTrack sub : video.getSubtitles()) {
                deletePathIfInsideThumbDir(sub.getFilePath());
            }
        }
        try {
            Path thumbDir = Paths.get(thumbnailDirectory).toAbsolutePath().normalize();
            Files.deleteIfExists(thumbDir.resolve(id + ".jpg").normalize());
        } catch (Exception ignored) {
        }

        videoService.deleteVideo(id);

        return ResponseEntity.noContent().build();
    }

    @GetMapping("/{id}/thumbnail")
    public ResponseEntity<?> getThumbnail(@PathVariable String id) {
        Optional<Video> opt = videoService.getVideoById(id);
        if (opt.isEmpty()) {
            return ResponseEntity.notFound().build();
        }
        Video video = opt.get();

        if (video.getCustomThumbnailPath() != null && !video.getCustomThumbnailPath().isBlank()) {
            try {
                Path thumbDir = Paths.get(thumbnailDirectory).toAbsolutePath().normalize();
                Path customPath = Paths.get(video.getCustomThumbnailPath()).toAbsolutePath().normalize();
                if (customPath.startsWith(thumbDir) && Files.isRegularFile(customPath) && Files.size(customPath) > 0) {
                    Resource resource = new FileSystemResource(customPath);
                    return ResponseEntity.ok()
                            .contentType(MediaType.IMAGE_JPEG)
                            .cacheControl(CacheControl.maxAge(15, TimeUnit.MINUTES))
                            .header(HttpHeaders.CONTENT_DISPOSITION, "inline")
                            .body(resource);
                }
            } catch (Exception ignored) {
            }
        }

        if (video.getPosterUrl() != null && video.getPosterUrl().startsWith("https://")) {
            return ResponseEntity.status(HttpStatus.FOUND)
                    .location(URI.create(video.getPosterUrl()))
                    .cacheControl(CacheControl.maxAge(15, TimeUnit.MINUTES))
                    .build();
        }

        return thumbnailService.getThumbnail(id)
                .map(path -> {
                    Resource resource = new FileSystemResource(path);

                    return ResponseEntity.ok()
                            .contentType(MediaType.IMAGE_JPEG)
                            .cacheControl(CacheControl.maxAge(30, TimeUnit.DAYS))
                            .header(HttpHeaders.CONTENT_DISPOSITION, "inline")
                            .body(resource);
                })
                .orElse(ResponseEntity.notFound().build());
    }

    private void deletePathIfInsideThumbDir(String filePathStr) {
        if (filePathStr == null || filePathStr.isBlank()) return;
        try {
            Path thumbDir = Paths.get(thumbnailDirectory).toAbsolutePath().normalize();
            Path targetPath = Paths.get(filePathStr).toAbsolutePath().normalize();
            if (targetPath.startsWith(thumbDir)) {
                Files.deleteIfExists(targetPath);
            }
        } catch (Exception ignored) {
        }
    }

    private byte[] convertToVttBytes(byte[] rawBytes) {
        String text = new String(rawBytes, StandardCharsets.UTF_8)
                .replace("\uFEFF", "")
                .replace("\r\n", "\n")
                .replace("\r", "\n");
        if (text.trim().startsWith("WEBVTT")) {
            return text.getBytes(StandardCharsets.UTF_8);
        }
        String converted = "WEBVTT\n\n" + SRT_TIMESTAMP.matcher(text).replaceAll("$1.$2");
        return converted.getBytes(StandardCharsets.UTF_8);
    }
}

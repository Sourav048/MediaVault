package com.mediavault.controller;

import com.mediavault.dto.PublicVideoDto;
import com.mediavault.model.LocalSettings;
import com.mediavault.model.Video;
import com.mediavault.repository.LocalSettingsRepository;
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

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileStore;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.TimeUnit;

@RestController
@RequestMapping("/api/videos")
public class VideoController {

    private static final String STORAGE_SETTINGS_ID = "local-storage";

    private final VideoService videoService;
    private final ThumbnailService thumbnailService;
    private final LocalSettingsRepository settingsRepository;
    private final String allowedRoot;
    private final String thumbnailDirectory;
    private final String tmdbApiKey;
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(8))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();

    public VideoController(
            VideoService videoService,
            ThumbnailService thumbnailService,
            LocalSettingsRepository settingsRepository,
            @Value("${mediavault.allowed-root}") String allowedRoot,
            @Value("${mediavault.thumbnail-dir}") String thumbnailDirectory,
            @Value("${TMDB_API_KEY:}") String tmdbApiKey) {

        this.videoService = videoService;
        this.thumbnailService = thumbnailService;
        this.settingsRepository = settingsRepository;
        this.allowedRoot = allowedRoot;
        this.thumbnailDirectory = thumbnailDirectory;
        this.tmdbApiKey = tmdbApiKey == null ? "" : tmdbApiKey.trim();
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
            // Fall back to zeroed disk metrics if drive store is unreadable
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
            deleteCustomThumbnailIfInsideDir(video.getCustomThumbnailPath());
            video.setCustomThumbnailPath(dest.toString());
            video.setPosterUrl("");
        } else if (clearPoster) {
            deleteCustomThumbnailIfInsideDir(video.getCustomThumbnailPath());
            video.setCustomThumbnailPath(null);
            video.setPosterUrl("");
        } else if (posterUrl != null && !posterUrl.isBlank()) {
            String trimmedUrl = posterUrl.trim();
            if (!trimmedUrl.startsWith("https://")) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Poster URL must start with https://");
            }
            deleteCustomThumbnailIfInsideDir(video.getCustomThumbnailPath());
            video.setCustomThumbnailPath(null);
            video.setPosterUrl(trimmedUrl);
        }

        return PublicVideoDto.from(videoService.saveVideo(video));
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
        String q = query == null ? "" : query.trim();
        if (q.length() < 2) {
            return List.of();
        }

        List<Map<String, Object>> results = new ArrayList<>();
        if (!tmdbApiKey.isEmpty()) {
            try {
                String encoded = URLEncoder.encode(q, StandardCharsets.UTF_8);
                String tmdbUrl = "https://api.themoviedb.org/3/search/multi?api_key="
                        + URLEncoder.encode(tmdbApiKey, StandardCharsets.UTF_8)
                        + "&query=" + encoded + "&include_adult=false";
                HttpRequest req = HttpRequest.newBuilder(URI.create(tmdbUrl))
                        .timeout(Duration.ofSeconds(8))
                        .GET()
                        .build();
                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() == 200) {
                    JsonNode root = objectMapper.readTree(resp.body());
                    JsonNode items = root.get("results");
                    if (items != null && items.isArray()) {
                        for (JsonNode item : items) {
                            String mediaType = jsonText(item, "media_type");
                            if (!"movie".equals(mediaType) && !"tv".equals(mediaType)) continue;
                            if ("movie".equals(type) && !"movie".equals(mediaType)) continue;
                            if ("series".equals(type) && !"tv".equals(mediaType)) continue;
                            String title = "tv".equals(mediaType)
                                    ? jsonText(item, "name")
                                    : jsonText(item, "title");
                            String dateStr = "tv".equals(mediaType)
                                    ? jsonText(item, "first_air_date")
                                    : jsonText(item, "release_date");
                            Integer year = parseYear(dateStr);
                            String posterPath = jsonText(item, "poster_path");
                            String poster = posterPath.isEmpty() ? "" : "https://image.tmdb.org/t/p/w500" + posterPath;
                            Map<String, Object> entry = new LinkedHashMap<>();
                            entry.put("title", title);
                            entry.put("releaseYear", year);
                            entry.put("category", "tv".equals(mediaType) ? "Series" : "Movies");
                            entry.put("description", jsonText(item, "overview"));
                            entry.put("posterUrl", poster);
                            entry.put("source", "TMDB");
                            results.add(entry);
                            if (results.size() >= 8) break;
                        }
                    }
                    if (!results.isEmpty()) return results;
                }
            } catch (Exception ignored) {
                // Fall back to keyless lookup below
            }
        }

        String encoded = URLEncoder.encode(q, StandardCharsets.UTF_8);
        if (!"series".equalsIgnoreCase(type)) {
            try {
                String slug = q.toLowerCase(Locale.ROOT)
                        .replaceAll("[^a-z0-9]+", "_")
                        .replaceAll("^_+|_+$", "");
                if (!slug.isEmpty()) {
                    char first = slug.charAt(0);
                    String imdbUrl = "https://v3.sg.media-imdb.com/suggestion/" + first + "/" + slug + ".json";
                    HttpRequest req = HttpRequest.newBuilder(URI.create(imdbUrl))
                            .timeout(Duration.ofSeconds(8))
                            .header("User-Agent", "MediaVault/1.0")
                            .GET()
                            .build();
                    HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                    if (resp.statusCode() == 200) {
                        JsonNode root = objectMapper.readTree(resp.body());
                        JsonNode list = root.get("d");
                        int added = 0;
                        if (list != null && list.isArray()) {
                            for (JsonNode item : list) {
                                String qid = jsonText(item, "qid");
                                if (!"movie".equalsIgnoreCase(qid) && !"tvMovie".equalsIgnoreCase(qid)) continue;
                                String title = jsonText(item, "l");
                                if (title.isEmpty()) continue;
                                int y = jsonInt(item, "y");
                                Integer year = (y >= 1900 && y <= 2100) ? y : null;
                                JsonNode imgNode = item.get("i");
                                String art = imgNode != null ? jsonText(imgNode, "imageUrl") : "";
                                String stars = jsonText(item, "s");
                                String desc = stars.isEmpty() ? "" : "Starring: " + stars;
                                if (added == 0) {
                                    String wiki = fetchWikipediaSummary(title, year);
                                    if (!wiki.isEmpty()) {
                                        desc = stars.isEmpty() ? wiki : (wiki + "\n\nStarring: " + stars);
                                    }
                                }
                                Map<String, Object> entry = new LinkedHashMap<>();
                                entry.put("title", title);
                                entry.put("releaseYear", year);
                                entry.put("category", "Movies");
                                entry.put("description", desc);
                                entry.put("posterUrl", art);
                                entry.put("source", "IMDb");
                                results.add(entry);
                                if (++added >= 6) break;
                            }
                        }
                    }
                }
            } catch (Exception ignored) {
                // Ignore transient lookup errors
            }
        }

        if (!"movie".equalsIgnoreCase(type)) {
            try {
                String tvMazeUrl = "https://api.tvmaze.com/search/shows?q=" + encoded;
                HttpRequest req = HttpRequest.newBuilder(URI.create(tvMazeUrl))
                        .timeout(Duration.ofSeconds(8))
                        .GET()
                        .build();
                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() == 200) {
                    JsonNode root = objectMapper.readTree(resp.body());
                    int count = 0;
                    if (root != null && root.isArray()) {
                        for (JsonNode row : root) {
                            JsonNode show = row.get("show");
                            if (show == null || show.isNull()) continue;
                            String title = jsonText(show, "name");
                            if (title.isEmpty()) continue;
                            Integer year = parseYear(jsonText(show, "premiered"));
                            JsonNode imageNode = show.get("image");
                            String poster = "";
                            if (imageNode != null && !imageNode.isNull()) {
                                poster = jsonText(imageNode, "original");
                                if (poster.isEmpty()) {
                                    poster = jsonText(imageNode, "medium");
                                }
                            }
                            String summary = jsonText(show, "summary")
                                    .replaceAll("<[^>]+>", " ")
                                    .replaceAll("\\s+", " ")
                                    .trim();
                            Map<String, Object> entry = new LinkedHashMap<>();
                            entry.put("title", title);
                            entry.put("releaseYear", year);
                            entry.put("category", "Series");
                            entry.put("description", summary);
                            entry.put("posterUrl", poster);
                            entry.put("source", "TVMaze");
                            results.add(entry);
                            if (++count >= 5) break;
                        }
                    }
                }
            } catch (Exception ignored) {
                // Ignore transient lookup errors
            }
        }

        return results;
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> deleteVideo(@PathVariable String id) {

        Optional<Video> existing = videoService.getVideoById(id);
        if (existing.isEmpty()) {
            return ResponseEntity.notFound().build();
        }

        deleteCustomThumbnailIfInsideDir(existing.get().getCustomThumbnailPath());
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

    private void deleteCustomThumbnailIfInsideDir(String customPathStr) {
        if (customPathStr == null || customPathStr.isBlank()) return;
        try {
            Path thumbDir = Paths.get(thumbnailDirectory).toAbsolutePath().normalize();
            Path customPath = Paths.get(customPathStr).toAbsolutePath().normalize();
            if (customPath.startsWith(thumbDir)) {
                Files.deleteIfExists(customPath);
            }
        } catch (Exception ignored) {
        }
    }

    private String jsonText(JsonNode node, String field) {
        if (node == null || !node.has(field)) return "";
        JsonNode child = node.get(field);
        if (child == null || child.isNull() || child.isMissingNode()) return "";
        return child.isString() ? child.asString() : child.toString();
    }

    private int jsonInt(JsonNode node, String field) {
        if (node == null || !node.has(field)) return 0;
        JsonNode child = node.get(field);
        if (child == null || child.isNull() || child.isMissingNode()) return 0;
        return child.asInt(0);
    }

    private Integer parseYear(String dateStr) {
        if (dateStr == null || dateStr.length() < 4) return null;
        try {
            int y = Integer.parseInt(dateStr.substring(0, 4));
            return (y >= 1900 && y <= 2100) ? y : null;
        } catch (Exception e) {
            return null;
        }
    }

    private String fetchWikipediaSummary(String title, Integer year) {
        if (title == null || title.isBlank()) return "";
        List<String> candidates = new ArrayList<>();
        String base = title.trim().replace(' ', '_');
        if (year != null) {
            candidates.add(base + "_(" + year + "_film)");
        }
        candidates.add(base + "_(film)");
        candidates.add(base);
        for (String page : candidates) {
            try {
                String wikiUrl = "https://en.wikipedia.org/api/rest_v1/page/summary/"
                        + URLEncoder.encode(page, StandardCharsets.UTF_8).replace("+", "%20");
                HttpRequest req = HttpRequest.newBuilder(URI.create(wikiUrl))
                        .timeout(Duration.ofSeconds(4))
                        .header("User-Agent", "MediaVault/1.0")
                        .GET()
                        .build();
                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() == 200) {
                    JsonNode root = objectMapper.readTree(resp.body());
                    String pageType = jsonText(root, "type");
                    if ("disambiguation".equalsIgnoreCase(pageType)) continue;
                    String extract = jsonText(root, "extract").trim();
                    if (!extract.isEmpty()) return extract;
                }
            } catch (Exception ignored) {
            }
        }
        return "";
    }
}

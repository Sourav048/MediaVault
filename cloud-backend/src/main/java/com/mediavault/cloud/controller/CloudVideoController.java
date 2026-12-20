package com.mediavault.cloud.controller;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.mediavault.cloud.model.CloudSettings;
import com.mediavault.cloud.model.CloudVideo;
import com.mediavault.cloud.repository.CloudSettingsRepository;
import com.mediavault.cloud.repository.CloudVideoRepository;
import com.mediavault.cloud.service.B2StorageService;
import java.io.InputStream;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/videos")
public class CloudVideoController {
    private static final String STORAGE_SETTINGS_ID = "storage";
    private static final Set<String> TEXT_SUBTITLE_CODECS = Set.of(
            "subrip", "srt", "ass", "ssa", "mov_text", "webvtt", "text"
    );
    private static final Pattern SRT_TIMESTAMP = Pattern.compile("(\\d{2}:\\d{2}:\\d{2}),(\\d{3})");
    private static final MediaType VTT_MEDIA_TYPE = MediaType.parseMediaType("text/vtt;charset=UTF-8");

    private final CloudVideoRepository repository;
    private final CloudSettingsRepository settingsRepository;
    private final B2StorageService storage;
    private final String adminKey;
    private final long defaultQuotaBytes;
    private final long hardMaxQuotaBytes;
    private final String tmdbApiKey;
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(8))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();

    public CloudVideoController(
            CloudVideoRepository repository,
            CloudSettingsRepository settingsRepository,
            B2StorageService storage,
            @Value("${mediavault.admin-key}") String adminKey,
            @Value("${mediavault.b2.quota-bytes:9850000000}") long defaultQuotaBytes,
            @Value("${mediavault.storage.hard-max-bytes:9850000000}") long hardMaxQuotaBytes,
            @Value("${TMDB_API_KEY:}") String tmdbApiKey) {
        this.repository = repository;
        this.settingsRepository = settingsRepository;
        this.storage = storage;
        this.adminKey = adminKey;
        this.defaultQuotaBytes = defaultQuotaBytes > 0 ? defaultQuotaBytes : 9_850_000_000L;
        this.hardMaxQuotaBytes = hardMaxQuotaBytes > 0 ? hardMaxQuotaBytes : 9_850_000_000L;
        this.tmdbApiKey = tmdbApiKey == null ? "" : tmdbApiKey.trim();
    }

    @GetMapping
    public List<Map<String, Object>> list() {
        return repository.findAll().stream().map(this::toVideoDto).toList();
    }

    private Map<String, Object> toVideoDto(CloudVideo v) {
        Map<String, Object> dto = new LinkedHashMap<>();
        dto.put("id", "cloud:" + v.getId());
        dto.put("title", v.getTitle());
        dto.put("description", v.getDescription() == null ? "" : v.getDescription());
        dto.put("originalFilename", v.getOriginalFilename());
        dto.put("contentType", v.getContentType());
        dto.put("size", v.getSize());
        dto.put("category", v.getCategory() == null ? "Uncategorized" : v.getCategory());
        dto.put("addedAt", v.getAddedAt());
        dto.put("storageType", "CLOUD");
        String resolvedThumb = "";
        if (v.getThumbnailKey() != null && !v.getThumbnailKey().isBlank()) {
            resolvedThumb = storage.signedPlaybackUrl(v.getThumbnailKey(), "image/jpeg");
        } else if (v.getPosterUrl() != null && !v.getPosterUrl().isBlank()) {
            resolvedThumb = v.getPosterUrl();
        }
        dto.put("thumbnailUrl", resolvedThumb);
        dto.put("posterUrl", v.getPosterUrl() == null ? "" : v.getPosterUrl());
        dto.put("videoWidth", v.getVideoWidth());
        dto.put("videoHeight", v.getVideoHeight());
        dto.put("durationSeconds", v.getDurationSeconds());
        dto.put("seriesTitle", v.getSeriesTitle() == null ? "" : v.getSeriesTitle());
        dto.put("seasonNumber", v.getSeasonNumber());
        dto.put("episodeNumber", v.getEpisodeNumber());
        dto.put("releaseYear", v.getReleaseYear());
        dto.put("watchProgressSeconds", v.getWatchProgressSeconds());
        dto.put("lastWatchedAt", v.getLastWatchedAt());
        dto.put("watchlist", v.isWatchlist());
        List<Map<String, Object>> subtitlePayload = v.getSubtitles() == null
                ? List.of()
                : v.getSubtitles().stream()
                        .map(s -> Map.<String, Object>of(
                                "id", s.getId(),
                                "label", (s.getLabel() == null || s.getLabel().isBlank()) ? "Subtitles" : s.getLabel(),
                                "language", s.getLanguage() == null ? "und" : s.getLanguage(),
                                "url", "/api/videos/" + v.getId() + "/subtitles/" + s.getId()
                        ))
                        .toList();
        dto.put("subtitleCount", subtitlePayload.size());
        dto.put("subtitles", subtitlePayload);
        dto.put("audioTrackCount", v.getAudioTracks() == null ? 0 : v.getAudioTracks().size());
        return dto;
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<?> upload(
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied,
            @RequestParam("file") MultipartFile file,
            @RequestParam(value = "thumbnail", required = false) MultipartFile thumbnail,
            @RequestParam(value = "subtitles", required = false) List<MultipartFile> subtitleFiles,
            @RequestParam(defaultValue = "") String title,
            @RequestParam(defaultValue = "") String description,
            @RequestParam(defaultValue = "Uncategorized") String category,
            @RequestParam(defaultValue = "") String seriesTitle,
            @RequestParam(required = false) Integer seasonNumber,
            @RequestParam(required = false) Integer episodeNumber,
            @RequestParam(required = false) Integer releaseYear,
            @RequestParam(defaultValue = "") String posterUrl) throws Exception {
        requireOwner(supplied);
        if (file.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a video file.");
        if (file.getSize() > 5L * 1024 * 1024 * 1024) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "Single-request uploads are limited to 5 GB.");
        }
        long extraBytes = (thumbnail != null && !thumbnail.isEmpty() ? thumbnail.getSize() : 0L)
                + (subtitleFiles == null ? 0L : subtitleFiles.stream().filter(s -> s != null && !s.isEmpty()).mapToLong(MultipartFile::getSize).sum());
        assertQuotaAvailable(file.getSize() + extraBytes);

        String original = file.getOriginalFilename() == null ? "video" : file.getOriginalFilename();
        String safe = original.replaceAll("[^A-Za-z0-9._-]", "_");
        String uuid = UUID.randomUUID().toString();
        String key = "videos/" + uuid + "/" + safe;
        String type = resolveContentType(file.getContentType(), original);
        Path tempUpload = Files.createTempFile("mv-upload-", "-" + safe);
        try {
            file.transferTo(tempUpload);
            storage.uploadFile(key, tempUpload, type);
        } finally {
            Files.deleteIfExists(tempUpload);
        }

        return saveVideoRecord(uuid, key, original, type, file.getSize(), title, description, category,
                seriesTitle, seasonNumber, episodeNumber, releaseYear, posterUrl, thumbnail, subtitleFiles);
    }

    @PostMapping("/direct-upload/init")
    public Map<String, Object> initDirectUpload(
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied,
            @RequestBody Map<String, Object> body) {
        requireOwner(supplied);
        String original = body == null || body.get("filename") == null ? "video" : String.valueOf(body.get("filename")).trim();
        if (original.isEmpty()) original = "video";
        String suppliedType = body == null || body.get("contentType") == null ? "" : String.valueOf(body.get("contentType"));
        long size;
        try {
            Object rawSize = body == null ? null : body.get("size");
            size = rawSize instanceof Number n ? n.longValue() : Long.parseLong(String.valueOf(rawSize));
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid file size.");
        }
        if (size <= 0 || size > 100L * 1024 * 1024 * 1024) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "File size must be between 1 byte and 100 GB.");
        }
        assertQuotaAvailable(size);

        String safe = original.replaceAll("[^A-Za-z0-9._-]", "_");
        String uuid = UUID.randomUUID().toString();
        String key = "videos/" + uuid + "/" + safe;
        String type = resolveContentType(suppliedType, original);

        long singleThreshold = 50L * 1024 * 1024;
        if (size <= singleThreshold) {
            String uploadUrl = storage.signedPutUrl(key, type, Duration.ofHours(6));
            Map<String, Object> res = new LinkedHashMap<>();
            res.put("mode", "single");
            res.put("uuid", uuid);
            res.put("objectKey", key);
            res.put("contentType", type);
            res.put("partSize", size);
            res.put("uploadUrl", uploadUrl);
            return res;
        }

        long partSize = 32L * 1024 * 1024;
        while ((size + partSize - 1) / partSize > 500) {
            partSize *= 2;
        }
        int partCount = (int) ((size + partSize - 1) / partSize);
        String uploadId = storage.createMultipartUpload(key, type);
        List<Map<String, Object>> parts = new ArrayList<>(partCount);
        Duration ttl = Duration.ofHours(12);
        for (int partNumber = 1; partNumber <= partCount; partNumber++) {
            parts.add(Map.of(
                    "partNumber", partNumber,
                    "url", storage.signedUploadPartUrl(key, uploadId, partNumber, ttl)
            ));
        }

        Map<String, Object> res = new LinkedHashMap<>();
        res.put("mode", "multipart");
        res.put("uuid", uuid);
        res.put("objectKey", key);
        res.put("contentType", type);
        res.put("uploadId", uploadId);
        res.put("partSize", partSize);
        res.put("partCount", partCount);
        res.put("parts", parts);
        return res;
    }

    @PostMapping(value = "/direct-upload/complete", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<?> completeDirectUpload(
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied,
            @RequestParam("objectKey") String objectKey,
            @RequestParam(defaultValue = "single") String mode,
            @RequestParam(value = "uploadId", required = false) String uploadId,
            @RequestParam(value = "partsJson", required = false) String partsJson,
            @RequestParam("originalFilename") String originalFilename,
            @RequestParam(defaultValue = "application/octet-stream") String contentType,
            @RequestParam("size") long size,
            @RequestParam(value = "thumbnail", required = false) MultipartFile thumbnail,
            @RequestParam(value = "subtitles", required = false) List<MultipartFile> subtitleFiles,
            @RequestParam(defaultValue = "") String title,
            @RequestParam(defaultValue = "") String description,
            @RequestParam(defaultValue = "Uncategorized") String category,
            @RequestParam(defaultValue = "") String seriesTitle,
            @RequestParam(required = false) Integer seasonNumber,
            @RequestParam(required = false) Integer episodeNumber,
            @RequestParam(required = false) Integer releaseYear,
            @RequestParam(defaultValue = "") String posterUrl) throws Exception {
        requireOwner(supplied);
        if (objectKey == null || !objectKey.startsWith("videos/") || objectKey.contains("..")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid cloud object key.");
        }
        String[] segments = objectKey.split("/");
        String uuid = segments.length >= 2 && !segments[1].isBlank() ? segments[1] : UUID.randomUUID().toString();
        String original = (originalFilename == null || originalFilename.isBlank()) ? "video" : originalFilename;
        String type = resolveContentType(contentType, original);

        if ("multipart".equalsIgnoreCase(mode)) {
            if (uploadId == null || uploadId.isBlank() || partsJson == null || partsJson.isBlank()) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Missing multipart upload details.");
            }
            List<B2StorageService.UploadedPart> parts = objectMapper.readValue(
                    partsJson, new TypeReference<List<B2StorageService.UploadedPart>>() {}
            );
            if (parts.isEmpty() || parts.stream().anyMatch(p -> p.eTag() == null || p.eTag().isBlank())) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Missing part ETag from cloud storage upload.");
            }
            storage.completeMultipartUpload(objectKey, uploadId, parts);
        } else if (!storage.objectExists(objectKey)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Uploaded video object was not found in storage.");
        }

        long extraBytes = (thumbnail != null && !thumbnail.isEmpty() ? thumbnail.getSize() : 0L)
                + (subtitleFiles == null ? 0L : subtitleFiles.stream().filter(s -> s != null && !s.isEmpty()).mapToLong(MultipartFile::getSize).sum());
        long effectiveQuota = resolveEffectiveQuotaBytes();
        B2StorageService.BucketStats statsAfterUpload = storage.getBucketStats(true);
        if (statsAfterUpload.totalBytes() + extraBytes > effectiveQuota) {
            storage.delete(objectKey);
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE,
                    "Upload exceeded your free-tier storage limit and was automatically removed so no charges occur.");
        }
        long verifiedSize = storage.objectSize(objectKey);
        long finalSize = verifiedSize > 0 ? verifiedSize : size;

        return saveVideoRecord(uuid, objectKey, original, type, finalSize, title, description, category,
                seriesTitle, seasonNumber, episodeNumber, releaseYear, posterUrl, thumbnail, subtitleFiles);
    }

    @PostMapping("/direct-upload/abort")
    public Map<String, Boolean> abortDirectUpload(
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied,
            @RequestBody Map<String, String> body) {
        requireOwner(supplied);
        String objectKey = body == null ? null : body.get("objectKey");
        String uploadId = body == null ? null : body.get("uploadId");
        if (objectKey != null && objectKey.startsWith("videos/") && !objectKey.contains("..")
                && uploadId != null && !uploadId.isBlank()) {
            try {
                storage.abortMultipartUpload(objectKey, uploadId);
            } catch (Exception ignored) {
                // Best-effort cleanup
            }
        }
        return Map.of("aborted", true);
    }

    @PostMapping(value = "/{id}/update", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public Map<String, Object> updateVideoMetadata(
            @PathVariable String id,
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied,
            @RequestParam(defaultValue = "") String title,
            @RequestParam(defaultValue = "") String description,
            @RequestParam(defaultValue = "Uncategorized") String category,
            @RequestParam(defaultValue = "") String seriesTitle,
            @RequestParam(required = false) Integer seasonNumber,
            @RequestParam(required = false) Integer episodeNumber,
            @RequestParam(required = false) Integer releaseYear,
            @RequestParam(defaultValue = "") String posterUrl,
            @RequestParam(defaultValue = "false") boolean clearPoster,
            @RequestParam(value = "thumbnail", required = false) MultipartFile thumbnail) throws Exception {
        requireOwner(supplied);
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));

        String cleanTitle = title == null ? "" : title.trim();
        if (!cleanTitle.isEmpty()) {
            v.setTitle(cleanTitle);
        }
        v.setDescription(description == null ? "" : description.trim());
        v.setCategory((category == null || category.isBlank()) ? "Uncategorized" : category.trim());
        v.setSeriesTitle(seriesTitle == null ? "" : seriesTitle.trim());
        v.setSeasonNumber(seasonNumber != null && seasonNumber > 0 ? seasonNumber : null);
        v.setEpisodeNumber(episodeNumber != null && episodeNumber > 0 ? episodeNumber : null);
        v.setReleaseYear(releaseYear != null && releaseYear >= 1900 && releaseYear <= 2100 ? releaseYear : null);

        if (thumbnail != null && !thumbnail.isEmpty()) {
            if (thumbnail.getSize() > 5L * 1024 * 1024) {
                throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "Poster image is limited to 5 MB.");
            }
            assertQuotaAvailable(thumbnail.getSize());
            String oldThumbKey = v.getThumbnailKey();
            String newThumbKey = "thumbnails/" + v.getId() + "-" + System.currentTimeMillis() + ".jpg";
            storage.uploadBytes(newThumbKey, thumbnail.getBytes(),
                    thumbnail.getContentType() == null || thumbnail.getContentType().isBlank() ? "image/jpeg" : thumbnail.getContentType());
            v.setThumbnailKey(newThumbKey);
            v.setPosterUrl("");
            if (oldThumbKey != null && !oldThumbKey.isBlank() && !oldThumbKey.equals(newThumbKey)) {
                storage.delete(oldThumbKey);
            }
        } else if (clearPoster) {
            v.setPosterUrl("");
        } else if (posterUrl != null && !posterUrl.isBlank()) {
            String trimmedUrl = posterUrl.trim();
            if (!trimmedUrl.startsWith("https://")) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Poster URL must start with https://");
            }
            String oldThumbKey = v.getThumbnailKey();
            v.setPosterUrl(trimmedUrl);
            v.setThumbnailKey(null);
            if (oldThumbKey != null && !oldThumbKey.isBlank()) {
                storage.delete(oldThumbKey);
            }
        }

        return toVideoDto(repository.save(v));
    }

    @PostMapping("/{id}/progress")
    public Map<String, Object> saveProgress(
            @PathVariable String id,
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied,
            @RequestBody Map<String, Object> body) {
        requireOwner(supplied);
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        double progressSeconds = 0.0;
        double durationSeconds = 0.0;
        if (body != null && body.get("progressSeconds") instanceof Number n) {
            progressSeconds = Math.max(0.0, n.doubleValue());
        }
        if (body != null && body.get("durationSeconds") instanceof Number n) {
            durationSeconds = Math.max(0.0, n.doubleValue());
        }
        v.setWatchProgressSeconds(progressSeconds);
        v.setLastWatchedAt(progressSeconds > 0 ? Instant.now() : null);
        if (v.getDurationSeconds() <= 0 && durationSeconds > 0) {
            v.setDurationSeconds(durationSeconds);
        }
        repository.save(v);
        Map<String, Object> res = new LinkedHashMap<>();
        res.put("id", "cloud:" + v.getId());
        res.put("watchProgressSeconds", v.getWatchProgressSeconds());
        res.put("lastWatchedAt", v.getLastWatchedAt());
        return res;
    }

    @PostMapping("/{id}/watchlist")
    public Map<String, Object> toggleWatchlist(
            @PathVariable String id,
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied,
            @RequestBody(required = false) Map<String, Object> body) {
        requireOwner(supplied);
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        boolean next = body != null && body.get("watchlist") instanceof Boolean b ? b : !v.isWatchlist();
        v.setWatchlist(next);
        repository.save(v);
        return Map.of("id", "cloud:" + v.getId(), "watchlist", v.isWatchlist());
    }

    @GetMapping("/metadata/search")
    public List<Map<String, Object>> searchOnlineMetadata(
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied,
            @RequestParam String query,
            @RequestParam(defaultValue = "all") String type) {
        requireOwner(supplied);
        String q = query == null ? "" : query.trim();
        if (q.length() < 2) return List.of();

        List<Map<String, Object>> results = new ArrayList<>();
        if (!tmdbApiKey.isEmpty()) {
            try {
                String encoded = URLEncoder.encode(q, StandardCharsets.UTF_8);
                String tmdbUrl = "https://api.themoviedb.org/3/search/multi?api_key="
                        + URLEncoder.encode(tmdbApiKey, StandardCharsets.UTF_8)
                        + "&query=" + encoded + "&include_adult=false";
                HttpRequest req = HttpRequest.newBuilder(URI.create(tmdbUrl)).timeout(Duration.ofSeconds(8)).GET().build();
                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() == 200) {
                    JsonNode root = objectMapper.readTree(resp.body());
                    for (JsonNode item : root.path("results")) {
                        String mediaType = item.path("media_type").asText("");
                        if (!"movie".equals(mediaType) && !"tv".equals(mediaType)) continue;
                        if ("movie".equals(type) && !"movie".equals(mediaType)) continue;
                        if ("series".equals(type) && !"tv".equals(mediaType)) continue;
                        String title = "tv".equals(mediaType) ? item.path("name").asText("") : item.path("title").asText("");
                        String dateStr = "tv".equals(mediaType) ? item.path("first_air_date").asText("") : item.path("release_date").asText("");
                        Integer year = parseYear(dateStr);
                        String posterPath = item.path("poster_path").asText("");
                        String poster = posterPath.isEmpty() ? "" : "https://image.tmdb.org/t/p/w500" + posterPath;
                        Map<String, Object> entry = new LinkedHashMap<>();
                        entry.put("title", title);
                        entry.put("releaseYear", year);
                        entry.put("category", "tv".equals(mediaType) ? "Series" : "Movies");
                        entry.put("description", item.path("overview").asText(""));
                        entry.put("posterUrl", poster);
                        entry.put("source", "TMDB");
                        results.add(entry);
                        if (results.size() >= 8) break;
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
                        int added = 0;
                        for (JsonNode item : root.path("d")) {
                            String qid = item.path("qid").asText("");
                            if (!"movie".equalsIgnoreCase(qid) && !"tvMovie".equalsIgnoreCase(qid)) continue;
                            String title = item.path("l").asText("");
                            if (title.isEmpty()) continue;
                            int y = item.path("y").asInt(0);
                            Integer year = (y >= 1900 && y <= 2100) ? y : null;
                            String art = item.path("i").path("imageUrl").asText("");
                            String stars = item.path("s").asText("");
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
            } catch (Exception ignored) {}
        }

        if (!"movie".equalsIgnoreCase(type)) {
            try {
                String tvMazeUrl = "https://api.tvmaze.com/search/shows?q=" + encoded;
                HttpRequest req = HttpRequest.newBuilder(URI.create(tvMazeUrl)).timeout(Duration.ofSeconds(8)).GET().build();
                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() == 200) {
                    JsonNode root = objectMapper.readTree(resp.body());
                    int count = 0;
                    for (JsonNode row : root) {
                        JsonNode show = row.path("show");
                        String title = show.path("name").asText("");
                        if (title.isEmpty()) continue;
                        Integer year = parseYear(show.path("premiered").asText(""));
                        String poster = show.path("image").path("original").asText(show.path("image").path("medium").asText(""));
                        String summary = show.path("summary").asText("")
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
            } catch (Exception ignored) {}
        }

        return results;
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
                    String type = root.path("type").asText("");
                    if ("disambiguation".equalsIgnoreCase(type)) continue;
                    String extract = root.path("extract").asText("").trim();
                    if (!extract.isEmpty()) return extract;
                }
            } catch (Exception ignored) {}
        }
        return "";
    }

    private ResponseEntity<?> saveVideoRecord(
            String uuid,
            String key,
            String original,
            String type,
            long size,
            String title,
            String description,
            String category,
            String seriesTitle,
            Integer seasonNumber,
            Integer episodeNumber,
            Integer releaseYear,
            String posterUrl,
            MultipartFile thumbnail,
            List<MultipartFile> subtitleFiles) throws Exception {
        String thumbKey = null;
        if (thumbnail != null && !thumbnail.isEmpty() && thumbnail.getSize() <= 5L * 1024 * 1024) {
            thumbKey = "thumbnails/" + uuid + ".jpg";
            try {
                storage.uploadBytes(thumbKey, thumbnail.getBytes(), "image/jpeg");
            } catch (Exception ignored) {
                thumbKey = null;
            }
        }

        List<CloudVideo.SubtitleTrack> uploadedSubs = new ArrayList<>();
        if (subtitleFiles != null) {
            for (MultipartFile subFile : subtitleFiles) {
                if (subFile == null || subFile.isEmpty() || subFile.getSize() > 10L * 1024 * 1024) continue;
                String subName = subFile.getOriginalFilename() == null ? "Subtitles" : subFile.getOriginalFilename();
                String subLabel = subName.replaceFirst("\\.[^.]+$", "").trim();
                if (subLabel.isEmpty()) subLabel = "Subtitles";
                byte[] vttBytes = convertToVttBytes(subFile.getBytes());
                String subId = UUID.randomUUID().toString().substring(0, 8);
                String subKey = "subtitles/" + uuid + "/" + subId + ".vtt";
                storage.uploadBytes(subKey, vttBytes, "text/vtt");
                CloudVideo.SubtitleTrack track = new CloudVideo.SubtitleTrack();
                track.setId(subId);
                track.setLabel(subLabel);
                track.setLanguage("und");
                track.setObjectKey(subKey);
                uploadedSubs.add(track);
            }
        }

        CloudVideo v = new CloudVideo();
        v.setTitle(title.isBlank() ? original : title.trim());
        v.setDescription(description);
        v.setOriginalFilename(original);
        v.setObjectKey(key);
        v.setThumbnailKey(thumbKey);
        if (thumbKey == null && posterUrl != null && posterUrl.trim().startsWith("https://")) {
            v.setPosterUrl(posterUrl.trim());
        }
        v.setContentType(type);
        v.setSize(size);
        v.setCategory(category);
        v.setSeriesTitle(seriesTitle == null ? "" : seriesTitle.trim());
        v.setSeasonNumber(seasonNumber != null && seasonNumber > 0 ? seasonNumber : null);
        v.setEpisodeNumber(episodeNumber != null && episodeNumber > 0 ? episodeNumber : null);
        v.setReleaseYear(releaseYear != null && releaseYear >= 1900 && releaseYear <= 2100 ? releaseYear : null);
        v.setAddedAt(Instant.now());
        v.setSubtitles(uploadedSubs);

        try {
            return ResponseEntity.status(HttpStatus.CREATED).body(Map.of("id", repository.save(v).getId(), "message", "Uploaded"));
        } catch (Exception e) {
            storage.delete(key);
            storage.delete(thumbKey);
            for (CloudVideo.SubtitleTrack sub : uploadedSubs) storage.delete(sub.getObjectKey());
            throw e;
        }
    }

    @GetMapping("/auth/verify")
    public Map<String, Boolean> verifyOwner(@RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied) {
        requireOwner(supplied);
        return Map.of("authenticated", true);
    }

    @GetMapping("/storage")
    public Map<String, Object> storageSummary(
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied) {
        requireOwner(supplied);
        return buildStorageSummary();
    }

    @PostMapping("/storage/quota")
    public Map<String, Object> updateStorageQuota(
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied,
            @RequestBody Map<String, Object> body) {
        requireOwner(supplied);
        Object rawGb = body == null ? null : body.get("quotaGb");
        double quotaGb;
        try {
            quotaGb = rawGb instanceof Number n ? n.doubleValue() : Double.parseDouble(String.valueOf(rawGb));
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a valid storage limit in GB.");
        }
        if (!Double.isFinite(quotaGb) || quotaGb <= 0 || quotaGb > 100000) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Storage limit must be between 0.1 and 100000 GB.");
        }
        long quotaBytes = Math.max(1L, Math.round(quotaGb * 1_073_741_824.0));
        if (hardMaxQuotaBytes > 0 && quotaBytes > hardMaxQuotaBytes) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, String.format(
                    Locale.US,
                    "Limit locked at %.2f GB max (%.2f GB decimal) so storage stays strictly inside the 10 GB free tier ($0.00).",
                    hardMaxQuotaBytes / 1_073_741_824.0,
                    hardMaxQuotaBytes / 1_000_000_000.0
            ));
        }
        settingsRepository.save(new CloudSettings(STORAGE_SETTINGS_ID, quotaBytes));
        return buildStorageSummary();
    }

    private long resolveEffectiveQuotaBytes() {
        long configured = settingsRepository.findById(STORAGE_SETTINGS_ID)
                .map(CloudSettings::getQuotaBytes)
                .filter(q -> q > 0)
                .orElse(defaultQuotaBytes);
        return hardMaxQuotaBytes > 0 ? Math.min(configured, hardMaxQuotaBytes) : configured;
    }

    private void assertQuotaAvailable(long incomingBytes) {
        long effectiveQuota = resolveEffectiveQuotaBytes();
        B2StorageService.BucketStats stats = storage.getBucketStats(true);
        long used = stats.totalBytes();
        if (used + Math.max(0L, incomingBytes) > effectiveQuota) {
            double neededGb = incomingBytes / 1_073_741_824.0;
            double leftGb = Math.max(0L, effectiveQuota - used) / 1_073_741_824.0;
            double limitGb = effectiveQuota / 1_073_741_824.0;
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, String.format(
                    Locale.US,
                    "Upload blocked to stay inside your free tier: needs %.2f GB, but only %.2f GB remains under your %.2f GB limit.",
                    neededGb, leftGb, limitGb
            ));
        }
    }

    private Map<String, Object> buildStorageSummary() {
        long quotaBytes = resolveEffectiveQuotaBytes();
        B2StorageService.BucketStats stats = storage.getBucketStats();
        long usedBytes = stats.totalBytes();
        long remainingBytes = Math.max(0L, quotaBytes - usedBytes);
        double usedPercent = quotaBytes > 0 ? Math.min(100.0, (usedBytes * 100.0) / quotaBytes) : 0.0;
        long videoCount = repository.count();

        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("provider", storage.getProviderName());
        summary.put("bucket", storage.getBucketName());
        summary.put("quotaBytes", quotaBytes);
        summary.put("hardMaxBytes", hardMaxQuotaBytes);
        summary.put("usedBytes", usedBytes);
        summary.put("remainingBytes", remainingBytes);
        summary.put("videoBytes", stats.videoBytes());
        summary.put("assetBytes", stats.assetBytes());
        summary.put("videoCount", videoCount);
        summary.put("objectCount", stats.objectCount());
        summary.put("usedPercent", Math.round(usedPercent * 10.0) / 10.0);
        return summary;
    }

    @GetMapping("/{id}/thumbnail")
    public ResponseEntity<byte[]> thumbnail(@PathVariable String id) {
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (v.getThumbnailKey() != null && !v.getThumbnailKey().isBlank()) {
            return ResponseEntity.status(HttpStatus.FOUND)
                    .location(URI.create(storage.signedPlaybackUrl(v.getThumbnailKey(), "image/jpeg")))
                    .cacheControl(CacheControl.maxAge(15, TimeUnit.MINUTES).cachePublic())
                    .build();
        }
        if (v.getPosterUrl() != null && !v.getPosterUrl().isBlank()) {
            return ResponseEntity.status(HttpStatus.FOUND)
                    .location(URI.create(v.getPosterUrl()))
                    .cacheControl(CacheControl.maxAge(15, TimeUnit.MINUTES).cachePublic())
                    .build();
        }
        byte[] jpeg = generateAndCacheThumbnail(v);
        if (jpeg == null || jpeg.length == 0) {
            return ResponseEntity.notFound().build();
        }
        return ResponseEntity.ok()
                .contentType(MediaType.IMAGE_JPEG)
                .cacheControl(CacheControl.maxAge(15, TimeUnit.MINUTES).cachePublic())
                .body(jpeg);
    }

    @GetMapping("/{id}/playback")
    public Map<String, Object> playback(@PathVariable String id) {
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (!v.isTracksProbed() || v.getVideoWidth() <= 0) {
            v = probeAndExtractEmbeddedTracks(v);
        }
        String videoId = v.getId();
        List<Map<String, Object>> subtitlePayload = v.getSubtitles().stream()
                .map(s -> Map.<String, Object>of(
                        "id", s.getId(),
                        "label", s.getLabel() == null || s.getLabel().isBlank() ? "Subtitles" : s.getLabel(),
                        "language", s.getLanguage() == null ? "und" : s.getLanguage(),
                        "url", "/api/videos/" + videoId + "/subtitles/" + s.getId()
                ))
                .toList();
        List<Map<String, Object>> audioPayload = v.getAudioTracks().stream()
                .map(a -> Map.<String, Object>of(
                        "streamIndex", a.getStreamIndex(),
                        "codec", a.getCodec() == null ? "audio" : a.getCodec(),
                        "language", a.getLanguage() == null ? "und" : a.getLanguage(),
                        "title", a.getTitle() == null ? "" : a.getTitle(),
                        "defaultTrack", a.isDefaultTrack(),
                        "url", "/api/videos/" + videoId + "/audio/" + a.getStreamIndex()
                ))
                .toList();
        return Map.of(
                "action", "PLAY_ORIGINAL",
                "streamUrl", storage.signedPlaybackUrl(v.getObjectKey(), v.getContentType()),
                "downloadUrl", "/api/videos/" + videoId + "/download",
                "videoWidth", v.getVideoWidth(),
                "videoHeight", v.getVideoHeight(),
                "durationSeconds", v.getDurationSeconds(),
                "subtitles", subtitlePayload,
                "audioTracks", audioPayload
        );
    }

    @GetMapping("/{id}/download")
    public ResponseEntity<Void> download(@PathVariable String id) {
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        String url = storage.signedDownloadUrl(v.getObjectKey(), v.getContentType(), v.getOriginalFilename());
        return ResponseEntity.status(HttpStatus.FOUND)
                .location(URI.create(url))
                .cacheControl(CacheControl.noStore())
                .build();
    }

    @PostMapping(value = "/{id}/subtitles", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<Map<String, Object>> uploadSubtitle(
            @PathVariable String id,
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied,
            @RequestParam("file") MultipartFile file,
            @RequestParam(defaultValue = "") String label,
            @RequestParam(defaultValue = "und") String language) throws Exception {
        requireOwner(supplied);
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (file.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a .vtt or .srt subtitle file.");
        if (file.getSize() > 10L * 1024 * 1024) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "Subtitle file is limited to 10 MB.");
        }
        assertQuotaAvailable(file.getSize());
        String orig = file.getOriginalFilename() == null ? "Subtitles" : file.getOriginalFilename();
        String finalLabel = label.isBlank() ? orig.replaceFirst("\\.[^.]+$", "").trim() : label.trim();
        if (finalLabel.isEmpty()) finalLabel = "Subtitles";
        String finalLang = language.isBlank() ? "und" : language.trim().toLowerCase(Locale.ROOT);

        byte[] vttBytes = convertToVttBytes(file.getBytes());
        String subId = UUID.randomUUID().toString().substring(0, 8);
        String subKey = "subtitles/" + v.getId() + "/" + subId + ".vtt";
        storage.uploadBytes(subKey, vttBytes, "text/vtt");

        CloudVideo.SubtitleTrack track = new CloudVideo.SubtitleTrack();
        track.setId(subId);
        track.setLabel(finalLabel);
        track.setLanguage(finalLang);
        track.setObjectKey(subKey);
        v.getSubtitles().add(track);
        try {
            repository.save(v);
        } catch (Exception e) {
            storage.delete(subKey);
            throw e;
        }
        return ResponseEntity.status(HttpStatus.CREATED).body(Map.of(
                "id", subId,
                "label", finalLabel,
                "language", finalLang,
                "url", "/api/videos/" + v.getId() + "/subtitles/" + subId
        ));
    }

    @GetMapping("/{id}/subtitles")
    public List<Map<String, Object>> getSubtitles(@PathVariable String id) {
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (v.getSubtitles() == null) return List.of();
        return v.getSubtitles().stream()
                .map(s -> Map.<String, Object>of(
                        "id", s.getId(),
                        "label", (s.getLabel() == null || s.getLabel().isBlank()) ? "Subtitles" : s.getLabel(),
                        "language", s.getLanguage() == null ? "und" : s.getLanguage(),
                        "url", "/api/videos/" + v.getId() + "/subtitles/" + s.getId()
                ))
                .toList();
    }

    @GetMapping("/{id}/subtitles/{subId}")
    public ResponseEntity<byte[]> getSubtitle(@PathVariable String id, @PathVariable String subId) {
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        CloudVideo.SubtitleTrack sub = v.getSubtitles().stream()
                .filter(s -> subId.equals(s.getId()))
                .findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        byte[] bytes = storage.downloadBytes(sub.getObjectKey());
        return ResponseEntity.ok()
                .contentType(VTT_MEDIA_TYPE)
                .cacheControl(CacheControl.maxAge(1, TimeUnit.HOURS).cachePublic())
                .body(bytes);
    }

    @DeleteMapping("/{id}/subtitles/{subId}")
    public ResponseEntity<Void> deleteSubtitle(
            @PathVariable String id,
            @PathVariable String subId,
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied) {
        requireOwner(supplied);
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        CloudVideo.SubtitleTrack target = v.getSubtitles().stream()
                .filter(s -> subId.equals(s.getId()))
                .findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        storage.delete(target.getObjectKey());
        v.getSubtitles().removeIf(s -> subId.equals(s.getId()));
        repository.save(v);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/{id}/audio/{streamIndex}")
    public ResponseEntity<Void> getAudioTrack(@PathVariable String id, @PathVariable int streamIndex) {
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (!v.isTracksProbed()) {
            v = probeAndExtractEmbeddedTracks(v);
        }
        String cachedKey = ensureAudioTrackCached(v, streamIndex);
        if (cachedKey == null || cachedKey.isBlank()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Audio track unavailable.");
        }
        return ResponseEntity.status(HttpStatus.FOUND)
                .location(URI.create(storage.signedPlaybackUrl(cachedKey, "audio/mp4")))
                .cacheControl(CacheControl.maxAge(15, TimeUnit.MINUTES).cachePublic())
                .build();
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> delete(@PathVariable String id, @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied) {
        requireOwner(supplied);
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        storage.delete(v.getObjectKey());
        storage.delete(v.getThumbnailKey());
        if (v.getSubtitles() != null) {
            for (CloudVideo.SubtitleTrack sub : v.getSubtitles()) {
                storage.delete(sub.getObjectKey());
            }
        }
        if (v.getAudioTracks() != null) {
            for (CloudVideo.AudioTrack audio : v.getAudioTracks()) {
                storage.delete(audio.getCachedObjectKey());
            }
        }
        repository.delete(v);
        return ResponseEntity.noContent().build();
    }

    private synchronized CloudVideo probeAndExtractEmbeddedTracks(CloudVideo v) {
        CloudVideo fresh = repository.findById(v.getId()).orElse(v);
        if (fresh.isTracksProbed() && fresh.getVideoWidth() > 0) return fresh;

        boolean tracksAlreadyProbed = fresh.isTracksProbed();
        String videoUrl = storage.signedPlaybackUrl(fresh.getObjectKey(), fresh.getContentType());
        Process probe = null;
        try {
            probe = new ProcessBuilder(
                    "ffprobe", "-v", "error",
                    "-show_entries", "format=duration:stream=index,codec_type,codec_name,width,height:stream_tags=language,title:stream_disposition=default",
                    "-of", "json", videoUrl
            ).redirectError(ProcessBuilder.Redirect.DISCARD).start();

            byte[] outBytes;
            try (InputStream is = probe.getInputStream()) {
                outBytes = is.readAllBytes();
            }
            if (!probe.waitFor(15, TimeUnit.SECONDS) || probe.exitValue() != 0) {
                return fresh;
            }

            JsonNode root = objectMapper.readTree(outBytes);
            double dur = root.path("format").path("duration").asDouble(0);
            if (dur > 0) {
                fresh.setDurationSeconds(dur);
            }

            JsonNode streams = root.path("streams");
            if (!streams.isArray()) {
                fresh.setTracksProbed(true);
                return repository.save(fresh);
            }

            List<CloudVideo.AudioTrack> foundAudio = new ArrayList<>();
            int audioNum = 1;
            int extractedSubs = 0;

            for (JsonNode s : streams) {
                String type = s.path("codec_type").asText("");
                int idx = s.path("index").asInt(-1);
                String codec = s.path("codec_name").asText("unknown");
                JsonNode tags = s.path("tags");
                String lang = tags.path("language").asText("und");
                String title = tags.path("title").asText("");
                boolean isDefault = s.path("disposition").path("default").asInt(0) == 1;

                if ("video".equals(type) && fresh.getVideoWidth() <= 0) {
                    int w = s.path("width").asInt(0);
                    int h = s.path("height").asInt(0);
                    if (w > 0 && h > 0) {
                        fresh.setVideoWidth(w);
                        fresh.setVideoHeight(h);
                    }
                } else if (!tracksAlreadyProbed && "audio".equals(type) && idx >= 0) {
                    CloudVideo.AudioTrack a = new CloudVideo.AudioTrack();
                    a.setStreamIndex(idx);
                    a.setCodec(codec);
                    a.setLanguage(lang.isBlank() ? "und" : lang);
                    a.setTitle(title.isBlank() ? ("Track " + audioNum) : title);
                    a.setDefaultTrack(isDefault);
                    foundAudio.add(a);
                    audioNum++;
                } else if (!tracksAlreadyProbed && "subtitle".equals(type) && idx >= 0 && extractedSubs < 6
                        && TEXT_SUBTITLE_CODECS.contains(codec.toLowerCase(Locale.ROOT))) {
                    boolean alreadyExists = fresh.getSubtitles().stream()
                            .anyMatch(existing -> Integer.valueOf(idx).equals(existing.getSourceStreamIndex()));
                    if (!alreadyExists) {
                        byte[] vtt = extractEmbeddedSubtitleVtt(videoUrl, idx);
                        if (vtt != null && vtt.length > 10) {
                            String subId = "emb-" + idx;
                            String subKey = "subtitles/" + fresh.getId() + "/" + subId + ".vtt";
                            storage.uploadBytes(subKey, vtt, "text/vtt");
                            CloudVideo.SubtitleTrack sub = new CloudVideo.SubtitleTrack();
                            sub.setId(subId);
                            String subLabel = !title.isBlank() ? title
                                    : (!lang.isBlank() && !"und".equalsIgnoreCase(lang) ? lang.toUpperCase(Locale.ROOT) : "Subtitle " + (extractedSubs + 1));
                            sub.setLabel(subLabel);
                            sub.setLanguage(lang.isBlank() ? "und" : lang);
                            sub.setObjectKey(subKey);
                            sub.setSourceStreamIndex(idx);
                            fresh.getSubtitles().add(sub);
                            extractedSubs++;
                        }
                    }
                }
            }

            if (!tracksAlreadyProbed) {
                if (!foundAudio.isEmpty() && foundAudio.stream().noneMatch(CloudVideo.AudioTrack::isDefaultTrack)) {
                    foundAudio.get(0).setDefaultTrack(true);
                }
                fresh.setAudioTracks(foundAudio);
                fresh.setTracksProbed(true);
            }
            return repository.save(fresh);
        } catch (Exception e) {
            if (e instanceof InterruptedException) Thread.currentThread().interrupt();
            return fresh;
        } finally {
            if (probe != null) probe.destroyForcibly();
        }
    }

    private byte[] extractEmbeddedSubtitleVtt(String videoUrl, int streamIndex) {
        Process proc = null;
        try {
            proc = new ProcessBuilder(
                    "ffmpeg", "-hide_banner", "-loglevel", "error",
                    "-i", videoUrl,
                    "-map", "0:" + streamIndex,
                    "-f", "webvtt", "pipe:1"
            ).redirectError(ProcessBuilder.Redirect.DISCARD).start();
            byte[] bytes;
            try (InputStream is = proc.getInputStream()) {
                bytes = is.readAllBytes();
            }
            if (!proc.waitFor(20, TimeUnit.SECONDS) || proc.exitValue() != 0) {
                return null;
            }
            return bytes;
        } catch (Exception e) {
            if (e instanceof InterruptedException) Thread.currentThread().interrupt();
            return null;
        } finally {
            if (proc != null) proc.destroyForcibly();
        }
    }

    private synchronized String ensureAudioTrackCached(CloudVideo v, int streamIndex) {
        CloudVideo fresh = repository.findById(v.getId()).orElse(v);
        CloudVideo.AudioTrack track = fresh.getAudioTracks().stream()
                .filter(a -> a.getStreamIndex() == streamIndex)
                .findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Audio track not found."));

        if (track.getCachedObjectKey() != null && !track.getCachedObjectKey().isBlank()) {
            return track.getCachedObjectKey();
        }

        String videoUrl = storage.signedPlaybackUrl(fresh.getObjectKey(), fresh.getContentType());
        Path tmp = null;
        Process proc = null;
        try {
            tmp = Files.createTempFile("mv-audio-", ".m4a");
            boolean isAac = "aac".equalsIgnoreCase(track.getCodec());
            List<String> cmd = new ArrayList<>(List.of(
                    "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                    "-i", videoUrl,
                    "-map", "0:" + streamIndex,
                    "-vn"
            ));
            if (isAac) {
                cmd.addAll(List.of("-c:a", "copy"));
            } else {
                cmd.addAll(List.of("-c:a", "aac", "-b:a", "128k", "-ac", "2"));
            }
            cmd.addAll(List.of("-movflags", "+faststart", tmp.toString()));

            proc = new ProcessBuilder(cmd).redirectError(ProcessBuilder.Redirect.DISCARD).start();
            if (!proc.waitFor(90, TimeUnit.SECONDS) || proc.exitValue() != 0 || Files.size(tmp) == 0) {
                return null;
            }

            String audioKey = "audio/" + fresh.getId() + "/track_" + streamIndex + ".m4a";
            storage.uploadFile(audioKey, tmp, "audio/mp4");
            track.setCachedObjectKey(audioKey);
            repository.save(fresh);
            return audioKey;
        } catch (Exception e) {
            if (e instanceof InterruptedException) Thread.currentThread().interrupt();
            return null;
        } finally {
            if (proc != null) proc.destroyForcibly();
            if (tmp != null) {
                try { Files.deleteIfExists(tmp); } catch (Exception ignored) {}
            }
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

    private synchronized byte[] generateAndCacheThumbnail(CloudVideo v) {
        CloudVideo fresh = repository.findById(v.getId()).orElse(v);
        if (fresh.getThumbnailKey() != null && !fresh.getThumbnailKey().isBlank()) {
            return null;
        }
        String videoUrl = storage.signedPlaybackUrl(fresh.getObjectKey(), fresh.getContentType());
        byte[] jpeg = extractFrameWithFfmpeg(videoUrl, "1");
        if (jpeg == null || jpeg.length == 0) {
            jpeg = extractFrameWithFfmpeg(videoUrl, "0");
        }
        if (jpeg != null && jpeg.length > 0) {
            String thumbKey = "thumbnails/" + fresh.getId() + ".jpg";
            try {
                storage.uploadBytes(thumbKey, jpeg, "image/jpeg");
                fresh.setThumbnailKey(thumbKey);
                repository.save(fresh);
            } catch (Exception ignored) {
                // Still return generated JPEG even if caching fails
            }
        }
        return jpeg;
    }

    private byte[] extractFrameWithFfmpeg(String videoUrl, String seekSeconds) {
        Process process = null;
        try {
            process = new ProcessBuilder(
                    "ffmpeg", "-hide_banner", "-loglevel", "error",
                    "-ss", seekSeconds, "-i", videoUrl,
                    "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "5",
                    "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"
            ).redirectError(ProcessBuilder.Redirect.DISCARD).start();
            byte[] bytes;
            try (InputStream out = process.getInputStream()) {
                bytes = out.readAllBytes();
            }
            if (!process.waitFor(25, TimeUnit.SECONDS) || process.exitValue() != 0) {
                return null;
            }
            return bytes;
        } catch (Exception e) {
            if (e instanceof InterruptedException) Thread.currentThread().interrupt();
            return null;
        } finally {
            if (process != null) process.destroyForcibly();
        }
    }

    private String resolveContentType(String suppliedType, String filename) {
        if (suppliedType != null && !suppliedType.isBlank() && !"application/octet-stream".equalsIgnoreCase(suppliedType)) {
            return suppliedType;
        }
        String lower = filename == null ? "" : filename.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".mp4")) return "video/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".mov")) return "video/quicktime";
        if (lower.endsWith(".m4v")) return "video/x-m4v";
        if (lower.endsWith(".mkv")) return "video/x-matroska";
        if (lower.endsWith(".avi")) return "video/x-msvideo";
        return "application/octet-stream";
    }

    private void requireOwner(String supplied) {
        String configuredKey = adminKey == null ? "" : adminKey.trim();
        String suppliedKey = supplied == null ? "" : supplied.trim();

        if (configuredKey.isBlank()
                || suppliedKey.isBlank()
                || !java.security.MessageDigest.isEqual(
                        configuredKey.getBytes(StandardCharsets.UTF_8),
                        suppliedKey.getBytes(StandardCharsets.UTF_8))) {
            throw new ResponseStatusException(
                    HttpStatus.UNAUTHORIZED,
                    "Owner authentication required."
            );
        }
    }
}

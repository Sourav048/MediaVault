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
    private final ObjectMapper objectMapper = new ObjectMapper();

    public CloudVideoController(
            CloudVideoRepository repository,
            CloudSettingsRepository settingsRepository,
            B2StorageService storage,
            @Value("${mediavault.admin-key}") String adminKey,
            @Value("${mediavault.b2.quota-bytes:10000000000}") long defaultQuotaBytes) {
        this.repository = repository;
        this.settingsRepository = settingsRepository;
        this.storage = storage;
        this.adminKey = adminKey;
        this.defaultQuotaBytes = defaultQuotaBytes > 0 ? defaultQuotaBytes : 10_000_000_000L;
    }

    @GetMapping
    public List<Map<String, Object>> list() {
        return repository.findAll().stream().map(v -> Map.<String, Object>ofEntries(
                Map.entry("id", "cloud:" + v.getId()),
                Map.entry("title", v.getTitle()),
                Map.entry("description", v.getDescription() == null ? "" : v.getDescription()),
                Map.entry("originalFilename", v.getOriginalFilename()),
                Map.entry("contentType", v.getContentType()),
                Map.entry("size", v.getSize()),
                Map.entry("category", v.getCategory() == null ? "Uncategorized" : v.getCategory()),
                Map.entry("addedAt", v.getAddedAt()),
                Map.entry("storageType", "CLOUD"),
                Map.entry("thumbnailUrl", (v.getThumbnailKey() != null && !v.getThumbnailKey().isBlank())
                        ? storage.signedPlaybackUrl(v.getThumbnailKey(), "image/jpeg") : ""),
                Map.entry("subtitleCount", v.getSubtitles() == null ? 0 : v.getSubtitles().size()),
                Map.entry("audioTrackCount", v.getAudioTracks() == null ? 0 : v.getAudioTracks().size())
        )).toList();
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<?> upload(
            @RequestHeader(value = "X-MediaVault-Admin-Key", required = false) String supplied,
            @RequestParam("file") MultipartFile file,
            @RequestParam(value = "thumbnail", required = false) MultipartFile thumbnail,
            @RequestParam(value = "subtitles", required = false) List<MultipartFile> subtitleFiles,
            @RequestParam(defaultValue = "") String title,
            @RequestParam(defaultValue = "") String description,
            @RequestParam(defaultValue = "Uncategorized") String category) throws Exception {
        requireOwner(supplied);
        if (file.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a video file.");
        if (file.getSize() > 5L * 1024 * 1024 * 1024) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "Single-request uploads are limited to 5 GB.");
        }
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

        return saveVideoRecord(uuid, key, original, type, file.getSize(), title, description, category, thumbnail, subtitleFiles);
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
            @RequestParam(defaultValue = "Uncategorized") String category) throws Exception {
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
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Missing part ETag from Backblaze B2 upload.");
            }
            storage.completeMultipartUpload(objectKey, uploadId, parts);
        } else if (!storage.objectExists(objectKey)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Uploaded video object was not found in storage.");
        }

        return saveVideoRecord(uuid, objectKey, original, type, size, title, description, category, thumbnail, subtitleFiles);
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

    private ResponseEntity<?> saveVideoRecord(
            String uuid,
            String key,
            String original,
            String type,
            long size,
            String title,
            String description,
            String category,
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
        v.setContentType(type);
        v.setSize(size);
        v.setCategory(category);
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
        long quotaBytes = Math.max(1L, Math.round(quotaGb * 1_000_000_000.0));
        settingsRepository.save(new CloudSettings(STORAGE_SETTINGS_ID, quotaBytes));
        return buildStorageSummary();
    }

    private Map<String, Object> buildStorageSummary() {
        long quotaBytes = settingsRepository.findById(STORAGE_SETTINGS_ID)
                .map(CloudSettings::getQuotaBytes)
                .filter(q -> q > 0)
                .orElse(defaultQuotaBytes);
        B2StorageService.BucketStats stats = storage.getBucketStats();
        long usedBytes = stats.totalBytes();
        long remainingBytes = Math.max(0L, quotaBytes - usedBytes);
        double usedPercent = quotaBytes > 0 ? Math.min(100.0, (usedBytes * 100.0) / quotaBytes) : 0.0;
        long videoCount = repository.count();

        return Map.of(
                "bucket", storage.getBucketName(),
                "quotaBytes", quotaBytes,
                "usedBytes", usedBytes,
                "remainingBytes", remainingBytes,
                "videoBytes", stats.videoBytes(),
                "assetBytes", stats.assetBytes(),
                "videoCount", videoCount,
                "objectCount", stats.objectCount(),
                "usedPercent", Math.round(usedPercent * 10.0) / 10.0
        );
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

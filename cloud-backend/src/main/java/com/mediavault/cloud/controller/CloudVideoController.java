package com.mediavault.cloud.controller;

import com.mediavault.cloud.model.CloudVideo;
import com.mediavault.cloud.repository.CloudVideoRepository;
import com.mediavault.cloud.service.B2StorageService;

import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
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
    private final CloudVideoRepository repository;
    private final B2StorageService storage;
    private final String adminKey;
    public CloudVideoController(CloudVideoRepository repository, B2StorageService storage,
            @Value("${mediavault.admin-key}") String adminKey) {
        this.repository=repository; this.storage=storage; this.adminKey=adminKey;
    }
    @GetMapping
    public List<Map<String,Object>> list() {
        return repository.findAll().stream().map(v -> Map.<String,Object>ofEntries(
                Map.entry("id", "cloud:"+v.getId()),
                Map.entry("title", v.getTitle()),
                Map.entry("description", v.getDescription()==null?"":v.getDescription()),
                Map.entry("originalFilename", v.getOriginalFilename()),
                Map.entry("contentType", v.getContentType()),
                Map.entry("size", v.getSize()),
                Map.entry("category", v.getCategory()==null?"Uncategorized":v.getCategory()),
                Map.entry("addedAt", v.getAddedAt()),
                Map.entry("storageType", "CLOUD"),
                Map.entry("thumbnailUrl", (v.getThumbnailKey()!=null && !v.getThumbnailKey().isBlank())
                        ? storage.signedPlaybackUrl(v.getThumbnailKey(), "image/jpeg") : "")
        )).toList();
    }
    @PostMapping(consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<?> upload(@RequestHeader(value="X-MediaVault-Admin-Key",required=false) String supplied,
            @RequestParam("file") MultipartFile file,
            @RequestParam(value="thumbnail", required=false) MultipartFile thumbnail,
            @RequestParam(defaultValue="") String title,
            @RequestParam(defaultValue="") String description,
            @RequestParam(defaultValue="Uncategorized") String category) throws Exception {
        requireOwner(supplied);
        if(file.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Choose a video file.");
        if(file.getSize()>5L*1024*1024*1024) throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE,"Single-request uploads are limited to 5 GB.");
        String original=file.getOriginalFilename()==null?"video":file.getOriginalFilename();
        String safe=original.replaceAll("[^A-Za-z0-9._-]","_");
        String uuid=UUID.randomUUID().toString();
        String key="videos/"+uuid+"/"+safe;
        String type=resolveContentType(file.getContentType(), original);
        try (var input=file.getInputStream()) { storage.upload(key,input,file.getSize(),type); }
        String thumbKey=null;
        if (thumbnail != null && !thumbnail.isEmpty() && thumbnail.getSize() <= 5L * 1024 * 1024) {
            thumbKey="thumbnails/"+uuid+".jpg";
            try (var thumbIn=thumbnail.getInputStream()) {
                storage.upload(thumbKey, thumbIn, thumbnail.getSize(), "image/jpeg");
            } catch (Exception ignored) {
                thumbKey=null;
            }
        }
        CloudVideo v=new CloudVideo(); v.setTitle(title.isBlank()?original:title.trim()); v.setDescription(description);
        v.setOriginalFilename(original); v.setObjectKey(key); v.setThumbnailKey(thumbKey);
        v.setContentType(type); v.setSize(file.getSize());
        v.setCategory(category); v.setAddedAt(Instant.now());
        try { return ResponseEntity.status(HttpStatus.CREATED).body(Map.of("id",repository.save(v).getId(),"message","Uploaded")); }
        catch(Exception e) { storage.delete(key); storage.delete(thumbKey); throw e; }
    }
    @GetMapping("/auth/verify")
    public Map<String,Boolean> verifyOwner(@RequestHeader(value="X-MediaVault-Admin-Key",required=false) String supplied) {
        requireOwner(supplied);
        return Map.of("authenticated",true);
    }
    @GetMapping("/{id}/thumbnail")
    public ResponseEntity<byte[]> thumbnail(@PathVariable String id) {
        CloudVideo v=repository.findById(id).orElseThrow(()->new ResponseStatusException(HttpStatus.NOT_FOUND));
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
    public Map<String,String> playback(@PathVariable String id) {
        CloudVideo v=repository.findById(id).orElseThrow(()->new ResponseStatusException(HttpStatus.NOT_FOUND));
        return Map.of("action","PLAY_ORIGINAL","streamUrl",storage.signedPlaybackUrl(v.getObjectKey(),v.getContentType()));
    }
    @DeleteMapping("/{id}")
    public ResponseEntity<Void> delete(@PathVariable String id,@RequestHeader(value="X-MediaVault-Admin-Key",required=false) String supplied) {
        requireOwner(supplied); CloudVideo v=repository.findById(id).orElseThrow(()->new ResponseStatusException(HttpStatus.NOT_FOUND));
        storage.delete(v.getObjectKey()); storage.delete(v.getThumbnailKey()); repository.delete(v); return ResponseEntity.noContent().build();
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
                // Still return the generated JPEG even if caching fails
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
        String lower = filename == null ? "" : filename.toLowerCase(java.util.Locale.ROOT);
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

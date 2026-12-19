package com.mediavault.cloud.controller;

import com.mediavault.cloud.model.CloudVideo;
import com.mediavault.cloud.repository.CloudVideoRepository;
import com.mediavault.cloud.service.B2StorageService;
import com.mediavault.cloud.service.CloudHlsService;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api")
public class CloudHlsController {
    private static final MediaType HLS_PLAYLIST_TYPE = MediaType.parseMediaType("application/vnd.apple.mpegurl");
    private static final MediaType HLS_SEGMENT_TYPE = MediaType.parseMediaType("video/MP2T");

    private final CloudVideoRepository repository;
    private final B2StorageService storage;
    private final CloudHlsService hlsService;

    public CloudHlsController(CloudVideoRepository repository, B2StorageService storage, CloudHlsService hlsService) {
        this.repository = repository;
        this.storage = storage;
        this.hlsService = hlsService;
    }

    @PostMapping("/videos/{id}/hls")
    public Map<String, Object> startHls(
            @PathVariable String id,
            @RequestParam(defaultValue = "480") int height,
            @RequestParam(defaultValue = "0") double start,
            @RequestParam(defaultValue = "-1") int audioStream) {
        CloudVideo v = repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        String signedUrl = storage.signedPlaybackUrl(v.getObjectKey(), v.getContentType());
        CloudHlsService.HlsSession session = hlsService.startSession(v, signedUrl, height, start, audioStream);
        return Map.of(
                "sessionId", session.sessionId,
                "playlistUrl", "/api/hls/" + session.sessionId + "/playlist.m3u8",
                "height", session.height,
                "startSeconds", session.startSeconds
        );
    }

    @GetMapping("/hls/{sessionId}/playlist.m3u8")
    public ResponseEntity<byte[]> playlist(@PathVariable String sessionId) {
        byte[] bytes = hlsService.readPlaylist(sessionId);
        if (bytes == null) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .header("Retry-After", "1")
                    .cacheControl(CacheControl.noStore())
                    .build();
        }
        return ResponseEntity.ok()
                .contentType(HLS_PLAYLIST_TYPE)
                .cacheControl(CacheControl.noStore())
                .body(bytes);
    }

    @GetMapping("/hls/{sessionId}/{filename}")
    public ResponseEntity<byte[]> segment(@PathVariable String sessionId, @PathVariable String filename) {
        byte[] bytes = hlsService.readSegment(sessionId, filename);
        return ResponseEntity.ok()
                .contentType(HLS_SEGMENT_TYPE)
                .cacheControl(CacheControl.maxAge(1, TimeUnit.MINUTES).cachePublic())
                .body(bytes);
    }

    @DeleteMapping("/hls/{sessionId}")
    public ResponseEntity<Void> stopHls(@PathVariable String sessionId) {
        hlsService.stopSession(sessionId);
        return ResponseEntity.noContent().build();
    }
}

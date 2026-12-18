package com.mediavault.controller;

import com.mediavault.dto.PublicVideoDto;
import com.mediavault.service.VideoService;
import com.mediavault.service.ThumbnailService;

import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.concurrent.TimeUnit;

@RestController
@CrossOrigin(origins = "http://localhost:5173")
@RequestMapping("/api/videos")
public class VideoController {

    private final VideoService videoService;
    private final ThumbnailService thumbnailService;

    public VideoController(
            VideoService videoService,
            ThumbnailService thumbnailService) {

        this.videoService = videoService;
        this.thumbnailService = thumbnailService;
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

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> deleteVideo(@PathVariable String id) {

        if (videoService.getVideoById(id).isEmpty()) {
            return ResponseEntity.notFound().build();
        }

        videoService.deleteVideo(id);

        return ResponseEntity.noContent().build();
    }

    @GetMapping("/{id}/thumbnail")
    public ResponseEntity<Resource> getThumbnail(@PathVariable String id) {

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
}
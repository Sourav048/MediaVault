package com.mediavault.controller;

import com.mediavault.service.VideoStreamingService;

import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.ResourceRegion;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpRange;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import java.io.IOException;
import java.nio.file.Path;
import java.util.List;

@RestController
@RequestMapping("/api/videos")
public class VideoStreamingController {

    private final VideoStreamingService streamingService;

    public VideoStreamingController(VideoStreamingService streamingService) {
        this.streamingService = streamingService;
    }

    @GetMapping("/{id}/stream")
    public ResponseEntity<?> streamVideo(
            @PathVariable String id,
            @RequestHeader HttpHeaders headers) {

        Path videoPath = streamingService.getValidatedVideoPath(id);
        Resource resource = new FileSystemResource(videoPath);

        String contentType = streamingService.getVideoContentType(id);

        MediaType mediaType = MediaType.parseMediaType(contentType);

        try {
            long contentLength = resource.contentLength();

            List<HttpRange> ranges = headers.getRange();

            if (ranges == null || ranges.isEmpty()) {
                return ResponseEntity.ok()
                        .contentType(mediaType)
                        .contentLength(contentLength)
                        .header(HttpHeaders.ACCEPT_RANGES, "bytes")
                        .body(resource);
            }

            if (ranges.size() > 1) {
                throw new ResponseStatusException(
                        HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE,
                        "Multiple ranges are not supported"
                );
            }

            HttpRange range = ranges.get(0);

            long start = range.getRangeStart(contentLength);
            long end = range.getRangeEnd(contentLength);

            if (start >= contentLength || end < start) {
                throw new ResponseStatusException(
                        HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE
                );
            }

            ResourceRegion region = new ResourceRegion(
                    resource,
                    start,
                    end - start + 1
            );

            return ResponseEntity.status(HttpStatus.PARTIAL_CONTENT)
                    .contentType(mediaType)
                    .header(HttpHeaders.ACCEPT_RANGES, "bytes")
                    .header(
                            HttpHeaders.CONTENT_RANGE,
                            "bytes " + start + "-" + end + "/" + contentLength
                    )
                    .body(region);

        } catch (java.io.IOException e) {
            throw new ResponseStatusException(
                    HttpStatus.INTERNAL_SERVER_ERROR,
                    "Could not read video",
                    e
            );
        }
    }
}
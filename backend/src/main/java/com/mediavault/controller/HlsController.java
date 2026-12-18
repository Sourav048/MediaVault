package com.mediavault.controller;

import com.mediavault.model.HlsSession;
import com.mediavault.service.HlsSessionManager;

import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.nio.file.Files;
import java.nio.file.Path;

@RestController
@CrossOrigin(origins = "http://localhost:5173")
@RequestMapping("/api/hls")
public class HlsController {

    private final HlsSessionManager sessionManager;

    public HlsController(HlsSessionManager sessionManager) {
        this.sessionManager = sessionManager;
    }

    @GetMapping("/{sessionId}/index.m3u8")
    public ResponseEntity<Resource> getPlaylist(
            @PathVariable String sessionId) {

        HlsSession session = getSession(sessionId);

        sessionManager.touchSession(sessionId);

        Path playlist = session.getPlaylistPath();

        if (!Files.isRegularFile(playlist)
                || !Files.isReadable(playlist)
                || fileIsEmpty(playlist)) {

            Process process = session.getProcess();

            if (process != null && !process.isAlive()) {

                String message = session.isConversionSuccessful()
                        ? "FFmpeg finished but did not generate a valid playlist."
                        : "FFmpeg conversion failed. Check the server log.";

                throw new ResponseStatusException(
                        HttpStatus.INTERNAL_SERVER_ERROR,
                        message
                );
            }

            throw new ResponseStatusException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "HLS playlist is not ready yet"
            );
        }

        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(
                        "application/vnd.apple.mpegurl"
                ))
                .header(HttpHeaders.CACHE_CONTROL, "no-cache")
                .body(new FileSystemResource(playlist));
    }

    @GetMapping("/{sessionId}/{filename}")
    public ResponseEntity<Resource> getSegment(
            @PathVariable String sessionId,
            @PathVariable String filename) {

        HlsSession session = getSession(sessionId);

        sessionManager.touchSession(sessionId);

        if (!filename.matches("segment_\\d{3}\\.ts")) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Invalid segment filename"
            );
        }

        Path segment = session.getDirectory()
                .resolve(filename)
                .normalize();

        if (!segment.getParent().equals(session.getDirectory())
                || !Files.isRegularFile(segment)
                || !Files.isReadable(segment)) {

            throw new ResponseStatusException(
                    HttpStatus.NOT_FOUND,
                    "HLS segment not found"
            );
        }

        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType("video/mp2t"))
                .header(HttpHeaders.CACHE_CONTROL, "no-cache")
                .body(new FileSystemResource(segment));
    }

    @DeleteMapping("/{sessionId}")
    public ResponseEntity<Void> stopSession(
            @PathVariable String sessionId) {

        sessionManager.removeSession(sessionId);

        return ResponseEntity.noContent().build();
    }

    private HlsSession getSession(String sessionId) {

        return sessionManager.getSession(sessionId)
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.NOT_FOUND,
                        "HLS session not found"
                ));
    }

    private boolean fileIsEmpty(Path path) {

        try {
            return Files.size(path) == 0;
        } catch (Exception e) {
            return true;
        }
    }
}
package com.mediavault.controller;

import com.mediavault.dto.VideoInfo;
import com.mediavault.dto.PlaybackCompatibility;
import com.mediavault.model.HlsSession;
import com.mediavault.service.FFmpegService;
import com.mediavault.service.HlsStreamingService;
import com.mediavault.service.MediaCompatibilityService;
import com.mediavault.service.VideoService;
import com.mediavault.service.VideoStreamingService;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;

@RestController
@RequestMapping("/api/videos")
public class PlaybackController {

    private final VideoStreamingService streamingService;
    private final FFmpegService ffmpegService;
    private final MediaCompatibilityService compatibilityService;
    private final HlsStreamingService hlsStreamingService;
    private final VideoService videoService;

    public PlaybackController(
            VideoStreamingService streamingService,
            FFmpegService ffmpegService,
            MediaCompatibilityService compatibilityService,
            HlsStreamingService hlsStreamingService,
            VideoService videoService) {

        this.streamingService = streamingService;
        this.ffmpegService = ffmpegService;
        this.compatibilityService = compatibilityService;
        this.hlsStreamingService = hlsStreamingService;
        this.videoService = videoService;
    }

    @GetMapping("/{id}/playback")
    public Map<String, Object> getPlaybackDecision(@PathVariable String id) {

        Path videoPath = streamingService.getValidatedVideoPath(id);

        VideoInfo videoInfo =
                ffmpegService.getVideoInfo(videoPath.toString());

        PlaybackCompatibility compatibility =
                compatibilityService.checkCompatibility(videoInfo);

        Map<String, Object> response = new LinkedHashMap<>();

        response.put("videoId", id);
        response.put("compatibility", compatibility);

        videoService.getVideoById(id).ifPresent(v -> {
            response.put("videoWidth", v.getVideoWidth());
            response.put("videoHeight", v.getVideoHeight());
            response.put("durationSeconds", v.getDurationSeconds());
            var subtitlePayload = v.getSubtitles() == null
                    ? java.util.List.<Map<String, Object>>of()
                    : v.getSubtitles().stream()
                            .map(s -> Map.<String, Object>of(
                                    "id", s.getId(),
                                    "label", (s.getLabel() == null || s.getLabel().isBlank()) ? "Subtitles" : s.getLabel(),
                                    "language", s.getLanguage() == null ? "und" : s.getLanguage(),
                                    "url", "/api/videos/" + id + "/subtitles/" + s.getId()
                            ))
                            .toList();
            response.put("subtitles", subtitlePayload);
        });

        var audioPayload = videoInfo.getAudioTracks().stream()
                .map(a -> {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("streamIndex", a.getIndex());
                    item.put("codec", a.getCodec() == null ? "audio" : a.getCodec());
                    item.put("language", a.getLanguage() == null ? "und" : a.getLanguage());
                    item.put("title", a.getTitle() == null ? "" : a.getTitle());
                    item.put("defaultTrack", a.isDefaultTrack());
                    return item;
                })
                .toList();
        response.put("audioTracks", audioPayload);

        String action = compatibility.getRecommendedAction();

        response.put("action", action);

        switch (action) {

            case "PLAY_ORIGINAL":
                response.put("streamUrl", "/api/videos/" + id + "/stream");
                response.put("message",
                        "Video is compatible. Play the original file.");
                break;

            case "REMUX_TO_MP4":
                response.put("message",
                        "Video needs container remuxing before playback.");
                break;

            case "TRANSCODE_TO_MP4":
                response.put("message",
                        "Video needs transcoding before playback.");
                break;

            default:
                response.put("message", "Unknown playback action.");
        }

        return response;
    }

    // Start or reuse an HLS conversion.
    @PostMapping("/{id}/hls")
    public Map<String, Object> startHls(
            @PathVariable String id,
            @RequestParam(defaultValue = "0") int height,
            @RequestParam(defaultValue = "0") double start,
            @RequestParam(defaultValue = "-1") int audioStream) throws IOException {

        try {

            HlsSession session =
                    hlsStreamingService.startHlsSession(id, height, start, audioStream);

            Map<String, Object> response = new LinkedHashMap<>();

            response.put("sessionId", session.getId());
            response.put("videoId", id);
            response.put("status", "PROCESSING");

            response.put(
                    "playlistUrl",
                    "/api/hls/" + session.getId() + "/index.m3u8"
            );

            return response;

        } catch (IllegalStateException e) {

            throw new ResponseStatusException(
                    HttpStatus.TOO_MANY_REQUESTS,
                    e.getMessage()
            );
        }
    }
}
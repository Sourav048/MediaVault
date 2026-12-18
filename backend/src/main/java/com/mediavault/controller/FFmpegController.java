package com.mediavault.controller;

import com.mediavault.dto.VideoInfo;
import com.mediavault.dto.PlaybackCompatibility;
import com.mediavault.service.FFmpegService;
import com.mediavault.service.MediaCompatibilityService;

import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/ffmpeg")
public class FFmpegController {

    private final FFmpegService ffmpegService;
    private final MediaCompatibilityService compatibilityService;

    public FFmpegController(
            FFmpegService ffmpegService,
            MediaCompatibilityService compatibilityService) {

        this.ffmpegService = ffmpegService;
        this.compatibilityService = compatibilityService;
    }

    @GetMapping("/status")
    public String getStatus() {
        return ffmpegService.isFFmpegAvailable()
                ? "FFmpeg is available and working!"
                : "FFmpeg is not available!";
    }

    @GetMapping("/ffprobe-status")
    public String getFFprobeStatus() {
        return ffmpegService.isFFprobeAvailable()
                ? "FFprobe is available and working!"
                : "FFprobe is not available!";
    }

    @GetMapping("/inspect")
    public String inspectVideo(@RequestParam String path) {
        return ffmpegService.inspectVideo(path);
    }

    @GetMapping("/video-codec")
    public String getVideoCodec(@RequestParam String path) {
        return ffmpegService.getVideoCodec(
                ffmpegService.inspectVideo(path)
        );
    }

    @GetMapping("/audio-codec")
    public String getAudioCodec(@RequestParam String path) {
        return ffmpegService.getAudioCodec(
                ffmpegService.inspectVideo(path)
        );
    }

    @GetMapping("/video-profile")
    public String getVideoProfile(@RequestParam String path) {
        return ffmpegService.getVideoProfile(
                ffmpegService.inspectVideo(path)
        );
    }

    @GetMapping("/video-resolution")
    public String getVideoResolution(@RequestParam String path) {
        return ffmpegService.getVideoResolution(
                ffmpegService.inspectVideo(path)
        );
    }

    @GetMapping("/video-info")
    public VideoInfo getVideoInfo(@RequestParam String path) {
        return ffmpegService.getVideoInfo(path);
    }

    @GetMapping("/compatibility")
    public PlaybackCompatibility checkCompatibility(
            @RequestParam String path) {

        VideoInfo videoInfo = ffmpegService.getVideoInfo(path);

        return compatibilityService.checkCompatibility(videoInfo);
    }
}
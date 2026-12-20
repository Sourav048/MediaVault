package com.mediavault.controller;

import com.mediavault.service.VideoScannerService;

import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/videos")
public class VideoScannerController {

    private final VideoScannerService videoScannerService;

    public VideoScannerController(VideoScannerService videoScannerService) {
        this.videoScannerService = videoScannerService;
    }

    @PostMapping("/scan")
    public String scanVideos() {

        videoScannerService.scanRegisteredFolders();

        return "Video scanning completed successfully!";
    }
}
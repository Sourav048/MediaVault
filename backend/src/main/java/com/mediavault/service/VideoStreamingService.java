package com.mediavault.service;

import com.mediavault.model.Video;
import com.mediavault.repository.VideoRepository;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.nio.file.Path;
import java.nio.file.Files;
import java.io.IOException;

@Service
public class VideoStreamingService {

    private final VideoRepository videoRepository;

    @Value("${mediavault.allowed-root}")
    private String allowedRoot;

    public VideoStreamingService(VideoRepository videoRepository) {
        this.videoRepository = videoRepository;
    }

    public Path getValidatedVideoPath(String id) {

        Video video = videoRepository.findById(id)
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.NOT_FOUND, "Video not found"
                ));

        try {
            Path root = Path.of(allowedRoot).toRealPath();
            Path videoPath = Path.of(video.getFilePath()).toRealPath();

            if (!videoPath.startsWith(root)) {
                throw new ResponseStatusException(
                        HttpStatus.FORBIDDEN, "Access denied"
                );
            }

            if (!Files.isRegularFile(videoPath) || !Files.isReadable(videoPath)) {
                throw new ResponseStatusException(
                        HttpStatus.NOT_FOUND, "Video file unavailable"
                );
            }

            return videoPath;

        } catch (IOException e) {
            throw new ResponseStatusException(
                    HttpStatus.NOT_FOUND, "Could not access video file"
            );
        }
    }
    public String getVideoContentType(String id) {

    Video video = videoRepository.findById(id)
            .orElseThrow(() -> new ResponseStatusException(
                    HttpStatus.NOT_FOUND, "Video not found"
            ));

    return video.getContentType();
}
}
package com.mediavault.dto;

import com.mediavault.model.Video;

import java.time.Instant;

public record PublicVideoDto(
        String id,
        String title,
        String description,
        String originalFilename,
        String contentType,
        long size,
        String category,
        Instant lastModified,
        Instant addedAt
) {
    public static PublicVideoDto from(Video video) {
        return new PublicVideoDto(
                video.getId(),
                video.getTitle(),
                video.getDescription(),
                video.getOriginalFilename(),
                video.getContentType(),
                video.getSize(),
                video.getCategory(),
                video.getLastModified(),
                video.getAddedAt()
        );
    }
}
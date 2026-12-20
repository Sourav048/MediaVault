package com.mediavault.dto;

import com.mediavault.model.Video;

import java.time.Instant;
import java.util.List;
import java.util.Map;

public record PublicVideoDto(
        String id,
        String title,
        String description,
        String originalFilename,
        String contentType,
        long size,
        String category,
        Instant lastModified,
        Instant addedAt,
        String storageType,
        String thumbnailUrl,
        String posterUrl,
        int videoWidth,
        int videoHeight,
        double durationSeconds,
        String seriesTitle,
        Integer seasonNumber,
        Integer episodeNumber,
        Integer releaseYear,
        double watchProgressSeconds,
        Instant lastWatchedAt,
        boolean watchlist,
        int subtitleCount,
        List<Map<String, Object>> subtitles
) {
    public static PublicVideoDto from(Video video) {
        String poster = video.getPosterUrl() == null ? "" : video.getPosterUrl();
        String thumb = "";
        if ((video.getCustomThumbnailPath() == null || video.getCustomThumbnailPath().isBlank()) && !poster.isBlank()) {
            thumb = poster;
        }
        String videoId = video.getId();
        List<Map<String, Object>> subtitlePayload = video.getSubtitles() == null
                ? List.of()
                : video.getSubtitles().stream()
                        .map(s -> Map.<String, Object>of(
                                "id", s.getId(),
                                "label", (s.getLabel() == null || s.getLabel().isBlank()) ? "Subtitles" : s.getLabel(),
                                "language", s.getLanguage() == null ? "und" : s.getLanguage(),
                                "url", "/api/videos/" + videoId + "/subtitles/" + s.getId()
                        ))
                        .toList();
        return new PublicVideoDto(
                videoId,
                video.getTitle(),
                video.getDescription() == null ? "" : video.getDescription(),
                video.getOriginalFilename(),
                video.getContentType(),
                video.getSize(),
                video.getCategory() == null ? "Uncategorized" : video.getCategory(),
                video.getLastModified(),
                video.getAddedAt(),
                "LOCAL",
                thumb,
                poster,
                video.getVideoWidth(),
                video.getVideoHeight(),
                video.getDurationSeconds(),
                video.getSeriesTitle() == null ? "" : video.getSeriesTitle(),
                video.getSeasonNumber(),
                video.getEpisodeNumber(),
                video.getReleaseYear(),
                video.getWatchProgressSeconds(),
                video.getLastWatchedAt(),
                video.isWatchlist(),
                subtitlePayload.size(),
                subtitlePayload
        );
    }
}

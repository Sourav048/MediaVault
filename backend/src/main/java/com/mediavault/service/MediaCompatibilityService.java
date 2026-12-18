package com.mediavault.service;

import com.mediavault.dto.AudioTrackInfo;
import com.mediavault.dto.PlaybackCompatibility;
import com.mediavault.dto.SubtitleTrackInfo;
import com.mediavault.dto.VideoInfo;

import org.springframework.stereotype.Service;

@Service
public class MediaCompatibilityService {

    public PlaybackCompatibility checkCompatibility(VideoInfo videoInfo) {

        PlaybackCompatibility result = new PlaybackCompatibility();

        // 1. Check video compatibility

        boolean videoCompatible =
                "h264".equalsIgnoreCase(videoInfo.getVideoCodec())
                && "yuv420p".equalsIgnoreCase(videoInfo.getPixelFormat());

        result.setVideoCompatible(videoCompatible);
        result.setRequiresVideoTranscoding(!videoCompatible);

        if (videoCompatible) {
            result.addReason("Video codec and pixel format are compatible with our baseline.");
        } else {
            result.addReason(
                "Video requires transcoding. Browser support for this codec or pixel format is not assumed."
            );
        }

        // 2. Check audio compatibility
        // Every audio track is checked, not just the first one.

        boolean audioCompatible = !videoInfo.getAudioTracks().isEmpty();

        for (AudioTrackInfo track : videoInfo.getAudioTracks()) {

            if (!"aac".equalsIgnoreCase(track.getCodec())) {
                audioCompatible = false;
                break;
            }
        }

        result.setAudioCompatible(audioCompatible);
        result.setRequiresAudioTranscoding(!audioCompatible);

        if (audioCompatible) {
            result.addReason("All audio tracks use AAC.");
        } else {
            result.addReason(
                "Audio requires conversion to a browser-friendly format such as AAC."
            );
        }

        // 3. Check container compatibility

        String container = videoInfo.getContainerFormat();

        boolean containerCompatible =
                container != null
                && container.toLowerCase().contains("mp4");

        result.setContainerCompatible(containerCompatible);

        if (containerCompatible) {
            result.addReason("Container format is compatible with our MP4 baseline.");
        } else {
            result.addReason("Container should be changed to MP4.");
        }

        // 4. Check subtitle tracks

        boolean hasSubtitleTracks =
                !videoInfo.getSubtitleTracks().isEmpty();

        result.setRequiresSubtitleHandling(hasSubtitleTracks);

        if (hasSubtitleTracks) {

            for (SubtitleTrackInfo track : videoInfo.getSubtitleTracks()) {

                String codec = track.getCodec();

                if ("subrip".equalsIgnoreCase(codec)) {
                    result.addReason(
                        "SRT subtitle track detected. It can be converted to WebVTT."
                    );
                } else if ("hdmv_pgs_subtitle".equalsIgnoreCase(codec)) {
                    result.addReason(
                        "PGS subtitle detected. It needs special handling because it is image-based."
                    );
                } else {
                    result.addReason(
                        "Subtitle track detected: " + codec
                    );
                }
            }
        }

        // 5. Decide the recommended playback strategy

        boolean needsVideoTranscoding = !videoCompatible;
        boolean needsAudioTranscoding = !audioCompatible;

        if (needsVideoTranscoding || needsAudioTranscoding) {

            result.setRecommendedAction("TRANSCODE_TO_MP4");

        } else if (!containerCompatible) {

            result.setRequiresRemuxing(true);
            result.setRecommendedAction("REMUX_TO_MP4");

        } else {

            result.setRecommendedAction("PLAY_ORIGINAL");
        }

        return result;
    }
}
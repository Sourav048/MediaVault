package com.mediavault.service;

import com.mediavault.dto.AudioTrackInfo;
import com.mediavault.dto.VideoInfo;
import com.mediavault.model.HlsSession;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

@Service
public class HlsStreamingService {

    private final VideoStreamingService videoStreamingService;
    private final HlsSessionManager sessionManager;
    private final FFmpegService ffmpegService;

    @Value("${mediavault.ffmpeg-path}")
    private String ffmpegPath;

    public HlsStreamingService(
            VideoStreamingService videoStreamingService,
            HlsSessionManager sessionManager,
            FFmpegService ffmpegService) {

        this.videoStreamingService = videoStreamingService;
        this.sessionManager = sessionManager;
        this.ffmpegService = ffmpegService;
    }

    public synchronized HlsSession startHlsSession(String videoId) {
        return startHlsSession(videoId, 0, 0.0, -1);
    }

    public synchronized HlsSession startHlsSession(
            String videoId,
            int targetHeight,
            double startSeconds,
            int audioStreamIndex) {

        Path videoPath =
                videoStreamingService.getValidatedVideoPath(videoId);

        double safeStart = Math.max(0.0, startSeconds);
        int safeHeight = Math.max(0, targetHeight);
        String variantKey = safeHeight + ":" + Math.round(safeStart) + ":" + audioStreamIndex;

        HlsSession session = sessionManager.createSession(videoId, variantKey);

        if (session.isProcessRunning()) {
            return session;
        }

        if (session.isConversionSuccessful()
                && Files.isRegularFile(session.getPlaylistPath())
                && fileHasContent(session.getPlaylistPath())) {
            return session;
        }

        if (session.getProcess() != null) {
            sessionManager.removeSession(session.getId());
            session = sessionManager.createSession(videoId, variantKey);
        }

        Path playlistPath = session.getPlaylistPath();

        Path segmentPattern =
                session.getDirectory().resolve("segment_%03d.ts");

        Path logPath =
                session.getDirectory().resolve("ffmpeg.log");

        try {

            VideoInfo videoInfo =
                    ffmpegService.getVideoInfo(videoPath.toString());

            String codec = videoInfo.getVideoCodec();
            String pixelFormat = videoInfo.getPixelFormat();
            int sourceHeight = parseResolutionHeight(videoInfo.getResolution());

            boolean needsResize = safeHeight > 0 && (sourceHeight <= 0 || safeHeight < sourceHeight);
            int encodeHeight = needsResize ? safeHeight : sourceHeight;

            boolean videoCompatible =
                    "h264".equalsIgnoreCase(codec)
                    && "yuv420p".equalsIgnoreCase(pixelFormat);

            boolean tenBitHevc =
                    "hevc".equalsIgnoreCase(codec)
                    && pixelFormat != null
                    && pixelFormat.toLowerCase(Locale.ROOT).contains("10");

            String audioMap = resolveAudioMap(videoInfo.getAudioTracks(), audioStreamIndex);

            List<String> command = new ArrayList<>();

            command.add(ffmpegPath);
            command.add("-hide_banner");
            command.add("-y");

            if (safeStart > 0.5) {
                command.add("-ss");
                command.add(String.format(Locale.ROOT, "%.2f", safeStart));
            }

            command.add("-i");
            command.add(videoPath.toString());

            command.add("-map");
            command.add("0:v:0");

            command.add("-map");
            command.add(audioMap);

            if (videoCompatible && !needsResize) {

                // Compatible H.264 at native size: preserve original video, transcode audio.
                command.add("-c:v");
                command.add("copy");

            } else if (tenBitHevc) {

                // Scale before float tonemapping when downscaling to dramatically speed up 4K HDR.
                StringBuilder vf = new StringBuilder();
                if (needsResize) {
                    vf.append("scale=-2:").append(safeHeight).append(":flags=bilinear,");
                }
                vf.append("zscale=t=linear:npl=100,")
                  .append("format=gbrpf32le,")
                  .append("tonemap=tonemap=hable:desat=0,")
                  .append("zscale=p=bt709:t=bt709:m=bt709:r=tv,")
                  .append("format=yuv420p");

                command.add("-vf");
                command.add(vf.toString());

                command.add("-c:v");
                command.add("h264_amf");

                command.add("-quality");
                command.add("speed");

                command.add("-b:v");
                command.add(bitrateForHeight(encodeHeight));

                command.add("-pix_fmt");
                command.add("yuv420p");

                command.add("-color_primaries");
                command.add("bt709");

                command.add("-color_trc");
                command.add("bt709");

                command.add("-colorspace");
                command.add("bt709");

            } else {

                if (needsResize) {
                    command.add("-vf");
                    command.add("scale=-2:" + safeHeight);
                }

                command.add("-c:v");
                command.add("libx264");

                command.add("-preset");
                command.add("veryfast");

                command.add("-crf");
                command.add(needsResize && safeHeight <= 480 ? "25" : "23");

                command.add("-pix_fmt");
                command.add("yuv420p");
            }

            // Browser-friendly stereo AAC audio.
            command.add("-c:a");
            command.add("aac");

            command.add("-b:a");
            command.add(tenBitHevc || encodeHeight >= 1080 ? "192k" : "128k");

            command.add("-ac");
            command.add("2");

            command.add("-avoid_negative_ts");
            command.add("make_zero");

            // HLS output.
            command.add("-f");
            command.add("hls");

            command.add("-hls_time");
            command.add("4");

            command.add("-hls_flags");
            command.add("independent_segments");

            command.add("-hls_playlist_type");
            command.add("event");

            command.add("-hls_segment_filename");
            command.add(segmentPattern.toString());

            command.add(playlistPath.toString());

            ProcessBuilder builder = new ProcessBuilder(command);

            builder.redirectErrorStream(true);
            builder.redirectOutput(logPath.toFile());

            Process process = builder.start();

            session.setProcess(process);

            return session;

        } catch (Exception e) {

            sessionManager.removeSession(session.getId());

            throw new RuntimeException(
                    "Could not start HLS conversion: " + e.getMessage(),
                    e
            );
        }
    }

    private String resolveAudioMap(List<AudioTrackInfo> tracks, int requestedStreamIndex) {
        if (requestedStreamIndex >= 0 && tracks != null) {
            for (AudioTrackInfo track : tracks) {
                if (track.getIndex() == requestedStreamIndex) {
                    return "0:" + requestedStreamIndex;
                }
            }
        }
        return "0:a:0?";
    }

    private int parseResolutionHeight(String resolution) {
        if (resolution == null || !resolution.contains("x")) {
            return 0;
        }
        try {
            return Integer.parseInt(resolution.substring(resolution.indexOf('x') + 1).trim());
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private String bitrateForHeight(int height) {
        if (height >= 2160) return "12M";
        if (height >= 1440) return "8M";
        if (height >= 1080) return "5M";
        if (height >= 720) return "3M";
        if (height >= 480) return "1600k";
        return "900k";
    }

    private boolean fileHasContent(Path path) {

        try {
            return Files.size(path) > 0;
        } catch (Exception e) {
            return false;
        }
    }
}

package com.mediavault.service;

import com.mediavault.dto.VideoInfo;
import com.mediavault.model.HlsSession;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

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

        Path videoPath =
                videoStreamingService.getValidatedVideoPath(videoId);

        HlsSession session = sessionManager.createSession(videoId);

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
            session = sessionManager.createSession(videoId);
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

            boolean videoCompatible =
                    "h264".equalsIgnoreCase(codec)
                    && "yuv420p".equalsIgnoreCase(pixelFormat);

            boolean tenBitHevc =
                    "hevc".equalsIgnoreCase(codec)
                    && pixelFormat != null
                    && pixelFormat.toLowerCase().contains("10");

            List<String> command = new ArrayList<>();

            command.add(ffmpegPath);
            command.add("-hide_banner");
            command.add("-y");

            command.add("-threads");
            command.add("1");

            command.add("-filter_threads");
            command.add("1");

            command.add("-filter_complex_threads");
            command.add("1");

            command.add("-i");
            command.add(videoPath.toString());

            command.add("-map");
            command.add("0:v:0");

            command.add("-map");
            command.add("0:a:0?");

            if (videoCompatible) {

                // Compatible H.264: preserve original video.
                command.add("-c:v");
                command.add("copy");

            } else if (tenBitHevc) {

                // 10-bit HEVC: HDR to SDR tone mapping.
                command.add("-vf");

                command.add(
                        "zscale=t=linear:npl=100,"
                        + "format=gbrpf32le,"
                        + "tonemap=tonemap=hable:desat=0,"
                        + "zscale=p=bt709:t=bt709:m=bt709:r=tv,"
                        + "format=yuv420p"
                );

                // AMD hardware H.264 encoding.
                command.add("-c:v");
                command.add("h264_amf");

                command.add("-quality");
                command.add("speed");

                command.add("-b:v");
                command.add("8M");

                command.add("-pix_fmt");
                command.add("yuv420p");

                // Explicitly tag the output as SDR BT.709.
                command.add("-color_primaries");
                command.add("bt709");

                command.add("-color_trc");
                command.add("bt709");

                command.add("-colorspace");
                command.add("bt709");

            } else {

                // Other incompatible video: software fallback.
                command.add("-c:v");
                command.add("libx264");

                command.add("-preset");
                command.add("ultrafast");

                command.add("-threads");
                command.add("1");

                command.add("-crf");
                command.add("23");

                command.add("-pix_fmt");
                command.add("yuv420p");
            }

            // Browser-friendly audio.
            command.add("-c:a");
            command.add("aac");

            command.add("-threads:a");
            command.add("1");

            command.add("-b:a");
            command.add(tenBitHevc ? "192k" : "128k");

            command.add("-ac");
            command.add("2");

            // HLS output.
            command.add("-f");
            command.add("hls");

            command.add("-hls_time");
            command.add("6");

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

    private boolean fileHasContent(Path path) {

        try {
            return Files.size(path) > 0;
        } catch (Exception e) {
            return false;
        }
    }
}
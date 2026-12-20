package com.mediavault.service;

import com.mediavault.dto.AudioTrackInfo;
import com.mediavault.dto.SubtitleTrackInfo;
import com.mediavault.dto.VideoInfo;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
public class FFmpegService {

    @Value("${mediavault.ffmpeg-path}")
    private String ffmpegPath;

    @Value("${mediavault.ffprobe-path}")
    private String ffprobePath;

    private final ObjectMapper objectMapper = new ObjectMapper();

    public boolean isFFmpegAvailable() {
        try {
            Process process = new ProcessBuilder(
                    ffmpegPath,
                    "-version").start();

            return process.waitFor() == 0;

        } catch (Exception e) {
            return false;
        }
    }

    public boolean isFFprobeAvailable() {
        try {
            Process process = new ProcessBuilder(
                    ffprobePath,
                    "-version")
                    .redirectErrorStream(true)
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .start();

            return process.waitFor() == 0;

        } catch (Exception e) {
            return false;
        }
    }

    public String inspectVideo(String videoPath) {
        try {
            Process process = new ProcessBuilder(
                    ffprobePath,
                    "-v", "error",
                    "-show_entries",
                    "stream=index,codec_type,codec_name,profile,width,height,pix_fmt:stream_tags=language,title:stream_disposition=default:format=format_name",
                    "-of", "json",
                    videoPath)
                    .redirectErrorStream(true)
                    .start();

            String result = new String(
                    process.getInputStream().readAllBytes());

            int exitCode = process.waitFor();

            if (exitCode != 0) {
                throw new RuntimeException(
                        "FFprobe inspection failed: " + result);
            }

            return result;

        } catch (Exception e) {
            throw new RuntimeException(
                    "Could not inspect video", e);
        }
    }

    private String getText(JsonNode node, String field, String fallback) {
        if (node.has(field)) {
            return node.get(field).asString();
        }

        return fallback;
    }

    private boolean isDefaultTrack(JsonNode stream) {
        JsonNode disposition = stream.get("disposition");

        return disposition != null
                && disposition.has("default")
                && disposition.get("default").asInt() == 1;
    }

    public VideoInfo getVideoInfo(String videoPath) {

        try {
            String ffprobeResult = inspectVideo(videoPath);

            JsonNode root = objectMapper.readTree(ffprobeResult);
            JsonNode streams = root.get("streams");

            VideoInfo videoInfo = new VideoInfo();
            JsonNode formatNode = root.path("format");

            videoInfo.setContainerFormat(
                    getText(formatNode, "format_name", "unknown"));

            if (streams != null) {
                for (JsonNode stream : streams) {

                    String type = getText(stream, "codec_type", "");

                    if ("video".equals(type)) {

                        videoInfo.setVideoCodec(
                                getText(stream, "codec_name", "unknown"));

                        videoInfo.setVideoProfile(
                                getText(stream, "profile", "unknown"));

                        int w = stream.path("width").asInt(0);
                        int h = stream.path("height").asInt(0);
                        videoInfo.setResolution(w + "x" + h);

                        videoInfo.setPixelFormat(
                                getText(stream, "pix_fmt", "unknown"));
                    }

                    else if ("audio".equals(type)) {

                        AudioTrackInfo audio = new AudioTrackInfo();

                        audio.setIndex(stream.path("index").asInt(0));

                        audio.setCodec(
                                getText(stream, "codec_name", "unknown"));

                        JsonNode tags = stream.get("tags");

                        audio.setLanguage(
                                tags == null ? "und"
                                        : getText(tags, "language", "und"));

                        audio.setTitle(
                                tags == null ? ""
                                        : getText(tags, "title", ""));

                        audio.setDefaultTrack(isDefaultTrack(stream));

                        videoInfo.addAudioTrack(audio);
                    }

                    else if ("subtitle".equals(type)) {

                        SubtitleTrackInfo subtitle = new SubtitleTrackInfo();

                        subtitle.setIndex(stream.path("index").asInt(0));

                        subtitle.setCodec(
                                getText(stream, "codec_name", "unknown"));

                        JsonNode tags = stream.get("tags");

                        subtitle.setLanguage(
                                tags == null ? "und"
                                        : getText(tags, "language", "und"));

                        subtitle.setTitle(
                                tags == null ? ""
                                        : getText(tags, "title", ""));

                        subtitle.setDefaultTrack(isDefaultTrack(stream));

                        videoInfo.addSubtitleTrack(subtitle);
                    }
                }
            }

            return videoInfo;

        } catch (Exception e) {
            throw new RuntimeException(
                    "Could not retrieve video information", e);
        }
    }

    // Individual extraction methods retained for existing endpoints.

    public String getVideoCodec(String result) {
        try {
            JsonNode streams = objectMapper.readTree(result).get("streams");

            for (JsonNode stream : streams) {
                if ("video".equals(stream.get("codec_type").asString())) {
                    return stream.get("codec_name").asString();
                }
            }

            return "unknown";

        } catch (Exception e) {
            throw new RuntimeException("Could not read video codec", e);
        }
    }

    public String getAudioCodec(String result) {
        try {
            JsonNode streams = objectMapper.readTree(result).get("streams");

            for (JsonNode stream : streams) {
                if ("audio".equals(stream.get("codec_type").asString())) {
                    return stream.get("codec_name").asString();
                }
            }

            return "unknown";

        } catch (Exception e) {
            throw new RuntimeException("Could not read audio codec", e);
        }
    }

    public String getVideoProfile(String result) {
        try {
            JsonNode streams = objectMapper.readTree(result).get("streams");

            for (JsonNode stream : streams) {
                if ("video".equals(stream.get("codec_type").asString())) {
                    return getText(stream, "profile", "unknown");
                }
            }

            return "unknown";

        } catch (Exception e) {
            throw new RuntimeException("Could not read video profile", e);
        }
    }

    public String getVideoResolution(String result) {
        try {
            JsonNode streams = objectMapper.readTree(result).get("streams");

            for (JsonNode stream : streams) {
                if ("video".equals(stream.get("codec_type").asString())) {
                    return stream.get("width").asInt() + "x"
                            + stream.get("height").asInt();
                }
            }

            return "unknown";

        } catch (Exception e) {
            throw new RuntimeException(
                    "Could not read video resolution", e);
        }
    }
}
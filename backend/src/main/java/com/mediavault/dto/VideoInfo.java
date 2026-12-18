package com.mediavault.dto;

import java.util.ArrayList;
import java.util.List;

public class VideoInfo {

    private String videoCodec;
    private String videoProfile;
    private String resolution;
    private String pixelFormat;
    private String containerFormat;

    private List<AudioTrackInfo> audioTracks = new ArrayList<>();
    private List<SubtitleTrackInfo> subtitleTracks = new ArrayList<>();

    public String getVideoCodec() {
        return videoCodec;
    }

    public void setVideoCodec(String videoCodec) {
        this.videoCodec = videoCodec;
    }

    public String getVideoProfile() {
        return videoProfile;
    }

    public void setVideoProfile(String videoProfile) {
        this.videoProfile = videoProfile;
    }

    public String getResolution() {
        return resolution;
    }

    public void setResolution(String resolution) {
        this.resolution = resolution;
    }

    public String getPixelFormat() {
        return pixelFormat;
    }

    public void setPixelFormat(String pixelFormat) {
        this.pixelFormat = pixelFormat;
    }

    public String getContainerFormat() {
        return containerFormat;
    }

    public void setContainerFormat(String containerFormat) {
        this.containerFormat = containerFormat;
    }

    public List<AudioTrackInfo> getAudioTracks() {
        return audioTracks;
    }

    public void setAudioTracks(List<AudioTrackInfo> audioTracks) {
        this.audioTracks = audioTracks;
    }

    public List<SubtitleTrackInfo> getSubtitleTracks() {
        return subtitleTracks;
    }

    public void setSubtitleTracks(List<SubtitleTrackInfo> subtitleTracks) {
        this.subtitleTracks = subtitleTracks;
    }

    public void addAudioTrack(AudioTrackInfo track) {
        audioTracks.add(track);
    }

    public void addSubtitleTrack(SubtitleTrackInfo track) {
        subtitleTracks.add(track);
    }
}
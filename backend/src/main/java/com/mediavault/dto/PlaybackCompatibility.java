package com.mediavault.dto;

import java.util.ArrayList;
import java.util.List;

public class PlaybackCompatibility {

    private boolean videoCompatible;
    private boolean audioCompatible;
    private boolean containerCompatible;

    private boolean requiresVideoTranscoding;
    private boolean requiresAudioTranscoding;
    private boolean requiresRemuxing;
    private boolean requiresSubtitleHandling;

    private String recommendedAction;

    private List<String> reasons = new ArrayList<>();

    public boolean isVideoCompatible() {
        return videoCompatible;
    }

    public void setVideoCompatible(boolean videoCompatible) {
        this.videoCompatible = videoCompatible;
    }

    public boolean isAudioCompatible() {
        return audioCompatible;
    }

    public void setAudioCompatible(boolean audioCompatible) {
        this.audioCompatible = audioCompatible;
    }

    public boolean isContainerCompatible() {
        return containerCompatible;
    }

    public void setContainerCompatible(boolean containerCompatible) {
        this.containerCompatible = containerCompatible;
    }

    public boolean isRequiresVideoTranscoding() {
        return requiresVideoTranscoding;
    }

    public void setRequiresVideoTranscoding(boolean value) {
        this.requiresVideoTranscoding = value;
    }

    public boolean isRequiresAudioTranscoding() {
        return requiresAudioTranscoding;
    }

    public void setRequiresAudioTranscoding(boolean value) {
        this.requiresAudioTranscoding = value;
    }

    public boolean isRequiresRemuxing() {
        return requiresRemuxing;
    }

    public void setRequiresRemuxing(boolean value) {
        this.requiresRemuxing = value;
    }

    public boolean isRequiresSubtitleHandling() {
        return requiresSubtitleHandling;
    }

    public void setRequiresSubtitleHandling(boolean value) {
        this.requiresSubtitleHandling = value;
    }

    public String getRecommendedAction() {
        return recommendedAction;
    }

    public void setRecommendedAction(String recommendedAction) {
        this.recommendedAction = recommendedAction;
    }

    public List<String> getReasons() {
        return reasons;
    }

    public void setReasons(List<String> reasons) {
        this.reasons = reasons;
    }

    public void addReason(String reason) {
        reasons.add(reason);
    }
}
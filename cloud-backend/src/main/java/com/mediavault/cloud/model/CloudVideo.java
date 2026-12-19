package com.mediavault.cloud.model;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

@Document("videos")
public class CloudVideo {
    @Id private String id;
    private String title;
    private String description;
    private String originalFilename;
    private String objectKey;
    private String thumbnailKey;
    private String contentType;
    private long size;
    private String category;
    private Instant addedAt;
    private boolean tracksProbed;
    private int videoWidth;
    private int videoHeight;
    private double durationSeconds;
    private List<SubtitleTrack> subtitles = new ArrayList<>();
    private List<AudioTrack> audioTracks = new ArrayList<>();

    public CloudVideo() {}
    public String getId(){return id;} public void setId(String v){id=v;}
    public String getTitle(){return title;} public void setTitle(String v){title=v;}
    public String getDescription(){return description;} public void setDescription(String v){description=v;}
    public String getOriginalFilename(){return originalFilename;} public void setOriginalFilename(String v){originalFilename=v;}
    public String getObjectKey(){return objectKey;} public void setObjectKey(String v){objectKey=v;}
    public String getThumbnailKey(){return thumbnailKey;} public void setThumbnailKey(String v){thumbnailKey=v;}
    public String getContentType(){return contentType;} public void setContentType(String v){contentType=v;}
    public long getSize(){return size;} public void setSize(long v){size=v;}
    public String getCategory(){return category;} public void setCategory(String v){category=v;}
    public Instant getAddedAt(){return addedAt;} public void setAddedAt(Instant v){addedAt=v;}
    public boolean isTracksProbed(){return tracksProbed;} public void setTracksProbed(boolean v){tracksProbed=v;}
    public int getVideoWidth(){return videoWidth;} public void setVideoWidth(int v){videoWidth=v;}
    public int getVideoHeight(){return videoHeight;} public void setVideoHeight(int v){videoHeight=v;}
    public double getDurationSeconds(){return durationSeconds;} public void setDurationSeconds(double v){durationSeconds=v;}
    public List<SubtitleTrack> getSubtitles(){return subtitles;} public void setSubtitles(List<SubtitleTrack> v){subtitles=v==null?new ArrayList<>():v;}
    public List<AudioTrack> getAudioTracks(){return audioTracks;} public void setAudioTracks(List<AudioTrack> v){audioTracks=v==null?new ArrayList<>():v;}

    public static class SubtitleTrack {
        private String id;
        private String label;
        private String language;
        private String objectKey;
        private Integer sourceStreamIndex;

        public SubtitleTrack() {}
        public String getId(){return id;} public void setId(String v){id=v;}
        public String getLabel(){return label;} public void setLabel(String v){label=v;}
        public String getLanguage(){return language;} public void setLanguage(String v){language=v;}
        public String getObjectKey(){return objectKey;} public void setObjectKey(String v){objectKey=v;}
        public Integer getSourceStreamIndex(){return sourceStreamIndex;} public void setSourceStreamIndex(Integer v){sourceStreamIndex=v;}
    }

    public static class AudioTrack {
        private int streamIndex;
        private String codec;
        private String language;
        private String title;
        private boolean defaultTrack;
        private String cachedObjectKey;

        public AudioTrack() {}
        public int getStreamIndex(){return streamIndex;} public void setStreamIndex(int v){streamIndex=v;}
        public String getCodec(){return codec;} public void setCodec(String v){codec=v;}
        public String getLanguage(){return language;} public void setLanguage(String v){language=v;}
        public String getTitle(){return title;} public void setTitle(String v){title=v;}
        public boolean isDefaultTrack(){return defaultTrack;} public void setDefaultTrack(boolean v){defaultTrack=v;}
        public String getCachedObjectKey(){return cachedObjectKey;} public void setCachedObjectKey(String v){cachedObjectKey=v;}
    }
}

package com.mediavault.cloud.model;

import java.time.Instant;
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
}

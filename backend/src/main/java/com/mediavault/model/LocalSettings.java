package com.mediavault.model;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

@Document(collection = "local_settings")
public class LocalSettings {

    @Id
    private String id;

    private long quotaBytes;

    public LocalSettings() {
    }

    public LocalSettings(String id, long quotaBytes) {
        this.id = id;
        this.quotaBytes = quotaBytes;
    }

    public String getId() {
        return id;
    }

    public void setId(String id) {
        this.id = id;
    }

    public long getQuotaBytes() {
        return quotaBytes;
    }

    public void setQuotaBytes(long quotaBytes) {
        this.quotaBytes = quotaBytes;
    }
}

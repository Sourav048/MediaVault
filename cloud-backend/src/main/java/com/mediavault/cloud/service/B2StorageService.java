package com.mediavault.cloud.service;

import java.io.InputStream;
import java.nio.file.Path;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.S3Object;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest;

@Service
public class B2StorageService {
    public record BucketStats(long totalBytes, long videoBytes, long assetBytes, long objectCount) {}

    private final S3Client s3;
    private final S3Presigner presigner;
    private final String bucket;
    public B2StorageService(S3Client s3, S3Presigner presigner, @Value("${mediavault.b2.bucket}") String bucket) {
        this.s3=s3; this.presigner=presigner; this.bucket=bucket;
    }
    public String getBucketName() {
        return bucket;
    }
    public BucketStats getBucketStats() {
        long totalBytes = 0L;
        long videoBytes = 0L;
        long assetBytes = 0L;
        long objectCount = 0L;
        for (var page : s3.listObjectsV2Paginator(ListObjectsV2Request.builder().bucket(bucket).build())) {
            for (S3Object obj : page.contents()) {
                long size = obj.size() == null ? 0L : obj.size();
                String key = obj.key() == null ? "" : obj.key();
                totalBytes += size;
                objectCount++;
                if (key.startsWith("videos/")) {
                    videoBytes += size;
                } else {
                    assetBytes += size;
                }
            }
        }
        return new BucketStats(totalBytes, videoBytes, assetBytes, objectCount);
    }
    public void upload(String key, InputStream input, long size, String contentType) {
        s3.putObject(PutObjectRequest.builder().bucket(bucket).key(key).contentType(contentType).build(), RequestBody.fromInputStream(input, size));
    }
    public void uploadBytes(String key, byte[] bytes, String contentType) {
        s3.putObject(PutObjectRequest.builder().bucket(bucket).key(key).contentType(contentType).build(), RequestBody.fromBytes(bytes));
    }
    public void uploadFile(String key, Path file, String contentType) {
        s3.putObject(PutObjectRequest.builder().bucket(bucket).key(key).contentType(contentType).build(), RequestBody.fromFile(file));
    }
    public byte[] downloadBytes(String key) {
        return s3.getObjectAsBytes(GetObjectRequest.builder().bucket(bucket).key(key).build()).asByteArray();
    }
    public String signedPlaybackUrl(String key, String contentType) {
        GetObjectRequest get=GetObjectRequest.builder().bucket(bucket).key(key).responseContentType(contentType).build();
        return presigner.presignGetObject(GetObjectPresignRequest.builder().signatureDuration(Duration.ofMinutes(30)).getObjectRequest(get).build()).url().toString();
    }
    public String signedDownloadUrl(String key, String contentType, String filename) {
        String safeName = (filename == null || filename.isBlank() ? "video" : filename)
                .replaceAll("[^A-Za-z0-9._ -]", "_");
        GetObjectRequest get = GetObjectRequest.builder()
                .bucket(bucket)
                .key(key)
                .responseContentType(contentType)
                .responseContentDisposition("attachment; filename=\"" + safeName + "\"")
                .build();
        return presigner.presignGetObject(GetObjectPresignRequest.builder().signatureDuration(Duration.ofMinutes(30)).getObjectRequest(get).build()).url().toString();
    }
    public void delete(String key) {
        if (key != null && !key.isBlank()) {
            s3.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(key).build());
        }
    }
}

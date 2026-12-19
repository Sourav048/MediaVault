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
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest;

@Service
public class B2StorageService {
    private final S3Client s3;
    private final S3Presigner presigner;
    private final String bucket;
    public B2StorageService(S3Client s3, S3Presigner presigner, @Value("${mediavault.b2.bucket}") String bucket) {
        this.s3=s3; this.presigner=presigner; this.bucket=bucket;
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

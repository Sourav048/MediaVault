package com.mediavault.cloud.service;

import com.mediavault.cloud.config.StorageConfig.ResolvedStorage;
import java.io.InputStream;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import org.springframework.stereotype.Service;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.AbortMultipartUploadRequest;
import software.amazon.awssdk.services.s3.model.CompleteMultipartUploadRequest;
import software.amazon.awssdk.services.s3.model.CompletedMultipartUpload;
import software.amazon.awssdk.services.s3.model.CompletedPart;
import software.amazon.awssdk.services.s3.model.CreateMultipartUploadRequest;
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectRequest;
import software.amazon.awssdk.services.s3.model.ListMultipartUploadsRequest;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request;
import software.amazon.awssdk.services.s3.model.ListPartsRequest;
import software.amazon.awssdk.services.s3.model.MultipartUpload;
import software.amazon.awssdk.services.s3.model.NoSuchKeyException;
import software.amazon.awssdk.services.s3.model.Part;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.S3Object;
import software.amazon.awssdk.services.s3.model.UploadPartRequest;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.PutObjectPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.UploadPartPresignRequest;

@Service
public class B2StorageService {
    public record BucketStats(long totalBytes, long videoBytes, long assetBytes, long objectCount) {}
    public record UploadedPart(int partNumber, String eTag) {}

    private static final long STATS_CACHE_TTL_MS = 20_000L;

    private final S3Client s3;
    private final S3Presigner presigner;
    private final String bucket;
    private final String providerName;
    private volatile BucketStats cachedStats;
    private volatile long cachedStatsAtMs;

    public B2StorageService(S3Client s3, S3Presigner presigner, ResolvedStorage resolved) {
        this.s3 = s3;
        this.presigner = presigner;
        this.bucket = resolved.bucket();
        this.providerName = resolved.providerName();
    }

    public String getBucketName() {
        return bucket;
    }

    public String getProviderName() {
        return providerName;
    }

    public void invalidateStatsCache() {
        this.cachedStats = null;
        this.cachedStatsAtMs = 0L;
    }

    public BucketStats getBucketStats() {
        return getBucketStats(false);
    }

    public BucketStats getBucketStats(boolean forceRefresh) {
        BucketStats snap = cachedStats;
        if (!forceRefresh && snap != null && (System.currentTimeMillis() - cachedStatsAtMs) < STATS_CACHE_TTL_MS) {
            return snap;
        }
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
        try {
            Instant staleCutoff = Instant.now().minus(Duration.ofHours(6));
            for (var mpPage : s3.listMultipartUploadsPaginator(ListMultipartUploadsRequest.builder().bucket(bucket).build())) {
                for (MultipartUpload upload : mpPage.uploads()) {
                    if (upload.initiated() != null && upload.initiated().isBefore(staleCutoff)) {
                        try {
                            abortMultipartUpload(upload.key(), upload.uploadId());
                        } catch (Exception ignored) {}
                    } else {
                        try {
                            for (var partsPage : s3.listPartsPaginator(
                                    ListPartsRequest.builder().bucket(bucket).key(upload.key()).uploadId(upload.uploadId()).build())) {
                                for (Part part : partsPage.parts()) {
                                    long pSize = part.size() == null ? 0L : part.size();
                                    totalBytes += pSize;
                                    assetBytes += pSize;
                                }
                            }
                        } catch (Exception ignored) {}
                    }
                }
            }
        } catch (Exception ignored) {}
        BucketStats fresh = new BucketStats(totalBytes, videoBytes, assetBytes, objectCount);
        this.cachedStats = fresh;
        this.cachedStatsAtMs = System.currentTimeMillis();
        return fresh;
    }

    public String signedPutUrl(String key, String contentType, Duration ttl) {
        PutObjectRequest put = PutObjectRequest.builder()
                .bucket(bucket)
                .key(key)
                .contentType(contentType)
                .build();
        return presigner.presignPutObject(
                PutObjectPresignRequest.builder().signatureDuration(ttl).putObjectRequest(put).build()
        ).url().toString();
    }

    public String createMultipartUpload(String key, String contentType) {
        return s3.createMultipartUpload(
                CreateMultipartUploadRequest.builder()
                        .bucket(bucket)
                        .key(key)
                        .contentType(contentType)
                        .build()
        ).uploadId();
    }

    public String signedUploadPartUrl(String key, String uploadId, int partNumber, Duration ttl) {
        UploadPartRequest partReq = UploadPartRequest.builder()
                .bucket(bucket)
                .key(key)
                .uploadId(uploadId)
                .partNumber(partNumber)
                .build();
        return presigner.presignUploadPart(
                UploadPartPresignRequest.builder().signatureDuration(ttl).uploadPartRequest(partReq).build()
        ).url().toString();
    }

    public void completeMultipartUpload(String key, String uploadId, List<UploadedPart> parts) {
        List<CompletedPart> completedParts = parts.stream()
                .sorted(Comparator.comparingInt(UploadedPart::partNumber))
                .map(p -> CompletedPart.builder()
                        .partNumber(p.partNumber())
                        .eTag(p.eTag())
                        .build())
                .toList();
        s3.completeMultipartUpload(
                CompleteMultipartUploadRequest.builder()
                        .bucket(bucket)
                        .key(key)
                        .uploadId(uploadId)
                        .multipartUpload(CompletedMultipartUpload.builder().parts(completedParts).build())
                        .build()
        );
        invalidateStatsCache();
    }

    public void abortMultipartUpload(String key, String uploadId) {
        if (key == null || key.isBlank() || uploadId == null || uploadId.isBlank()) return;
        s3.abortMultipartUpload(
                AbortMultipartUploadRequest.builder()
                        .bucket(bucket)
                        .key(key)
                        .uploadId(uploadId)
                        .build()
        );
    }

    public boolean objectExists(String key) {
        try {
            s3.headObject(HeadObjectRequest.builder().bucket(bucket).key(key).build());
            return true;
        } catch (NoSuchKeyException e) {
            return false;
        }
    }

    public long objectSize(String key) {
        try {
            Long len = s3.headObject(HeadObjectRequest.builder().bucket(bucket).key(key).build()).contentLength();
            return len == null ? 0L : len;
        } catch (NoSuchKeyException e) {
            return -1L;
        }
    }

    public void upload(String key, InputStream input, long size, String contentType) {
        s3.putObject(PutObjectRequest.builder().bucket(bucket).key(key).contentType(contentType).build(),
                RequestBody.fromInputStream(input, size));
        invalidateStatsCache();
    }

    public void uploadBytes(String key, byte[] bytes, String contentType) {
        s3.putObject(PutObjectRequest.builder().bucket(bucket).key(key).contentType(contentType).build(),
                RequestBody.fromBytes(bytes));
        invalidateStatsCache();
    }

    public void uploadFile(String key, Path file, String contentType) {
        s3.putObject(PutObjectRequest.builder().bucket(bucket).key(key).contentType(contentType).build(),
                RequestBody.fromFile(file));
        invalidateStatsCache();
    }

    public byte[] downloadBytes(String key) {
        return s3.getObjectAsBytes(GetObjectRequest.builder().bucket(bucket).key(key).build()).asByteArray();
    }

    public String signedPlaybackUrl(String key, String contentType) {
        GetObjectRequest get = GetObjectRequest.builder()
                .bucket(bucket)
                .key(key)
                .responseContentType(contentType)
                .build();
        return presigner.presignGetObject(
                GetObjectPresignRequest.builder().signatureDuration(Duration.ofHours(12)).getObjectRequest(get).build()
        ).url().toString();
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
        return presigner.presignGetObject(
                GetObjectPresignRequest.builder().signatureDuration(Duration.ofHours(6)).getObjectRequest(get).build()
        ).url().toString();
    }

    public void delete(String key) {
        if (key != null && !key.isBlank()) {
            s3.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(key).build());
            invalidateStatsCache();
        }
    }
}

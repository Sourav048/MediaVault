package com.mediavault.cloud.config;

import java.net.URI;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3Configuration;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

@Configuration
public class StorageConfig {
    public record ResolvedStorage(
            String providerName,
            String bucket,
            String endpoint,
            String region,
            String keyId,
            String secretKey
    ) {}

    @Bean
    ResolvedStorage resolvedStorage(
            @Value("${R2_ACCOUNT_ID:}") String r2AccountId,
            @Value("${R2_ENDPOINT:}") String r2Endpoint,
            @Value("${R2_REGION:}") String r2Region,
            @Value("${R2_BUCKET_NAME:}") String r2Bucket,
            @Value("${R2_ACCESS_KEY_ID:}") String r2KeyId,
            @Value("${R2_SECRET_ACCESS_KEY:}") String r2SecretKey,
            @Value("${mediavault.b2.endpoint}") String b2Endpoint,
            @Value("${mediavault.b2.region}") String b2Region,
            @Value("${mediavault.b2.bucket}") String b2Bucket,
            @Value("${B2_KEY_ID:}") String b2KeyId,
            @Value("${B2_APPLICATION_KEY:}") String b2AppKey) {

        boolean useR2 = !r2KeyId.isBlank() && !r2SecretKey.isBlank()
                && (!r2Endpoint.isBlank() || !r2AccountId.isBlank());
        if (useR2) {
            String endpoint = !r2Endpoint.isBlank()
                    ? r2Endpoint.trim()
                    : "https://" + r2AccountId.trim() + ".r2.cloudflarestorage.com";
            String region = !r2Region.isBlank() ? r2Region.trim() : "auto";
            String bucket = !r2Bucket.isBlank() ? r2Bucket.trim() : b2Bucket;
            return new ResolvedStorage("Cloudflare R2", bucket, endpoint, region, r2KeyId.trim(), r2SecretKey.trim());
        }
        return new ResolvedStorage("Backblaze B2", b2Bucket, b2Endpoint, b2Region, b2KeyId, b2AppKey);
    }

    @Bean
    S3Client s3Client(ResolvedStorage cfg) {
        return S3Client.builder()
                .endpointOverride(URI.create(cfg.endpoint()))
                .region(Region.of(cfg.region()))
                .credentialsProvider(StaticCredentialsProvider.create(
                        AwsBasicCredentials.create(cfg.keyId(), cfg.secretKey())))
                .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).build())
                .build();
    }

    @Bean
    S3Presigner s3Presigner(ResolvedStorage cfg) {
        return S3Presigner.builder()
                .endpointOverride(URI.create(cfg.endpoint()))
                .region(Region.of(cfg.region()))
                .credentialsProvider(StaticCredentialsProvider.create(
                        AwsBasicCredentials.create(cfg.keyId(), cfg.secretKey())))
                .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).build())
                .build();
    }
}

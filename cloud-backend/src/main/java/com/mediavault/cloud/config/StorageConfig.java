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
    @Bean
    S3Client s3Client(@Value("${mediavault.b2.endpoint}") String endpoint,
                      @Value("${mediavault.b2.region}") String region,
                      @Value("${B2_KEY_ID}") String keyId,
                      @Value("${B2_APPLICATION_KEY}") String appKey) {
        return S3Client.builder().endpointOverride(URI.create(endpoint)).region(Region.of(region))
                .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create(keyId, appKey)))
                .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).build()).build();
    }
    @Bean
    S3Presigner s3Presigner(@Value("${mediavault.b2.endpoint}") String endpoint,
                            @Value("${mediavault.b2.region}") String region,
                            @Value("${B2_KEY_ID}") String keyId,
                            @Value("${B2_APPLICATION_KEY}") String appKey) {
        return S3Presigner.builder().endpointOverride(URI.create(endpoint)).region(Region.of(region))
                .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create(keyId, appKey)))
                .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).build()).build();
    }
}

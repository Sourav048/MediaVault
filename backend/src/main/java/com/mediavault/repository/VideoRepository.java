package com.mediavault.repository;

import com.mediavault.model.Video;
import org.springframework.data.mongodb.repository.MongoRepository;

import java.util.Optional;

public interface VideoRepository extends MongoRepository<Video, String> {

    Optional<Video> findByFilePath(String filePath);
}
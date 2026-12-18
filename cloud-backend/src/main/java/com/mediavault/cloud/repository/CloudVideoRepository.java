package com.mediavault.cloud.repository;
import com.mediavault.cloud.model.CloudVideo;
import org.springframework.data.mongodb.repository.MongoRepository;
public interface CloudVideoRepository extends MongoRepository<CloudVideo,String> {}

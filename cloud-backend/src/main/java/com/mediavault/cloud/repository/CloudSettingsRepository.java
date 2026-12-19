package com.mediavault.cloud.repository;

import com.mediavault.cloud.model.CloudSettings;
import org.springframework.data.mongodb.repository.MongoRepository;

public interface CloudSettingsRepository extends MongoRepository<CloudSettings, String> {}

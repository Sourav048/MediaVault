package com.mediavault.repository;

import com.mediavault.model.LocalSettings;
import org.springframework.data.mongodb.repository.MongoRepository;

public interface LocalSettingsRepository extends MongoRepository<LocalSettings, String> {
}

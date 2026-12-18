package com.mediavault.repository;

import com.mediavault.model.MediaFolder;
import org.springframework.data.mongodb.repository.MongoRepository;

public interface MediaFolderRepository extends MongoRepository<MediaFolder, String> {

    boolean existsByPath(String path);

}
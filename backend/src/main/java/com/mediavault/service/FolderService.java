package com.mediavault.service;

import com.mediavault.model.MediaFolder;
import com.mediavault.repository.MediaFolderRepository;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

@Service
public class FolderService {

    private final MediaFolderRepository folderRepository;

    @Value("${mediavault.allowed-root}")
    private String allowedRoot;

    public FolderService(MediaFolderRepository folderRepository) {
        this.folderRepository = folderRepository;
    }

    public MediaFolder registerFolder(String folderPath) {

        if (folderPath == null || folderPath.isBlank()) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "Folder path cannot be empty"
            );
        }

        try {
            Path root = Path.of(allowedRoot).toRealPath();
            Path path = Path.of(folderPath).toRealPath();

            if (!path.startsWith(root)) {
                throw new ResponseStatusException(
                        HttpStatus.FORBIDDEN,
                        "Folder must be inside the MediaLibrary directory"
                );
            }

            if (!Files.isDirectory(path) || !Files.isReadable(path)) {
                throw new ResponseStatusException(
                        HttpStatus.BAD_REQUEST, "Invalid or unreadable folder"
                );
            }

            String normalizedPath = path.toString();

            if (folderRepository.existsByPath(normalizedPath)) {
                throw new ResponseStatusException(
                        HttpStatus.CONFLICT, "Folder is already registered"
                );
            }

            MediaFolder folder = new MediaFolder(
                    path.getFileName().toString(),
                    normalizedPath
            );

            return folderRepository.save(folder);

        } catch (IOException e) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Folder path could not be accessed"
            );
        }
    }

    public List<MediaFolder> getAllFolders() {
        return folderRepository.findAll();
    }
}
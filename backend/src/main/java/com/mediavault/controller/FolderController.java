package com.mediavault.controller;

import com.mediavault.model.MediaFolder;
import com.mediavault.service.FolderService;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@CrossOrigin(origins = "http://localhost:5173")
@RequestMapping("/api/folders")
public class FolderController {

    private final FolderService folderService;

    public FolderController(FolderService folderService) {
        this.folderService = folderService;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public MediaFolder registerFolder(@RequestBody FolderRequest request) {
        return folderService.registerFolder(request.path());
    }

    @GetMapping
    public List<MediaFolder> getAllFolders() {
        return folderService.getAllFolders();
    }

    public record FolderRequest(String path) {
    }
}
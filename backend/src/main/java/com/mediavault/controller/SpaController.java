package com.mediavault.controller;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
public class SpaController {

    @GetMapping({
            "/",
            "/movies",
            "/series",
            "/recently-added",
            "/manage-library",
            "/watch/{id}"
    })
    public String forwardToFrontend() {
        return "forward:/index.html";
    }
}
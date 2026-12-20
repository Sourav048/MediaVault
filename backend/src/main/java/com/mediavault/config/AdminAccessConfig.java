package com.mediavault.config;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
public class AdminAccessConfig implements WebMvcConfigurer {

    private final AdminKeyInterceptor adminKeyInterceptor;

    public AdminAccessConfig(AdminKeyInterceptor adminKeyInterceptor) {
        this.adminKeyInterceptor = adminKeyInterceptor;
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {

        registry.addInterceptor(adminKeyInterceptor)
                .addPathPatterns(
                        "/api/folders/**",
                        "/api/ffmpeg/**",
                        "/api/videos/scan",
                        "/api/videos/storage",
                        "/api/videos/metadata/**",
                        "/api/videos/*/update",
                        "/api/videos/*/progress",
                        "/api/videos/*/watchlist"
                );

        registry.addInterceptor(new DeleteVideoInterceptor(adminKeyInterceptor))
                .addPathPatterns("/api/videos/**");
    }

    private static class DeleteVideoInterceptor
            implements org.springframework.web.servlet.HandlerInterceptor {

        private final AdminKeyInterceptor delegate;

        private DeleteVideoInterceptor(AdminKeyInterceptor delegate) {
            this.delegate = delegate;
        }

        @Override
        public boolean preHandle(
                HttpServletRequest request,
                jakarta.servlet.http.HttpServletResponse response,
                Object handler
        ) throws Exception {

            if (HttpMethod.DELETE.matches(request.getMethod())) {
                return delegate.preHandle(request, response, handler);
            }

            return true;
        }
    }
}
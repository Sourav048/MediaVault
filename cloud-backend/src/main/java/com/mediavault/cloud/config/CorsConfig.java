package com.mediavault.cloud.config;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
@Configuration
public class CorsConfig implements WebMvcConfigurer {
  @Value("${MEDIAVAULT_FRONTEND_ORIGIN:http://localhost:5173}") private String frontendOrigin;
  @Override public void addCorsMappings(CorsRegistry registry) {
    registry.addMapping("/api/**").allowedOrigins(frontendOrigin).allowedMethods("GET","POST","DELETE","OPTIONS")
      .allowedHeaders("Content-Type","X-MediaVault-Admin-Key","Range").exposedHeaders("Content-Length","Content-Range","Accept-Ranges");
  }
}

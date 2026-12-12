package com.intellireturn.rma;

import java.nio.file.Files;
import java.nio.file.Path;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@SpringBootApplication
public class IntelliReturnApplication {

  public static void main(String[] args) {
    loadDotEnvIntoSystemProperties();
    SpringApplication.run(IntelliReturnApplication.class, args);
  }

  private static void loadDotEnvIntoSystemProperties() {
    Path envPath = Path.of(".env");
    if (!Files.exists(envPath)) return;
    try {
      for (String rawLine : Files.readAllLines(envPath)) {
        String line = rawLine.trim();
        if (line.isEmpty() || line.startsWith("#") || line.startsWith("--")) continue;
        int eq = line.indexOf('=');
        if (eq <= 0) continue;
        String key = line.substring(0, eq).trim();
        String val = line.substring(eq + 1).trim();
        if ((val.startsWith("\"") && val.endsWith("\"")) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.substring(1, val.length() - 1);
        }
        if (System.getProperty(key) == null && System.getenv(key) == null) {
          System.setProperty(key, val);
        }
      }
    } catch (Exception ignored) {
      // Ignore unreadable .env
    }
  }

  @Bean
  WebMvcConfigurer assetsResourceConfigurer(
      @Value("${intellireturn.assets-dir:./assets}") String assetsDir) {
    return new WebMvcConfigurer() {
      @Override
      public void addResourceHandlers(ResourceHandlerRegistry registry) {
        String assetsUri = Path.of(assetsDir).toAbsolutePath().normalize().toUri().toString();
        String srcAssetsUri = Path.of("./src/assets").toAbsolutePath().normalize().toUri().toString();
        registry.addResourceHandler("/assets/**")
            .addResourceLocations(assetsUri)
            .setCachePeriod(3600);
        registry.addResourceHandler("/src/assets/**")
            .addResourceLocations(srcAssetsUri)
            .setCachePeriod(3600);
      }
    };
  }
}

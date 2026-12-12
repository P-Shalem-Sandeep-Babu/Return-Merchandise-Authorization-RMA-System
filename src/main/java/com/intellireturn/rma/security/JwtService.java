package com.intellireturn.rma.security;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.intellireturn.rma.domain.RmaEnums.UserRole;
import com.intellireturn.rma.domain.RmaModels.UserRecord;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class JwtService {
  private static final Base64.Encoder B64_ENC = Base64.getUrlEncoder().withoutPadding();
  private static final Base64.Decoder B64_DEC = Base64.getUrlDecoder();

  public record JwtPrincipal(String sub, String email, String fullName, UserRole role) {}

  private final ObjectMapper mapper;
  private final byte[] secretBytes;

  public JwtService(
      ObjectMapper mapper,
      @Value("${intellireturn.jwt-secret:}") String configuredSecret
  ) {
    this.mapper = mapper;
    this.secretBytes = resolveSecret(configuredSecret).getBytes(StandardCharsets.UTF_8);
  }

  private static String resolveSecret(String raw) {
    String clean = raw == null ? "" : raw.trim().replaceAll("^\"|\"$", "");
    if (!clean.isBlank()) return clean;
    Path tmpFile = Path.of(System.getProperty("java.io.tmpdir"), "intellireturn-jwt.secret");
    try {
      if (Files.exists(tmpFile)) {
        String persisted = Files.readString(tmpFile).trim();
        if (persisted.length() >= 32) return persisted;
      }
      byte[] rnd = new byte[48];
      new SecureRandom().nextBytes(rnd);
      String created = HexFormat.of().formatHex(rnd);
      Files.writeString(tmpFile, created);
      return created;
    } catch (Exception ex) {
      return "intellireturn-local-dev-jwt-secret-key-2026-fallback";
    }
  }

  public String sign(UserRecord user) {
    try {
      long now = Instant.now().getEpochSecond();
      long exp = now + 7L * 24 * 3600;
      String header = B64_ENC.encodeToString("{\"alg\":\"HS256\",\"typ\":\"JWT\"}".getBytes(StandardCharsets.UTF_8));
      String payloadJson = mapper.writeValueAsString(Map.of(
          "sub", user.id,
          "email", user.email,
          "fullName", user.fullName,
          "role", user.role.name(),
          "iat", now,
          "exp", exp
      ));
      String payload = B64_ENC.encodeToString(payloadJson.getBytes(StandardCharsets.UTF_8));
      String signingInput = header + "." + payload;
      String sig = B64_ENC.encodeToString(hmacSha256(signingInput));
      return signingInput + "." + sig;
    } catch (Exception ex) {
      throw new IllegalStateException("Failed to sign JWT", ex);
    }
  }

  public JwtPrincipal verify(String token) {
    try {
      String[] parts = token.split("\\.");
      if (parts.length != 3) return null;
      String signingInput = parts[0] + "." + parts[1];
      byte[] expectedSig = hmacSha256(signingInput);
      byte[] actualSig = B64_DEC.decode(parts[2]);
      if (!MessageDigest.isEqual(expectedSig, actualSig)) return null;

      byte[] payloadBytes = B64_DEC.decode(parts[1]);
      JsonNode node = mapper.readTree(payloadBytes);
      long exp = node.path("exp").asLong(0);
      if (exp > 0 && Instant.now().getEpochSecond() > exp) return null;

      return new JwtPrincipal(
          node.path("sub").asText(),
          node.path("email").asText(),
          node.path("fullName").asText(),
          UserRole.valueOf(node.path("role").asText())
      );
    } catch (Exception ex) {
      return null;
    }
  }

  private byte[] hmacSha256(String data) throws Exception {
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec(secretBytes, "HmacSHA256"));
    return mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
  }
}

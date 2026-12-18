package com.intellireturn.rma.security;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.intellireturn.rma.domain.RmaEnums.UserRole;
import com.intellireturn.rma.domain.RmaModels.UserRecord;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class JwtService {
  private static final Logger log = LoggerFactory.getLogger(JwtService.class);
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
    this.secretBytes = resolveSecretBytes(configuredSecret);
  }

  private static byte[] resolveSecretBytes(String raw) {
    String clean = raw == null ? "" : raw.trim().replaceAll("^\"|\"$", "");
    if (!clean.isBlank()) {
      byte[] bytes = clean.getBytes(StandardCharsets.UTF_8);
      if (bytes.length < 32) {
        log.warn("Configured JWT_SECRET is shorter than 32 bytes; configure a 32+ byte secret for production.");
      }
      return bytes;
    }
    log.warn("JWT_SECRET is not set; generating an ephemeral in-memory HMAC key for this process.");
    byte[] rnd = new byte[48];
    new SecureRandom().nextBytes(rnd);
    return rnd;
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

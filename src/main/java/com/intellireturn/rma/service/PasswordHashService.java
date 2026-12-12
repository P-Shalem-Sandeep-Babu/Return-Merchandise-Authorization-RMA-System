package com.intellireturn.rma.service;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HexFormat;
import org.bouncycastle.crypto.generators.SCrypt;
import org.springframework.stereotype.Service;

/**
 * Node.js crypto.scryptSync(password, salt, 64) compatible password hashing (N=16384, r=8, p=1, dkLen=64).
 * Ensures existing users stored in MySQL authenticate seamlessly in Java.
 */
@Service
public class PasswordHashService {
  private static final SecureRandom RANDOM = new SecureRandom();
  private static final HexFormat HEX = HexFormat.of();

  public record SaltAndHash(String salt, String hash) {}

  public SaltAndHash hashPassword(String password) {
    byte[] saltBytes = new byte[16];
    RANDOM.nextBytes(saltBytes);
    String saltHex = HEX.formatHex(saltBytes);
    return new SaltAndHash(saltHex, deriveScryptHex(password, saltHex));
  }

  public boolean verifyPassword(String password, String salt, String storedHashHex) {
    if (password == null || salt == null || storedHashHex == null) return false;
    try {
      String derivedHex = deriveScryptHex(password, salt);
      return MessageDigest.isEqual(
          HEX.parseHex(derivedHex),
          HEX.parseHex(storedHashHex)
      );
    } catch (IllegalArgumentException ex) {
      return false;
    }
  }

  private String deriveScryptHex(String password, String salt) {
    byte[] derived = SCrypt.generate(
        password.getBytes(StandardCharsets.UTF_8),
        salt.getBytes(StandardCharsets.UTF_8),
        16384,
        8,
        1,
        64
    );
    return HEX.formatHex(derived);
  }
}

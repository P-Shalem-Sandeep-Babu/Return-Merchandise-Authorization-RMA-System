package com.intellireturn.rma.controller;

import com.intellireturn.rma.domain.RmaEnums.UserRole;
import com.intellireturn.rma.domain.RmaExceptions.ApiException;
import com.intellireturn.rma.domain.RmaModels.UserNotification;
import com.intellireturn.rma.domain.RmaModels.UserRecord;
import com.intellireturn.rma.repository.MySqlRmaRepository;
import com.intellireturn.rma.security.JwtService;
import com.intellireturn.rma.security.JwtService.JwtPrincipal;
import com.intellireturn.rma.service.AiTriageService;
import com.intellireturn.rma.service.PasswordHashService;
import java.io.IOException;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

@RestController
public class SystemAndAuthController {
  private final MySqlRmaRepository repo;
  private final AiTriageService aiService;
  private final PasswordHashService passwordHashService;
  private final JwtService jwtService;
  private final boolean allowWorkspaceSwitch;

  public SystemAndAuthController(
      MySqlRmaRepository repo,
      AiTriageService aiService,
      PasswordHashService passwordHashService,
      JwtService jwtService,
      @Value("${intellireturn.allow-workspace-switch:false}") String rawAllowWorkspaceSwitch
  ) {
    this.repo = repo;
    this.aiService = aiService;
    this.passwordHashService = passwordHashService;
    this.jwtService = jwtService;
    this.allowWorkspaceSwitch = "true".equalsIgnoreCase(rawAllowWorkspaceSwitch.replace("\"", "").trim());
  }

  @GetMapping("/api/health")
  public ResponseEntity<Map<String, Object>> health() {
    boolean dbUp = repo.isDatabaseHealthy();
    HttpStatus status = dbUp ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE;
    return ResponseEntity.status(status).body(Map.of(
        "status", dbUp ? "ok" : "degraded",
        "database", dbUp ? "up" : "down",
        "backend", "mysql-spring-boot",
        "aiEngine", aiService.getAiEngineStatus()
    ));
  }

  @GetMapping("/api/notifications")
  public Map<String, Object> getNotifications(Authentication auth) {
    JwtPrincipal principal = (JwtPrincipal) auth.getPrincipal();
    List<UserNotification> list = repo.getUserNotifications(principal.sub());
    long unread = list.stream().filter(n -> !n.isRead()).count();
    return Map.of(
        "unreadCount", unread,
        "notifications", list
    );
  }

  @PutMapping("/api/notifications/{id}/read")
  public Map<String, Object> markNotificationRead(Authentication auth, @PathVariable String id) {
    JwtPrincipal principal = (JwtPrincipal) auth.getPrincipal();
    List<UserNotification> list = repo.markNotificationRead(principal.sub(), id);
    long unread = list.stream().filter(n -> !n.isRead()).count();
    return Map.of("unreadCount", unread, "notifications", list);
  }

  @PutMapping("/api/notifications/read-all")
  public Map<String, Object> markAllNotificationsRead(Authentication auth) {
    JwtPrincipal principal = (JwtPrincipal) auth.getPrincipal();
    List<UserNotification> list = repo.markAllNotificationsRead(principal.sub());
    return Map.of("unreadCount", 0, "notifications", list);
  }

  @GetMapping("/api/bootstrap")
  public Map<String, Object> bootstrap() {
    return Map.of(
        "backendMode", "mysql-spring-boot",
        "workspaceSwitchEnabled", allowWorkspaceSwitch,
        "aiEngine", aiService.getAiEngineStatus(),
        "workspaces", allowWorkspaceSwitch ? repo.getWorkspacePersonas() : List.of()
    );
  }

  @GetMapping("/api/uploads/{id}")
  public ResponseEntity<byte[]> getUpload(@PathVariable String id) throws IOException {
    var proof = repo.loadProofImage(id);
    if (proof == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "Uploaded evidence image not found.");
    }
    return ResponseEntity.ok()
        .contentType(MediaType.parseMediaType(proof.mimeType()))
        .cacheControl(CacheControl.noStore())
        .body(proof.bytes());
  }

  private static UserRole resolveRoleFromEmail(String email, UserRole fallback) {
    String[] parts = email.split("@", 2);
    String domain = parts.length > 1 ? parts[1].trim().toLowerCase(Locale.ROOT) : "";
    if (domain.equals("support.intellireturn") || domain.startsWith("support.intellireturn.")) {
      return UserRole.SUPPORT_AGENT;
    }
    if (domain.equals("warehouse.intellireturn") || domain.startsWith("warehouse.intellireturn.")) {
      return UserRole.WAREHOUSE_OPS;
    }
    if (domain.equals("gmail.com")) {
      return UserRole.CUSTOMER;
    }
    return fallback;
  }

  private Map<String, Object> authResponse(UserRecord u) {
    String token = jwtService.sign(u);
    return Map.of(
        "token", token,
        "user", Map.of(
            "id", u.id,
            "fullName", u.fullName,
            "email", u.email,
            "role", u.role.name(),
            "storeCreditBalance", u.storeCreditBalance
        )
    );
  }

  @PostMapping("/api/auth/login")
  public Map<String, Object> login(@RequestBody Map<String, String> body) {
    String email = Optional.ofNullable(body.get("email")).orElse("").trim().toLowerCase(Locale.ROOT);
    String password = Optional.ofNullable(body.get("password")).orElse("");
    if (email.isBlank() || password.isBlank()) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Bad Request", "Email and password are required.");
    }

    UserRecord user = repo.findUserByEmail(email);
    if (user == null || !passwordHashService.verifyPassword(password, user.passwordSalt, user.passwordHash)) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, "Unauthorized", "Invalid email or password.");
    }

    user.role = resolveRoleFromEmail(user.email, user.role);
    return authResponse(user);
  }

  @PostMapping("/api/auth/register")
  public ResponseEntity<Map<String, Object>> register(@RequestBody Map<String, String> body) {
    String fullName = Optional.ofNullable(body.get("fullName")).orElse("").trim();
    String email = Optional.ofNullable(body.get("email")).orElse("").trim().toLowerCase(Locale.ROOT);
    String password = Optional.ofNullable(body.get("password")).orElse("");

    if (fullName.isBlank() || email.isBlank() || password.length() < 6) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Bad Request",
          "Full name, valid email, and password (minimum 6 characters) are required.");
    }
    String[] parts = email.split("@", 2);
    String domain = parts.length > 1 ? parts[1].trim().toLowerCase(Locale.ROOT) : "";
    if (domain.equals("support.intellireturn")
        || domain.startsWith("support.intellireturn.")
        || domain.equals("warehouse.intellireturn")
        || domain.startsWith("warehouse.intellireturn.")) {
      throw new ApiException(HttpStatus.FORBIDDEN, "Forbidden",
          "Staff accounts cannot be self-registered. Contact an administrator.");
    }
    if (repo.findUserByEmail(email) != null) {
      throw new ApiException(HttpStatus.CONFLICT, "Conflict", "An account with this email already exists.");
    }

    UserRole role = UserRole.CUSTOMER;
    var hash = passwordHashService.hashPassword(password);
    UserRecord newUser = new UserRecord();
    newUser.id = "usr-" + UUID.randomUUID().toString().substring(0, 8);
    newUser.fullName = fullName;
    newUser.email = email;
    newUser.role = role;
    newUser.passwordSalt = hash.salt();
    newUser.passwordHash = hash.hash();
    newUser.storeCreditBalance = 0.0;

    repo.createUser(newUser);
    if (role == UserRole.CUSTOMER) {
      repo.createSampleOrderForCustomer(newUser.id);
    }
    return ResponseEntity.status(HttpStatus.CREATED).body(authResponse(newUser));
  }

  @PostMapping("/api/auth/workspace-switch")
  public Map<String, Object> workspaceSwitch(@RequestBody Map<String, String> body) {
    if (!allowWorkspaceSwitch) {
      throw new ApiException(HttpStatus.FORBIDDEN, "Forbidden", "Workspace quick-switch is disabled on this server.");
    }
    String userId = Optional.ofNullable(body.get("userId")).orElse("").trim();
    String roleStr = Optional.ofNullable(body.get("role")).orElse("").trim().toUpperCase(Locale.ROOT);

    UserRecord user = !userId.isBlank() ? repo.findUserById(userId) : null;
    if (user == null && !roleStr.isBlank()) {
      for (var p : repo.getWorkspacePersonas()) {
        if (p.role().name().equals(roleStr)) {
          user = repo.findUserById(p.id());
          break;
        }
      }
    }
    if (user == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "Workspace persona not found.");
    }
    user.role = resolveRoleFromEmail(user.email, user.role);
    return authResponse(user);
  }
}

package com.intellireturn.rma;

import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.intellireturn.rma.controller.GlobalExceptionHandler;
import com.intellireturn.rma.controller.SystemAndAuthController;
import com.intellireturn.rma.domain.RmaEnums.UserRole;
import com.intellireturn.rma.domain.RmaModels.AiEngineStatus;
import com.intellireturn.rma.domain.RmaModels.UserRecord;
import com.intellireturn.rma.repository.MySqlRmaRepository;
import com.intellireturn.rma.security.JwtAuthFilter;
import com.intellireturn.rma.security.JwtService;
import com.intellireturn.rma.security.SecurityConfig;
import com.intellireturn.rma.service.AiTriageService;
import com.intellireturn.rma.service.PasswordHashService;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(controllers = SystemAndAuthController.class)
@Import({
  SecurityConfig.class,
  JwtService.class,
  JwtAuthFilter.class,
  PasswordHashService.class,
  GlobalExceptionHandler.class
})
class SystemAndAuthControllerTest {

  @Autowired
  private MockMvc mockMvc;

  @Autowired
  private ObjectMapper objectMapper;

  @Autowired
  private PasswordHashService passwordHashService;

  @Autowired
  private JwtService jwtService;

  @MockitoBean
  private MySqlRmaRepository repo;

  @MockitoBean
  private AiTriageService aiService;

  @Test
  void healthAndBootstrapReturnExpectedMetadata() throws Exception {
    when(aiService.getAiEngineStatus()).thenReturn(
        new AiEngineStatus(false, "gemini-2.5-flash", "deterministic", "IDLE", null, "Deterministic Offline"));
    when(repo.isDatabaseHealthy()).thenReturn(true);
    when(repo.getWorkspacePersonas()).thenReturn(List.of());

    mockMvc.perform(get("/api/health"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("ok"))
        .andExpect(jsonPath("$.database").value("up"))
        .andExpect(jsonPath("$.backend").value("mysql-spring-boot"));

    when(repo.isDatabaseHealthy()).thenReturn(false);
    mockMvc.perform(get("/api/health"))
        .andExpect(status().isServiceUnavailable())
        .andExpect(jsonPath("$.status").value("degraded"));

    mockMvc.perform(get("/api/bootstrap"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.backendMode").value("mysql-spring-boot"));
  }

  @Test
  void loginAuthenticatesValidUserAndEnforcesRbacBoundaries() throws Exception {
    var hashed = passwordHashService.hashPassword("Demo@1234");
    UserRecord customer = new UserRecord();
    customer.id = "usr-rahul";
    customer.fullName = "Rahul Sharma";
    customer.email = "rahul.sharma@gmail.com";
    customer.role = UserRole.CUSTOMER;
    customer.passwordSalt = hashed.salt();
    customer.passwordHash = hashed.hash();
    customer.storeCreditBalance = 1500.0;

    when(repo.findUserByEmail("rahul.sharma@gmail.com")).thenReturn(customer);

    mockMvc.perform(post("/api/auth/login")
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(Map.of(
                "email", "rahul.sharma@gmail.com",
                "password", "Demo@1234"))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.token").isNotEmpty())
        .andExpect(jsonPath("$.user.role").value("CUSTOMER"));

    // Unauthenticated request to protected endpoint -> 401
    mockMvc.perform(get("/api/admin/analytics"))
        .andExpect(status().isUnauthorized());

    // Customer token accessing admin endpoint -> 403
    String customerToken = jwtService.sign(customer);
    mockMvc.perform(get("/api/admin/analytics")
            .header("Authorization", "Bearer " + customerToken))
        .andExpect(status().isForbidden());

    // Customer token accessing warehouse endpoint -> 403
    mockMvc.perform(get("/api/warehouse/rma")
            .header("Authorization", "Bearer " + customerToken))
        .andExpect(status().isForbidden());

    // Unauthenticated request to uploaded evidence -> 401
    mockMvc.perform(get("/api/uploads/proof-test"))
        .andExpect(status().isUnauthorized());

    // Self-registration with staff domain -> 403
    mockMvc.perform(post("/api/auth/register")
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(Map.of(
                "fullName", "Attacker",
                "email", "attacker@support.intellireturn",
                "password", "Pass1234"))))
        .andExpect(status().isForbidden());
  }
}

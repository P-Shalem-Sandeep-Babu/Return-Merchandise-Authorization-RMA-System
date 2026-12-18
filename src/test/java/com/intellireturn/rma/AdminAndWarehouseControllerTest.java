package com.intellireturn.rma;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.intellireturn.rma.controller.AdminAndWarehouseController;
import com.intellireturn.rma.controller.GlobalExceptionHandler;
import com.intellireturn.rma.domain.RmaEnums.*;
import com.intellireturn.rma.domain.RmaModels.*;
import com.intellireturn.rma.repository.MySqlRmaRepository;
import com.intellireturn.rma.repository.MySqlRmaRepository.InspectionCommitResult;
import com.intellireturn.rma.security.JwtAuthFilter;
import com.intellireturn.rma.security.JwtService;
import com.intellireturn.rma.security.SecurityConfig;
import com.intellireturn.rma.service.AiTriageService;
import com.intellireturn.rma.service.RmaEngineService;
import java.util.ArrayList;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(controllers = AdminAndWarehouseController.class)
@Import({
  SecurityConfig.class,
  JwtService.class,
  JwtAuthFilter.class,
  RmaEngineService.class,
  GlobalExceptionHandler.class
})
class AdminAndWarehouseControllerTest {

  @Autowired private MockMvc mockMvc;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private JwtService jwtService;

  @MockitoBean private MySqlRmaRepository repo;
  @MockitoBean private AiTriageService aiService;

  private UserRecord staffUser(String id, UserRole role) {
    UserRecord u = new UserRecord();
    u.id = id;
    u.fullName = role.name();
    u.email = id + "@intellireturn";
    u.role = role;
    return u;
  }

  @Test
  void enforcesSupportVsWarehouseRbacAndAtomicInspection() throws Exception {
    String supportToken = jwtService.sign(staffUser("usr-priya", UserRole.SUPPORT_AGENT));
    String warehouseToken = jwtService.sign(staffUser("usr-vikram", UserRole.WAREHOUSE_OPS));

    // Support Agent cannot access Warehouse dock inspection -> 403
    mockMvc.perform(post("/api/warehouse/rma/rma-1/inspect")
            .header("Authorization", "Bearer " + supportToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(Map.of(
                "conditionGrade", "GRADE_A_NEW",
                "disposition", "RESTOCK_SELLABLE"))))
        .andExpect(status().isForbidden());

    // Warehouse Ops cannot access Support decision endpoint -> 403
    mockMvc.perform(post("/api/admin/rma/rma-1/decide")
            .header("Authorization", "Bearer " + warehouseToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(Map.of("decision", "APPROVED"))))
        .andExpect(status().isForbidden());

    // Warehouse Ops completes inspection on RECEIVED RMA -> 200
    RmaRecord rma = new RmaRecord();
    rma.id = "rma-1";
    rma.rmaCode = "RMA-2026-85001";
    rma.customerId = "usr-rahul";
    rma.productName = "Phone";
    rma.sku = "SKU-1";
    rma.quantity = 1;
    rma.unitPrice = 10000.0;
    rma.refundAmount = 11000.0;
    rma.status = RmaStatus.RECEIVED;
    rma.reasonCode = ReasonCode.CHANGED_MIND;
    rma.resolutionType = ResolutionType.STORE_CREDIT;
    rma.auditLogs = new ArrayList<>();

    InventoryRecord inv = new InventoryRecord();
    inv.sku = "SKU-1";
    inv.sellableStock = 11;
    InventoryDelta delta = new InventoryDelta("sellable_stock", 1, "+1 Sellable Stock");

    when(repo.findRmaByIdOrCode("rma-1")).thenReturn(rma);
    when(repo.completeInspectionAtomic(any(), eq(Disposition.RESTOCK_SELLABLE), any()))
        .thenReturn(new InspectionCommitResult(rma, delta, inv, null));

    mockMvc.perform(post("/api/warehouse/rma/rma-1/inspect")
            .header("Authorization", "Bearer " + warehouseToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(Map.of(
                "conditionGrade", "GRADE_A_NEW",
                "disposition", "RESTOCK_SELLABLE",
                "serialNumberVerified", true,
                "inspectorNotes", "Factory sealed"))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.inventoryDelta.bucket").value("sellable_stock"));
  }
}

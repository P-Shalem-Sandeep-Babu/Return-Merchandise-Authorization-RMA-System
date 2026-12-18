package com.intellireturn.rma;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.intellireturn.rma.controller.GlobalExceptionHandler;
import com.intellireturn.rma.controller.ShopAndCustomerController;
import com.intellireturn.rma.domain.RmaEnums.*;
import com.intellireturn.rma.domain.RmaModels.*;
import com.intellireturn.rma.repository.MySqlRmaRepository;
import com.intellireturn.rma.security.JwtAuthFilter;
import com.intellireturn.rma.security.JwtService;
import com.intellireturn.rma.security.SecurityConfig;
import com.intellireturn.rma.service.AiTriageService;
import com.intellireturn.rma.service.PdfSlipService;
import com.intellireturn.rma.service.RmaEngineService;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(controllers = ShopAndCustomerController.class)
@Import({
  SecurityConfig.class,
  JwtService.class,
  JwtAuthFilter.class,
  RmaEngineService.class,
  PdfSlipService.class,
  GlobalExceptionHandler.class
})
class ShopAndCustomerControllerTest {

  @Autowired private MockMvc mockMvc;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private JwtService jwtService;

  @MockitoBean private MySqlRmaRepository repo;
  @MockitoBean private AiTriageService aiService;

  private UserRecord customerUser() {
    UserRecord u = new UserRecord();
    u.id = "usr-rahul";
    u.fullName = "Rahul Sharma";
    u.email = "rahul.sharma@gmail.com";
    u.role = UserRole.CUSTOMER;
    return u;
  }

  @Test
  void customerCheckoutAndRmaSimulateAndSecurityGuards() throws Exception {
    String token = jwtService.sign(customerUser());

    OrderItemRecord item = new OrderItemRecord();
    item.id = "oi-1";
    item.productId = "prod-1";
    item.productName = "Phone";
    item.sku = "SKU-1";
    item.category = "Smartphones";
    item.unitPrice = 10000.0;
    item.quantityPurchased = 1;
    item.quantityReturned = 0;
    item.isReturnable = true;
    item.returnWindowDays = 15;

    OrderRecord order = new OrderRecord();
    order.id = "ord-1";
    order.orderNumber = "ORD-2026-1001";
    order.customerId = "usr-rahul";
    order.deliveredDate = LocalDate.now().minusDays(2).toString();
    order.totalAmount = 10000.0;
    order.netPayable = 10000.0;
    order.paymentMethod = "UPI / Instant Pay";
    order.status = "PLACED";
    order.orderItems = List.of(item);

    when(repo.estimateOrderSubtotal(any())).thenReturn(10000.0);
    when(repo.createCustomerOrderWithCheckout(eq("usr-rahul"), any(), anyBoolean(), any(), anyDouble(), anyString(), any(), anyString()))
        .thenReturn(order);

    mockMvc.perform(post("/api/customer/orders")
            .header("Authorization", "Bearer " + token)
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(Map.of(
                "items", List.of(Map.of("productId", "prod-1", "quantity", 1))))))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.orderNumber").value("ORD-2026-1001"));

    // Simulate RMA on delivered order
    order.status = "DELIVERED";
    when(repo.findOrderForCustomer("ord-1", "usr-rahul")).thenReturn(order);
    when(repo.getCustomerReturnStats("usr-rahul")).thenReturn(new int[] { 0, 10 });

    mockMvc.perform(post("/api/customer/rma/simulate")
            .header("Authorization", "Bearer " + token)
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(Map.of(
                "orderId", "ord-1",
                "orderItemId", "oi-1",
                "quantity", 1,
                "reasonCode", "CHANGED_MIND",
                "preferredResolution", "STORE_CREDIT"))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.eligible").value(true))
        .andExpect(jsonPath("$.financials.refundAmount").value(11000.0));

    // Customer cannot self-mark IN_TRANSIT RMA as RECEIVED via carrier-webhook
    RmaRecord inTransit = new RmaRecord();
    inTransit.id = "rma-1";
    inTransit.rmaCode = "RMA-2026-85000";
    inTransit.customerId = "usr-rahul";
    inTransit.status = RmaStatus.IN_TRANSIT;
    when(repo.findRmaByIdOrCode("rma-1")).thenReturn(inTransit);

    mockMvc.perform(post("/api/customer/rma/rma-1/carrier-webhook")
            .header("Authorization", "Bearer " + token))
        .andExpect(status().isForbidden());

    // IDOR check: invoice for another customer's order -> 404
    when(repo.findOrderForCustomer("ord-other", "usr-rahul")).thenReturn(null);
    mockMvc.perform(get("/api/customer/orders/ord-other/invoice")
            .header("Authorization", "Bearer " + token))
        .andExpect(status().isNotFound());
  }
}

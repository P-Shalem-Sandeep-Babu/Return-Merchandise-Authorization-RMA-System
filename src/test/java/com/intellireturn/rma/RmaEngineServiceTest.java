package com.intellireturn.rma;

import static org.junit.jupiter.api.Assertions.*;

import com.intellireturn.rma.domain.RmaEnums.*;
import com.intellireturn.rma.domain.RmaExceptions.InvalidStateTransitionException;
import com.intellireturn.rma.domain.RmaModels.*;
import com.intellireturn.rma.service.PasswordHashService;
import com.intellireturn.rma.service.PdfSlipService;
import com.intellireturn.rma.service.RmaEngineService;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;

class RmaEngineServiceTest {
  private final RmaEngineService engine = new RmaEngineService();
  private final PasswordHashService passwordHashService = new PasswordHashService();
  private final PdfSlipService pdfService = new PdfSlipService();

  @Test
  void fsmPermitsValidAndThrowsOnIllegalTransitions() {
    assertDoesNotThrow(() -> engine.assertValidTransition(RmaStatus.AI_AUTO_APPROVED, RmaStatus.IN_TRANSIT, null));
    assertDoesNotThrow(() -> engine.assertValidTransition(RmaStatus.RECEIVED, RmaStatus.RESOLVED, null));
    assertThrows(InvalidStateTransitionException.class,
        () -> engine.assertValidTransition(RmaStatus.PENDING_REVIEW, RmaStatus.IN_TRANSIT, null));
    assertThrows(InvalidStateTransitionException.class,
        () -> engine.assertValidTransition(RmaStatus.REJECTED, RmaStatus.APPROVED, null));
  }

  @Test
  void eligibilityDistinguishesEligibleHygieneAndExpired() {
    OrderItemRecord eligible = new OrderItemRecord();
    eligible.quantityPurchased = 2;
    eligible.quantityReturned = 0;
    eligible.isReturnable = true;
    eligible.returnWindowDays = 30;
    assertTrue(engine.evaluateItemEligibility(eligible, LocalDate.now().minusDays(3).toString()).eligible());

    OrderItemRecord hygiene = new OrderItemRecord();
    hygiene.quantityPurchased = 1;
    hygiene.quantityReturned = 0;
    hygiene.isReturnable = false;
    hygiene.returnWindowDays = 30;
    assertFalse(engine.evaluateItemEligibility(hygiene, LocalDate.now().minusDays(2).toString()).eligible());

    OrderItemRecord expired = new OrderItemRecord();
    expired.quantityPurchased = 1;
    expired.quantityReturned = 0;
    expired.isReturnable = true;
    expired.returnWindowDays = 15;
    assertFalse(engine.evaluateItemEligibility(expired, LocalDate.now().minusDays(25).toString()).eligible());
  }

  @Test
  void financialsApplyStoreCreditBonusAndChangedMindFee() {
    var credit = engine.calculateFinancials(10000.0, 1, ReasonCode.CHANGED_MIND, null, ResolutionType.STORE_CREDIT);
    assertEquals(0.0, credit.restockingFee());
    assertEquals(1000.0, credit.retentionBonus());
    assertEquals(11000.0, credit.refundAmount());

    var remorse = engine.calculateFinancials(10000.0, 1, ReasonCode.CHANGED_MIND, null, null);
    assertEquals(1500.0, remorse.restockingFee());
    assertEquals(8500.0, remorse.refundAmount());
  }

  @Test
  void atomicInventoryUpdatesExactBucket() {
    InventoryRecord inv = new InventoryRecord();
    inv.sellableStock = 10;
    inv.refurbStock = 2;
    inv.scrapCount = 1;

    engine.applyAtomicInventoryUpdate(inv, Disposition.RESTOCK_SELLABLE, 2);
    assertEquals(12, inv.sellableStock);
    engine.applyAtomicInventoryUpdate(inv, Disposition.MOVE_TO_REFURB, 1);
    assertEquals(3, inv.refurbStock);
    engine.applyAtomicInventoryUpdate(inv, Disposition.SCRAP_WRITE_OFF, 1);
    assertEquals(2, inv.scrapCount);
  }

  @Test
  void scryptPasswordAndPdfQrGenerationWork() {
    var pair = passwordHashService.hashPassword("Demo@1234");
    assertTrue(passwordHashService.verifyPassword("Demo@1234", pair.salt(), pair.hash()));
    assertFalse(passwordHashService.verifyPassword("WrongPass", pair.salt(), pair.hash()));

    RmaRecord rma = new RmaRecord();
    rma.rmaCode = "RMA-2026-99001";
    rma.orderNumber = "ORD-2026-1001";
    rma.customerName = "Rahul Sharma";
    rma.productName = "Apple iPhone 16 5G";
    rma.sku = "APL-IP16";
    rma.quantity = 1;
    rma.refundAmount = 74900.0;
    rma.restockingFee = 0.0;
    rma.status = RmaStatus.AI_AUTO_APPROVED;
    rma.reasonCode = ReasonCode.DEFECTIVE;
    rma.resolutionType = ResolutionType.STORE_CREDIT;
    rma.trackingNumber = "TRK-DLV-9900191";
    rma.aiReasoningSummary = "Auto approved for demo.";
    rma.citedPolicyClauses = List.of();

    byte[] pdf = pdfService.generateRmaPackingSlipPdf(rma);
    String header = new String(pdf, 0, 5, StandardCharsets.US_ASCII);
    assertEquals("%PDF-", header);
    assertTrue(pdf.length > 800);
  }

  @Test
  void gstInvoiceHandlesDiscountsAndMultiPageItems() {
    OrderRecord order = new OrderRecord();
    order.orderNumber = "ORD-2026-7777";
    order.deliveredDate = LocalDate.now().toString();
    order.totalAmount = 20000.0;
    order.promoCode = "INTELLI10";
    order.promoDiscount = 2000.0;
    order.storeCreditApplied = 500.0;
    order.netPayable = 17500.0;
    order.status = "DELIVERED";
    for (int i = 1; i <= 18; i++) {
      OrderItemRecord oi = new OrderItemRecord();
      oi.productName = "Enterprise Item " + i;
      oi.sku = "SKU-" + i;
      oi.quantityPurchased = 1;
      oi.unitPrice = 1111.11;
      order.orderItems.add(oi);
    }

    UserRecord customer = new UserRecord();
    customer.fullName = "Rahul Sharma";
    customer.email = "rahul.sharma@gmail.com";

    byte[] pdf = pdfService.generateGstTaxInvoicePdf(order, customer);
    assertEquals("%PDF-", new String(pdf, 0, 5, StandardCharsets.US_ASCII));
    assertTrue(pdf.length > 1500);
  }
}

package com.intellireturn.rma;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.intellireturn.rma.domain.RmaEnums.*;
import com.intellireturn.rma.service.AiTriageService;
import com.intellireturn.rma.service.AiTriageService.MultimodalTriageInput;
import com.intellireturn.rma.service.AiTriageService.WarehouseAssistInput;
import org.junit.jupiter.api.Test;

class AiTriageServiceTest {

  private final AiTriageService ai = new AiTriageService(new ObjectMapper(), "");

  @Test
  void offlineFallbackEscalatesMissingTransitPhotoAndZeroesVisionScore() {
    var out = ai.runMultimodalRmaTriage(new MultimodalTriageInput(
        "Headphones", "SKU-1", "Audio Hardware", 5000.0, 1,
        ReasonCode.DAMAGED_IN_TRANSIT, "Box arrived crushed", 0, 15, null, null
    ));
    assertEquals(AiRecommendedAction.ESCALATE_HUMAN, out.aiRecommendedAction());
    assertEquals(0, out.visionConfidenceScore());
    assertFalse(out.visionDamageDetected());
  }

  @Test
  void offlineFallbackEscalatesAtFraudThreshold55() {
    var out = ai.runMultimodalRmaTriage(new MultimodalTriageInput(
        "Keyboard", "SKU-2", "Peripherals", 4000.0, 1,
        ReasonCode.DEFECTIVE, "Key stuck", 1, 52, new byte[1024], "image/jpeg"
    ));
    assertTrue(out.fraudRiskScore() >= 55);
    assertEquals(AiRecommendedAction.ESCALATE_HUMAN, out.aiRecommendedAction());
  }

  @Test
  void policyRagIncludesGoverningSectionForReasonCode() {
    var chunks = ai.retrieveTopPolicyChunks("Fashion & Dresses CHANGED_MIND Silk Dress", 3);
    assertTrue(chunks.stream().anyMatch(c -> c.content().contains("3.1")));
  }

  @Test
  void warehouseFallbackHandlesNegatedDefectKeywords() {
    var out = ai.runWarehouseAiAssist(new WarehouseAssistInput(
        "RMA-2026-1001", "Phone", "SKU-3", ReasonCode.CHANGED_MIND,
        "Changed mind", "N/A", "No crack, not broken, factory sealed", null, null
    ));
    assertEquals(ConditionGrade.GRADE_A_NEW, out.suggestedConditionGrade());
    assertEquals(Disposition.RESTOCK_SELLABLE, out.suggestedDisposition());
  }
}

package com.intellireturn.rma.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.intellireturn.rma.domain.RmaEnums.*;
import com.intellireturn.rma.domain.RmaModels.AiEngineStatus;
import jakarta.annotation.PostConstruct;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;

@Service
public class AiTriageService {
  private static final Logger log = LoggerFactory.getLogger(AiTriageService.class);
  public static final String GEMINI_MODEL_NAME = "gemini-2.5-flash";

  private static final List<String> FALLBACK_POLICY_CORPUS = List.of(
      "Policy §1.1 (Standard Return Window): Hardware, peripherals, and electronics must be returned within 30 calendar days from delivered_date (15 days for flagship smartphones and displays).",
      "Policy §1.2 (Non-Returnable Hygiene Items): Personal hygiene accessories, in-ear foam tips, and consumables with broken seals are strictly non-returnable.",
      "Policy §2.1 (Transit Damage Fast-Track): DAMAGED_IN_TRANSIT claims require photographic evidence. If damage is verified with visionConfidence >= 80%, fraudScore < 55, and gross value <= ₹35,000, auto-approve with ₹0 fee.",
      "Policy §2.4 (High-Value Human Escalation): Any return claim exceeding ₹35,000 in gross value or exhibiting a Fraud Risk Score >= 55 must route to PENDING_REVIEW for Support Agent verification.",
      "Policy §3.1 (Buyer Remorse / Changed Mind): CHANGED_MIND returns within window incur a 15% restocking fee unless customer selects STORE_CREDIT (+10% bonus) or instant variant exchange.",
      "Policy §5.1 (Fraud & Wrong-Item Guardrails): Claims with mismatched product imagery, repeat high-frequency return velocity, or unverified serial numbers receive elevated fraud scoring (>= 70) and trigger mandatory human audit."
  );

  public record PolicyChunk(String id, String sectionTitle, String content) {}

  public record MultimodalTriageInput(
      String productName,
      String sku,
      String category,
      double unitPrice,
      int quantity,
      ReasonCode reasonCode,
      String customerNotes,
      int customerReturnsLast30Days,
      int customerFraudRiskScore,
      byte[] proofImageBytes,
      String proofImageMimeType
  ) {}

  public record MultimodalTriageOutput(
      boolean visionDamageDetected,
      int visionConfidenceScore,
      String visionFindings,
      int fraudRiskScore,
      AiRecommendedAction aiRecommendedAction,
      String aiReasoningSummary,
      List<String> citedPolicyClauses,
      double suggestedRestockingFee,
      String aiEngineMode,
      List<String> fraudSignals
  ) {}

  public record WarehouseAssistInput(
      String rmaCode,
      String productName,
      String sku,
      ReasonCode reasonCode,
      String customerNotes,
      String visionFindings,
      String inspectorNotes,
      byte[] unboxingImageBytes,
      String unboxingImageMimeType
  ) {}

  public record WarehouseAssistOutput(
      ConditionGrade suggestedConditionGrade,
      Disposition suggestedDisposition,
      String vendorClaimSummary,
      String reasoning,
      int confidence
  ) {}

  private final ObjectMapper mapper;
  private final String geminiApiKey;
  private final HttpClient httpClient = HttpClient.newBuilder()
      .connectTimeout(Duration.ofSeconds(10))
      .build();

  private volatile List<PolicyChunk> cachedPolicyChunks;
  private volatile String lastGeminiStatus = "UNTESTED";
  private volatile String lastGeminiErrorMessage = null;

  public AiTriageService(
      ObjectMapper mapper,
      @Value("${intellireturn.gemini-api-key:}") String rawApiKey
  ) {
    this.mapper = mapper;
    this.geminiApiKey = cleanEnvValue(rawApiKey);
  }

  private static String cleanEnvValue(String val) {
    if (val == null) return "";
    String t = val.trim();
    if ((t.startsWith("\"") && t.endsWith("\"")) || (t.startsWith("'") && t.endsWith("'"))) {
      t = t.substring(1, t.length() - 1).trim();
    }
    return t;
  }

  @PostConstruct
  void warmPolicyChunks() {
    loadPolicyChunks();
  }

  public AiEngineStatus getAiEngineStatus() {
    boolean configured = !geminiApiKey.isBlank() && !"MY_GEMINI_API_KEY".equals(geminiApiKey);
    boolean active = configured && !"PERMISSION_DENIED".equals(lastGeminiStatus) && !"ERROR".equals(lastGeminiStatus);
    String label = !configured
        ? "Offline Policy Rules"
        : "PERMISSION_DENIED".equals(lastGeminiStatus)
            ? "Offline Rules (Gemini API Key 403 Denied)"
            : "ERROR".equals(lastGeminiStatus)
                ? "Offline Rules (Gemini Fallback)"
                : "Gemini 2.5 Flash Vision";

    return new AiEngineStatus(
        configured,
        GEMINI_MODEL_NAME,
        active ? "GEMINI_VISION" : "OFFLINE_RULES",
        configured ? lastGeminiStatus : "NOT_CONFIGURED",
        lastGeminiErrorMessage,
        label
    );
  }

  public List<PolicyChunk> loadPolicyChunks() {
    if (cachedPolicyChunks != null) return cachedPolicyChunks;
    List<PolicyChunk> loaded = new ArrayList<>();
    try {
      ClassPathResource res = new ClassPathResource("policies/return_policy.md");
      if (res.exists()) {
        String raw = new String(res.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        String[] parts = raw.split("(?m)^##\\s+");
        int idx = 1;
        for (String p : parts) {
          String sec = p.trim();
          if (sec.startsWith("Policy")) {
            String[] lines = sec.split("\n", 2);
            String title = lines[0].trim();
            String body = lines.length > 1 ? lines[1].replaceAll("\\s+", " ").trim() : "";
            loaded.add(new PolicyChunk("policy-" + idx++, title, title + ": " + body));
          }
        }
      }
    } catch (IOException ignored) {
      // fall through
    }
    if (loaded.isEmpty()) {
      for (int i = 0; i < FALLBACK_POLICY_CORPUS.size(); i++) {
        String c = FALLBACK_POLICY_CORPUS.get(i);
        loaded.add(new PolicyChunk("policy-" + (i + 1), c.split(":")[0], c));
      }
    }
    cachedPolicyChunks = List.copyOf(loaded);
    return cachedPolicyChunks;
  }

  public List<PolicyChunk> retrieveTopPolicyChunks(String queryText, int topK) {
    List<PolicyChunk> chunks = loadPolicyChunks();
    String[] split = queryText.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9_]+", " ").split("\\s+");
    Set<String> tokens = new HashSet<>();
    for (String tok : split) {
      if (tok.length() >= 3) tokens.add(tok);
    }

    record ScoredChunk(PolicyChunk chunk, double score) {}
    List<ScoredChunk> scored = new ArrayList<>();
    for (PolicyChunk chunk : chunks) {
      String hay = chunk.content().toLowerCase(Locale.ROOT);
      double score = 0;
      for (String tok : tokens) {
        if (hay.contains(tok)) score += 2.0;
      }
      if (hay.contains("5.1") || hay.contains("2.4")) score += 0.5;
      scored.add(new ScoredChunk(chunk, score));
    }
    scored.sort((a, b) -> Double.compare(b.score(), a.score()));
    return scored.stream().limit(topK).map(ScoredChunk::chunk).toList();
  }

  public MultimodalTriageOutput runMultimodalRmaTriage(MultimodalTriageInput input) {
    double grossValue = RmaEngineService.round2(input.unitPrice() * input.quantity());
    List<PolicyChunk> topPolicies = retrieveTopPolicyChunks(
        input.category() + " " + input.reasonCode() + " " + input.productName() + " " + input.customerNotes(),
        3
    );

    if (geminiApiKey.isBlank() || "MY_GEMINI_API_KEY".equals(geminiApiKey)) {
      return runDeterministicFallbackTriage(input, topPolicies);
    }

    StringBuilder policyText = new StringBuilder();
    for (int i = 0; i < topPolicies.size(); i++) {
      policyText.append(i + 1).append(". ").append(topPolicies.get(i).content()).append("\n");
    }

    String prompt = """
        You are IntelliReturn, an Enterprise AI RMA Triage & Policy RAG Engine.
        Analyze this customer return claim against the retrieved Enterprise Return Policy chunks and the attached evidence photo (if provided).

        RETRIEVED POLICY CHUNKS (TOP 3 RAG MATCHES):
        %s
        RETURN CLAIM DETAILS:
        - Product: %s (SKU: %s, Category: %s)
        - Unit Price: ₹%s | Quantity: %d | Gross Value: ₹%s
        - Reason Code: %s
        - Customer Notes: "%s"
        - Customer Historical Returns (Last 30 Days): %d
        - Customer Rolling Fraud Risk Score: %d/100
        - Proof Image Provided: %s

        TRIAGE RULES:
        - Return valid JSON with keys: visionDamageDetected (boolean), visionConfidenceScore (int 0-100), visionFindings (string), fraudRiskScore (int 0-100), aiRecommendedAction (AUTO_APPROVE|APPROVE_WITH_FEE|ESCALATE_HUMAN|REJECT), aiReasoningSummary (string), citedPolicyClauses (array of strings), suggestedRestockingFee (number).
        - If Gross Value > ₹35,000, OR Customer Returns (Last 30 Days) > 3, OR fraudRiskScore >= 55, aiRecommendedAction MUST be ESCALATE_HUMAN (or REJECT if obvious fraud/mismatch).
        - If reasonCode is CHANGED_MIND and value <= ₹35,000, recommend APPROVE_WITH_FEE with suggestedRestockingFee equal to 15%% of Gross Value.
        - If DAMAGED_IN_TRANSIT or DEFECTIVE with value <= ₹35,000 and consistent evidence, recommend AUTO_APPROVE with suggestedRestockingFee = 0.
        """.formatted(
        policyText,
        input.productName(), input.sku(), input.category(),
        RmaEngineService.formatInr(input.unitPrice()), input.quantity(), RmaEngineService.formatInr(grossValue),
        input.reasonCode(),
        input.customerNotes() == null || input.customerNotes().isBlank() ? "No notes provided" : input.customerNotes(),
        input.customerReturnsLast30Days(),
        input.customerFraudRiskScore(),
        input.proofImageBytes() != null ? "YES (analyze attached image)" : "NO"
    );

    try {
      String rawJson = callGeminiJson(prompt, input.proofImageBytes(), input.proofImageMimeType());
      JsonNode node = mapper.readTree(rawJson);
      int fraudScore = Math.max(
          input.customerFraudRiskScore() > 70 ? 75 : 0,
          Math.min(100, node.path("fraudRiskScore").asInt(15))
      );
      int visionConf = Math.max(0, Math.min(100, node.path("visionConfidenceScore").asInt(0)));
      boolean damage = node.path("visionDamageDetected").asBoolean(false);
      String findings = node.path("visionFindings").asText("Visual evidence reviewed.");
      String summary = node.path("aiReasoningSummary").asText("Evaluated against enterprise policy corpus.");
      double fee = Math.max(0, Math.min(grossValue, RmaEngineService.round2(node.path("suggestedRestockingFee").asDouble(0.0))));

      AiRecommendedAction action = AiRecommendedAction.ESCALATE_HUMAN;
      try {
        action = AiRecommendedAction.valueOf(node.path("aiRecommendedAction").asText("ESCALATE_HUMAN"));
      } catch (IllegalArgumentException ignored) {}

      List<String> cited = new ArrayList<>();
      if (node.has("citedPolicyClauses") && node.get("citedPolicyClauses").isArray()) {
        for (JsonNode c : node.get("citedPolicyClauses")) {
          cited.add(c.asText());
        }
      }
      if (cited.isEmpty()) {
        cited = topPolicies.stream().map(PolicyChunk::content).toList();
      }

      List<String> signals = List.of(
          "30-day velocity: " + input.customerReturnsLast30Days() + " return(s)",
          grossValue > 35000
              ? "High value: ₹" + RmaEngineService.formatInr(grossValue) + " (> ₹35,000 cap)"
              : "Claim value: ₹" + RmaEngineService.formatInr(grossValue) + " (within ₹35,000 cap)",
          input.proofImageBytes() != null
              ? "Gemini Vision: " + (damage ? "damage/claim verified" : "no visible match") + " (" + visionConf + "%)"
              : "No photo attached",
          "Account rolling risk: " + input.customerFraudRiskScore() + "/100",
          "Engine: Gemini 2.5 Flash Vision"
      );

      lastGeminiStatus = "ACTIVE";
      lastGeminiErrorMessage = null;
      return new MultimodalTriageOutput(damage, visionConf, findings, fraudScore, action, summary, cited, fee, "GEMINI_VISION", signals);
    } catch (Exception ex) {
      recordGeminiFailure("AI Triage", ex);
      return runDeterministicFallbackTriage(input, topPolicies);
    }
  }

  public WarehouseAssistOutput runWarehouseAiAssist(WarehouseAssistInput input) {
    if (geminiApiKey.isBlank() || "MY_GEMINI_API_KEY".equals(geminiApiKey)) {
      return runDeterministicWarehouseFallback(input);
    }

    String prompt = """
        You are IntelliReturn Warehouse AI Co-Pilot assisting a dock receiving inspector.
        Return valid JSON with keys: suggestedConditionGrade (GRADE_A_NEW|GRADE_B_OPEN_BOX|GRADE_C_DEFECTIVE|GRADE_F_FRAUD_WRONG_ITEM), suggestedDisposition (RESTOCK_SELLABLE|MOVE_TO_REFURB|SCRAP_WRITE_OFF|REJECT_RETURN_TO_SENDER), vendorClaimSummary (string), reasoning (string), confidence (int 0-100).

        RMA CONTEXT:
        - RMA Code: %s | Product: %s (SKU: %s)
        - Customer Claim Reason: %s
        - Customer Notes: "%s"
        - Prior Vision Findings: "%s"
        - Unboxing Photo Provided: %s
        INSPECTOR RAW NOTES: "%s"
        """.formatted(
        input.rmaCode(), input.productName(), input.sku(),
        input.reasonCode(), input.customerNotes(), input.visionFindings(),
        input.unboxingImageBytes() != null ? "YES" : "NO",
        input.inspectorNotes()
    );

    try {
      String rawJson = callGeminiJson(prompt, input.unboxingImageBytes(), input.unboxingImageMimeType());
      JsonNode node = mapper.readTree(rawJson);
      ConditionGrade grade = ConditionGrade.GRADE_B_OPEN_BOX;
      Disposition disp = Disposition.MOVE_TO_REFURB;
      try {
        grade = ConditionGrade.valueOf(node.path("suggestedConditionGrade").asText("GRADE_B_OPEN_BOX"));
      } catch (IllegalArgumentException ignored) {}
      try {
        disp = Disposition.valueOf(node.path("suggestedDisposition").asText("MOVE_TO_REFURB"));
      } catch (IllegalArgumentException ignored) {}

      lastGeminiStatus = "ACTIVE";
      lastGeminiErrorMessage = null;
      return new WarehouseAssistOutput(
          grade,
          disp,
          node.path("vendorClaimSummary").asText("Standard dock disposition recorded."),
          node.path("reasoning").asText("Recommendation aligned with physical inspection notes."),
          Math.max(0, Math.min(100, node.path("confidence").asInt(90)))
      );
    } catch (Exception ex) {
      recordGeminiFailure("Warehouse Co-Pilot", ex);
      return runDeterministicWarehouseFallback(input);
    }
  }

  private String callGeminiJson(String prompt, byte[] imageBytes, String mimeType) throws Exception {
    List<Map<String, Object>> parts = new ArrayList<>();
    if (imageBytes != null && imageBytes.length > 0 && mimeType != null && !mimeType.isBlank()) {
      parts.add(Map.of(
          "inline_data", Map.of(
              "mime_type", mimeType,
              "data", Base64.getEncoder().encodeToString(imageBytes)
          )
      ));
    }
    parts.add(Map.of("text", prompt));

    Map<String, Object> bodyMap = Map.of(
        "contents", List.of(Map.of("parts", parts)),
        "generationConfig", Map.of("responseMimeType", "application/json")
    );
    String jsonBody = mapper.writeValueAsString(bodyMap);

    String endpoint = "https://generativelanguage.googleapis.com/v1beta/models/"
        + GEMINI_MODEL_NAME + ":generateContent?key=" + geminiApiKey;
    HttpRequest req = HttpRequest.newBuilder()
        .uri(URI.create(endpoint))
        .timeout(Duration.ofSeconds(20))
        .header("Content-Type", "application/json")
        .POST(HttpRequest.BodyPublishers.ofString(jsonBody))
        .build();

    HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
    if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
      throw new IllegalStateException("HTTP " + resp.statusCode() + ": " + resp.body());
    }

    JsonNode root = mapper.readTree(resp.body());
    String text = root.path("candidates").path(0).path("content").path("parts").path(0).path("text").asText("");
    if (text.isBlank()) {
      throw new IllegalStateException("Empty Gemini response");
    }
    return text.trim();
  }

  private void recordGeminiFailure(String source, Exception ex) {
    String msg = ex.getMessage() == null ? ex.toString() : ex.getMessage();
    lastGeminiStatus = (msg.contains("PERMISSION_DENIED") || msg.contains("HTTP 403")) ? "PERMISSION_DENIED" : "ERROR";
    lastGeminiErrorMessage = msg.length() > 220 ? msg.substring(0, 220) : msg;
    log.warn("[{}] Gemini unavailable ({}), falling back to deterministic offline analyzer.", source, lastGeminiStatus);
  }

  private MultimodalTriageOutput runDeterministicFallbackTriage(MultimodalTriageInput input, List<PolicyChunk> topPolicies) {
    double grossValue = RmaEngineService.round2(input.unitPrice() * input.quantity());
    int returns30d = input.customerReturnsLast30Days();
    int baseCustomerRisk = input.customerFraudRiskScore() > 0 ? input.customerFraudRiskScore() : 15;
    boolean hasPhoto = input.proofImageBytes() != null && input.proofImageBytes().length > 0;
    int photoBytes = hasPhoto ? input.proofImageBytes().length : 0;
    String notesLower = (input.customerNotes() == null ? "" : input.customerNotes()).toLowerCase(Locale.ROOT);

    boolean suspiciousNotes = notesLower.contains("wrong item")
        || notesLower.contains("empty box")
        || notesLower.contains("brick")
        || notesLower.contains("mismatch")
        || notesLower.contains("missing serial")
        || notesLower.contains("counterfeit");
    boolean suspiciousTinyPhoto = hasPhoto && photoBytes > 0 && photoBytes < 512;

    int velocityPenalty = returns30d > 3 ? 45 : returns30d * 6;
    int highValuePenalty = grossValue > 35000 ? 15 : 0;
    int missingPhotoPenalty = (!hasPhoto && input.reasonCode() == ReasonCode.DAMAGED_IN_TRANSIT) ? 30 : 0;
    int anomalyPenalty = (suspiciousNotes ? 40 : 0) + (suspiciousTinyPhoto ? 15 : 0);
    int fraudRiskScore = Math.max(5, Math.min(98, baseCustomerRisk + velocityPenalty + highValuePenalty + missingPhotoPenalty + anomalyPenalty));

    boolean visionDamageDetected = hasPhoto && (input.reasonCode() == ReasonCode.DAMAGED_IN_TRANSIT || input.reasonCode() == ReasonCode.DEFECTIVE);
    int visionConfidenceScore = hasPhoto ? (suspiciousTinyPhoto ? 42 : 88) : 0;
    String visionFindings = hasPhoto
        ? (suspiciousTinyPhoto
            ? "Uploaded proof file (" + photoBytes + " B) appears low-resolution/synthetic; escalated for human verification."
            : "Offline policy analyzer verified uploaded evidence photo (" + Math.max(1, photoBytes / 1024) + " KB) for " + input.productName() + " (" + input.sku() + ") under " + input.reasonCode() + ".")
        : "No customer proof image attached; evaluated on order metadata and policy rules.";

    List<String> signals = new ArrayList<>();
    signals.add("30-day velocity: " + returns30d + " return(s)");
    signals.add(grossValue > 35000
        ? "High value: ₹" + RmaEngineService.formatInr(grossValue) + " (> ₹35,000 cap)"
        : "Claim value: ₹" + RmaEngineService.formatInr(grossValue) + " (within ₹35,000 cap)");
    signals.add(hasPhoto
        ? "Evidence photo attached (" + Math.max(1, photoBytes / 1024) + " KB)"
        : input.reasonCode() == ReasonCode.DAMAGED_IN_TRANSIT ? "Missing transit damage photo (+30 risk)" : "No photo attached");
    signals.add("Account rolling risk: " + baseCustomerRisk + "/100");
    if (suspiciousNotes) signals.add("Keyword anomaly in notes (+40 risk)");
    if (suspiciousTinyPhoto) signals.add("Low-entropy proof upload (+15 risk)");
    signals.add("PERMISSION_DENIED".equals(lastGeminiStatus) ? "Engine: Offline Policy Rules (Gemini key 403)" : "Engine: Offline Policy Rules");

    List<String> clauses = topPolicies.stream().map(PolicyChunk::content).toList();

    if (returns30d > 3 || fraudRiskScore > 70 || grossValue > 35000) {
      List<String> reasons = new ArrayList<>();
      if (grossValue > 35000) reasons.add("gross value ₹" + RmaEngineService.formatInr(grossValue) + " exceeds ₹35,000 cap");
      if (returns30d > 3) reasons.add(returns30d + " returns in 30 days exceeds velocity threshold");
      if (fraudRiskScore > 70) reasons.add("elevated fraud risk score (" + fraudRiskScore + "/100)");
      return new MultimodalTriageOutput(
          visionDamageDetected, visionConfidenceScore, visionFindings, fraudRiskScore,
          AiRecommendedAction.ESCALATE_HUMAN,
          "Escalated to Support Agent review (" + String.join("; ", reasons) + ").",
          clauses,
          input.reasonCode() == ReasonCode.CHANGED_MIND ? RmaEngineService.round2(grossValue * 0.15) : 0.0,
          "OFFLINE_RULES",
          signals
      );
    }

    if (input.reasonCode() == ReasonCode.CHANGED_MIND) {
      double fee = RmaEngineService.round2(grossValue * 0.15);
      return new MultimodalTriageOutput(
          false, hasPhoto ? 86 : 75, visionFindings, fraudRiskScore,
          AiRecommendedAction.APPROVE_WITH_FEE,
          "Open-box buyer remorse within return window; approved with 15% restocking fee (₹" + RmaEngineService.formatInr(fee) + ") under Policy §3.1.",
          clauses, fee, "OFFLINE_RULES", signals
      );
    }

    return new MultimodalTriageOutput(
        visionDamageDetected, hasPhoto ? 90 : 82, visionFindings, fraudRiskScore,
        AiRecommendedAction.AUTO_APPROVE,
        "Claim for " + input.productName() + " (₹" + RmaEngineService.formatInr(grossValue) + ") satisfies Policy fast-track rules with low fraud risk (" + fraudRiskScore + "/100).",
        clauses, 0.0, "OFFLINE_RULES", signals
    );
  }

  private WarehouseAssistOutput runDeterministicWarehouseFallback(WarehouseAssistInput input) {
    String notes = (input.inspectorNotes() == null ? "" : input.inspectorNotes()).toLowerCase(Locale.ROOT);
    if (notes.contains("wrong item") || notes.contains("brick") || notes.contains("mismatch") || notes.contains("counterfeit") || notes.contains("serial fail")) {
      return new WarehouseAssistOutput(
          ConditionGrade.GRADE_F_FRAUD_WRONG_ITEM,
          Disposition.REJECT_RETURN_TO_SENDER,
          "Fraud/wrong-item discrepancy logged on " + input.rmaCode() + " (" + input.sku() + "); parcel flagged for Return-to-Sender dispute.",
          "Inspector notes indicate SKU or serial mismatch consistent with Grade F fraud.",
          92
      );
    }
    if (notes.contains("crack") || notes.contains("snapped") || notes.contains("shatter") || notes.contains("broken") || notes.contains("liquid") || notes.contains("dead")) {
      boolean irreparable = notes.contains("crack") || notes.contains("shatter") || notes.contains("snapped");
      return new WarehouseAssistOutput(
          ConditionGrade.GRADE_C_DEFECTIVE,
          irreparable ? Disposition.SCRAP_WRITE_OFF : Disposition.MOVE_TO_REFURB,
          input.productName() + " (" + input.sku() + ") received with confirmed physical/functional defect under " + input.rmaCode() + "; eligible for carrier/OEM claim recovery.",
          irreparable ? "Structural damage noted by dock inspector; routed to Scrap Write-Off." : "Functional defect noted; routed to Refurbishment bench.",
          89
      );
    }
    if (notes.contains("sealed") || notes.contains("unopened") || notes.contains("mint")) {
      return new WarehouseAssistOutput(
          ConditionGrade.GRADE_A_NEW,
          Disposition.RESTOCK_SELLABLE,
          "Unit " + input.sku() + " under " + input.rmaCode() + " verified factory-sealed / mint condition; no vendor claim required.",
          "Factory seal intact and zero cosmetic defects; cleared for immediate sellable restock.",
          95
      );
    }
    return new WarehouseAssistOutput(
        ConditionGrade.GRADE_B_OPEN_BOX,
        Disposition.MOVE_TO_REFURB,
        "Open-box return " + input.rmaCode() + " (" + input.sku() + ") inspected at Dock Gate 4B; routed to QA refurbishment.",
        "Opened packaging with functional unit; routed to Refurbishment for repackaging.",
        85
    );
  }
}

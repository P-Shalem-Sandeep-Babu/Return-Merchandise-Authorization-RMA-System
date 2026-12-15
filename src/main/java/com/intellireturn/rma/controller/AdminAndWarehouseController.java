package com.intellireturn.rma.controller;

import com.intellireturn.rma.domain.RmaEnums.*;
import com.intellireturn.rma.domain.RmaExceptions.ApiException;
import com.intellireturn.rma.domain.RmaModels.*;
import com.intellireturn.rma.repository.MySqlRmaRepository;
import com.intellireturn.rma.security.JwtService.JwtPrincipal;
import com.intellireturn.rma.service.AiTriageService;
import com.intellireturn.rma.service.AiTriageService.WarehouseAssistInput;
import com.intellireturn.rma.service.RmaEngineService;
import java.io.IOException;
import java.time.Instant;
import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
public class AdminAndWarehouseController {
  private final MySqlRmaRepository repo;
  private final RmaEngineService engine;
  private final AiTriageService aiService;

  public AdminAndWarehouseController(
      MySqlRmaRepository repo,
      RmaEngineService engine,
      AiTriageService aiService
  ) {
    this.repo = repo;
    this.engine = engine;
    this.aiService = aiService;
  }

  @GetMapping("/api/admin/analytics")
  public AdminAnalytics getAnalytics() {
    return engine.computeAdminAnalytics(repo.getAllRmas());
  }

  @GetMapping("/api/admin/wallets")
  public Map<String, Object> getCustomerWallets() {
    List<CustomerWalletSummary> wallets = repo.getAllCustomerWallets();
    double totalBalance = RmaEngineService.round2(
        wallets.stream().mapToDouble(CustomerWalletSummary::storeCreditBalance).sum()
    );
    return Map.of(
        "totalBalance", totalBalance,
        "customerCount", wallets.size(),
        "wallets", wallets
    );
  }

  @GetMapping("/api/admin/products")
  public List<ShopProduct> getAdminCatalog() {
    return repo.getShopProducts();
  }

  @PostMapping("/api/admin/products")
  public ResponseEntity<ShopProduct> createAdminProduct(@RequestBody Map<String, Object> body) {
    String sku = String.valueOf(body.getOrDefault("sku", "")).trim();
    String name = String.valueOf(body.getOrDefault("name", "")).trim();
    String brand = String.valueOf(body.getOrDefault("brand", "IntelliReturn")).trim();
    String category = String.valueOf(body.getOrDefault("category", "Electronics")).trim();
    double price = Double.parseDouble(String.valueOf(body.getOrDefault("price", 0)));
    double mrp = Double.parseDouble(String.valueOf(body.getOrDefault("mrp", price)));
    int stock = Math.max(0, Integer.parseInt(String.valueOf(body.getOrDefault("stock", 10))));
    int returnWindowDays = Math.max(0, Integer.parseInt(String.valueOf(body.getOrDefault("returnWindowDays", 15))));
    boolean isReturnable = body.get("isReturnable") == null || Boolean.TRUE.equals(body.get("isReturnable"));
    String imageUrl = body.get("imageUrl") != null ? String.valueOf(body.get("imageUrl")).trim() : null;
    String description = String.valueOf(body.getOrDefault("description", "")).trim();

    if (sku.isBlank() || name.isBlank() || price <= 0) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Bad Request", "SKU, product name, and positive price are required.");
    }
    ShopProduct created = repo.createAdminProduct(
        sku, name, brand, category, price, Math.max(price, mrp), stock, returnWindowDays, isReturnable, imageUrl,
        description.isBlank() ? name + " — Enterprise verified product with AI return protection." : description
    );
    return ResponseEntity.status(HttpStatus.CREATED).body(created);
  }

  @PutMapping("/api/admin/products/{id}/stock")
  public ShopProduct adjustAdminProductStock(@PathVariable String id, @RequestBody Map<String, Object> body) {
    int deltaSellable = Integer.parseInt(String.valueOf(body.getOrDefault("deltaSellable", 0)));
    int deltaRefurb = Integer.parseInt(String.valueOf(body.getOrDefault("deltaRefurb", 0)));
    ShopProduct updated = repo.adjustProductStock(id, deltaSellable, deltaRefurb);
    if (updated == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "Product not found.");
    }
    return updated;
  }

  @GetMapping("/api/admin/rma/queue")
  public List<RmaRecord> getAdminQueue(@RequestParam(value = "filter", defaultValue = "ALL") String rawFilter) {
    String filter = rawFilter.trim().toUpperCase(Locale.ROOT);
    List<RmaRecord> list = repo.getAllRmas();
    if ("PENDING_REVIEW".equals(filter)) {
      list = list.stream().filter(r -> r.status == RmaStatus.PENDING_REVIEW).toList();
    } else if ("AI_AUTO_APPROVED".equals(filter)) {
      list = list.stream().filter(r -> r.status == RmaStatus.AI_AUTO_APPROVED).toList();
    } else if ("HIGH_RISK".equals(filter)) {
      list = list.stream().filter(r -> r.fraudRiskScore >= 70).toList();
    }
    for (RmaRecord r : list) {
      r.fraudSignals = engine.buildExplainableFraudSignals(r);
    }
    return list;
  }

  @GetMapping("/api/admin/rma/{id}")
  public RmaRecord getAdminRma(@PathVariable String id) {
    RmaRecord rma = repo.findRmaByIdOrCode(id);
    if (rma == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "RMA record not found.");
    }
    rma.fraudSignals = engine.buildExplainableFraudSignals(rma);
    return rma;
  }

  @PostMapping("/api/admin/rma/{id}/decide")
  public RmaRecord decideAdminRma(
      Authentication auth,
      @PathVariable String id,
      @RequestBody Map<String, Object> body
  ) {
    JwtPrincipal actor = (JwtPrincipal) auth.getPrincipal();
    RmaRecord rma = repo.findRmaByIdOrCode(id);
    if (rma == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "RMA record not found.");
    }

    RmaStatus decision;
    try {
      decision = RmaStatus.valueOf(String.valueOf(body.getOrDefault("decision", "")).toUpperCase(Locale.ROOT));
    } catch (IllegalArgumentException ex) {
      decision = null;
    }
    if (decision != RmaStatus.APPROVED && decision != RmaStatus.REJECTED) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Bad Request", "decision must be APPROVED or REJECTED.");
    }

    engine.assertValidTransition(rma.status, decision, null);

    ResolutionType resolution = rma.resolutionType;
    if (body.get("resolutionType") != null) {
      try {
        resolution = ResolutionType.valueOf(String.valueOf(body.get("resolutionType")).toUpperCase(Locale.ROOT));
      } catch (IllegalArgumentException ignored) {}
    }
    double gross = RmaEngineService.round2(rma.unitPrice * rma.quantity);
    double safeFee = rma.restockingFee;
    if (body.get("restockingFee") != null) {
      try {
        safeFee = RmaEngineService.round2(Math.max(0.0, Math.min(gross, Double.parseDouble(String.valueOf(body.get("restockingFee"))))));
      } catch (NumberFormatException ignored) {}
    }

    RmaStatus prev = rma.status;
    rma.status = decision;
    rma.resolutionType = resolution;
    rma.restockingFee = decision == RmaStatus.REJECTED ? 0.0 : safeFee;
    rma.refundAmount = decision == RmaStatus.REJECTED ? 0.0 : RmaEngineService.round2(Math.max(0.0, gross - safeFee));
    rma.updatedAt = Instant.now().toString();

    String remarks = String.valueOf(body.getOrDefault("remarks", "")).trim();
    AuditLogEntry log = new AuditLogEntry();
    log.id = "al-" + UUID.randomUUID().toString().substring(0, 8);
    log.fromStatus = prev;
    log.toStatus = decision;
    log.actorType = actor.role() == UserRole.ADMIN ? ActorType.ADMIN : ActorType.SUPPORT_AGENT;
    log.actorName = actor.fullName();
    log.remarks = !remarks.isBlank()
        ? remarks
        : (decision == RmaStatus.APPROVED
            ? "Approved (" + rma.resolutionType + ") with refund ₹" + RmaEngineService.formatInr(rma.refundAmount)
                + " and fee ₹" + RmaEngineService.formatInr(rma.restockingFee) + "."
            : "Return claim rejected by Support Agent.");
    log.timestamp = rma.updatedAt;
    rma.auditLogs.add(log);

    if (decision == RmaStatus.APPROVED
        && rma.resolutionType == ResolutionType.STORE_CREDIT
        && rma.refundAmount > 0
        && !rma.storeCreditCredited) {
      repo.adjustUserStoreCreditBalance(rma.customerId, rma.refundAmount);
      rma.storeCreditCredited = true;
    }

    repo.updateRmaAndAppendLogs(rma, List.of(log));
    repo.createNotification(
        rma.customerId,
        decision == RmaStatus.APPROVED ? "RMA Approved · " + rma.rmaCode : "RMA Rejected · " + rma.rmaCode,
        decision == RmaStatus.APPROVED
            ? "Support approved your return for " + rma.productName + ". Download your QR packing slip."
            : "Support rejected your return for " + rma.productName + ". Check audit remarks for details.",
        decision == RmaStatus.APPROVED ? "SUCCESS" : "WARN",
        "returns"
    );
    rma.fraudSignals = engine.buildExplainableFraudSignals(rma);
    return rma;
  }

  @GetMapping("/api/warehouse/rma")
  public List<Map<String, Object>> getWarehouseInbound() {
    Set<RmaStatus> inbound = Set.of(RmaStatus.APPROVED, RmaStatus.AI_AUTO_APPROVED, RmaStatus.IN_TRANSIT, RmaStatus.RECEIVED);
    return repo.getAllRmas().stream()
        .filter(r -> inbound.contains(r.status))
        .sorted((a, b) -> b.updatedAt.compareTo(a.updatedAt))
        .map(r -> Map.<String, Object>of(
            "id", r.id,
            "rmaCode", r.rmaCode,
            "productName", r.productName,
            "sku", r.sku,
            "status", r.status.name(),
            "customerName", r.customerName
        ))
        .toList();
  }

  @GetMapping("/api/warehouse/rma/{code}")
  public Map<String, Object> lookupWarehouseRma(@PathVariable String code) {
    RmaRecord rma = repo.findRmaByIdOrCode(code);
    if (rma == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "No RMA found matching barcode or code \"" + code + "\".");
    }
    InventoryRecord inv = repo.getInventoryBySku(rma.sku, rma.productName);
    return Map.of("rma", rma, "inventory", inv);
  }

  @PostMapping("/api/warehouse/rma/{id}/receive")
  public RmaRecord receivePackage(Authentication auth, @PathVariable String id) {
    JwtPrincipal wh = (JwtPrincipal) auth.getPrincipal();
    RmaRecord rma = repo.findRmaByIdOrCode(id);
    if (rma == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "RMA not found.");
    }
    engine.assertValidTransition(rma.status, RmaStatus.RECEIVED,
        "Package cannot be checked in from status " + rma.status + ".");

    RmaStatus prev = rma.status;
    rma.status = RmaStatus.RECEIVED;
    rma.updatedAt = Instant.now().toString();

    AuditLogEntry log = new AuditLogEntry();
    log.id = "al-" + UUID.randomUUID().toString().substring(0, 8);
    log.fromStatus = prev;
    log.toStatus = RmaStatus.RECEIVED;
    log.actorType = ActorType.WAREHOUSE_OPS;
    log.actorName = wh.fullName();
    log.remarks = "Physical package barcode scanned at Gate 4B Receiving Dock.";
    log.timestamp = rma.updatedAt;
    rma.auditLogs.add(log);

    repo.updateRmaAndAppendLogs(rma, List.of(log));
    return rma;
  }

  @PostMapping(value = "/api/warehouse/rma/{id}/ai-assist", consumes = MediaType.APPLICATION_JSON_VALUE)
  public Map<String, Object> warehouseAiAssistJson(@PathVariable String id, @RequestBody Map<String, String> body) {
    return runWarehouseAssistInternal(id, body.getOrDefault("inspectorNotes", ""), null, null);
  }

  @PostMapping(value = "/api/warehouse/rma/{id}/ai-assist", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
  public Map<String, Object> warehouseAiAssistMultipart(
      @PathVariable String id,
      @RequestParam("inspectorNotes") String inspectorNotes,
      @RequestParam(value = "unboxingImage", required = false) MultipartFile unboxingImage
  ) throws IOException {
    byte[] bytes = (unboxingImage != null && !unboxingImage.isEmpty()) ? unboxingImage.getBytes() : null;
    String mime = unboxingImage != null ? unboxingImage.getContentType() : null;
    return runWarehouseAssistInternal(id, inspectorNotes, bytes, mime);
  }

  private Map<String, Object> runWarehouseAssistInternal(String id, String rawNotes, byte[] imgBytes, String mime) {
    RmaRecord rma = repo.findRmaByIdOrCode(id);
    if (rma == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "RMA not found.");
    }
    String notes = rawNotes == null ? "" : rawNotes.trim();
    if (notes.isBlank()) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Bad Request",
          "Please enter physical inspection notes before requesting Warehouse AI Co-Pilot assistance.");
    }
    String unboxingUrl = null;
    if (imgBytes != null) {
      try {
        unboxingUrl = repo.saveProofImage(imgBytes, mime);
      } catch (IOException ex) {
        throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "Upload Error", ex.getMessage());
      }
    }

    var suggestion = aiService.runWarehouseAiAssist(new WarehouseAssistInput(
        rma.rmaCode, rma.productName, rma.sku, rma.reasonCode,
        rma.customerNotes, rma.visionFindings, notes, imgBytes, mime
    ));
    Map<String, Object> res = new LinkedHashMap<>();
    res.put("suggestedConditionGrade", suggestion.suggestedConditionGrade().name());
    res.put("suggestedDisposition", suggestion.suggestedDisposition().name());
    res.put("vendorClaimSummary", suggestion.vendorClaimSummary());
    res.put("reasoning", suggestion.reasoning());
    res.put("confidence", suggestion.confidence());
    if (unboxingUrl != null) res.put("unboxingImageUrl", unboxingUrl);
    return res;
  }

  @PostMapping("/api/warehouse/rma/{id}/inspect")
  public Map<String, Object> completeInspection(
      Authentication auth,
      @PathVariable String id,
      @RequestBody Map<String, Object> body
  ) {
    JwtPrincipal wh = (JwtPrincipal) auth.getPrincipal();
    RmaRecord rma = repo.findRmaByIdOrCode(id);
    if (rma == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "RMA not found.");
    }

    ConditionGrade grade;
    Disposition disposition;
    try {
      grade = ConditionGrade.valueOf(String.valueOf(body.getOrDefault("conditionGrade", "")).toUpperCase(Locale.ROOT));
    } catch (IllegalArgumentException ex) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Bad Request", "Valid conditionGrade is required.");
    }
    try {
      disposition = Disposition.valueOf(String.valueOf(body.getOrDefault("disposition", "")).toUpperCase(Locale.ROOT));
    } catch (IllegalArgumentException ex) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Bad Request", "Valid disposition is required.");
    }

    engine.assertValidTransition(rma.status, RmaStatus.RESOLVED,
        "Package must be checked in (RECEIVED) at Dock before completing inspection.");

    InventoryRecord inv = repo.getInventoryBySku(rma.sku, rma.productName);
    InventoryDelta delta = engine.applyAtomicInventoryUpdate(inv, disposition, rma.quantity);
    InventoryRecord updatedInv = repo.updateInventoryBySku(rma.sku, inv);

    RmaStatus prev = rma.status;
    String nowIso = Instant.now().toString();
    String notes = String.valueOf(body.getOrDefault("inspectorNotes", "")).trim();
    boolean serialOk = Boolean.TRUE.equals(body.get("serialNumberVerified"));
    String vendorClaim = String.valueOf(body.getOrDefault("vendorClaimSummary", "")).trim();
    String unboxingUrl = String.valueOf(body.getOrDefault("unboxingImageUrl", "")).trim();

    rma.status = RmaStatus.RESOLVED;
    rma.updatedAt = nowIso;
    WarehouseInspectionRecord wi = new WarehouseInspectionRecord();
    wi.inspectorName = wh.fullName();
    wi.inspectorNotes = notes.isBlank() ? "Inspection completed at Dock Gate 4B." : notes;
    wi.conditionGrade = grade;
    wi.serialNumberVerified = serialOk;
    wi.disposition = disposition;
    wi.vendorClaimSummary = vendorClaim.isBlank() ? null : vendorClaim;
    wi.unboxingImageUrl = unboxingUrl.isBlank() ? null : unboxingUrl;
    wi.inspectedAt = nowIso;
    wi.inventoryDelta = delta;
    rma.warehouseInspection = wi;

    String exchangeNote = null;
    if (rma.resolutionType == ResolutionType.REPLACEMENT) {
      exchangeNote = repo.dispatchReplacementUnit(
          rma.productId,
          rma.exchangeVariant != null ? rma.exchangeVariant : rma.variantName,
          rma.quantity
      );
    }

    AuditLogEntry log1 = new AuditLogEntry();
    log1.id = "al-" + UUID.randomUUID().toString().substring(0, 8);
    log1.fromStatus = prev;
    log1.toStatus = RmaStatus.INSPECTED;
    log1.actorType = ActorType.WAREHOUSE_OPS;
    log1.actorName = wh.fullName();
    log1.remarks = "Physical inspection completed: " + grade + ", Serial Verified: " + (serialOk ? "YES" : "NO") + ".";
    log1.timestamp = nowIso;

    AuditLogEntry log2 = new AuditLogEntry();
    log2.id = "al-" + UUID.randomUUID().toString().substring(0, 8);
    log2.fromStatus = RmaStatus.INSPECTED;
    log2.toStatus = RmaStatus.RESOLVED;
    log2.actorType = ActorType.WAREHOUSE_OPS;
    log2.actorName = wh.fullName();
    log2.remarks = "Disposition " + disposition + " committed atomically (" + delta.label + ")."
        + (exchangeNote != null ? " " + exchangeNote + "." : "");
    log2.timestamp = nowIso;
    rma.auditLogs.addAll(List.of(log1, log2));

    if (rma.resolutionType == ResolutionType.STORE_CREDIT && rma.refundAmount > 0 && !rma.storeCreditCredited) {
      repo.adjustUserStoreCreditBalance(rma.customerId, rma.refundAmount);
      rma.storeCreditCredited = true;
    }

    repo.updateRmaAndAppendLogs(rma, List.of(log1, log2));
    repo.createNotification(
        rma.customerId,
        "Return Resolved · " + rma.rmaCode,
        "Warehouse inspection completed (" + grade + "). "
            + (rma.resolutionType == ResolutionType.STORE_CREDIT
                ? "₹" + RmaEngineService.formatInr(rma.refundAmount) + " credited to your Store Credit Wallet."
                : rma.resolutionType == ResolutionType.REPLACEMENT
                    ? "Replacement unit dispatched."
                    : "Refund of ₹" + RmaEngineService.formatInr(rma.refundAmount) + " settled."),
        "SUCCESS",
        rma.resolutionType == ResolutionType.STORE_CREDIT ? "wallet" : "returns"
    );
    rma.fraudSignals = engine.buildExplainableFraudSignals(rma);

    return Map.of(
        "rma", rma,
        "inventoryDelta", delta,
        "updatedInventory", updatedInv
    );
  }
}

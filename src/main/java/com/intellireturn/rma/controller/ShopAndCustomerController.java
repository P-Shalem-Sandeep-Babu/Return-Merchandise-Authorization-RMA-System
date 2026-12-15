package com.intellireturn.rma.controller;

import com.intellireturn.rma.domain.RmaEnums.*;
import com.intellireturn.rma.domain.RmaExceptions.ApiException;
import com.intellireturn.rma.domain.RmaModels.*;
import com.intellireturn.rma.repository.MySqlRmaRepository;
import com.intellireturn.rma.repository.MySqlRmaRepository.CheckoutItemRequest;
import com.intellireturn.rma.security.JwtService.JwtPrincipal;
import com.intellireturn.rma.service.AiTriageService;
import com.intellireturn.rma.service.AiTriageService.MultimodalTriageInput;
import com.intellireturn.rma.service.PdfSlipService;
import com.intellireturn.rma.service.RmaEngineService;
import java.io.IOException;
import java.time.Instant;
import java.util.*;
import org.springframework.http.*;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
public class ShopAndCustomerController {
  private final MySqlRmaRepository repo;
  private final RmaEngineService engine;
  private final AiTriageService aiService;
  private final PdfSlipService pdfService;

  public ShopAndCustomerController(
      MySqlRmaRepository repo,
      RmaEngineService engine,
      AiTriageService aiService,
      PdfSlipService pdfService
  ) {
    this.repo = repo;
    this.engine = engine;
    this.aiService = aiService;
    this.pdfService = pdfService;
  }

  @GetMapping("/api/shop/products")
  public List<ShopProduct> getShopProducts() {
    return repo.getShopProducts();
  }

  @GetMapping("/api/shop/products/{id}/reviews")
  public Map<String, Object> getProductReviews(@PathVariable String id) {
    List<ProductReview> reviews = repo.getProductReviews(id);
    double avg = reviews.isEmpty()
        ? 0.0
        : RmaEngineService.round2(reviews.stream().mapToInt(ProductReview::rating).average().orElse(0.0));
    return Map.of(
        "averageRating", avg,
        "totalReviews", reviews.size(),
        "reviews", reviews
    );
  }

  @PostMapping("/api/customer/products/{id}/reviews")
  public ResponseEntity<ProductReview> postProductReview(
      Authentication auth,
      @PathVariable String id,
      @RequestBody Map<String, Object> body
  ) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    int rating = Integer.parseInt(String.valueOf(body.getOrDefault("rating", 5)));
    String title = String.valueOf(body.getOrDefault("title", "")).trim();
    String comment = String.valueOf(body.getOrDefault("comment", "")).trim();
    if (title.isBlank() || comment.isBlank()) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Bad Request", "Review headline and comment are required.");
    }
    ProductReview created = repo.addProductReview(id, customer.sub(), customer.fullName(), rating, title, comment);
    return ResponseEntity.status(HttpStatus.CREATED).body(created);
  }

  @PostMapping("/api/shop/promo/validate")
  public Map<String, Object> validatePromo(@RequestBody Map<String, Object> body) {
    String code = String.valueOf(body.getOrDefault("code", "")).trim().toUpperCase(Locale.ROOT);
    double subtotal = Math.max(0.0, Double.parseDouble(String.valueOf(body.getOrDefault("subtotal", 0))));
    PromoResult res = evaluatePromoCode(code, subtotal);
    if (!res.valid()) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Invalid Promo Code", res.message());
    }
    return Map.of(
        "valid", true,
        "code", res.code(),
        "discount", res.discount(),
        "label", res.message()
    );
  }

  private record PromoResult(boolean valid, String code, double discount, String message) {}

  private PromoResult evaluatePromoCode(String rawCode, double subtotal) {
    if (rawCode == null || rawCode.isBlank()) {
      return new PromoResult(false, "", 0.0, "Enter a promo code.");
    }
    String code = rawCode.trim().toUpperCase(Locale.ROOT);
    return switch (code) {
      case "INTELLI10" -> new PromoResult(true, code,
          RmaEngineService.round2(Math.min(2500.0, subtotal * 0.10)),
          "10% Instant Discount (up to ₹2,500)");
      case "HDFC10" -> new PromoResult(true, code,
          RmaEngineService.round2(Math.min(3000.0, subtotal * 0.10)),
          "10% HDFC Bank Instant Offer (up to ₹3,000)");
      case "FIRST500" -> subtotal >= 3000
          ? new PromoResult(true, code, 500.0, "Flat ₹500 Off on orders ₹3,000+")
          : new PromoResult(false, code, 0.0, "FIRST500 requires minimum order of ₹3,000.");
      case "SAVE1000" -> subtotal >= 20000
          ? new PromoResult(true, code, 1000.0, "Flat ₹1,000 Off on orders ₹20,000+")
          : new PromoResult(false, code, 0.0, "SAVE1000 requires minimum order of ₹20,000.");
      default -> new PromoResult(false, code, 0.0, "Unknown promo code \"" + code + "\". Try INTELLI10, FIRST500, or SAVE1000.");
    };
  }

  @GetMapping("/api/customer/wallet")
  public Map<String, Object> getWallet(Authentication auth) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    double balance = repo.getUserStoreCreditBalance(customer.sub());

    List<Map<String, Object>> ledger = new ArrayList<>();
    for (RmaRecord r : repo.getRmasByCustomerId(customer.sub())) {
      if (r.resolutionType == ResolutionType.STORE_CREDIT && r.storeCreditCredited && r.refundAmount > 0) {
        ledger.add(Map.of(
            "type", "CREDIT",
            "title", "Store Credit +10% Bonus · " + r.rmaCode,
            "subtitle", r.productName,
            "amount", r.refundAmount,
            "date", r.updatedAt
        ));
      }
    }
    for (OrderRecord o : repo.getOrdersByCustomerId(customer.sub())) {
      if (o.storeCreditApplied != null && o.storeCreditApplied > 0) {
        ledger.add(Map.of(
            "type", "DEBIT",
            "title", "Redeemed on Order · " + o.orderNumber,
            "subtitle", o.paymentMethod != null ? o.paymentMethod : "Storefront Checkout",
            "amount", o.storeCreditApplied,
            "date", o.deliveredDate
        ));
      }
    }
    ledger.sort((a, b) -> String.valueOf(b.get("date")).compareTo(String.valueOf(a.get("date"))));

    return Map.of(
        "storeCreditBalance", balance,
        "transactions", ledger
    );
  }

  @SuppressWarnings("unchecked")
  @PostMapping("/api/customer/orders")
  public ResponseEntity<OrderRecord> placeOrder(Authentication auth, @RequestBody Map<String, Object> body) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    List<Map<String, Object>> rawItems = new ArrayList<>();
    if (body.get("items") instanceof List<?> list) {
      for (Object o : list) {
        if (o instanceof Map<?, ?> m) rawItems.add((Map<String, Object>) m);
      }
    } else if (body.get("productId") != null) {
      rawItems.add(Map.of(
          "productId", body.get("productId"),
          "variantId", body.getOrDefault("variantId", ""),
          "quantity", body.getOrDefault("quantity", 1)
      ));
    }

    List<CheckoutItemRequest> items = new ArrayList<>();
    for (Map<String, Object> m : rawItems) {
      String pid = String.valueOf(m.getOrDefault("productId", "")).trim();
      if (pid.isBlank()) continue;
      Object vidObj = m.get("variantId");
      String vid = vidObj != null && !String.valueOf(vidObj).isBlank() ? String.valueOf(vidObj).trim() : null;
      int qty = Math.max(1, Integer.parseInt(String.valueOf(m.getOrDefault("quantity", 1))));
      items.add(new CheckoutItemRequest(pid, vid, qty));
    }
    if (items.isEmpty()) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Bad Request", "Select at least one product to place an order.");
    }

    boolean applyStoreCredit = Boolean.TRUE.equals(body.get("applyStoreCredit"));
    String rawPromo = body.get("promoCode") != null ? String.valueOf(body.get("promoCode")).trim() : "";
    String paymentMethod = body.get("paymentMethod") != null && !String.valueOf(body.get("paymentMethod")).isBlank()
        ? String.valueOf(body.get("paymentMethod")).trim()
        : "UPI / Instant Pay";
    String emiPlan = body.get("emiPlan") != null && !String.valueOf(body.get("emiPlan")).isBlank()
        ? String.valueOf(body.get("emiPlan")).trim()
        : null;
    String deliveryAddress = body.get("deliveryAddress") != null && !String.valueOf(body.get("deliveryAddress")).isBlank()
        ? String.valueOf(body.get("deliveryAddress")).trim()
        : "Flat 208, Whitefield Main Rd, Bengaluru 560066";

    OrderRecord created = repo.createCustomerOrder(customer.sub(), items);
    PromoResult promo = rawPromo.isBlank() ? new PromoResult(false, "", 0.0, "") : evaluatePromoCode(rawPromo, created.totalAmount);
    double promoDiscount = promo.valid() ? Math.min(created.totalAmount, promo.discount()) : 0.0;
    double afterPromo = RmaEngineService.round2(Math.max(0.0, created.totalAmount - promoDiscount));

    double walletBalance = repo.getUserStoreCreditBalance(customer.sub());
    double storeCreditApplied = 0.0;
    double remainingStoreCredit = walletBalance;
    if (applyStoreCredit && walletBalance > 0 && afterPromo > 0) {
      storeCreditApplied = RmaEngineService.round2(Math.min(walletBalance, afterPromo));
      remainingStoreCredit = repo.adjustUserStoreCreditBalance(customer.sub(), -storeCreditApplied);
    }

    double netPayable = RmaEngineService.round2(Math.max(0.0, afterPromo - storeCreditApplied));
    if (netPayable == 0.0 && storeCreditApplied > 0) {
      paymentMethod = "IntelliReturn Wallet";
      emiPlan = null;
    }
    String savedPromo = promo.valid() ? promo.code() : null;
    repo.updateOrderCheckoutMeta(created.id, paymentMethod, emiPlan, deliveryAddress, storeCreditApplied, netPayable, savedPromo, promoDiscount);

    created.paymentMethod = paymentMethod;
    created.emiPlan = emiPlan;
    created.deliveryAddress = deliveryAddress;
    created.promoCode = savedPromo;
    created.promoDiscount = promoDiscount;
    created.storeCreditApplied = storeCreditApplied;
    created.netPayable = netPayable;
    created.remainingStoreCredit = remainingStoreCredit;
    enrichOrderEligibility(created);
    repo.createNotification(
        customer.sub(),
        "Order Confirmed · " + created.orderNumber,
        "Order placed via " + paymentMethod + " (₹" + RmaEngineService.formatInr(netPayable) + "). Track delivery in My Orders.",
        "SUCCESS",
        "orders"
    );
    return ResponseEntity.status(HttpStatus.CREATED).body(created);
  }

  @GetMapping("/api/customer/orders")
  public List<OrderRecord> getCustomerOrders(Authentication auth) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    List<OrderRecord> orders = repo.getOrdersByCustomerId(customer.sub());
    orders.forEach(this::enrichOrderEligibility);
    return orders;
  }

  @PostMapping("/api/customer/orders/{id}/advance-delivery")
  public OrderRecord advanceOrderDelivery(
      Authentication auth,
      @PathVariable String id,
      @RequestBody(required = false) Map<String, Object> body
  ) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    boolean deliverImmediately = body != null && Boolean.TRUE.equals(body.get("deliverImmediately"));
    OrderRecord updated = repo.advanceOrderDelivery(id, customer.sub(), deliverImmediately);
    if (updated == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "Order not found for your account.");
    }
    enrichOrderEligibility(updated);
    if ("DELIVERED".equals(updated.status)) {
      repo.createNotification(
          customer.sub(),
          "Order Delivered · " + updated.orderNumber,
          "Your order has been delivered! 15-30 day AI return & exchange protection is now active.",
          "SUCCESS",
          "orders"
      );
    }
    return updated;
  }

  @GetMapping(value = "/api/customer/orders/{id}/invoice", produces = MediaType.APPLICATION_PDF_VALUE)
  public ResponseEntity<byte[]> downloadOrderGstInvoice(Authentication auth, @PathVariable String id) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    OrderRecord order = repo.findOrderForCustomer(id, customer.sub());
    if (order == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "Order not found for your account.");
    }
    UserRecord user = repo.findUserById(customer.sub());
    byte[] pdf = pdfService.generateGstTaxInvoicePdf(order, user);
    HttpHeaders headers = new HttpHeaders();
    headers.setContentType(MediaType.APPLICATION_PDF);
    headers.setContentDisposition(ContentDisposition.attachment().filename("GST-Invoice-" + order.orderNumber + ".pdf").build());
    return new ResponseEntity<>(pdf, headers, HttpStatus.OK);
  }

  @GetMapping("/api/customer/addresses")
  public List<UserAddress> getCustomerAddresses(Authentication auth) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    return repo.getUserAddresses(customer.sub());
  }

  @PostMapping("/api/customer/addresses")
  public ResponseEntity<UserAddress> addCustomerAddress(Authentication auth, @RequestBody Map<String, Object> body) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    String label = String.valueOf(body.getOrDefault("label", "Home")).trim();
    String recipientName = String.valueOf(body.getOrDefault("recipientName", customer.fullName())).trim();
    String phone = String.valueOf(body.getOrDefault("phone", "+91 98450 00000")).trim();
    String addressLine = String.valueOf(body.getOrDefault("addressLine", "")).trim();
    String city = String.valueOf(body.getOrDefault("city", "")).trim();
    String stateName = String.valueOf(body.getOrDefault("stateName", "")).trim();
    String pincode = String.valueOf(body.getOrDefault("pincode", "")).trim();
    boolean isDefault = Boolean.TRUE.equals(body.get("isDefault"));

    if (addressLine.isBlank() || city.isBlank() || !pincode.matches("^\\d{6}$")) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Bad Request",
          "Address line, city, and a valid 6-digit pincode are required.");
    }
    UserAddress created = repo.addUserAddress(
        customer.sub(),
        label.isBlank() ? "Home" : label,
        recipientName.isBlank() ? customer.fullName() : recipientName,
        phone.isBlank() ? "+91 98450 00000" : phone,
        addressLine,
        city,
        stateName.isBlank() ? "Karnataka" : stateName,
        pincode,
        isDefault
    );
    return ResponseEntity.status(HttpStatus.CREATED).body(created);
  }

  @PutMapping("/api/customer/addresses/{id}/default")
  public List<UserAddress> setDefaultAddress(Authentication auth, @PathVariable String id) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    return repo.setDefaultUserAddress(customer.sub(), id);
  }

  @DeleteMapping("/api/customer/addresses/{id}")
  public List<UserAddress> deleteAddress(Authentication auth, @PathVariable String id) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    return repo.deleteUserAddress(customer.sub(), id);
  }

  @GetMapping("/api/customer/rma")
  public List<RmaRecord> getCustomerRmas(Authentication auth) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    List<RmaRecord> rmas = repo.getRmasByCustomerId(customer.sub());
    for (RmaRecord r : rmas) {
      r.fraudSignals = engine.buildExplainableFraudSignals(r);
    }
    return rmas;
  }

  @PostMapping("/api/customer/rma/simulate")
  public Map<String, Object> simulateRma(Authentication auth, @RequestBody Map<String, Object> body) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    String orderId = String.valueOf(body.getOrDefault("orderId", "")).trim();
    String orderItemId = String.valueOf(body.getOrDefault("orderItemId", "")).trim();
    int quantity = Math.max(1, Integer.parseInt(String.valueOf(body.getOrDefault("quantity", 1))));
    ReasonCode reasonCode = parseEnum(ReasonCode.class, body.get("reasonCode"), ReasonCode.CHANGED_MIND);
    ResolutionType preferredRes = parseNullableEnum(ResolutionType.class, body.get("preferredResolution"));

    OrderRecord order = repo.findOrderForCustomer(orderId, customer.sub());
    if (order == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "Order not found for your account.");
    }
    OrderItemRecord item = order.orderItems.stream()
        .filter(i -> i.id.equals(orderItemId))
        .findFirst()
        .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Not Found", "Order item not found."));

    boolean isDelivered = isOrderDelivered(order);
    EligibilityResult elig = isDelivered
        ? engine.evaluateItemEligibility(item, order.deliveredDate)
        : new EligibilityResult(false, "Awaiting Delivery",
            "Return unlocks once order is DELIVERED (current: " + order.status + ").",
            Math.max(0, item.quantityPurchased - item.quantityReturned), 0);
    FinancialBreakdown financials = engine.calculateFinancials(item.unitPrice, quantity, reasonCode, null, preferredRes);
    int[] stats = repo.getCustomerReturnStats(customer.sub());
    boolean velocityEscalation = stats[0] > 3 || stats[1] > 70;
    boolean highValueEscalation = financials.grossAmount() > 35000;

    return Map.of(
        "eligible", elig.eligible(),
        "eligibility", elig,
        "financials", financials,
        "predictedPath", !elig.eligible()
            ? "BLOCKED_INELIGIBLE"
            : (velocityEscalation || highValueEscalation) ? "PENDING_REVIEW" : "AI_AUTO_APPROVED",
        "velocityBlocked", velocityEscalation,
        "highValueEscalation", highValueEscalation
    );
  }

  @PostMapping(value = "/api/customer/rma", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
  public ResponseEntity<RmaRecord> createRma(
      Authentication auth,
      @RequestParam("orderId") String orderId,
      @RequestParam("orderItemId") String orderItemId,
      @RequestParam(value = "quantity", defaultValue = "1") int rawQuantity,
      @RequestParam("reasonCode") String rawReasonCode,
      @RequestParam(value = "preferredResolution", required = false) String rawPreferredResolution,
      @RequestParam(value = "exchangeVariant", required = false) String rawExchangeVariant,
      @RequestParam(value = "customerNotes", defaultValue = "") String customerNotes,
      @RequestParam(value = "proofImage", required = false) MultipartFile proofImage
  ) throws IOException {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    int quantity = Math.max(1, rawQuantity);
    ReasonCode reasonCode = parseEnum(ReasonCode.class, rawReasonCode, null);
    if (reasonCode == null) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Bad Request", "Valid reasonCode is required.");
    }
    ResolutionType preferredResolution = parseNullableEnum(ResolutionType.class, rawPreferredResolution);
    String exchangeVariant = rawExchangeVariant != null && !rawExchangeVariant.isBlank() ? rawExchangeVariant.trim() : null;

    OrderRecord order = repo.findOrderForCustomer(orderId.trim(), customer.sub());
    if (order == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "Order not found for your account.");
    }
    OrderItemRecord item = order.orderItems.stream()
        .filter(i -> i.id.equals(orderItemId.trim()))
        .findFirst()
        .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Not Found", "Order item not found."));

    if (!isOrderDelivered(order)) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Order Not Delivered Yet",
          "Returns can only be initiated after delivery (current order status: " + order.status + ").");
    }
    EligibilityResult elig = engine.evaluateItemEligibility(item, order.deliveredDate);
    if (!elig.eligible()) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Policy Eligibility Rejected", elig.reason());
    }
    if (quantity > elig.remainingQuantity()) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Bad Request",
          "Requested return quantity (" + quantity + ") exceeds remaining returnable quantity (" + elig.remainingQuantity() + ").");
    }

    byte[] imgBytes = (proofImage != null && !proofImage.isEmpty()) ? proofImage.getBytes() : null;
    String imgMime = proofImage != null ? proofImage.getContentType() : null;
    String proofImageUrl = imgBytes != null ? repo.saveProofImage(imgBytes, imgMime) : null;

    int[] stats = repo.getCustomerReturnStats(customer.sub());
    var triage = aiService.runMultimodalRmaTriage(new MultimodalTriageInput(
        item.productName, item.sku, item.category, item.unitPrice, quantity,
        reasonCode, customerNotes.trim(), stats[0], stats[1], imgBytes, imgMime
    ));

    boolean isRetention = preferredResolution == ResolutionType.STORE_CREDIT || preferredResolution == ResolutionType.REPLACEMENT;
    FinancialBreakdown financials = engine.calculateFinancials(
        item.unitPrice, quantity, reasonCode,
        isRetention ? null : triage.suggestedRestockingFee(),
        preferredResolution
    );

    boolean velocityEscalation = stats[0] > 3 || stats[1] > 70;
    boolean qualifiesAutoApprove = !velocityEscalation
        && (triage.aiRecommendedAction() == AiRecommendedAction.AUTO_APPROVE
            || triage.aiRecommendedAction() == AiRecommendedAction.APPROVE_WITH_FEE)
        && financials.grossAmount() <= 35000
        && triage.fraudRiskScore() < 55;

    RmaStatus nextStatus = qualifiesAutoApprove ? RmaStatus.AI_AUTO_APPROVED : RmaStatus.PENDING_REVIEW;
    String[] codeAlloc = repo.allocateNextRmaCode();
    String nowIso = Instant.now().toString();

    RmaRecord rma = new RmaRecord();
    rma.id = codeAlloc[1];
    rma.rmaCode = codeAlloc[2];
    rma.orderId = order.id;
    rma.orderNumber = order.orderNumber;
    rma.orderItemId = item.id;
    rma.customerId = customer.sub();
    rma.customerName = customer.fullName();
    rma.customerEmail = customer.email();
    rma.productId = item.productId;
    rma.productName = item.productName;
    rma.sku = item.sku;
    rma.category = item.category;
    rma.quantity = quantity;
    rma.unitPrice = item.unitPrice;
    rma.refundAmount = financials.refundAmount();
    rma.restockingFee = financials.restockingFee();
    rma.status = nextStatus;
    rma.reasonCode = reasonCode;
    rma.customerNotes = customerNotes.isBlank() ? "Customer submitted return via portal." : customerNotes.trim();
    rma.proofImageUrl = proofImageUrl;
    rma.referenceImageUrl = item.referenceImageUrl;
    rma.variantName = item.variantName;
    rma.exchangeVariant = financials.resolutionType() == ResolutionType.REPLACEMENT ? exchangeVariant : null;
    rma.trackingNumber = "TRK-DLV-" + codeAlloc[0] + "91";
    rma.aiRecommendedAction = triage.aiRecommendedAction();
    rma.aiReasoningSummary = triage.aiReasoningSummary();
    rma.visionDamageDetected = triage.visionDamageDetected();
    rma.visionConfidenceScore = triage.visionConfidenceScore();
    rma.visionFindings = triage.visionFindings();
    rma.fraudRiskScore = triage.fraudRiskScore();
    rma.fraudSignals = new ArrayList<>(triage.fraudSignals());
    rma.citedPolicyClauses = new ArrayList<>(triage.citedPolicyClauses());
    rma.resolutionType = financials.resolutionType();
    rma.createdAt = nowIso;
    rma.updatedAt = nowIso;

    AuditLogEntry log1 = new AuditLogEntry();
    log1.id = "al-" + UUID.randomUUID().toString().substring(0, 8);
    log1.fromStatus = null;
    log1.toStatus = RmaStatus.REQUESTED;
    log1.actorType = ActorType.CUSTOMER;
    log1.actorName = customer.fullName();
    log1.remarks = "Submitted " + (financials.resolutionType() == ResolutionType.REPLACEMENT ? "exchange" : "return")
        + " request (" + reasonCode + ") for qty " + quantity + ".";
    log1.timestamp = nowIso;

    AuditLogEntry log2 = new AuditLogEntry();
    log2.id = "al-" + UUID.randomUUID().toString().substring(0, 8);
    log2.fromStatus = RmaStatus.REQUESTED;
    log2.toStatus = nextStatus;
    log2.actorType = ActorType.SYSTEM_AI;
    log2.actorName = "IntelliReturn Multimodal Triage (Gemini 2.5 Flash)";
    log2.remarks = triage.aiRecommendedAction() + " — Vision confidence " + triage.visionConfidenceScore()
        + "%, Fraud risk " + triage.fraudRiskScore() + "/100.";
    log2.timestamp = nowIso;
    rma.auditLogs = new ArrayList<>(List.of(log1, log2));

    if (nextStatus == RmaStatus.AI_AUTO_APPROVED
        && financials.resolutionType() == ResolutionType.STORE_CREDIT
        && rma.refundAmount > 0
        && !rma.storeCreditCredited) {
      repo.adjustUserStoreCreditBalance(customer.sub(), rma.refundAmount);
      rma.storeCreditCredited = true;
    }

    repo.incrementOrderItemReturned(item.id, quantity);
    repo.createRma(rma);
    repo.updateUserFraudRiskScore(customer.sub(), Math.round((stats[1] + triage.fraudRiskScore()) / 2.0f));

    if (nextStatus == RmaStatus.AI_AUTO_APPROVED) {
      repo.createNotification(
          customer.sub(),
          "AI Auto-Approved · " + rma.rmaCode,
          "Gemini 2.5 Flash approved your return for " + rma.productName + ". Download your QR packing slip.",
          "SUCCESS",
          "returns"
      );
    } else {
      repo.createNotification(
          customer.sub(),
          "Return Under Review · " + rma.rmaCode,
          "Your claim for " + rma.productName + " was routed to Support Operations for verification.",
          "INFO",
          "returns"
      );
      repo.notifyRole(
          UserRole.SUPPORT_AGENT,
          "New Claim Pending Review · " + rma.rmaCode,
          customer.fullName() + " submitted " + rma.productName + " (Fraud Risk " + rma.fraudRiskScore + "/100).",
          rma.fraudRiskScore >= 70 ? "WARN" : "INFO",
          "queue"
      );
    }

    return ResponseEntity.status(HttpStatus.CREATED).body(rma);
  }

  @GetMapping("/api/customer/rma/{id}/slip")
  public ResponseEntity<byte[]> downloadSlip(Authentication auth, @PathVariable String id) {
    JwtPrincipal user = (JwtPrincipal) auth.getPrincipal();
    RmaRecord rma = repo.findRmaByIdOrCode(id);
    if (rma == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "RMA not found.");
    }
    if (user.role() == UserRole.CUSTOMER && !rma.customerId.equals(user.sub())) {
      throw new ApiException(HttpStatus.FORBIDDEN, "Forbidden", "You cannot access another customer packing slip.");
    }
    byte[] pdf = pdfService.generateRmaPackingSlipPdf(rma);
    return ResponseEntity.ok()
        .contentType(MediaType.APPLICATION_PDF)
        .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + rma.rmaCode + "-packing-slip.pdf\"")
        .body(pdf);
  }

  @PostMapping("/api/customer/rma/{id}/ship")
  public RmaRecord markShipped(
      Authentication auth,
      @PathVariable String id,
      @RequestBody(required = false) Map<String, String> body
  ) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    RmaRecord rma = repo.findRmaByIdOrCode(id);
    if (rma == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "RMA not found.");
    }
    if (!rma.customerId.equals(customer.sub())) {
      throw new ApiException(HttpStatus.FORBIDDEN, "Forbidden", "You cannot ship another customer RMA.");
    }

    engine.assertValidTransition(rma.status, RmaStatus.IN_TRANSIT,
        "Only APPROVED or AI_AUTO_APPROVED RMAs can be marked as shipped (IN_TRANSIT).");

    RmaStatus prev = rma.status;
    String tracking = body != null ? body.getOrDefault("trackingNumber", "").trim() : "";
    String carrier = body != null && !body.getOrDefault("carrierName", "").isBlank()
        ? body.get("carrierName").trim()
        : "Delhivery Express";
    if (!tracking.isBlank()) rma.trackingNumber = tracking;
    rma.status = RmaStatus.IN_TRANSIT;
    rma.updatedAt = Instant.now().toString();

    AuditLogEntry log = new AuditLogEntry();
    log.id = "al-" + UUID.randomUUID().toString().substring(0, 8);
    log.fromStatus = prev;
    log.toStatus = RmaStatus.IN_TRANSIT;
    log.actorType = ActorType.CUSTOMER;
    log.actorName = customer.fullName();
    log.remarks = "Customer handed package to " + carrier + " (Tracking: " + rma.trackingNumber + ").";
    log.timestamp = rma.updatedAt;
    rma.auditLogs.add(log);

    repo.updateRmaAndAppendLogs(rma, List.of(log));
    rma.fraudSignals = engine.buildExplainableFraudSignals(rma);
    return rma;
  }

  @PostMapping("/api/customer/rma/{id}/carrier-webhook")
  public RmaRecord simulateCarrierWebhook(Authentication auth, @PathVariable String id) {
    JwtPrincipal customer = (JwtPrincipal) auth.getPrincipal();
    RmaRecord rma = repo.findRmaByIdOrCode(id);
    if (rma == null) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "RMA not found.");
    }
    if (!rma.customerId.equals(customer.sub())) {
      throw new ApiException(HttpStatus.FORBIDDEN, "Forbidden", "You cannot simulate carrier events for another customer.");
    }

    RmaStatus prev = rma.status;
    RmaStatus target;
    String remarks;
    if (prev == RmaStatus.AI_AUTO_APPROVED || prev == RmaStatus.APPROVED) {
      target = RmaStatus.IN_TRANSIT;
      remarks = "Carrier webhook: Pickup scanned by Delhivery Express (AWB: " + rma.trackingNumber + ").";
    } else if (prev == RmaStatus.IN_TRANSIT) {
      target = RmaStatus.RECEIVED;
      remarks = "Carrier webhook: Parcel delivered to Whitefield Gate 4B Receiving Dock (AWB: " + rma.trackingNumber + ").";
    } else {
      throw new com.intellireturn.rma.domain.RmaExceptions.InvalidStateTransitionException(
          prev, RmaStatus.IN_TRANSIT,
          "Carrier webhook simulation applies to APPROVED, AI_AUTO_APPROVED, or IN_TRANSIT RMAs (current: " + prev + ")."
      );
    }

    engine.assertValidTransition(prev, target, null);
    rma.status = target;
    rma.updatedAt = Instant.now().toString();

    AuditLogEntry log = new AuditLogEntry();
    log.id = "al-" + UUID.randomUUID().toString().substring(0, 8);
    log.fromStatus = prev;
    log.toStatus = target;
    log.actorType = ActorType.SYSTEM_AI;
    log.actorName = "Carrier Telemetry Webhook";
    log.remarks = remarks;
    log.timestamp = rma.updatedAt;
    rma.auditLogs.add(log);

    repo.updateRmaAndAppendLogs(rma, List.of(log));
    rma.fraudSignals = engine.buildExplainableFraudSignals(rma);
    return rma;
  }

  private boolean isOrderDelivered(OrderRecord order) {
    String st = order.status != null ? order.status : "DELIVERED";
    return "DELIVERED".equals(st) || "PARTIALLY_RETURNED".equals(st) || "RETURNED".equals(st);
  }

  private void enrichOrderEligibility(OrderRecord order) {
    boolean delivered = isOrderDelivered(order);
    for (OrderItemRecord item : order.orderItems) {
      if (!delivered) {
        item.eligibilityStatus = "Awaiting Delivery";
        item.eligibilityReason = "Return unlocks once order is DELIVERED (current: " + order.status + ").";
        item.eligible = false;
        item.remainingQuantity = Math.max(0, item.quantityPurchased - item.quantityReturned);
        item.daysSinceDelivery = 0;
      } else {
        EligibilityResult elig = engine.evaluateItemEligibility(item, order.deliveredDate);
        item.eligibilityStatus = elig.badgeLabel();
        item.eligibilityReason = elig.reason();
        item.eligible = elig.eligible();
        item.remainingQuantity = elig.remainingQuantity();
        item.daysSinceDelivery = elig.daysSinceDelivery();
      }
    }
  }

  private static <E extends Enum<E>> E parseEnum(Class<E> cls, Object raw, E fallback) {
    if (raw == null) return fallback;
    try {
      return Enum.valueOf(cls, String.valueOf(raw).trim().toUpperCase(Locale.ROOT));
    } catch (IllegalArgumentException ex) {
      return fallback;
    }
  }

  private static <E extends Enum<E>> E parseNullableEnum(Class<E> cls, Object raw) {
    if (raw == null || String.valueOf(raw).isBlank()) return null;
    try {
      return Enum.valueOf(cls, String.valueOf(raw).trim().toUpperCase(Locale.ROOT));
    } catch (IllegalArgumentException ex) {
      return null;
    }
  }
}

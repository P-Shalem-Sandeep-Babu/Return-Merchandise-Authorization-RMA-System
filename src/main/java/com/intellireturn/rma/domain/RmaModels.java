package com.intellireturn.rma.domain;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.intellireturn.rma.domain.RmaEnums.*;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

public final class RmaModels {
  private RmaModels() {}

  public static class UserRecord {
    public String id;
    public String fullName;
    public String email;
    public UserRole role;
    public String passwordSalt;
    public String passwordHash;
    public double storeCreditBalance;
    public int fraudRiskScore;
  }

  public record WorkspacePersona(
      String id,
      String fullName,
      String email,
      UserRole role,
      String initials,
      String roleLabel,
      String subtitle
  ) {}

  public static class ProductSpec {
    public String label;
    public String value;
  }

  public static class ProductVariant {
    public String id;
    public String name;
    public String storage;
    public String colorHex;
    public double price;
    public Double mrp;
    public int stock;
    public List<String> images = new ArrayList<>();
  }

  public static class ShopProduct {
    public String id;
    public String sku;
    public String name;
    public String brand;
    public String category;
    public double price;
    public Double mrp;
    public int sellableStock;
    public int returnWindowDays;
    public boolean isReturnable;
    public String referenceImageUrl;
    public String description;
    public List<ProductSpec> specs = new ArrayList<>();
    public List<ProductVariant> variants = new ArrayList<>();
  }

  public static class OrderItemRecord {
    public String id;
    public String productId;
    public String productName;
    public String sku;
    public String category;
    public double unitPrice;
    public int quantityPurchased;
    public int quantityReturned;
    public boolean isReturnable;
    public int returnWindowDays;
    public String referenceImageUrl;
    public String variantId;
    public String variantName;

    // Enriched eligibility fields for Customer Portal
    public String eligibilityStatus;
    public String eligibilityReason;
    public Boolean eligible;
    public Integer remainingQuantity;
    public Integer daysSinceDelivery;
  }

  public static class OrderRecord {
    public String id;
    public String orderNumber;
    public String customerId;
    public String deliveredDate;
    public double totalAmount;
    public String status;
    public String trackingNumber;
    public List<OrderItemRecord> orderItems = new ArrayList<>();

    // Enriched wallet & Amazon/Flipkart checkout fields
    public String paymentMethod;
    public String emiPlan;
    public String deliveryAddress;
    public String promoCode;
    public Double promoDiscount;
    public Double storeCreditApplied;
    public Double netPayable;
    public Double remainingStoreCredit;
  }

  public record UserAddress(
      String id,
      String userId,
      String label,
      String recipientName,
      String phone,
      String addressLine,
      String city,
      String stateName,
      String pincode,
      boolean isDefault
  ) {}

  public record UserNotification(
      String id,
      String userId,
      String title,
      String message,
      String category,
      String targetTab,
      boolean isRead,
      String createdAt
  ) {}

  public record ProductReview(
      String id,
      String productId,
      String customerName,
      int rating,
      String title,
      String comment,
      boolean verifiedPurchase,
      String createdAt
  ) {}

  public record CustomerWalletSummary(
      String id,
      String fullName,
      String email,
      double storeCreditBalance,
      int fraudRiskScore,
      int orderCount,
      int rmaCount
  ) {}

  public static class AuditLogEntry {
    public String id;
    public RmaStatus fromStatus;
    public RmaStatus toStatus;
    public ActorType actorType;
    public String actorName;
    public String remarks;
    public String timestamp;
  }

  public static class InventoryDelta {
    public String bucket;
    public int delta;
    public String label;

    public InventoryDelta() {}

    public InventoryDelta(String bucket, int delta, String label) {
      this.bucket = bucket;
      this.delta = delta;
      this.label = label;
    }
  }

  public static class WarehouseInspectionRecord {
    public String inspectorName;
    public String inspectorNotes;
    public ConditionGrade conditionGrade;
    public boolean serialNumberVerified;
    public Disposition disposition;
    public String vendorClaimSummary;
    public String unboxingImageUrl;
    public String inspectedAt;
    public InventoryDelta inventoryDelta;
  }

  public static class RmaRecord {
    public String id;
    public String rmaCode;
    public String orderId;
    public String orderNumber;
    public String orderItemId;
    public String customerId;
    public String customerName;
    public String customerEmail;
    public String productId;
    public String productName;
    public String sku;
    public String category;
    public int quantity;
    public double unitPrice;
    public double refundAmount;
    public double restockingFee;
    public RmaStatus status;
    public ReasonCode reasonCode;
    public String customerNotes;
    public String proofImageUrl;
    public String referenceImageUrl;
    public String variantName;
    public String exchangeVariant;
    public String trackingNumber;
    public AiRecommendedAction aiRecommendedAction;
    public String aiReasoningSummary;
    public boolean visionDamageDetected;
    public double visionConfidenceScore;
    public String visionFindings;
    public int fraudRiskScore;
    public List<String> fraudSignals = new ArrayList<>();
    public boolean storeCreditCredited;
    public List<String> citedPolicyClauses = new ArrayList<>();
    public ResolutionType resolutionType;
    public String createdAt;
    public String updatedAt;
    public Integer version;
    public List<AuditLogEntry> auditLogs = new ArrayList<>();
    public WarehouseInspectionRecord warehouseInspection;
  }

  public static class InventoryRecord {
    public String sku;
    public String productName;
    @JsonProperty("sellable_stock")
    public int sellableStock;
    @JsonProperty("refurb_stock")
    public int refurbStock;
    @JsonProperty("scrap_count")
    public int scrapCount;
    public int version;
  }

  public record EligibilityResult(
      boolean eligible,
      String badgeLabel,
      String reason,
      int remainingQuantity,
      int daysSinceDelivery
  ) {}

  public record FinancialBreakdown(
      double grossAmount,
      double restockingFee,
      double refundAmount,
      ResolutionType resolutionType,
      double retentionBonus
  ) {}

  public record TriageBreakdown(int autoApproved, int pendingReview, int rejected) {}

  public record EsgMetrics(
      double ewasteDivertedKg,
      double co2SavedKg,
      double recoveryValue,
      double recoveryRate,
      int unitsRecovered
  ) {}

  public record AdminAnalytics(
      int pendingReviewCount,
      double aiAutoApprovalRate,
      double totalRefundVolume,
      int highRiskFraudCount,
      int totalRmas,
      int aiAutoApprovedQueueCount,
      double revenueRetained,
      double retentionRate,
      TriageBreakdown triageBreakdown,
      Map<String, Integer> reasonBreakdown,
      EsgMetrics esg
  ) {}

  public record AiEngineStatus(
      boolean configured,
      String model,
      String mode,
      String lastCallStatus,
      String lastError,
      String label
  ) {}
}

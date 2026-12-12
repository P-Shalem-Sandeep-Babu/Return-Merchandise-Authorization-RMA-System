package com.intellireturn.rma.service;

import com.intellireturn.rma.domain.RmaEnums.*;
import com.intellireturn.rma.domain.RmaExceptions.InvalidStateTransitionException;
import com.intellireturn.rma.domain.RmaModels.*;
import java.text.NumberFormat;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.springframework.stereotype.Service;

@Service
public class RmaEngineService {

  private static final Map<RmaStatus, Set<RmaStatus>> ALLOWED_TRANSITIONS = Map.of(
      RmaStatus.REQUESTED, Set.of(RmaStatus.AI_AUTO_APPROVED, RmaStatus.PENDING_REVIEW, RmaStatus.REJECTED),
      RmaStatus.PENDING_REVIEW, Set.of(RmaStatus.APPROVED, RmaStatus.REJECTED),
      RmaStatus.AI_AUTO_APPROVED, Set.of(RmaStatus.IN_TRANSIT, RmaStatus.RECEIVED, RmaStatus.APPROVED, RmaStatus.REJECTED),
      RmaStatus.APPROVED, Set.of(RmaStatus.IN_TRANSIT, RmaStatus.RECEIVED, RmaStatus.REJECTED),
      RmaStatus.REJECTED, Set.of(),
      RmaStatus.IN_TRANSIT, Set.of(RmaStatus.RECEIVED),
      RmaStatus.RECEIVED, Set.of(RmaStatus.INSPECTED, RmaStatus.RESOLVED),
      RmaStatus.INSPECTED, Set.of(RmaStatus.RESOLVED),
      RmaStatus.RESOLVED, Set.of()
  );

  private static final Map<String, Double> CATEGORY_WEIGHT_KG = Map.of(
      "Audio Hardware", 0.45,
      "Displays", 8.5,
      "Peripherals", 1.15,
      "Accessories", 0.35,
      "Smartphones", 0.22,
      "Laptops", 1.65,
      "Personal Hygiene", 0.12
  );

  public static String formatInr(double value) {
    NumberFormat nf = NumberFormat.getNumberInstance(Locale.of("en", "IN"));
    nf.setMinimumFractionDigits(2);
    nf.setMaximumFractionDigits(2);
    return nf.format(value);
  }

  public static double round2(double val) {
    return Math.round(val * 100.0) / 100.0;
  }

  public void assertValidTransition(RmaStatus current, RmaStatus target, String detail) {
    Set<RmaStatus> allowed = ALLOWED_TRANSITIONS.getOrDefault(current, Set.of());
    if (!allowed.contains(target)) {
      throw new InvalidStateTransitionException(current, target, detail);
    }
  }

  public EligibilityResult evaluateItemEligibility(OrderItemRecord item, String deliveredDateStr) {
    int remaining = Math.max(0, item.quantityPurchased - item.quantityReturned);
    LocalDate delivered = LocalDate.parse(deliveredDateStr.substring(0, 10));
    int daysSinceDelivery = (int) Math.max(0, ChronoUnit.DAYS.between(delivered, LocalDate.now()));

    if (remaining <= 0) {
      return new EligibilityResult(false, "Already Returned", "All purchased units already have active or completed RMAs.", 0, daysSinceDelivery);
    }
    if (!item.isReturnable) {
      return new EligibilityResult(false, "Final Sale · Hygiene", "Policy §1.2: Personal hygiene & consumable items are non-returnable.", remaining, daysSinceDelivery);
    }
    if (daysSinceDelivery > item.returnWindowDays) {
      return new EligibilityResult(
          false,
          "Window Expired (" + daysSinceDelivery + "d)",
          "Delivered " + daysSinceDelivery + " days ago — exceeds " + item.returnWindowDays + "-day Policy §1.1 return window.",
          remaining,
          daysSinceDelivery
      );
    }
    int daysLeft = item.returnWindowDays - daysSinceDelivery;
    return new EligibilityResult(
        true,
        "Eligible (" + daysLeft + "d left)",
        "Within " + item.returnWindowDays + "-day return window (" + daysSinceDelivery + " days since delivery).",
        remaining,
        daysSinceDelivery
    );
  }

  public FinancialBreakdown calculateFinancials(
      double unitPrice,
      int quantity,
      ReasonCode reasonCode,
      Double overrideFee,
      ResolutionType preferredResolution
  ) {
    double grossAmount = round2(unitPrice * quantity);
    ResolutionType resolutionType = preferredResolution != null
        ? preferredResolution
        : (reasonCode == ReasonCode.CHANGED_MIND ? ResolutionType.PARTIAL_REFUND : ResolutionType.FULL_REFUND);

    if (resolutionType == ResolutionType.STORE_CREDIT) {
      double retentionBonus = round2(grossAmount * 0.10);
      double refundAmount = round2(grossAmount + retentionBonus);
      return new FinancialBreakdown(grossAmount, 0.0, refundAmount, resolutionType, retentionBonus);
    }
    if (resolutionType == ResolutionType.REPLACEMENT) {
      return new FinancialBreakdown(grossAmount, 0.0, grossAmount, resolutionType, 0.0);
    }

    double defaultFee = reasonCode == ReasonCode.CHANGED_MIND ? round2(grossAmount * 0.15) : 0.0;
    double restockingFee = overrideFee != null && Double.isFinite(overrideFee)
        ? round2(Math.max(0.0, Math.min(grossAmount, overrideFee)))
        : defaultFee;
    double refundAmount = round2(Math.max(0.0, grossAmount - restockingFee));
    return new FinancialBreakdown(grossAmount, restockingFee, refundAmount, resolutionType, 0.0);
  }

  public InventoryDelta applyAtomicInventoryUpdate(InventoryRecord inv, Disposition disposition, int quantity) {
    int qty = Math.max(1, quantity);
    switch (disposition) {
      case RESTOCK_SELLABLE -> {
        inv.sellableStock += qty;
        return new InventoryDelta("sellable_stock", qty, "+" + qty + " Sellable Stock");
      }
      case MOVE_TO_REFURB -> {
        inv.refurbStock += qty;
        return new InventoryDelta("refurb_stock", qty, "+" + qty + " Refurbishment Stock");
      }
      case SCRAP_WRITE_OFF -> {
        inv.scrapCount += qty;
        return new InventoryDelta("scrap_count", qty, "+" + qty + " Scrap Write-Off");
      }
      case REJECT_RETURN_TO_SENDER -> {
        return new InventoryDelta("none", 0, "No Stock Added (Return to Sender)");
      }
    }
    return new InventoryDelta("none", 0, "No Stock Added");
  }

  public AdminAnalytics computeAdminAnalytics(List<RmaRecord> rmas) {
    int totalRmas = rmas.size();
    int pendingReviewCount = (int) rmas.stream().filter(r -> r.status == RmaStatus.PENDING_REVIEW).count();
    int aiAutoApprovedQueueCount = (int) rmas.stream().filter(r -> r.status == RmaStatus.AI_AUTO_APPROVED).count();
    int autoApprovedCount = (int) rmas.stream()
        .filter(r -> r.aiRecommendedAction == AiRecommendedAction.AUTO_APPROVE
            || r.aiRecommendedAction == AiRecommendedAction.APPROVE_WITH_FEE
            || r.status == RmaStatus.AI_AUTO_APPROVED)
        .count();
    double aiAutoApprovalRate = totalRmas > 0 ? round2((autoApprovedCount * 100.0) / totalRmas) : 0.0;

    double totalRefundVolume = round2(
        rmas.stream().filter(r -> r.status != RmaStatus.REJECTED).mapToDouble(r -> r.refundAmount).sum()
    );
    int highRiskFraudCount = (int) rmas.stream().filter(r -> r.fraudRiskScore >= 70).count();

    int rejectedCount = (int) rmas.stream().filter(r -> r.status == RmaStatus.REJECTED).count();
    int pendingCount = (int) rmas.stream()
        .filter(r -> r.status == RmaStatus.PENDING_REVIEW || r.status == RmaStatus.REQUESTED)
        .count();
    int resolvedOrApproved = Math.max(0, totalRmas - rejectedCount - pendingCount);

    List<RmaRecord> nonRejected = rmas.stream().filter(r -> r.status != RmaStatus.REJECTED).toList();
    double revenueRetained = round2(
        nonRejected.stream()
            .filter(r -> r.resolutionType == ResolutionType.STORE_CREDIT || r.resolutionType == ResolutionType.REPLACEMENT)
            .mapToDouble(r -> r.unitPrice * r.quantity)
            .sum()
    );
    double grossNonRejected = round2(
        nonRejected.stream().mapToDouble(r -> r.unitPrice * r.quantity).sum()
    );
    double retentionRate = grossNonRejected > 0 ? round2((revenueRetained * 100.0) / grossNonRejected) : 0.0;

    Map<String, Integer> reasonBreakdown = new LinkedHashMap<>();
    for (ReasonCode rc : ReasonCode.values()) {
      reasonBreakdown.put(rc.name(), 0);
    }
    for (RmaRecord r : rmas) {
      reasonBreakdown.merge(r.reasonCode.name(), 1, Integer::sum);
    }

    double ewasteDivertedKg = 0.0;
    double recoveryValue = 0.0;
    int unitsRecovered = 0;
    int inspectedTotal = 0;
    for (RmaRecord r : rmas) {
      if (r.warehouseInspection != null) {
        inspectedTotal += r.quantity;
        Disposition d = r.warehouseInspection.disposition;
        if (d == Disposition.RESTOCK_SELLABLE || d == Disposition.MOVE_TO_REFURB) {
          unitsRecovered += r.quantity;
          double unitWeight = CATEGORY_WEIGHT_KG.getOrDefault(r.category, 0.8);
          ewasteDivertedKg += unitWeight * r.quantity;
          recoveryValue += r.unitPrice * r.quantity * (d == Disposition.RESTOCK_SELLABLE ? 1.0 : 0.7);
        }
      }
    }

    ewasteDivertedKg = round2(ewasteDivertedKg);
    double co2SavedKg = round2(ewasteDivertedKg * 14.2);
    recoveryValue = round2(recoveryValue);
    double recoveryRate = inspectedTotal > 0 ? round2((unitsRecovered * 100.0) / inspectedTotal) : 0.0;

    return new AdminAnalytics(
        pendingReviewCount,
        aiAutoApprovalRate,
        totalRefundVolume,
        highRiskFraudCount,
        totalRmas,
        aiAutoApprovedQueueCount,
        revenueRetained,
        retentionRate,
        new TriageBreakdown(resolvedOrApproved, pendingCount, rejectedCount),
        reasonBreakdown,
        new EsgMetrics(ewasteDivertedKg, co2SavedKg, recoveryValue, recoveryRate, unitsRecovered)
    );
  }

  public List<String> buildExplainableFraudSignals(RmaRecord rma) {
    if (rma.fraudSignals != null && !rma.fraudSignals.isEmpty()) {
      return rma.fraudSignals;
    }
    double gross = round2(rma.unitPrice * rma.quantity);
    List<String> signals = new ArrayList<>();
    signals.add(gross > 35000
        ? "High value: ₹" + formatInr(gross) + " (> ₹35,000 cap)"
        : "Claim value: ₹" + formatInr(gross) + " (within ₹35,000 cap)");
    if (rma.proofImageUrl != null && !rma.proofImageUrl.isBlank()) {
      signals.add("Proof photo attached (" + Math.round(rma.visionConfidenceScore) + "% vision conf.)");
    } else if (rma.reasonCode == ReasonCode.DAMAGED_IN_TRANSIT) {
      signals.add("Missing transit damage photo");
    } else {
      signals.add("No proof photo required");
    }
    String riskLabel = rma.fraudRiskScore >= 70 ? "HIGH RISK" : rma.fraudRiskScore >= 40 ? "MODERATE" : "LOW";
    signals.add("Fraud score: " + rma.fraudRiskScore + "/100 (" + riskLabel + ")");

    String summary = (rma.aiReasoningSummary == null ? "" : rma.aiReasoningSummary).toLowerCase(Locale.ROOT);
    if (summary.contains("weight") || summary.contains("mismatch")) {
      signals.add("Carrier weight / item mismatch flagged");
    }
    if (summary.contains("velocity") || summary.contains("prior")) {
      signals.add("Repeat claim velocity alert");
    }
    if (summary.contains("serial") || summary.contains("expired")) {
      signals.add("Serial / window policy anomaly");
    }
    return signals;
  }

  public String[] allocateNextRmaCode(Collection<String> existingCodes) {
    int maxNum = 84923;
    for (String code : existingCodes) {
      if (code == null) continue;
      if (code.matches("^RMA-2026-(\\d+)$")) {
        int val = Integer.parseInt(code.substring("RMA-2026-".length()));
        if (val > maxNum) maxNum = val;
      }
    }
    int seq = maxNum + 1;
    return new String[] { String.valueOf(seq), "rma-" + seq, "RMA-2026-" + seq };
  }
}

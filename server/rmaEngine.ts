import QRCode from 'qrcode';

export enum UserRole {
  CUSTOMER = 'CUSTOMER',
  SUPPORT_AGENT = 'SUPPORT_AGENT',
  ADMIN = 'ADMIN',
  WAREHOUSE_OPS = 'WAREHOUSE_OPS',
}

export enum RmaStatus {
  REQUESTED = 'REQUESTED',
  PENDING_REVIEW = 'PENDING_REVIEW',
  AI_AUTO_APPROVED = 'AI_AUTO_APPROVED',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  IN_TRANSIT = 'IN_TRANSIT',
  RECEIVED = 'RECEIVED',
  INSPECTED = 'INSPECTED',
  RESOLVED = 'RESOLVED',
}

export enum ReasonCode {
  DAMAGED_IN_TRANSIT = 'DAMAGED_IN_TRANSIT',
  DEFECTIVE = 'DEFECTIVE',
  WRONG_ITEM = 'WRONG_ITEM',
  NOT_AS_DESCRIBED = 'NOT_AS_DESCRIBED',
  CHANGED_MIND = 'CHANGED_MIND',
}

export enum AiRecommendedAction {
  AUTO_APPROVE = 'AUTO_APPROVE',
  APPROVE_WITH_FEE = 'APPROVE_WITH_FEE',
  ESCALATE_HUMAN = 'ESCALATE_HUMAN',
  REJECT = 'REJECT',
}

export enum ResolutionType {
  FULL_REFUND = 'FULL_REFUND',
  PARTIAL_REFUND = 'PARTIAL_REFUND',
  REPLACEMENT = 'REPLACEMENT',
  STORE_CREDIT = 'STORE_CREDIT',
}

export enum ConditionGrade {
  GRADE_A_NEW = 'GRADE_A_NEW',
  GRADE_B_OPEN_BOX = 'GRADE_B_OPEN_BOX',
  GRADE_C_DEFECTIVE = 'GRADE_C_DEFECTIVE',
  GRADE_F_FRAUD_WRONG_ITEM = 'GRADE_F_FRAUD_WRONG_ITEM',
}

export enum Disposition {
  RESTOCK_SELLABLE = 'RESTOCK_SELLABLE',
  MOVE_TO_REFURB = 'MOVE_TO_REFURB',
  SCRAP_WRITE_OFF = 'SCRAP_WRITE_OFF',
  REJECT_RETURN_TO_SENDER = 'REJECT_RETURN_TO_SENDER',
}

export enum ActorType {
  CUSTOMER = 'CUSTOMER',
  SYSTEM_AI = 'SYSTEM_AI',
  SUPPORT_AGENT = 'SUPPORT_AGENT',
  ADMIN = 'ADMIN',
  WAREHOUSE_OPS = 'WAREHOUSE_OPS',
}

export interface OrderItemRecord {
  id: string;
  productId: string;
  productName: string;
  sku: string;
  category: string;
  unitPrice: number;
  quantityPurchased: number;
  quantityReturned: number;
  isReturnable: boolean;
  returnWindowDays: number;
  referenceImageUrl: string | null;
  variantId?: string | null;
  variantName?: string | null;
}

export interface OrderRecord {
  id: string;
  orderNumber: string;
  customerId: string;
  deliveredDate: string; // ISO YYYY-MM-DD
  totalAmount: number;
  orderItems: OrderItemRecord[];
}

export interface AuditLogEntry {
  id: string;
  fromStatus: RmaStatus | null;
  toStatus: RmaStatus;
  actorType: ActorType;
  actorName: string;
  remarks: string;
  timestamp: string;
}

export interface WarehouseInspectionRecord {
  inspectorName: string;
  inspectorNotes: string;
  conditionGrade: ConditionGrade;
  serialNumberVerified: boolean;
  disposition: Disposition;
  vendorClaimSummary?: string;
  unboxingImageUrl?: string;
  inspectedAt: string;
  inventoryDelta: InventoryDelta;
}

export interface InventoryRecord {
  sku: string;
  productName: string;
  sellable_stock: number;
  refurb_stock: number;
  scrap_count: number;
  version?: number;
}

export interface ProductVariant {
  id: string;
  name: string;
  storage: string;
  colorHex: string;
  price: number;
  stock: number;
  images: string[];
}

export interface ShopProduct {
  id: string;
  sku: string;
  name: string;
  brand?: string;
  category: string;
  price: number;
  mrp?: number;
  sellableStock: number;
  returnWindowDays: number;
  isReturnable: boolean;
  referenceImageUrl: string | null;
  description?: string;
  specs?: Array<{ label: string; value: string }>;
  variants?: ProductVariant[];
}

export interface InventoryDelta {
  field: 'sellable_stock' | 'refurb_stock' | 'scrap_count' | 'none';
  increment: number;
  label: string;
}

export interface RmaRecord {
  id: string;
  rmaCode: string;
  orderId: string;
  orderNumber: string;
  orderItemId: string;
  customerId: string;
  customerName: string;
  customerEmail: string;
  productId: string;
  productName: string;
  sku: string;
  category: string;
  quantity: number;
  unitPrice: number;
  refundAmount: number;
  restockingFee: number;
  status: RmaStatus;
  reasonCode: ReasonCode;
  customerNotes: string;
  proofImageUrl: string | null;
  referenceImageUrl: string | null;
  variantName?: string | null;
  exchangeVariant?: string | null;
  trackingNumber: string;
  aiRecommendedAction: AiRecommendedAction;
  aiReasoningSummary: string;
  visionDamageDetected: boolean;
  visionConfidenceScore: number; // 0-100
  visionFindings: string;
  fraudRiskScore: number; // 0-100
  fraudSignals?: string[];
  storeCreditCredited?: boolean;
  citedPolicyClauses: string[];
  resolutionType: ResolutionType;
  createdAt: string;
  updatedAt: string;
  version?: number;
  auditLogs: AuditLogEntry[];
  warehouseInspection: WarehouseInspectionRecord | null;
}

export class OptimisticLockException extends Error {
  public readonly statusCode = 409;

  constructor(entity: string, id: string) {
    super(`OptimisticLockException: Concurrent modification detected on ${entity} (${id}). Please refresh and retry.`);
    this.name = 'OptimisticLockException';
  }
}

export class InvalidStateTransitionException extends Error {
  public readonly statusCode = 409;
  public readonly currentStatus: RmaStatus;
  public readonly targetStatus: RmaStatus;

  constructor(currentStatus: RmaStatus, targetStatus: RmaStatus, detail?: string) {
    const base = `InvalidStateTransitionException: Cannot transition RMA from ${currentStatus} to ${targetStatus}.`;
    super(detail ? `${base} ${detail}` : base);
    this.name = 'InvalidStateTransitionException';
    this.currentStatus = currentStatus;
    this.targetStatus = targetStatus;
  }
}

export const ALLOWED_TRANSITIONS: Record<RmaStatus, RmaStatus[]> = {
  [RmaStatus.REQUESTED]: [RmaStatus.AI_AUTO_APPROVED, RmaStatus.PENDING_REVIEW, RmaStatus.REJECTED],
  [RmaStatus.PENDING_REVIEW]: [RmaStatus.APPROVED, RmaStatus.REJECTED],
  [RmaStatus.AI_AUTO_APPROVED]: [RmaStatus.IN_TRANSIT, RmaStatus.RECEIVED, RmaStatus.REJECTED],
  [RmaStatus.APPROVED]: [RmaStatus.IN_TRANSIT, RmaStatus.RECEIVED, RmaStatus.REJECTED],
  [RmaStatus.IN_TRANSIT]: [RmaStatus.RECEIVED],
  [RmaStatus.RECEIVED]: [RmaStatus.INSPECTED, RmaStatus.RESOLVED],
  [RmaStatus.INSPECTED]: [RmaStatus.RESOLVED],
  [RmaStatus.REJECTED]: [],
  [RmaStatus.RESOLVED]: [],
};

export function assertValidTransition(
  currentStatus: RmaStatus,
  targetStatus: RmaStatus,
  customDetail?: string
): void {
  const allowed = ALLOWED_TRANSITIONS[currentStatus] || [];
  if (!allowed.includes(targetStatus)) {
    throw new InvalidStateTransitionException(
      currentStatus,
      targetStatus,
      customDetail || `Allowed next states from ${currentStatus}: ${allowed.length ? allowed.join(', ') : 'None (terminal state)'}.`
    );
  }
}

export interface EligibilityResult {
  eligible: boolean;
  badgeLabel: 'Eligible for Return' | 'Return Window Expired' | 'Non-Returnable Hygiene Item' | 'Fully Returned';
  reason: string;
  remainingQuantity: number;
  daysSinceDelivery: number;
}

export function evaluateItemEligibility(
  item: OrderItemRecord,
  deliveredDateIso: string,
  referenceDate: Date = new Date()
): EligibilityResult {
  const remainingQuantity = Math.max(0, item.quantityPurchased - item.quantityReturned);
  const delivered = new Date(`${deliveredDateIso}T00:00:00Z`);
  const refUtc = Date.UTC(
    referenceDate.getUTCFullYear(),
    referenceDate.getUTCMonth(),
    referenceDate.getUTCDate()
  );
  const delUtc = Date.UTC(
    delivered.getUTCFullYear(),
    delivered.getUTCMonth(),
    delivered.getUTCDate()
  );
  const daysSinceDelivery = Math.max(0, Math.floor((refUtc - delUtc) / (1000 * 60 * 60 * 24)));

  if (!item.isReturnable) {
    return {
      eligible: false,
      badgeLabel: 'Non-Returnable Hygiene Item',
      reason: 'Sealed personal care and hygiene SKUs are final sale under Policy §4.2.',
      remainingQuantity,
      daysSinceDelivery,
    };
  }

  if (remainingQuantity <= 0) {
    return {
      eligible: false,
      badgeLabel: 'Fully Returned',
      reason: 'All purchased units for this line item already have an active or completed RMA.',
      remainingQuantity: 0,
      daysSinceDelivery,
    };
  }

  if (daysSinceDelivery > item.returnWindowDays) {
    return {
      eligible: false,
      badgeLabel: 'Return Window Expired',
      reason: `Delivered ${daysSinceDelivery} days ago (exceeds ${item.returnWindowDays}-day return policy).`,
      remainingQuantity,
      daysSinceDelivery,
    };
  }

  return {
    eligible: true,
    badgeLabel: 'Eligible for Return',
    reason: `${item.returnWindowDays - daysSinceDelivery} days left in your ${item.returnWindowDays}-day return window.`,
    remainingQuantity,
    daysSinceDelivery,
  };
}

export function allocateNextRmaCode(
  existingRmas: Array<Pick<RmaRecord, 'rmaCode'>>,
  year: number = new Date().getUTCFullYear()
): { rmaCode: string; rmaId: string; seq: number } {
  const pattern = new RegExp(`^RMA-${year}-(\\d+)$`, 'i');
  let maxSeq = 0;
  for (const r of existingRmas) {
    const match = pattern.exec(String(r.rmaCode || '').trim());
    if (match) {
      const n = Number.parseInt(match[1], 10);
      if (Number.isFinite(n) && n > maxSeq) {
        maxSeq = n;
      }
    }
  }
  const seq = maxSeq > 0 ? maxSeq + 1 : 85001;
  return {
    seq,
    rmaId: `rma-${seq}`,
    rmaCode: `RMA-${year}-${seq}`,
  };
}

export function calculateFinancials(
  unitPrice: number,
  quantity: number,
  reasonCode: ReasonCode,
  overrideRestockingFee?: number,
  preferredResolution?: ResolutionType
): {
  grossAmount: number;
  restockingFee: number;
  bonusCredit: number;
  refundAmount: number;
  resolutionType: ResolutionType;
} {
  const grossAmount = Number((unitPrice * quantity).toFixed(2));
  let restockingFee = 0;
  let bonusCredit = 0;

  if (
    preferredResolution === ResolutionType.STORE_CREDIT &&
    (typeof overrideRestockingFee !== 'number' || Number.isNaN(overrideRestockingFee))
  ) {
    bonusCredit = Number((grossAmount * 0.1).toFixed(2));
    return {
      grossAmount,
      restockingFee: 0,
      bonusCredit,
      refundAmount: Number((grossAmount + bonusCredit).toFixed(2)),
      resolutionType: ResolutionType.STORE_CREDIT,
    };
  }

  if (
    preferredResolution === ResolutionType.REPLACEMENT &&
    (typeof overrideRestockingFee !== 'number' || Number.isNaN(overrideRestockingFee))
  ) {
    return {
      grossAmount,
      restockingFee: 0,
      bonusCredit: 0,
      refundAmount: grossAmount,
      resolutionType: ResolutionType.REPLACEMENT,
    };
  }

  if (typeof overrideRestockingFee === 'number' && !Number.isNaN(overrideRestockingFee)) {
    restockingFee = Math.max(0, Math.min(grossAmount, Number(overrideRestockingFee.toFixed(2))));
  } else if (reasonCode === ReasonCode.CHANGED_MIND) {
    restockingFee = Number((grossAmount * 0.15).toFixed(2));
  }

  const refundAmount = Number(Math.max(0, grossAmount - restockingFee).toFixed(2));
  const resolutionType =
    preferredResolution === ResolutionType.STORE_CREDIT ||
    preferredResolution === ResolutionType.REPLACEMENT
      ? preferredResolution
      : restockingFee > 0
        ? ResolutionType.PARTIAL_REFUND
        : ResolutionType.FULL_REFUND;

  return { grossAmount, restockingFee, bonusCredit, refundAmount, resolutionType };
}

export function applyAtomicInventoryUpdate(
  inventory: InventoryRecord,
  disposition: Disposition,
  quantity: number
): { updated: InventoryRecord; delta: InventoryDelta } {
  const qty = Math.max(1, Math.floor(quantity));
  const updated: InventoryRecord = { ...inventory };

  switch (disposition) {
    case Disposition.RESTOCK_SELLABLE:
      updated.sellable_stock += qty;
      return {
        updated,
        delta: { field: 'sellable_stock', increment: qty, label: `sellable_stock +${qty}` },
      };
    case Disposition.MOVE_TO_REFURB:
      updated.refurb_stock += qty;
      return {
        updated,
        delta: { field: 'refurb_stock', increment: qty, label: `refurb_stock +${qty}` },
      };
    case Disposition.SCRAP_WRITE_OFF:
      updated.scrap_count += qty;
      return {
        updated,
        delta: { field: 'scrap_count', increment: qty, label: `scrap_count +${qty}` },
      };
    case Disposition.REJECT_RETURN_TO_SENDER:
    default:
      return {
        updated,
        delta: { field: 'none', increment: 0, label: 'No stock increment (Return to Sender)' },
      };
  }
}

export interface AnalyticsSummary {
  totalRmas: number;
  pendingReviewCount: number;
  aiAutoApprovedQueueCount: number;
  aiAutoApprovalRate: number;
  totalRefundVolume: number;
  highRiskFraudCount: number;
  revenueRetained: number;
  retentionRate: number;
  esg: {
    ewasteDivertedKg: number;
    recoveryValue: number;
    circularRecoveryRate: number;
    unitsRecovered: number;
    unitsScrapped: number;
  };
  triageBreakdown: {
    AI_AUTO_APPROVED: number;
    PENDING_REVIEW: number;
    REJECTED: number;
  };
  reasonBreakdown: Record<ReasonCode, number>;
}

const CATEGORY_WEIGHT_KG: Record<string, number> = {
  Displays: 6.5,
  'Audio Hardware': 0.45,
  Peripherals: 0.95,
  Accessories: 0.35,
};

export function computeAdminAnalytics(rmas: RmaRecord[]): AnalyticsSummary {
  const totalRmas = rmas.length;
  const pendingReviewCount = rmas.filter((r) => r.status === RmaStatus.PENDING_REVIEW).length;
  const aiAutoApprovedQueueCount = rmas.filter((r) => r.status === RmaStatus.AI_AUTO_APPROVED).length;
  const aiAutoApprovedCount = rmas.filter(
    (r) =>
      r.status === RmaStatus.AI_AUTO_APPROVED ||
      r.auditLogs.some((l) => l.toStatus === RmaStatus.AI_AUTO_APPROVED)
  ).length;
  const rejectedCount = rmas.filter((r) => r.status === RmaStatus.REJECTED).length;

  const aiAutoApprovalRate =
    totalRmas > 0 ? Number(((aiAutoApprovedCount / totalRmas) * 100).toFixed(1)) : 0;

  const activeRmas = rmas.filter((r) => r.status !== RmaStatus.REJECTED);
  const totalRefundVolume = Number(
    activeRmas.reduce((acc, r) => acc + r.refundAmount, 0).toFixed(2)
  );

  const retainedRmas = activeRmas.filter(
    (r) =>
      r.resolutionType === ResolutionType.STORE_CREDIT ||
      r.resolutionType === ResolutionType.REPLACEMENT
  );
  const revenueRetained = Number(
    retainedRmas.reduce((acc, r) => acc + r.refundAmount, 0).toFixed(2)
  );
  const retentionRate =
    activeRmas.length > 0
      ? Number(((retainedRmas.length / activeRmas.length) * 100).toFixed(1))
      : 0;

  let ewasteDivertedKg = 0;
  let recoveryValue = 0;
  let unitsRecovered = 0;
  let unitsScrapped = 0;

  for (const r of rmas) {
    if (!r.warehouseInspection) continue;
    const unitKg = CATEGORY_WEIGHT_KG[r.category] ?? 0.6;
    const disp = r.warehouseInspection.disposition;
    if (disp === Disposition.RESTOCK_SELLABLE) {
      unitsRecovered += r.quantity;
      ewasteDivertedKg += unitKg * r.quantity;
      recoveryValue += r.unitPrice * r.quantity;
    } else if (disp === Disposition.MOVE_TO_REFURB) {
      unitsRecovered += r.quantity;
      ewasteDivertedKg += unitKg * r.quantity;
      recoveryValue += r.unitPrice * r.quantity * 0.7;
    } else if (disp === Disposition.SCRAP_WRITE_OFF) {
      unitsScrapped += r.quantity;
    }
  }

  const totalInspectedUnits = unitsRecovered + unitsScrapped;
  const circularRecoveryRate =
    totalInspectedUnits > 0
      ? Number(((unitsRecovered / totalInspectedUnits) * 100).toFixed(1))
      : 0;

  const highRiskFraudCount = rmas.filter((r) => r.fraudRiskScore >= 70).length;

  const reasonBreakdown: Record<ReasonCode, number> = {
    [ReasonCode.DAMAGED_IN_TRANSIT]: 0,
    [ReasonCode.DEFECTIVE]: 0,
    [ReasonCode.WRONG_ITEM]: 0,
    [ReasonCode.NOT_AS_DESCRIBED]: 0,
    [ReasonCode.CHANGED_MIND]: 0,
  };

  for (const r of rmas) {
    if (r.reasonCode in reasonBreakdown) {
      reasonBreakdown[r.reasonCode] += 1;
    }
  }

  return {
    totalRmas,
    pendingReviewCount,
    aiAutoApprovedQueueCount,
    aiAutoApprovalRate,
    totalRefundVolume,
    highRiskFraudCount,
    revenueRetained,
    retentionRate,
    esg: {
      ewasteDivertedKg: Number(ewasteDivertedKg.toFixed(2)),
      recoveryValue: Number(recoveryValue.toFixed(2)),
      circularRecoveryRate,
      unitsRecovered,
      unitsScrapped,
    },
    triageBreakdown: {
      AI_AUTO_APPROVED: aiAutoApprovedCount,
      PENDING_REVIEW: pendingReviewCount,
      REJECTED: rejectedCount,
    },
    reasonBreakdown,
  };
}

export const ENTERPRISE_POLICY_CORPUS = [
  'Policy §2.1 (Transit Damage Fast-Track): Claims for DAMAGED_IN_TRANSIT with photographic proof showing structural impact or packaging damage (Vision Confidence >= 80%) and order value <= ₹35,000 qualify for AI_AUTO_APPROVED with zero restocking fee.',
  'Policy §2.4 (High-Value Human Escalation): Any return claim exceeding ₹35,000 in gross value or exhibiting a Fraud Risk Score >= 55 must route to PENDING_REVIEW for Support Agent verification.',
  'Policy §3.1 (Buyer Remorse & Open-Box Fee): CHANGED_MIND returns within the 30-day window are eligible under APPROVE_WITH_FEE subject to a standard 15% restocking fee unless factory seal is verified intact.',
  'Policy §3.3 (Defective Hardware Warranty): DEFECTIVE electronics reported within 30 days require serial number verification at Warehouse Dock Receiving prior to REFURB or SCRAP disposition.',
  'Policy §4.2 (Non-Returnable Hygiene SKUs): Personal care, ear-canal audio accessories marked non-returnable, and unsealed hygiene products are strictly ineligible for return.',
  'Policy §5.1 (Fraud & Wrong-Item Guardrails): Claims with mismatched product imagery, repeat high-frequency return velocity, or unverified serial numbers receive elevated fraud scoring (>= 70) and trigger mandatory human audit.',
];

/**
 * Generates a valid, spec-compliant PDF 1.4 buffer containing the RMA Packing Slip
 * with a crisp vector QR-code pattern and return shipping instructions.
 */
export function buildExplainableFraudSignals(rma: RmaRecord): string[] {
  if (Array.isArray(rma.fraudSignals) && rma.fraudSignals.length > 0) {
    return rma.fraudSignals;
  }
  const gross = Number((rma.unitPrice * rma.quantity).toFixed(2));
  const signals: string[] = [
    gross > 35000
      ? `High value: ₹${gross.toLocaleString('en-IN')} (> ₹35,000 cap)`
      : `Claim value: ₹${gross.toLocaleString('en-IN')} (within ₹35,000 cap)`,
    rma.proofImageUrl
      ? `Proof photo attached (${rma.visionConfidenceScore}% vision conf.)`
      : rma.reasonCode === ReasonCode.DAMAGED_IN_TRANSIT
        ? 'Missing transit damage photo'
        : 'No proof photo required',
    `Fraud score: ${rma.fraudRiskScore}/100 (${rma.fraudRiskScore >= 70 ? 'HIGH RISK' : rma.fraudRiskScore >= 40 ? 'MODERATE' : 'LOW'})`,
  ];
  const summaryLower = String(rma.aiReasoningSummary || '').toLowerCase();
  if (summaryLower.includes('weight') || summaryLower.includes('mismatch')) {
    signals.push('Carrier weight / item mismatch flagged');
  }
  if (summaryLower.includes('velocity') || summaryLower.includes('prior')) {
    signals.push('Repeat claim velocity alert');
  }
  if (summaryLower.includes('serial') || summaryLower.includes('expired')) {
    signals.push('Serial / window policy anomaly');
  }
  return signals;
}

export function generateRmaPackingSlipPdf(rma: RmaRecord): Buffer {
  const esc = (s: string) =>
    String(s ?? '')
      .replace(/₹/g, 'Rs. ')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)')
      .replace(/[^\x20-\x7E]/g, ' ');
  const formatInrAscii = (amount: number) =>
    `Rs. ${Number(amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  // Build standards-compliant ISO-18004 scannable QR code encoding rmaCode
  const qrLines: string[] = [];
  const qr = QRCode.create(rma.rmaCode, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const targetBoxSize = 90;
  const cell = Number((targetBoxSize / size).toFixed(3));
  const originX = 435;
  const originY = 665;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (qr.modules.get(r, c)) {
        const x = Number((originX + c * cell).toFixed(2));
        const y = Number((originY + (size - 1 - r) * cell).toFixed(2));
        qrLines.push(`${x} ${y} ${cell} ${cell} re f`);
      }
    }
  }

  const contentStream = [
    'q',
    '0.06 0.09 0.16 rg',
    '40 760 532 54 re f',
    '1 0.90 0 rg',
    '40 756 532 4 re f',
    'BT',
    '/F2 18 Tf',
    '1 1 1 rg',
    '56 782 Td',
    `(IntelliReturn Enterprise RMA Packing Slip) Tj`,
    '/F1 10 Tf',
    '0 -16 Td',
    `(Authorized Reverse Logistics Dock Label  |  Enterprise Operations) Tj`,
    'ET',
    '0.06 0.09 0.16 rg',
    ...qrLines,
    'BT',
    '/F2 11 Tf',
    '0.06 0.09 0.16 rg',
    '56 728 Td',
    `(RMA AUTHORIZATION CODE: ${esc(rma.rmaCode)}) Tj`,
    '/F1 10 Tf',
    '0 -18 Td',
    `(Carrier Tracking Number: ${esc(rma.trackingNumber)}) Tj`,
    '0 -16 Td',
    `(Current Status: ${esc(rma.status)}   |   Resolution: ${esc(rma.resolutionType)}) Tj`,
    '0 -16 Td',
    `(Issued Date: ${esc(rma.createdAt.slice(0, 10))}   |   Order Number: ${esc(rma.orderNumber)}) Tj`,
    '0 -32 Td',
    '/F2 11 Tf',
    `(RETURN ITEM DETAILS) Tj`,
    '/F1 10 Tf',
    '0 -18 Td',
    `(Product: ${esc(rma.productName)}) Tj`,
    '0 -16 Td',
    `(SKU: ${esc(rma.sku)}   |   Return Quantity: ${rma.quantity} unit\\(s\\)) Tj`,
    '0 -16 Td',
    `(Reason Code: ${esc(rma.reasonCode)}) Tj`,
    '0 -16 Td',
    `(Authorized Refund: ${formatInrAscii(rma.refundAmount)}   |   Restocking Fee: ${formatInrAscii(rma.restockingFee)}) Tj`,
    '0 -32 Td',
    '/F2 11 Tf',
    `(SHIP TO REVERSE LOGISTICS HUB) Tj`,
    '/F1 10 Tf',
    '0 -18 Td',
    `(IntelliReturn Central Receiving Dock - Gate 4B) Tj`,
    '0 -15 Td',
    `(Whitefield Logistics Park, Bengaluru, Karnataka 560066) Tj`,
    '0 -15 Td',
    `(Customer: ${esc(rma.customerName)} \\(${esc(rma.customerEmail)}\\)) Tj`,
    '0 -32 Td',
    '/F2 10 Tf',
    `(AI TRIAGE SUMMARY) Tj`,
    '/F1 9 Tf',
    '0 -15 Td',
    `(${esc(rma.aiReasoningSummary.slice(0, 95))}) Tj`,
    '0 -14 Td',
    `(${esc(rma.aiReasoningSummary.slice(95, 190))}) Tj`,
    '0 -36 Td',
    '/F1 9 Tf',
    '(Place this slip inside the return parcel. Scan QR code at Receiving Dock for instant check-in.) Tj',
    'ET',
    '0.88 0.91 0.94 RG',
    '1 w',
    '40 650 m 572 650 l S',
    '40 430 m 572 430 l S',
    'Q',
  ].join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${Buffer.byteLength(contentStream, 'utf8')} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

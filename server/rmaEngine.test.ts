import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ActorType,
  AiRecommendedAction,
  ConditionGrade,
  Disposition,
  InvalidStateTransitionException,
  ReasonCode,
  ResolutionType,
  RmaStatus,
  applyAtomicInventoryUpdate,
  assertValidTransition,
  calculateFinancials,
  computeAdminAnalytics,
  evaluateItemEligibility,
  generateRmaPackingSlipPdf,
  type InventoryRecord,
  type OrderItemRecord,
  type RmaRecord,
} from './rmaEngine';

test('evaluateItemEligibility distinguishes eligible, expired, hygiene, and fully returned items', () => {
  const refDate = new Date('2026-12-10T12:00:00Z');
  const baseItem: OrderItemRecord = {
    id: 'oi-1',
    productId: 'prod-1',
    productName: 'AeroPro ANC Headphones',
    sku: 'SKU-ANC-900',
    category: 'Audio',
    unitPrice: 299.0,
    quantityPurchased: 2,
    quantityReturned: 0,
    isReturnable: true,
    returnWindowDays: 30,
    referenceImageUrl: null,
  };

  const eligible = evaluateItemEligibility(baseItem, '2026-12-01', refDate);
  assert.equal(eligible.eligible, true);
  assert.equal(eligible.badgeLabel, 'Eligible for Return');
  assert.equal(eligible.remainingQuantity, 2);
  assert.equal(eligible.daysSinceDelivery, 9);

  const expired = evaluateItemEligibility(baseItem, '2026-10-01', refDate);
  assert.equal(expired.eligible, false);
  assert.equal(expired.badgeLabel, 'Return Window Expired');

  const hygiene = evaluateItemEligibility({ ...baseItem, isReturnable: false }, '2026-12-05', refDate);
  assert.equal(hygiene.eligible, false);
  assert.equal(hygiene.badgeLabel, 'Non-Returnable Hygiene Item');

  const fullyReturned = evaluateItemEligibility({ ...baseItem, quantityReturned: 2 }, '2026-12-05', refDate);
  assert.equal(fullyReturned.eligible, false);
  assert.equal(fullyReturned.badgeLabel, 'Fully Returned');
  assert.equal(fullyReturned.remainingQuantity, 0);
});

test('assertValidTransition permits valid lifecycle paths and throws 409 InvalidStateTransitionException on illegal transitions', () => {
  assert.doesNotThrow(() => assertValidTransition(RmaStatus.REQUESTED, RmaStatus.AI_AUTO_APPROVED));
  assert.doesNotThrow(() => assertValidTransition(RmaStatus.AI_AUTO_APPROVED, RmaStatus.RECEIVED));
  assert.doesNotThrow(() => assertValidTransition(RmaStatus.PENDING_REVIEW, RmaStatus.APPROVED));
  assert.doesNotThrow(() => assertValidTransition(RmaStatus.RECEIVED, RmaStatus.RESOLVED));

  assert.throws(
    () => assertValidTransition(RmaStatus.PENDING_REVIEW, RmaStatus.RECEIVED),
    (err: unknown) => {
      assert.ok(err instanceof InvalidStateTransitionException);
      assert.equal(err.statusCode, 409);
      assert.match(err.message, /Cannot transition RMA from PENDING_REVIEW to RECEIVED/);
      return true;
    }
  );

  assert.throws(
    () => assertValidTransition(RmaStatus.RESOLVED, RmaStatus.APPROVED),
    (err: unknown) => {
      assert.ok(err instanceof InvalidStateTransitionException);
      assert.equal(err.statusCode, 409);
      return true;
    }
  );
});

test('calculateFinancials applies 15% restocking fee for CHANGED_MIND and respects manual overrides', () => {
  const damaged = calculateFinancials(300, 1, ReasonCode.DAMAGED_IN_TRANSIT);
  assert.equal(damaged.restockingFee, 0);
  assert.equal(damaged.refundAmount, 300);

  const remorse = calculateFinancials(200, 1, ReasonCode.CHANGED_MIND);
  assert.equal(remorse.restockingFee, 30);
  assert.equal(remorse.refundAmount, 170);

  const overridden = calculateFinancials(200, 2, ReasonCode.DEFECTIVE, 25);
  assert.equal(overridden.grossAmount, 400);
  assert.equal(overridden.restockingFee, 25);
  assert.equal(overridden.refundAmount, 375);
});

test('applyAtomicInventoryUpdate increments exact stock bucket for each disposition', () => {
  const inv: InventoryRecord = {
    sku: 'SKU-KB-75',
    productName: 'KeyPro 75',
    sellable_stock: 10,
    refurb_stock: 3,
    scrap_count: 1,
  };

  const restock = applyAtomicInventoryUpdate(inv, Disposition.RESTOCK_SELLABLE, 1);
  assert.equal(restock.updated.sellable_stock, 11);
  assert.equal(restock.delta.label, 'sellable_stock +1');

  const refurb = applyAtomicInventoryUpdate(inv, Disposition.MOVE_TO_REFURB, 2);
  assert.equal(refurb.updated.refurb_stock, 5);
  assert.equal(refurb.delta.label, 'refurb_stock +2');

  const scrap = applyAtomicInventoryUpdate(inv, Disposition.SCRAP_WRITE_OFF, 1);
  assert.equal(scrap.updated.scrap_count, 2);
  assert.equal(scrap.delta.label, 'scrap_count +1');

  const rts = applyAtomicInventoryUpdate(inv, Disposition.REJECT_RETURN_TO_SENDER, 1);
  assert.equal(rts.updated.sellable_stock, 10);
  assert.equal(rts.delta.increment, 0);
});

test('computeAdminAnalytics aggregates KPIs, triage breakdown, and reason codes accurately', () => {
  const sampleRma = (overrides: Partial<RmaRecord>): RmaRecord => ({
    id: 'rma-1',
    rmaCode: 'RMA-2026-10001',
    orderId: 'ord-1',
    orderNumber: 'ORD-2026-1001',
    orderItemId: 'oi-1',
    customerId: 'usr-1',
    customerName: 'Rahul Sharma',
    customerEmail: 'rahul@demo',
    productId: 'p-1',
    productName: 'Headphones',
    sku: 'SKU-1',
    category: 'Audio',
    quantity: 1,
    unitPrice: 200,
    refundAmount: 200,
    restockingFee: 0,
    status: RmaStatus.AI_AUTO_APPROVED,
    reasonCode: ReasonCode.DAMAGED_IN_TRANSIT,
    customerNotes: 'Cracked hinge',
    proofImageUrl: null,
    referenceImageUrl: null,
    trackingNumber: 'TRK-1',
    aiRecommendedAction: AiRecommendedAction.AUTO_APPROVE,
    aiReasoningSummary: 'Verified damage.',
    visionDamageDetected: true,
    visionConfidenceScore: 94,
    visionFindings: 'Visible fracture',
    fraudRiskScore: 12,
    citedPolicyClauses: ['Policy §2.1'],
    resolutionType: ResolutionType.FULL_REFUND,
    createdAt: '2026-12-08T10:00:00Z',
    updatedAt: '2026-12-08T10:00:00Z',
    auditLogs: [
      {
        id: 'log-1',
        fromStatus: RmaStatus.REQUESTED,
        toStatus: RmaStatus.AI_AUTO_APPROVED,
        actorType: ActorType.SYSTEM_AI,
        actorName: 'IntelliReturn AI Triage',
        remarks: 'Auto approved',
        timestamp: '2026-12-08T10:00:00Z',
      },
    ],
    warehouseInspection: null,
    ...overrides,
  });

  const analytics = computeAdminAnalytics([
    sampleRma({ id: '1', refundAmount: 299, status: RmaStatus.AI_AUTO_APPROVED, fraudRiskScore: 14 }),
    sampleRma({
      id: '2',
      refundAmount: 799,
      status: RmaStatus.PENDING_REVIEW,
      reasonCode: ReasonCode.DEFECTIVE,
      fraudRiskScore: 78,
      auditLogs: [],
    }),
    sampleRma({
      id: '3',
      refundAmount: 149,
      status: RmaStatus.REJECTED,
      reasonCode: ReasonCode.CHANGED_MIND,
      fraudRiskScore: 84,
      auditLogs: [],
    }),
  ]);

  assert.equal(analytics.totalRmas, 3);
  assert.equal(analytics.pendingReviewCount, 1);
  assert.equal(analytics.highRiskFraudCount, 2);
  assert.equal(analytics.totalRefundVolume, 1098); // excludes rejected $149
  assert.equal(analytics.aiAutoApprovalRate, 33.3);
  assert.equal(analytics.reasonBreakdown[ReasonCode.DAMAGED_IN_TRANSIT], 1);
  assert.equal(analytics.reasonBreakdown[ReasonCode.DEFECTIVE], 1);
  assert.equal(analytics.reasonBreakdown[ReasonCode.CHANGED_MIND], 1);
});

test('generateRmaPackingSlipPdf produces a valid PDF 1.4 buffer containing RMA code', () => {
  const buf = generateRmaPackingSlipPdf({
    id: 'rma-pdf',
    rmaCode: 'RMA-2026-84920',
    orderId: 'ord-1',
    orderNumber: 'ORD-2026-8841',
    orderItemId: 'oi-1',
    customerId: 'usr-rahul',
    customerName: 'Rahul Sharma',
    customerEmail: 'rahul.sharma@intellireturn.demo',
    productId: 'p-1',
    productName: 'AeroPro ANC Headphones',
    sku: 'SKU-ANC-900',
    category: 'Audio',
    quantity: 1,
    unitPrice: 24999,
    refundAmount: 24999,
    restockingFee: 0,
    status: RmaStatus.AI_AUTO_APPROVED,
    reasonCode: ReasonCode.DAMAGED_IN_TRANSIT,
    customerNotes: 'Cracked hinge',
    proofImageUrl: null,
    referenceImageUrl: null,
    trackingNumber: 'TRK-UPS-84920',
    aiRecommendedAction: AiRecommendedAction.AUTO_APPROVE,
    aiReasoningSummary: 'Verified transit damage under ₹35,000 threshold.',
    visionDamageDetected: true,
    visionConfidenceScore: 95,
    visionFindings: 'Broken hinge.',
    fraudRiskScore: 14,
    citedPolicyClauses: ['Policy §2.1'],
    resolutionType: ResolutionType.FULL_REFUND,
    createdAt: '2026-12-08T10:00:00Z',
    updatedAt: '2026-12-08T10:00:00Z',
    auditLogs: [],
    warehouseInspection: {
      inspectorName: 'Vikram',
      inspectorNotes: 'Clean',
      conditionGrade: ConditionGrade.GRADE_B_OPEN_BOX,
      serialNumberVerified: true,
      disposition: Disposition.MOVE_TO_REFURB,
      inspectedAt: '2026-12-09T10:00:00Z',
      inventoryDelta: { field: 'refurb_stock', increment: 1, label: 'refurb_stock +1' },
    },
  });

  const text = buf.toString('utf8');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.includes('RMA-2026-84920'));
  assert.ok(text.includes('Rs. 24,999.00'));
  assert.ok(text.includes('Rs. 35,000'));
  assert.ok(text.includes('Bengaluru'));
  assert.ok(text.includes('%%EOF'));
});

import { allocateNextRmaCode } from './rmaEngine';

test('allocateNextRmaCode generates sequential collision-free RMA codes', () => {
  const empty = allocateNextRmaCode([], 2026);
  assert.equal(empty.rmaCode, 'RMA-2026-85001');
  assert.equal(empty.rmaId, 'rma-85001');

  const next = allocateNextRmaCode(
    [
      { rmaCode: 'RMA-2026-84871' },
      { rmaCode: 'RMA-2026-84921' },
      { rmaCode: 'RMA-2025-99999' },
      { rmaCode: 'RMA-2026-84908' },
    ],
    2026
  );
  assert.equal(next.rmaCode, 'RMA-2026-84922');
  assert.equal(next.rmaId, 'rma-84922');
  assert.equal(next.seq, 84922);
});

test('calculateFinancials waives fee and adds 10% retention bonus for STORE_CREDIT', () => {
  const credit = calculateFinancials(10000, 1, ReasonCode.CHANGED_MIND, undefined, ResolutionType.STORE_CREDIT);
  assert.equal(credit.restockingFee, 0);
  assert.equal(credit.bonusCredit, 1000);
  assert.equal(credit.refundAmount, 11000);
  assert.equal(credit.resolutionType, ResolutionType.STORE_CREDIT);

  const replacement = calculateFinancials(10000, 1, ReasonCode.CHANGED_MIND, undefined, ResolutionType.REPLACEMENT);
  assert.equal(replacement.restockingFee, 0);
  assert.equal(replacement.bonusCredit, 0);
  assert.equal(replacement.refundAmount, 10000);
  assert.equal(replacement.resolutionType, ResolutionType.REPLACEMENT);
});

process.env.DB_CLIENT = 'memory';

import assert from 'node:assert/strict';
import type http from 'node:http';
import test, { after, before } from 'node:test';
import { startServer } from '../server';

let server: http.Server;
let baseUrl = '';
let customerToken = '';
let supportToken = '';
let warehouseToken = '';

before(async () => {
  server = await startServer(0);
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral test port');
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});

test('GET /api/health, /api/bootstrap, and /api/openapi.json return backend metadata', async () => {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as { status: string; backend: string };
  assert.equal(health.status, 'ok');

  const bootRes = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(bootRes.status, 200);
  const boot = (await bootRes.json()) as { workspaces: Array<{ role: string }> };
  assert.ok(boot.workspaces.length >= 3);

  const specRes = await fetch(`${baseUrl}/api/openapi.json`);
  assert.equal(specRes.status, 200);
  const spec = (await specRes.json()) as { openapi: string; paths: Record<string, unknown> };
  assert.equal(spec.openapi, '3.0.3');
  assert.ok(spec.paths['/api/customer/rma/{id}/ship']);
});

test('Login authenticates all 3 email-domain roles and enforces 401/403 RBAC boundaries', async () => {
  // Unauthenticated check
  const unauthRes = await fetch(`${baseUrl}/api/customer/orders`);
  assert.equal(unauthRes.status, 401);

  // Workspace quick-switch should be disabled (403)
  const switchDisabledRes = await fetch(`${baseUrl}/api/auth/workspace-switch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'CUSTOMER' }),
  });
  assert.equal(switchDisabledRes.status, 403);

  const loginAs = async (email: string, expectedRole: string) => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Demo@1234' }),
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as { token: string; user: { role: string } };
    assert.ok(data.token);
    assert.equal(data.user.role, expectedRole);
    return data.token;
  };

  customerToken = await loginAs('rahul.sharma@gmail.com', 'CUSTOMER');
  supportToken = await loginAs('priya.nair@support.intellireturn', 'SUPPORT_AGENT');
  warehouseToken = await loginAs('vikram.deshmukh@warehouse.intellireturn', 'WAREHOUSE_OPS');

  // Cross-role RBAC checks
  const forbiddenAdmin = await fetch(`${baseUrl}/api/admin/analytics`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(forbiddenAdmin.status, 403);

  const forbiddenWarehouse = await fetch(`${baseUrl}/api/warehouse/rma`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(forbiddenWarehouse.status, 403);
});

test('Customer RMA lifecycle: eligibility guard, create RMA, mark IN_TRANSIT, download QR PDF', async () => {
  const ordersRes = await fetch(`${baseUrl}/api/customer/orders`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(ordersRes.status, 200);
  const orders = (await ordersRes.json()) as Array<{ id: string }>;
  assert.ok(orders.length > 0);

  // Non-returnable hygiene item must return 409 Conflict
  const hygieneForm = new FormData();
  hygieneForm.append('orderId', 'ord-8841');
  hygieneForm.append('orderItemId', 'oi-8841-3');
  hygieneForm.append('quantity', '1');
  hygieneForm.append('reasonCode', 'CHANGED_MIND');
  const hygieneRes = await fetch(`${baseUrl}/api/customer/rma`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${customerToken}` },
    body: hygieneForm,
  });
  assert.equal(hygieneRes.status, 409);

  // DAMAGED_IN_TRANSIT without photo must return 400
  const noPhotoForm = new FormData();
  noPhotoForm.append('orderId', 'ord-8841');
  noPhotoForm.append('orderItemId', 'oi-8841-2');
  noPhotoForm.append('quantity', '1');
  noPhotoForm.append('reasonCode', 'DAMAGED_IN_TRANSIT');
  const noPhotoRes = await fetch(`${baseUrl}/api/customer/rma`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${customerToken}` },
    body: noPhotoForm,
  });
  assert.equal(noPhotoRes.status, 400);

  // Valid CHANGED_MIND return on KeyPro keyboard (₹15,499 <= ₹35,000 -> AI_AUTO_APPROVED)
  // First simulate STORE_CREDIT retention offer
  const simRes = await fetch(`${baseUrl}/api/customer/rma/simulate`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${customerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      orderId: 'ord-8841',
      orderItemId: 'oi-8841-2',
      quantity: 1,
      reasonCode: 'CHANGED_MIND',
      preferredResolution: 'STORE_CREDIT',
      hasPhoto: false,
    }),
  });
  assert.equal(simRes.status, 200);
  const simData = (await simRes.json()) as {
    restockingFee: number;
    bonusCredit: number;
    finalPayout: number;
    fastTrackEligible: boolean;
    retentionOffer: { totalGainOverCash: number };
    matchedPolicies: string[];
  };
  assert.equal(simData.restockingFee, 0);
  assert.ok(simData.bonusCredit > 0);
  assert.equal(simData.fastTrackEligible, true);
  assert.ok(simData.retentionOffer.totalGainOverCash > 0);
  assert.ok(simData.matchedPolicies.length > 0);

  const validForm = new FormData();
  validForm.append('orderId', 'ord-8841');
  validForm.append('orderItemId', 'oi-8841-2');
  validForm.append('quantity', '1');
  validForm.append('reasonCode', 'CHANGED_MIND');
  validForm.append('preferredResolution', 'STORE_CREDIT');
  validForm.append('customerNotes', 'Prefer full-size keyboard, taking Store Credit bonus.');
  const createRes = await fetch(`${baseUrl}/api/customer/rma`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${customerToken}` },
    body: validForm,
  });
  assert.equal(createRes.status, 201);
  const createdRma = (await createRes.json()) as {
    id: string;
    rmaCode: string;
    status: string;
    resolutionType: string;
    restockingFee: number;
  };
  assert.equal(createdRma.status, 'AI_AUTO_APPROVED');
  assert.equal(createdRma.resolutionType, 'STORE_CREDIT');
  assert.equal(createdRma.restockingFee, 0);

  // Mark as shipped -> IN_TRANSIT
  const shipRes = await fetch(`${baseUrl}/api/customer/rma/${createdRma.id}/ship`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${customerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ carrierName: 'Delhivery Express' }),
  });
  assert.equal(shipRes.status, 200);
  const shippedRma = (await shipRes.json()) as { status: string };
  assert.equal(shippedRma.status, 'IN_TRANSIT');

  // Download PDF packing slip
  const pdfRes = await fetch(`${baseUrl}/api/customer/rma/${createdRma.id}/slip`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(pdfRes.status, 200);
  const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
  assert.ok(pdfBuf.toString('utf8', 0, 8).startsWith('%PDF-1.4'));
});

test('Admin decision & Warehouse dock receive, AI Co-Pilot, and atomic inspect', async () => {
  // Support Agent approves rma-84921 (PENDING_REVIEW -> APPROVED)
  const decideRes = await fetch(`${baseUrl}/api/admin/rma/rma-84921/decide`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${supportToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      decision: 'APPROVED',
      resolutionType: 'FULL_REFUND',
      restockingFee: 0,
      remarks: 'Verified cracked panel in integration test.',
    }),
  });
  assert.equal(decideRes.status, 200);

  // Duplicate decide (APPROVED -> APPROVED) must fail with 409 InvalidStateTransitionException
  const dupDecideRes = await fetch(`${baseUrl}/api/admin/rma/rma-84921/decide`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${supportToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ decision: 'APPROVED' }),
  });
  assert.equal(dupDecideRes.status, 409);

  // Warehouse looks up RMA-2026-84921, receives at dock, runs AI Co-Pilot, and inspects
  const lookupRes = await fetch(`${baseUrl}/api/warehouse/rma/RMA-2026-84921`, {
    headers: { Authorization: `Bearer ${warehouseToken}` },
  });
  assert.equal(lookupRes.status, 200);
  const beforeInv = ((await lookupRes.json()) as { inventory: { scrap_count: number } }).inventory.scrap_count;

  const receiveRes = await fetch(`${baseUrl}/api/warehouse/rma/rma-84921/receive`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${warehouseToken}` },
  });
  assert.equal(receiveRes.status, 200);

  const aiAssistRes = await fetch(`${baseUrl}/api/warehouse/rma/rma-84921/ai-assist`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${warehouseToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ inspectorNotes: 'LCD panel cracked across left third, serial verified.' }),
  });
  assert.equal(aiAssistRes.status, 200);
  const aiAssist = (await aiAssistRes.json()) as { suggestedConditionGrade: string };
  assert.equal(aiAssist.suggestedConditionGrade, 'GRADE_C_DEFECTIVE');

  const inspectRes = await fetch(`${baseUrl}/api/warehouse/rma/rma-84921/inspect`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${warehouseToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      inspectorNotes: 'LCD shattered, routed to scrap.',
      conditionGrade: 'GRADE_C_DEFECTIVE',
      serialNumberVerified: true,
      disposition: 'SCRAP_WRITE_OFF',
    }),
  });
  assert.equal(inspectRes.status, 200);
  const inspectData = (await inspectRes.json()) as {
    rma: { status: string };
    updatedInventory: { scrap_count: number };
  };
  assert.equal(inspectData.rma.status, 'RESOLVED');
  assert.equal(inspectData.updatedInventory.scrap_count, beforeInv + 1);

  // Verify retention & ESG analytics reflect retained STORE_CREDIT and recovered units
  const analyticsRes = await fetch(`${baseUrl}/api/admin/analytics`, {
    headers: { Authorization: `Bearer ${supportToken}` },
  });
  assert.equal(analyticsRes.status, 200);
  const analytics = (await analyticsRes.json()) as {
    revenueRetained: number;
    retentionRate: number;
    esg: { ewasteDivertedKg: number; recoveryValue: number; unitsRecovered: number };
  };
  assert.ok(analytics.revenueRetained > 0);
  assert.ok(analytics.retentionRate > 0);
  assert.ok(analytics.esg.ewasteDivertedKg > 0);
  assert.ok(analytics.esg.recoveryValue > 0);
});

test('Storefront catalog, customer purchase, and email-domain role routing work end-to-end', async () => {
  // 1. Register new accounts using domain-based role routing
  const regCustomer = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Aarav Test',
      email: 'aarav.test@gmail.com',
      password: 'Password@123',
    }),
  });
  assert.equal(regCustomer.status, 201);
  const custData = (await regCustomer.json()) as { token: string; user: { role: string } };
  assert.equal(custData.user.role, 'CUSTOMER');

  const regSupport = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Support Test',
      email: 'agent.test@support.intellireturn',
      password: 'Password@123',
    }),
  });
  assert.equal(regSupport.status, 201);
  const supData = (await regSupport.json()) as { user: { role: string } };
  assert.equal(supData.user.role, 'SUPPORT_AGENT');

  const regWarehouse = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Warehouse Test',
      email: 'dock.test@warehouse.intellireturn',
      password: 'Password@123',
    }),
  });
  assert.equal(regWarehouse.status, 201);
  const whData = (await regWarehouse.json()) as { user: { role: string } };
  assert.equal(whData.user.role, 'WAREHOUSE_OPS');

  // 2. Fetch storefront catalog and place an order as the newly registered customer
  const shopRes = await fetch(`${baseUrl}/api/shop/products`);
  assert.equal(shopRes.status, 200);
  const products = (await shopRes.json()) as Array<{ id: string; sellableStock: number }>;
  const dock = products.find((p) => p.id === 'prod-dck-210');
  assert.ok(dock && dock.sellableStock > 0);

  const buyRes = await fetch(`${baseUrl}/api/customer/orders`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${custData.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ items: [{ productId: 'prod-dck-210', quantity: 1 }] }),
  });
  assert.equal(buyRes.status, 201);
  const createdOrder = (await buyRes.json()) as {
    id: string;
    orderNumber: string;
    orderItems: Array<{ id: string; eligible: boolean }>;
  };
  assert.ok(createdOrder.orderNumber.startsWith('ORD-2026-'));
  assert.equal(createdOrder.orderItems[0].eligible, true);

  // 3. Buy a multi-variant iPhone 16 (Black) and submit a variant Exchange RMA for Ultramarine
  const iphone = products.find((p) => p.id === 'prod-iphone-16') as
    | { id: string; variants?: Array<{ id: string; name: string }> }
    | undefined;
  assert.ok(iphone && iphone.variants && iphone.variants.length >= 2);

  const buyIphoneRes = await fetch(`${baseUrl}/api/customer/orders`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${custData.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      items: [{ productId: 'prod-iphone-16', variantId: 'var-ip16-black', quantity: 1 }],
    }),
  });
  assert.equal(buyIphoneRes.status, 201);
  const iphoneOrder = (await buyIphoneRes.json()) as {
    id: string;
    orderItems: Array<{ id: string; variantName: string }>;
  };
  assert.equal(iphoneOrder.orderItems[0].variantName, 'Black · 256GB');

  const exForm = new FormData();
  exForm.append('orderId', iphoneOrder.id);
  exForm.append('orderItemId', iphoneOrder.orderItems[0].id);
  exForm.append('quantity', '1');
  exForm.append('reasonCode', 'CHANGED_MIND');
  exForm.append('preferredResolution', 'REPLACEMENT');
  exForm.append('exchangeVariant', 'Ultramarine · 128GB');
  exForm.append('customerNotes', 'Unopened box, prefer Ultramarine color variant.');

  const exRes = await fetch(`${baseUrl}/api/customer/rma`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${custData.token}` },
    body: exForm,
  });
  assert.equal(exRes.status, 201);
  const exRma = (await exRes.json()) as {
    resolutionType: string;
    variantName: string;
    exchangeVariant: string;
    restockingFee: number;
  };
  assert.equal(exRma.resolutionType, 'REPLACEMENT');
  assert.equal(exRma.variantName, 'Black · 256GB');
  assert.equal(exRma.exchangeVariant, 'Ultramarine · 128GB');
  assert.equal(exRma.restockingFee, 0);
});

test('Store-Credit Wallet, explainable fraudSignals, and carrier webhook simulator work end-to-end', async () => {
  // 1. Verify Rahul's wallet and applyStoreCredit deduction on purchase
  const walletBeforeRes = await fetch(`${baseUrl}/api/customer/wallet`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(walletBeforeRes.status, 200);
  const walletBefore = ((await walletBeforeRes.json()) as { storeCreditBalance: number }).storeCreditBalance;
  assert.ok(walletBefore >= 1500);

  const buyRes = await fetch(`${baseUrl}/api/customer/orders`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${customerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ items: [{ productId: 'prod-dck-210', quantity: 1 }], applyStoreCredit: true }),
  });
  assert.equal(buyRes.status, 201);
  const order = (await buyRes.json()) as {
    totalAmount: number;
    storeCreditApplied: number;
    netPayable: number;
    remainingStoreCredit: number;
  };
  const expectedApplied = Number(Math.min(walletBefore, order.totalAmount).toFixed(2));
  const expectedRemaining = Number(Math.max(0, walletBefore - expectedApplied).toFixed(2));
  assert.equal(order.storeCreditApplied, expectedApplied);
  assert.equal(order.netPayable, Number((order.totalAmount - expectedApplied).toFixed(2)));
  assert.equal(order.remainingStoreCredit, expectedRemaining);

  // 2. Register fresh customer with 0 prior returns so AI_AUTO_APPROVED + wallet earn + webhook flow deterministically
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Wallet Demo',
      email: 'wallet.demo@gmail.com',
      password: 'Password@123',
    }),
  });
  assert.equal(regRes.status, 201);
  const demoAuth = (await regRes.json()) as { token: string };

  const demoOrderRes = await fetch(`${baseUrl}/api/customer/orders`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${demoAuth.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ items: [{ productId: 'prod-dck-210', quantity: 1 }] }),
  });
  assert.equal(demoOrderRes.status, 201);
  const demoOrder = (await demoOrderRes.json()) as { id: string; orderItems: Array<{ id: string }> };

  const form = new FormData();
  form.append('orderId', demoOrder.id);
  form.append('orderItemId', demoOrder.orderItems[0].id);
  form.append('quantity', '1');
  form.append('reasonCode', 'DEFECTIVE');
  form.append('preferredResolution', 'STORE_CREDIT');
  form.append('customerNotes', 'USB-C port drops display intermittently.');

  const rmaRes = await fetch(`${baseUrl}/api/customer/rma`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${demoAuth.token}` },
    body: form,
  });
  assert.equal(rmaRes.status, 201);
  const createdRma = (await rmaRes.json()) as {
    id: string;
    status: string;
    refundAmount: number;
    fraudSignals?: string[];
  };
  assert.equal(createdRma.status, 'AI_AUTO_APPROVED');
  assert.ok(Array.isArray(createdRma.fraudSignals) && createdRma.fraudSignals.length >= 3);

  const walletAfterRes = await fetch(`${baseUrl}/api/customer/wallet`, {
    headers: { Authorization: `Bearer ${demoAuth.token}` },
  });
  const walletAfter = ((await walletAfterRes.json()) as { storeCreditBalance: number }).storeCreditBalance;
  assert.equal(walletAfter, createdRma.refundAmount);

  // 3. Simulate Carrier Webhook: AI_AUTO_APPROVED -> IN_TRANSIT -> RECEIVED -> 409 on repeat
  const hook1 = await fetch(`${baseUrl}/api/customer/rma/${createdRma.id}/carrier-webhook`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${demoAuth.token}` },
  });
  assert.equal(hook1.status, 200);
  assert.equal(((await hook1.json()) as { status: string }).status, 'IN_TRANSIT');

  const hook2 = await fetch(`${baseUrl}/api/customer/rma/${createdRma.id}/carrier-webhook`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${demoAuth.token}` },
  });
  assert.equal(hook2.status, 200);
  assert.equal(((await hook2.json()) as { status: string }).status, 'RECEIVED');

  const hook3 = await fetch(`${baseUrl}/api/customer/rma/${createdRma.id}/carrier-webhook`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${demoAuth.token}` },
  });
  assert.equal(hook3.status, 409);
});

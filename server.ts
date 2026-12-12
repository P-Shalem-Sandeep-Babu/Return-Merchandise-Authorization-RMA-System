import type http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import swaggerUi from 'swagger-ui-express';
import {
  ActorType,
  AiRecommendedAction,
  ConditionGrade,
  Disposition,
  InvalidStateTransitionException,
  OptimisticLockException,
  ReasonCode,
  ResolutionType,
  RmaStatus,
  UserRole,
  applyAtomicInventoryUpdate,
  assertValidTransition,
  buildExplainableFraudSignals,
  calculateFinancials,
  computeAdminAnalytics,
  evaluateItemEligibility,
  generateRmaPackingSlipPdf,
  type RmaRecord,
} from './server/rmaEngine';
import { hashPassword, verifyPassword, type UserRecord } from './server/seedData';
import { getAiEngineStatus, retrieveTopPolicyChunks, runMultimodalRmaTriage, runWarehouseAiAssist } from './server/aiService';
import { createRepository } from './server/supabaseStore';
import { openApiSpec } from './server/openApiSpec';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const ALLOW_WORKSPACE_SWITCH = String(process.env.ALLOW_WORKSPACE_SWITCH ?? 'false').toLowerCase() === 'true';

function resolveJwtSecret(): string {
  const envSecret = String(process.env.JWT_SECRET || '').trim();
  if (envSecret) return envSecret;

  // Persist an auto-generated local dev key so browser sessions survive dev server restarts
  const keyFile = path.join(os.tmpdir(), 'intellireturn-dev-jwt.key');
  try {
    if (fs.existsSync(keyFile)) {
      const existing = fs.readFileSync(keyFile, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(keyFile, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const JWT_SECRET = resolveJwtSecret();
const TOKEN_TTL_SECONDS = 60 * 60 * 12; // 12 hours

const repo = createRepository();

interface JwtPayload {
  sub: string;
  email: string;
  fullName: string;
  role: UserRole;
  iat: number;
  exp: number;
}

interface AuthenticatedRequest extends Request {
  user?: JwtPayload;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const padLen = (4 - (input.length % 4)) % 4;
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function signJwt(user: UserRecord): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload: JwtPayload = {
    sub: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    iat: now,
    exp: now + TOKEN_TTL_SECONDS,
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = base64UrlEncode(
    crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${encodedPayload}`).digest()
  );
  return `${header}.${encodedPayload}.${signature}`;
}

function verifyJwt(token: string): JwtPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, encodedPayload, signature] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${encodedPayload}`).digest()
  );
  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(base64UrlDecode(encodedPayload)) as JwtPayload;
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing or invalid Authorization Bearer token. Please sign in again.',
    });
    return;
  }
  const token = authHeader.slice(7).trim();
  const payload = verifyJwt(token);
  if (!payload) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Session token is expired or invalid. Please authenticate again.',
    });
    return;
  }
  req.user = payload;
  next();
}

function requireRoles(...roles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({
        error: 'Forbidden',
        message: `Role ${req.user.role} is not authorized to access this resource.`,
      });
      return;
    }
    next();
  };
}

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_IMAGE_MIMES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only JPEG, PNG, and WEBP image uploads are supported.'));
    }
  },
});

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

// Security headers for static & API responses (iframe-compatible)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

function handleRouteError(res: Response, err: unknown, fallbackMessage: string): void {
  if (err instanceof OptimisticLockException) {
    res.status(409).json({
      error: 'OptimisticLockException',
      message: err.message,
    });
    return;
  }
  const message = err instanceof Error ? err.message : fallbackMessage;
  console.error('[API Error]', err);
  res.status(500).json({ error: 'Internal Server Error', message });
}

// OpenAPI 3.0 & Swagger UI
app.get('/api/openapi.json', (_req, res) => {
  res.json(openApiSpec);
});
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', backend: repo.mode, aiEngine: getAiEngineStatus() });
});

// Bootstrap endpoint: supplies all workspace personas & UI metadata from the backend
app.get('/api/bootstrap', async (_req, res) => {
  try {
    const workspaces = await repo.getWorkspacePersonas();
    res.json({
      backendMode: repo.mode,
      workspaceSwitchEnabled: ALLOW_WORKSPACE_SWITCH,
      aiEngine: getAiEngineStatus(),
      workspaces,
    });
  } catch (err) {
    handleRouteError(res, err, 'Failed to load backend bootstrap configuration.');
  }
});

// Serve uploaded customer proof images safely when using in-memory fallback
app.get('/api/uploads/:id', (req, res) => {
  const id = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const item = repo.getInMemoryUpload(id);
  if (!item) {
    res.status(404).json({ error: 'Not Found', message: 'Uploaded evidence image not found.' });
    return;
  }
  res.setHeader('Content-Type', item.mimeType);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.send(item.buffer);
});

// ============================================================================
// AUTHENTICATION ENDPOINTS
// ============================================================================

function resolveRoleFromEmail(email: string, fallbackRole: UserRole = UserRole.CUSTOMER): UserRole {
  const domain = (email.split('@')[1] || '').trim().toLowerCase();
  if (domain === 'support.intellireturn' || domain.startsWith('support.intellireturn.')) {
    return UserRole.SUPPORT_AGENT;
  }
  if (domain === 'warehouse.intellireturn' || domain.startsWith('warehouse.intellireturn.')) {
    return UserRole.WAREHOUSE_OPS;
  }
  if (domain === 'gmail.com') {
    return UserRole.CUSTOMER;
  }
  return fallbackRole;
}

app.post('/api/auth/login', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!email || !password) {
      res.status(400).json({ error: 'Bad Request', message: 'Email and password are required.' });
      return;
    }

    const user = await repo.findUserByEmail(email);
    if (!user || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid email or password.' });
      return;
    }

    const effectiveRole = resolveRoleFromEmail(user.email, user.role);
    const effectiveUser: UserRecord = { ...user, role: effectiveRole };
    const token = signJwt(effectiveUser);
    res.json({
      token,
      user: {
        id: effectiveUser.id,
        fullName: effectiveUser.fullName,
        email: effectiveUser.email,
        role: effectiveUser.role,
        storeCreditBalance: Number(effectiveUser.storeCreditBalance ?? 0),
      },
    });
  } catch (err) {
    handleRouteError(res, err, 'Failed to authenticate user.');
  }
});

app.post('/api/auth/workspace-switch', async (req, res) => {
  if (!ALLOW_WORKSPACE_SWITCH) {
    res.status(403).json({
      error: 'Forbidden',
      message: 'Workspace quick-switch is disabled on this server.',
    });
    return;
  }

  try {
    const userId = String(req.body?.userId || '').trim();
    const role = String(req.body?.role || '').trim().toUpperCase() as UserRole;

    let user: UserRecord | null = null;
    if (userId) {
      user = await repo.findUserById(userId);
    } else if (role) {
      const personas = await repo.getWorkspacePersonas();
      const target = personas.find((p) => p.role === role);
      if (target) {
        user = await repo.findUserById(target.id);
      }
    }

    if (!user) {
      res.status(404).json({ error: 'Not Found', message: 'Workspace persona not found.' });
      return;
    }

    const effectiveRole = resolveRoleFromEmail(user.email, user.role);
    const effectiveUser: UserRecord = { ...user, role: effectiveRole };
    const token = signJwt(effectiveUser);
    res.json({
      token,
      user: {
        id: effectiveUser.id,
        fullName: effectiveUser.fullName,
        email: effectiveUser.email,
        role: effectiveUser.role,
        storeCreditBalance: Number(effectiveUser.storeCreditBalance ?? 0),
      },
    });
  } catch (err) {
    handleRouteError(res, err, 'Failed to switch workspace persona.');
  }
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const fullName = String(req.body?.fullName || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!fullName || !email || password.length < 6) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Full name, valid email, and password (minimum 6 characters) are required.',
      });
      return;
    }

    const existing = await repo.findUserByEmail(email);
    if (existing) {
      res.status(409).json({
        error: 'Conflict',
        message: 'An account with this email already exists.',
      });
      return;
    }

    const role = resolveRoleFromEmail(email, UserRole.CUSTOMER);
    const { salt, hash } = hashPassword(password);
    const newUser: UserRecord = {
      id: `usr-${crypto.randomUUID().slice(0, 8)}`,
      fullName,
      email,
      role,
      passwordSalt: salt,
      passwordHash: hash,
    };

    await repo.createUser(newUser);

    // Give newly registered demo customers a sample delivered order so Portal A is immediately interactive
    if (role === UserRole.CUSTOMER) {
      await repo.createSampleOrderForCustomer(newUser.id);
    }

    const token = signJwt(newUser);
    res.status(201).json({
      token,
      user: {
        id: newUser.id,
        fullName: newUser.fullName,
        email: newUser.email,
        role: newUser.role,
        storeCreditBalance: Number(newUser.storeCreditBalance ?? 0),
      },
    });
  } catch (err) {
    handleRouteError(res, err, 'Failed to register user.');
  }
});

// ============================================================================
// STOREFRONT CATALOG & PORTAL A: CUSTOMER PORTAL ENDPOINTS
// ============================================================================

app.get('/api/shop/products', async (_req: Request, res: Response) => {
  try {
    const products = await repo.getShopProducts();
    res.json(products);
  } catch (err) {
    handleRouteError(res, err, 'Failed to load storefront products.');
  }
});

app.post(
  '/api/customer/orders',
  requireAuth,
  requireRoles(UserRole.CUSTOMER),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rawItems = Array.isArray(req.body?.items)
        ? req.body.items
        : req.body?.productId
          ? [{ productId: req.body.productId, variantId: req.body.variantId, quantity: req.body.quantity || 1 }]
          : [];

      const items = rawItems
        .map((i: Record<string, unknown>) => ({
          productId: String(i.productId || '').trim(),
          variantId: i.variantId ? String(i.variantId).trim() : undefined,
          quantity: Math.max(1, Math.floor(Number(i.quantity || 1))),
        }))
        .filter((i: { productId: string }) => Boolean(i.productId));

      if (items.length === 0) {
        res.status(400).json({
          error: 'Bad Request',
          message: 'Select at least one product to place an order.',
        });
        return;
      }

      const applyStoreCredit = Boolean(req.body?.applyStoreCredit);
      const created = await repo.createCustomerOrder(req.user!.sub, items);
      let storeCreditApplied = 0;
      let remainingStoreCredit = await repo.getUserStoreCreditBalance(req.user!.sub);
      if (applyStoreCredit && remainingStoreCredit > 0) {
        storeCreditApplied = Number(Math.min(remainingStoreCredit, created.totalAmount).toFixed(2));
        remainingStoreCredit = await repo.adjustUserStoreCreditBalance(req.user!.sub, -storeCreditApplied);
      }

      const enriched = {
        ...created,
        storeCreditApplied,
        netPayable: Number(Math.max(0, created.totalAmount - storeCreditApplied).toFixed(2)),
        remainingStoreCredit,
        orderItems: created.orderItems.map((item) => {
          const eligibility = evaluateItemEligibility(item, created.deliveredDate);
          return {
            ...item,
            eligibilityStatus: eligibility.badgeLabel,
            eligibilityReason: eligibility.reason,
            eligible: eligibility.eligible,
            remainingQuantity: eligibility.remainingQuantity,
            daysSinceDelivery: eligibility.daysSinceDelivery,
          };
        }),
      };

      res.status(201).json(enriched);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Insufficient stock')) {
        res.status(409).json({ error: 'Conflict', message: err.message });
        return;
      }
      handleRouteError(res, err, 'Failed to place customer order.');
    }
  }
);

app.get(
  '/api/customer/orders',
  requireAuth,
  requireRoles(UserRole.CUSTOMER),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const customerId = req.user!.sub;
      const orders = await repo.getOrdersByCustomerId(customerId);
      const enriched = orders.map((order) => ({
        ...order,
        orderItems: order.orderItems.map((item) => {
          const eligibility = evaluateItemEligibility(item, order.deliveredDate);
          return {
            ...item,
            eligibilityStatus: eligibility.badgeLabel,
            eligibilityReason: eligibility.reason,
            eligible: eligibility.eligible,
            remainingQuantity: eligibility.remainingQuantity,
            daysSinceDelivery: eligibility.daysSinceDelivery,
          };
        }),
      }));

      res.json(enriched);
    } catch (err) {
      handleRouteError(res, err, 'Failed to load customer orders.');
    }
  }
);

app.get(
  '/api/customer/wallet',
  requireAuth,
  requireRoles(UserRole.CUSTOMER),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const storeCreditBalance = await repo.getUserStoreCreditBalance(req.user!.sub);
      res.json({ storeCreditBalance });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load store credit wallet.');
    }
  }
);

app.get(
  '/api/customer/rma',
  requireAuth,
  requireRoles(UserRole.CUSTOMER),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const customerRmas = await repo.getRmasByCustomerId(req.user!.sub);
      res.json(
        customerRmas.map((r) => ({
          ...r,
          fraudSignals: buildExplainableFraudSignals(r),
        }))
      );
    } catch (err) {
      handleRouteError(res, err, 'Failed to load customer RMAs.');
    }
  }
);

app.post(
  '/api/customer/rma/simulate',
  requireAuth,
  requireRoles(UserRole.CUSTOMER),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const customer = req.user!;
      const orderId = String(req.body?.orderId || '').trim();
      const orderItemId = String(req.body?.orderItemId || '').trim();
      const quantity = Math.max(1, Math.floor(Number(req.body?.quantity || 1)));
      const reasonCode = String(req.body?.reasonCode || ReasonCode.DAMAGED_IN_TRANSIT).trim() as ReasonCode;
      const preferredResolutionRaw = String(req.body?.preferredResolution || '').trim().toUpperCase();
      const preferredResolution = Object.values(ResolutionType).includes(preferredResolutionRaw as ResolutionType)
        ? (preferredResolutionRaw as ResolutionType)
        : undefined;
      const hasPhoto = Boolean(req.body?.hasPhoto);

      const order = await repo.findOrderForCustomer(orderId, customer.sub);
      if (!order) {
        res.status(404).json({ error: 'Not Found', message: 'Order not found for your account.' });
        return;
      }
      const item = order.orderItems.find((i) => i.id === orderItemId);
      if (!item) {
        res.status(404).json({ error: 'Not Found', message: 'Order item not found.' });
        return;
      }

      const customerStats = await repo.getCustomerReturnStats(customer.sub);
      const selectedFinancials = calculateFinancials(
        item.unitPrice,
        quantity,
        reasonCode,
        undefined,
        preferredResolution
      );
      const cashFinancials = calculateFinancials(item.unitPrice, quantity, reasonCode);
      const creditFinancials = calculateFinancials(
        item.unitPrice,
        quantity,
        reasonCode,
        undefined,
        ResolutionType.STORE_CREDIT
      );

      const requiresPhoto = reasonCode === ReasonCode.DAMAGED_IN_TRANSIT;
      const velocityBlocked = customerStats.returnsLast30Days > 3 || customerStats.fraudRiskScore > 70;
      const highValueEscalation = selectedFinancials.grossAmount > 35000;
      const fastTrackEligible =
        !velocityBlocked && !highValueEscalation && (!requiresPhoto || hasPhoto);

      const matchedPolicies = retrieveTopPolicyChunks(
        `${item.category} ${reasonCode} ${item.productName}`,
        2
      ).map((p) => p.content);

      res.json({
        grossAmount: selectedFinancials.grossAmount,
        restockingFee: selectedFinancials.restockingFee,
        bonusCredit: selectedFinancials.bonusCredit,
        finalPayout: selectedFinancials.refundAmount,
        resolutionType: selectedFinancials.resolutionType,
        fastTrackEligible,
        escalationReason: velocityBlocked
          ? 'Account velocity / risk guardrail triggers human review (Policy §5.1).'
          : highValueEscalation
            ? 'Gross value exceeds ₹35,000 fast-track cap (Policy §2.4).'
            : requiresPhoto && !hasPhoto
              ? 'Attach damage proof photo for instant AI fast-track (Policy §2.1).'
              : null,
        retentionOffer: {
          storeCreditPayout: creditFinancials.refundAmount,
          bonusAmount: creditFinancials.bonusCredit,
          feeWaived: cashFinancials.restockingFee,
          totalGainOverCash: Number(
            (creditFinancials.refundAmount - cashFinancials.refundAmount).toFixed(2)
          ),
        },
        matchedPolicies,
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to simulate RMA policy & payout.');
    }
  }
);

app.post(
  '/api/customer/rma',
  requireAuth,
  requireRoles(UserRole.CUSTOMER),
  upload.single('proofImage'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const customer = req.user!;
      const orderId = String(req.body?.orderId || '').trim();
      const orderItemId = String(req.body?.orderItemId || '').trim();
      const quantity = Number(req.body?.quantity || 1);
      const reasonCode = String(req.body?.reasonCode || '').trim() as ReasonCode;
      const customerNotes = String(req.body?.customerNotes || '').trim();
      const preferredRaw = String(req.body?.preferredResolution || '').trim().toUpperCase();
      const preferredResolution = Object.values(ResolutionType).includes(preferredRaw as ResolutionType)
        ? (preferredRaw as ResolutionType)
        : undefined;
      const exchangeVariant = String(req.body?.exchangeVariant || '').trim() || null;

      if (!orderId || !orderItemId || !Object.values(ReasonCode).includes(reasonCode)) {
        res.status(400).json({
          error: 'Bad Request',
          message: 'Valid orderId, orderItemId, and reasonCode are required.',
        });
        return;
      }

      const order = await repo.findOrderForCustomer(orderId, customer.sub);
      if (!order) {
        res.status(404).json({ error: 'Not Found', message: 'Order not found for your account.' });
        return;
      }

      const item = order.orderItems.find((i) => i.id === orderItemId);
      if (!item) {
        res.status(404).json({ error: 'Not Found', message: 'Order item not found.' });
        return;
      }

      const eligibility = evaluateItemEligibility(item, order.deliveredDate);
      if (!eligibility.eligible) {
        res.status(409).json({
          error: 'Conflict',
          message: `Item is not eligible for return: ${eligibility.badgeLabel}. ${eligibility.reason}`,
        });
        return;
      }

      if (!Number.isInteger(quantity) || quantity < 1 || quantity > eligibility.remainingQuantity) {
        res.status(400).json({
          error: 'Bad Request',
          message: `Return quantity must be between 1 and ${eligibility.remainingQuantity}.`,
        });
        return;
      }

      if (reasonCode === ReasonCode.DAMAGED_IN_TRANSIT && !req.file) {
        res.status(400).json({
          error: 'Bad Request',
          message: 'Photo proof is required for Damaged in Transit claims under Policy §2.1.',
        });
        return;
      }

      let proofImageUrl: string | null = null;
      if (req.file) {
        proofImageUrl = await repo.uploadProofImage(req.file.buffer, req.file.mimetype);
      }

      const customerStats = await repo.getCustomerReturnStats(customer.sub);

      // Run Multimodal AI Triage & Policy RAG (with deterministic offline fallback)
      const triage = await runMultimodalRmaTriage({
        productName: item.productName,
        sku: item.sku,
        category: item.category,
        unitPrice: item.unitPrice,
        quantity,
        reasonCode,
        customerNotes,
        customerReturnsLast30Days: customerStats.returnsLast30Days,
        customerFraudRiskScore: customerStats.fraudRiskScore,
        proofImageBuffer: req.file?.buffer,
        proofImageMimeType: req.file?.mimetype,
      });

      const isRetentionChoice =
        preferredResolution === ResolutionType.STORE_CREDIT ||
        preferredResolution === ResolutionType.REPLACEMENT;
      const financials = calculateFinancials(
        item.unitPrice,
        quantity,
        reasonCode,
        isRetentionChoice ? undefined : triage.suggestedRestockingFee,
        preferredResolution
      );

      const grossValue = financials.grossAmount;
      const velocityEscalation = customerStats.returnsLast30Days > 3 || customerStats.fraudRiskScore > 70;
      const qualifiesAutoApprove =
        !velocityEscalation &&
        (triage.aiRecommendedAction === AiRecommendedAction.AUTO_APPROVE ||
          triage.aiRecommendedAction === AiRecommendedAction.APPROVE_WITH_FEE) &&
        grossValue <= 35000 &&
        triage.fraudRiskScore < 55;

      const nextStatus = qualifiesAutoApprove
        ? RmaStatus.AI_AUTO_APPROVED
        : RmaStatus.PENDING_REVIEW;

      const { seq, rmaId, rmaCode } = await repo.allocateNextRmaCode();
      const nowIso = new Date().toISOString();

      const newRma: RmaRecord = {
        id: rmaId,
        rmaCode,
        orderId: order.id,
        orderNumber: order.orderNumber,
        orderItemId: item.id,
        customerId: customer.sub,
        customerName: customer.fullName,
        customerEmail: customer.email,
        productId: item.productId,
        productName: item.productName,
        sku: item.sku,
        category: item.category,
        quantity,
        unitPrice: item.unitPrice,
        refundAmount: financials.refundAmount,
        restockingFee: financials.restockingFee,
        status: nextStatus,
        reasonCode,
        customerNotes: customerNotes || 'Customer submitted return via portal.',
        proofImageUrl,
        referenceImageUrl: item.referenceImageUrl,
        variantName: item.variantName || null,
        exchangeVariant: financials.resolutionType === ResolutionType.REPLACEMENT ? exchangeVariant : null,
        trackingNumber: `TRK-DLV-${seq}91`,
        aiRecommendedAction: triage.aiRecommendedAction,
        aiReasoningSummary: triage.aiReasoningSummary,
        visionDamageDetected: triage.visionDamageDetected,
        visionConfidenceScore: triage.visionConfidenceScore,
        visionFindings: triage.visionFindings,
        fraudRiskScore: triage.fraudRiskScore,
        fraudSignals: triage.fraudSignals,
        storeCreditCredited: false,
        citedPolicyClauses: triage.citedPolicyClauses,
        resolutionType: financials.resolutionType,
        createdAt: nowIso,
        updatedAt: nowIso,
        auditLogs: [
          {
            id: `al-${crypto.randomUUID().slice(0, 8)}`,
            fromStatus: null,
            toStatus: RmaStatus.REQUESTED,
            actorType: ActorType.CUSTOMER,
            actorName: customer.fullName,
            remarks: `Submitted ${financials.resolutionType === ResolutionType.REPLACEMENT ? 'exchange' : 'return'} request (${reasonCode}) for qty ${quantity}${item.variantName ? ` [${item.variantName}]` : ''}${exchangeVariant && financials.resolutionType === ResolutionType.REPLACEMENT ? ` → Exchange for ${exchangeVariant}` : ''}.`,
            timestamp: nowIso,
          },
          {
            id: `al-${crypto.randomUUID().slice(0, 8)}`,
            fromStatus: RmaStatus.REQUESTED,
            toStatus: nextStatus,
            actorType: ActorType.SYSTEM_AI,
            actorName: 'IntelliReturn Multimodal Triage (Gemini)',
            remarks: `${triage.aiRecommendedAction} — Vision confidence ${triage.visionConfidenceScore}%, Fraud risk ${triage.fraudRiskScore}/100.`,
            timestamp: nowIso,
          },
        ],
        warehouseInspection: null,
      };

      if (
        nextStatus === RmaStatus.AI_AUTO_APPROVED &&
        financials.resolutionType === ResolutionType.STORE_CREDIT &&
        newRma.refundAmount > 0 &&
        !newRma.storeCreditCredited
      ) {
        await repo.adjustUserStoreCreditBalance(customer.sub, newRma.refundAmount);
        newRma.storeCreditCredited = true;
      }

      await repo.incrementOrderItemReturned(item.id, quantity);
      await repo.createRma(newRma);
      await repo.updateUserFraudRiskScore(
        customer.sub,
        Math.round((customerStats.fraudRiskScore + triage.fraudRiskScore) / 2)
      );

      res.status(201).json(newRma);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to process RMA request.';
      res.status(502).json({
        error: 'AI Triage Service Error',
        message,
      });
    }
  }
);

app.get(
  '/api/customer/rma/:id/slip',
  requireAuth,
  requireRoles(UserRole.CUSTOMER, UserRole.SUPPORT_AGENT, UserRole.ADMIN, UserRole.WAREHOUSE_OPS),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rma = await repo.findRmaByIdOrCode(String(req.params.id || ''));
      if (!rma) {
        res.status(404).json({ error: 'Not Found', message: 'RMA not found.' });
        return;
      }
      if (req.user!.role === UserRole.CUSTOMER && rma.customerId !== req.user!.sub) {
        res.status(403).json({ error: 'Forbidden', message: 'You cannot access another customer packing slip.' });
        return;
      }

      const pdfBuffer = generateRmaPackingSlipPdf(rma);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${rma.rmaCode}-packing-slip.pdf"`);
      res.send(pdfBuffer);
    } catch (err) {
      handleRouteError(res, err, 'Failed to generate packing slip.');
    }
  }
);

app.post(
  '/api/customer/rma/:id/ship',
  requireAuth,
  requireRoles(UserRole.CUSTOMER),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rma = await repo.findRmaByIdOrCode(String(req.params.id || ''));
      if (!rma) {
        res.status(404).json({ error: 'Not Found', message: 'RMA not found.' });
        return;
      }
      if (rma.customerId !== req.user!.sub) {
        res.status(403).json({ error: 'Forbidden', message: 'You cannot ship another customer RMA.' });
        return;
      }

      try {
        assertValidTransition(
          rma.status,
          RmaStatus.IN_TRANSIT,
          'Only APPROVED or AI_AUTO_APPROVED RMAs can be marked as shipped (IN_TRANSIT).'
        );
      } catch (err: unknown) {
        if (err instanceof InvalidStateTransitionException) {
          res.status(409).json({
            error: 'InvalidStateTransitionException',
            message: err.message,
            currentStatus: err.currentStatus,
            targetStatus: err.targetStatus,
          });
          return;
        }
        throw err;
      }

      const trackingNumber = String(req.body?.trackingNumber || '').trim();
      const carrierName = String(req.body?.carrierName || 'Delhivery Express').trim();
      const previousStatus = rma.status;
      if (trackingNumber) {
        rma.trackingNumber = trackingNumber;
      }
      rma.status = RmaStatus.IN_TRANSIT;
      rma.updatedAt = new Date().toISOString();

      const newLog = {
        id: `al-${crypto.randomUUID().slice(0, 8)}`,
        fromStatus: previousStatus,
        toStatus: RmaStatus.IN_TRANSIT,
        actorType: ActorType.CUSTOMER,
        actorName: req.user!.fullName,
        remarks: `Customer handed package to ${carrierName} (Tracking: ${rma.trackingNumber}).`,
        timestamp: rma.updatedAt,
      };
      rma.auditLogs.push(newLog);

      await repo.updateRmaAndAppendLogs(rma, [newLog]);
      res.json(rma);
    } catch (err) {
      handleRouteError(res, err, 'Failed to mark RMA as shipped.');
    }
  }
);

app.post(
  '/api/customer/rma/:id/carrier-webhook',
  requireAuth,
  requireRoles(UserRole.CUSTOMER),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rma = await repo.findRmaByIdOrCode(String(req.params.id || ''));
      if (!rma) {
        res.status(404).json({ error: 'Not Found', message: 'RMA not found.' });
        return;
      }
      if (rma.customerId !== req.user!.sub) {
        res.status(403).json({ error: 'Forbidden', message: 'You cannot simulate carrier events for another customer.' });
        return;
      }

      const previousStatus = rma.status;
      let targetStatus: RmaStatus;
      let carrierRemarks: string;
      if (rma.status === RmaStatus.AI_AUTO_APPROVED || rma.status === RmaStatus.APPROVED) {
        targetStatus = RmaStatus.IN_TRANSIT;
        carrierRemarks = `Carrier webhook: Pickup scanned by Delhivery Express (AWB: ${rma.trackingNumber}).`;
      } else if (rma.status === RmaStatus.IN_TRANSIT) {
        targetStatus = RmaStatus.RECEIVED;
        carrierRemarks = `Carrier webhook: Parcel delivered to Whitefield Gate 4B Receiving Dock (AWB: ${rma.trackingNumber}).`;
      } else {
        res.status(409).json({
          error: 'InvalidStateTransitionException',
          message: `Carrier webhook simulation applies to APPROVED, AI_AUTO_APPROVED, or IN_TRANSIT RMAs (current: ${rma.status}).`,
          currentStatus: rma.status,
          targetStatus: RmaStatus.IN_TRANSIT,
        });
        return;
      }

      assertValidTransition(previousStatus, targetStatus);
      rma.status = targetStatus;
      rma.updatedAt = new Date().toISOString();

      const newLog = {
        id: `al-${crypto.randomUUID().slice(0, 8)}`,
        fromStatus: previousStatus,
        toStatus: targetStatus,
        actorType: ActorType.SYSTEM_AI,
        actorName: 'Carrier Telemetry Webhook',
        remarks: carrierRemarks,
        timestamp: rma.updatedAt,
      };
      rma.auditLogs.push(newLog);

      await repo.updateRmaAndAppendLogs(rma, [newLog]);
      res.json({ ...rma, fraudSignals: buildExplainableFraudSignals(rma) });
    } catch (err) {
      handleRouteError(res, err, 'Failed to process carrier webhook simulation.');
    }
  }
);

// ============================================================================
// PORTAL B: SUPPORT AGENT / ADMIN PORTAL ENDPOINTS
// ============================================================================

app.get(
  '/api/admin/analytics',
  requireAuth,
  requireRoles(UserRole.SUPPORT_AGENT, UserRole.ADMIN),
  async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const allRmas = await repo.getAllRmas();
      res.json(computeAdminAnalytics(allRmas));
    } catch (err) {
      handleRouteError(res, err, 'Failed to compute analytics.');
    }
  }
);

app.get(
  '/api/admin/rma/queue',
  requireAuth,
  requireRoles(UserRole.SUPPORT_AGENT, UserRole.ADMIN),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const filter = String(req.query.filter || 'ALL').toUpperCase();
      let list = await repo.getAllRmas();

      if (filter === 'PENDING_REVIEW') {
        list = list.filter((r) => r.status === RmaStatus.PENDING_REVIEW);
      } else if (filter === 'AI_AUTO_APPROVED') {
        list = list.filter((r) => r.status === RmaStatus.AI_AUTO_APPROVED);
      } else if (filter === 'HIGH_RISK') {
        list = list.filter((r) => r.fraudRiskScore >= 70);
      }

      res.json(
        list.map((r) => ({
          ...r,
          fraudSignals: buildExplainableFraudSignals(r),
        }))
      );
    } catch (err) {
      handleRouteError(res, err, 'Failed to load admin queue.');
    }
  }
);

app.get(
  '/api/admin/rma/:id',
  requireAuth,
  requireRoles(UserRole.SUPPORT_AGENT, UserRole.ADMIN),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rma = await repo.findRmaByIdOrCode(String(req.params.id || ''));
      if (!rma) {
        res.status(404).json({ error: 'Not Found', message: 'RMA record not found.' });
        return;
      }
      res.json({ ...rma, fraudSignals: buildExplainableFraudSignals(rma) });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load RMA details.');
    }
  }
);

app.post(
  '/api/admin/rma/:id/decide',
  requireAuth,
  requireRoles(UserRole.SUPPORT_AGENT, UserRole.ADMIN),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rma = await repo.findRmaByIdOrCode(String(req.params.id || ''));
      if (!rma) {
        res.status(404).json({ error: 'Not Found', message: 'RMA record not found.' });
        return;
      }

      const decision = String(req.body?.decision || '').toUpperCase() as RmaStatus;
      const resolutionType = String(req.body?.resolutionType || rma.resolutionType).toUpperCase() as ResolutionType;
      const remarks = String(req.body?.remarks || '').trim();
      const rawFee = Number(req.body?.restockingFee);

      if (decision !== RmaStatus.APPROVED && decision !== RmaStatus.REJECTED) {
        res.status(400).json({
          error: 'Bad Request',
          message: 'Decision must be either APPROVED or REJECTED.',
        });
        return;
      }

      try {
        assertValidTransition(rma.status, decision);
      } catch (err: unknown) {
        if (err instanceof InvalidStateTransitionException) {
          res.status(409).json({
            error: 'InvalidStateTransitionException',
            message: err.message,
            currentStatus: err.currentStatus,
            targetStatus: err.targetStatus,
          });
          return;
        }
        throw err;
      }

      const previousStatus = rma.status;
      const gross = Number((rma.unitPrice * rma.quantity).toFixed(2));
      const safeFee = Number.isFinite(rawFee) ? Math.max(0, Math.min(gross, Number(rawFee.toFixed(2)))) : rma.restockingFee;
      const computedRefund = decision === RmaStatus.REJECTED ? 0 : Number(Math.max(0, gross - safeFee).toFixed(2));

      rma.status = decision;
      rma.resolutionType = Object.values(ResolutionType).includes(resolutionType)
        ? resolutionType
        : rma.resolutionType;
      rma.restockingFee = decision === RmaStatus.REJECTED ? 0 : safeFee;
      rma.refundAmount = computedRefund;
      rma.updatedAt = new Date().toISOString();

      const newLog = {
        id: `al-${crypto.randomUUID().slice(0, 8)}`,
        fromStatus: previousStatus,
        toStatus: decision,
        actorType: req.user!.role === UserRole.ADMIN ? ActorType.ADMIN : ActorType.SUPPORT_AGENT,
        actorName: req.user!.fullName,
        remarks:
          remarks ||
          (decision === RmaStatus.APPROVED
            ? `Approved (${rma.resolutionType}) with refund ₹${rma.refundAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} and fee ₹${rma.restockingFee.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`
            : 'Return claim rejected by Support Agent.'),
        timestamp: rma.updatedAt,
      };
      rma.auditLogs.push(newLog);

      if (
        decision === RmaStatus.APPROVED &&
        rma.resolutionType === ResolutionType.STORE_CREDIT &&
        rma.refundAmount > 0 &&
        !rma.storeCreditCredited
      ) {
        await repo.adjustUserStoreCreditBalance(rma.customerId, rma.refundAmount);
        rma.storeCreditCredited = true;
      }

      await repo.updateRmaAndAppendLogs(rma, [newLog]);
      res.json({ ...rma, fraudSignals: buildExplainableFraudSignals(rma) });
    } catch (err) {
      handleRouteError(res, err, 'Failed to record admin decision.');
    }
  }
);

// ============================================================================
// PORTAL C: WAREHOUSE OPERATIONS ENDPOINTS
// ============================================================================

app.get(
  '/api/warehouse/rma',
  requireAuth,
  requireRoles(UserRole.WAREHOUSE_OPS, UserRole.ADMIN),
  async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const inboundStatuses = new Set([
        RmaStatus.APPROVED,
        RmaStatus.AI_AUTO_APPROVED,
        RmaStatus.IN_TRANSIT,
        RmaStatus.RECEIVED,
      ]);
      const allRmas = await repo.getAllRmas();
      const list = allRmas
        .filter((r) => inboundStatuses.has(r.status))
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
        .map((r) => ({
          id: r.id,
          rmaCode: r.rmaCode,
          productName: r.productName,
          sku: r.sku,
          status: r.status,
          customerName: r.customerName,
        }));
      res.json(list);
    } catch (err) {
      handleRouteError(res, err, 'Failed to load warehouse inbound list.');
    }
  }
);

app.get(
  '/api/warehouse/rma/:code',
  requireAuth,
  requireRoles(UserRole.WAREHOUSE_OPS, UserRole.ADMIN),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const lookup = String(req.params.code || '').trim();
      const rma = await repo.findRmaByIdOrCode(lookup);
      if (!rma) {
        res.status(404).json({
          error: 'Not Found',
          message: `No RMA found matching barcode or code "${req.params.code}".`,
        });
        return;
      }

      const inv = await repo.getInventoryBySku(rma.sku, rma.productName);
      res.json({ rma, inventory: inv });
    } catch (err) {
      handleRouteError(res, err, 'Failed to lookup RMA.');
    }
  }
);

app.post(
  '/api/warehouse/rma/:id/receive',
  requireAuth,
  requireRoles(UserRole.WAREHOUSE_OPS, UserRole.ADMIN),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rma = await repo.findRmaByIdOrCode(String(req.params.id || ''));
      if (!rma) {
        res.status(404).json({ error: 'Not Found', message: 'RMA not found.' });
        return;
      }

      try {
        assertValidTransition(
          rma.status,
          RmaStatus.RECEIVED,
          'Package can only be checked in at Dock when status is APPROVED, AI_AUTO_APPROVED, or IN_TRANSIT.'
        );
      } catch (err: unknown) {
        if (err instanceof InvalidStateTransitionException) {
          res.status(409).json({
            error: 'InvalidStateTransitionException',
            message: err.message,
            currentStatus: err.currentStatus,
            targetStatus: err.targetStatus,
          });
          return;
        }
        throw err;
      }

      const previousStatus = rma.status;
      rma.status = RmaStatus.RECEIVED;
      rma.updatedAt = new Date().toISOString();
      const newLog = {
        id: `al-${crypto.randomUUID().slice(0, 8)}`,
        fromStatus: previousStatus,
        toStatus: RmaStatus.RECEIVED,
        actorType: ActorType.WAREHOUSE_OPS,
        actorName: req.user!.fullName,
        remarks: 'Physical package scanned and received at Central Reverse Logistics Dock Gate 4B.',
        timestamp: rma.updatedAt,
      };
      rma.auditLogs.push(newLog);

      await repo.updateRmaAndAppendLogs(rma, [newLog]);
      const inventory = await repo.getInventoryBySku(rma.sku, rma.productName);

      res.json({ rma, inventory });
    } catch (err) {
      handleRouteError(res, err, 'Failed to receive package at dock.');
    }
  }
);

app.post(
  '/api/warehouse/rma/:id/ai-assist',
  requireAuth,
  requireRoles(UserRole.WAREHOUSE_OPS, UserRole.ADMIN),
  upload.single('unboxingImage'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rma = await repo.findRmaByIdOrCode(String(req.params.id || ''));
      if (!rma) {
        res.status(404).json({ error: 'Not Found', message: 'RMA not found.' });
        return;
      }

      const inspectorNotes = String(req.body?.inspectorNotes || '').trim();
      if (!inspectorNotes) {
        res.status(400).json({
          error: 'Bad Request',
          message: 'Please enter physical inspection notes before requesting Warehouse AI Co-Pilot assistance.',
        });
        return;
      }

      let unboxingImageUrl: string | undefined;
      if (req.file) {
        unboxingImageUrl = await repo.uploadProofImage(req.file.buffer, req.file.mimetype);
      }

      const suggestion = await runWarehouseAiAssist({
        rmaCode: rma.rmaCode,
        productName: rma.productName,
        sku: rma.sku,
        reasonCode: rma.reasonCode,
        customerNotes: rma.customerNotes,
        visionFindings: rma.visionFindings,
        inspectorNotes,
        unboxingImageBuffer: req.file?.buffer,
        unboxingImageMimeType: req.file?.mimetype,
      });
      res.json({ ...suggestion, unboxingImageUrl });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Warehouse AI Co-Pilot request failed.';
      res.status(502).json({ error: 'AI Co-Pilot Error', message });
    }
  }
);

app.post(
  '/api/warehouse/rma/:id/inspect',
  requireAuth,
  requireRoles(UserRole.WAREHOUSE_OPS, UserRole.ADMIN),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rma = await repo.findRmaByIdOrCode(String(req.params.id || ''));
      if (!rma) {
        res.status(404).json({ error: 'Not Found', message: 'RMA not found.' });
        return;
      }

      const inspectorNotes = String(req.body?.inspectorNotes || '').trim();
      const conditionGrade = String(req.body?.conditionGrade || '').toUpperCase() as ConditionGrade;
      const serialNumberVerified = Boolean(req.body?.serialNumberVerified);
      const disposition = String(req.body?.disposition || '').toUpperCase() as Disposition;
      const vendorClaimSummary = String(req.body?.vendorClaimSummary || '').trim();
      const unboxingImageUrl = String(req.body?.unboxingImageUrl || '').trim();

      if (!Object.values(ConditionGrade).includes(conditionGrade)) {
        res.status(400).json({ error: 'Bad Request', message: 'Valid conditionGrade is required.' });
        return;
      }
      if (!Object.values(Disposition).includes(disposition)) {
        res.status(400).json({ error: 'Bad Request', message: 'Valid disposition is required.' });
        return;
      }

      try {
        assertValidTransition(
          rma.status,
          RmaStatus.RESOLVED,
          'Package must be checked in (RECEIVED) at Dock before completing inspection.'
        );
      } catch (err: unknown) {
        if (err instanceof InvalidStateTransitionException) {
          res.status(409).json({
            error: 'InvalidStateTransitionException',
            message: err.message,
            currentStatus: err.currentStatus,
            targetStatus: err.targetStatus,
          });
          return;
        }
        throw err;
      }

      const currentInv = await repo.getInventoryBySku(rma.sku, rma.productName);
      const { updated, delta } = applyAtomicInventoryUpdate(currentInv, disposition, rma.quantity);
      await repo.updateInventoryBySku(rma.sku, updated);

      const previousStatus = rma.status;
      const nowIso = new Date().toISOString();

      rma.status = RmaStatus.RESOLVED;
      rma.updatedAt = nowIso;
      rma.warehouseInspection = {
        inspectorName: req.user!.fullName,
        inspectorNotes: inspectorNotes || 'Inspection completed at Dock Gate 4B.',
        conditionGrade,
        serialNumberVerified,
        disposition,
        vendorClaimSummary: vendorClaimSummary || undefined,
        unboxingImageUrl: unboxingImageUrl || undefined,
        inspectedAt: nowIso,
        inventoryDelta: delta,
      };

      let exchangeDispatchNote: string | null = null;
      if (rma.resolutionType === ResolutionType.REPLACEMENT) {
        exchangeDispatchNote = await repo.dispatchReplacementUnit(
          rma.productId,
          rma.exchangeVariant || rma.variantName,
          rma.quantity
        );
      }

      const newLogs = [
        {
          id: `al-${crypto.randomUUID().slice(0, 8)}`,
          fromStatus: previousStatus,
          toStatus: RmaStatus.INSPECTED,
          actorType: ActorType.WAREHOUSE_OPS,
          actorName: req.user!.fullName,
          remarks: `Physical inspection completed: ${conditionGrade}, Serial Verified: ${serialNumberVerified ? 'YES' : 'NO'}.`,
          timestamp: nowIso,
        },
        {
          id: `al-${crypto.randomUUID().slice(0, 8)}`,
          fromStatus: RmaStatus.INSPECTED,
          toStatus: RmaStatus.RESOLVED,
          actorType: ActorType.WAREHOUSE_OPS,
          actorName: req.user!.fullName,
          remarks: `Disposition ${disposition} committed atomically (${delta.label}).${exchangeDispatchNote ? ` ${exchangeDispatchNote}.` : ''}`,
          timestamp: nowIso,
        },
      ];
      rma.auditLogs.push(...newLogs);

      if (
        rma.resolutionType === ResolutionType.STORE_CREDIT &&
        rma.refundAmount > 0 &&
        !rma.storeCreditCredited
      ) {
        await repo.adjustUserStoreCreditBalance(rma.customerId, rma.refundAmount);
        rma.storeCreditCredited = true;
      }

      await repo.updateRmaAndAppendLogs(rma, newLogs);

      res.json({
        rma: { ...rma, fraudSignals: buildExplainableFraudSignals(rma) },
        inventoryDelta: delta,
        updatedInventory: updated,
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to complete warehouse inspection.');
    }
  }
);

// Handle multer upload errors cleanly
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof multer.MulterError || err instanceof Error) {
    res.status(400).json({ error: 'Upload Error', message: err.message });
    return;
  }
  next(err);
});

// Serve product catalog & variant images from /assets and generated evidence from /src/assets
const catalogAssetsDir = path.resolve(__dirname, 'assets');
app.use('/assets', express.static(catalogAssetsDir, { maxAge: '1d' }));
const assetsDir = path.resolve(__dirname, 'src/assets');
app.use('/src/assets', express.static(assetsDir, { maxAge: '1d' }));

// Serve the zero-build static frontend directly at /
const staticDir = path.resolve(__dirname, 'src/main/resources/static');
app.use(express.static(staticDir));

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    res.status(404).json({ error: 'Not Found', message: `API endpoint ${req.path} not found.` });
    return;
  }
  res.sendFile(path.join(staticDir, 'index.html'), (err) => {
    if (err) next(err);
  });
});

export { app, repo, startServer };

async function startServer(port: number = PORT): Promise<http.Server> {
  try {
    await repo.ensureSeeded();
  } catch (err) {
    console.error('[Startup Warning] Database seed check failed:', err);
  }

  return new Promise<http.Server>((resolve, reject) => {
    const srv = app.listen(port, '0.0.0.0', () => {
      console.log(`IntelliReturn Enterprise RMA server (${repo.mode}) running on http://0.0.0.0:${port}`);
      resolve(srv);
    });
    srv.on('error', reject);
  });
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  startServer();
}

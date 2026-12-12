import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  ASSET_CATALOG_PRODUCTS,
  defaultVariantsForBasicProduct,
} from './catalogData';
import {
  ActorType,
  AiRecommendedAction,
  ConditionGrade,
  Disposition,
  OptimisticLockException,
  ReasonCode,
  ResolutionType,
  RmaStatus,
  UserRole,
  allocateNextRmaCode,
  type AuditLogEntry,
  type InventoryRecord,
  type OrderItemRecord,
  type OrderRecord,
  type ProductVariant,
  type RmaRecord,
  type ShopProduct,
  type WarehouseInspectionRecord,
} from './rmaEngine';
import { createSeedState, hashPassword, type UserRecord } from './seedData';

export interface WorkspacePersona {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  initials: string;
  roleLabel: string;
  subtitle: string;
}

export interface RmaRepository {
  readonly mode: 'mysql' | 'supabase' | 'memory';
  ensureSeeded(): Promise<void>;
  getWorkspacePersonas(): Promise<WorkspacePersona[]>;
  getShopProducts(): Promise<ShopProduct[]>;
  createCustomerOrder(
    customerId: string,
    items: Array<{ productId: string; variantId?: string; quantity: number }>
  ): Promise<OrderRecord>;
  dispatchReplacementUnit(
    productId: string,
    exchangeVariant: string | null | undefined,
    quantity: number
  ): Promise<string | null>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  createUser(user: UserRecord): Promise<UserRecord>;
  createSampleOrderForCustomer(customerId: string): Promise<void>;
  getOrdersByCustomerId(customerId: string): Promise<OrderRecord[]>;
  findOrderForCustomer(orderId: string, customerId: string): Promise<OrderRecord | null>;
  incrementOrderItemReturned(orderItemId: string, deltaQty: number): Promise<void>;
  getCustomerReturnStats(customerId: string): Promise<{ returnsLast30Days: number; fraudRiskScore: number }>;
  updateUserFraudRiskScore(customerId: string, newScore: number): Promise<void>;
  getUserStoreCreditBalance(userId: string): Promise<number>;
  adjustUserStoreCreditBalance(userId: string, delta: number): Promise<number>;
  getRmasByCustomerId(customerId: string): Promise<RmaRecord[]>;
  getAllRmas(): Promise<RmaRecord[]>;
  findRmaByIdOrCode(idOrCode: string): Promise<RmaRecord | null>;
  allocateNextRmaCode(): Promise<{ seq: number; rmaId: string; rmaCode: string }>;
  createRma(rma: RmaRecord): Promise<RmaRecord>;
  updateRmaAndAppendLogs(rma: RmaRecord, newLogs: AuditLogEntry[]): Promise<RmaRecord>;
  getInventoryBySku(sku: string, fallbackProductName?: string): Promise<InventoryRecord>;
  updateInventoryBySku(sku: string, updated: InventoryRecord): Promise<InventoryRecord>;
  uploadProofImage(fileBuffer: Buffer, mimeType: string): Promise<string>;
  getInMemoryUpload(id: string): { buffer: Buffer; mimeType: string } | undefined;
}

const ROLE_META: Record<UserRole, { roleLabel: string; subtitle: string }> = {
  [UserRole.CUSTOMER]: {
    roleLabel: 'Customer',
    subtitle: 'Customer Portal (Orders & Returns)',
  },
  [UserRole.SUPPORT_AGENT]: {
    roleLabel: 'Support Agent',
    subtitle: 'Support Operations (Triage Queue & Analytics)',
  },
  [UserRole.ADMIN]: {
    roleLabel: 'Admin',
    subtitle: 'Admin Operations (Triage Queue & Analytics)',
  },
  [UserRole.WAREHOUSE_OPS]: {
    roleLabel: 'Warehouse Ops',
    subtitle: 'Warehouse Ops (Gate 4B Dock Receiving)',
  },
};

function toInitials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'UR';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function toWorkspacePersona(u: UserRecord): WorkspacePersona {
  const meta = ROLE_META[u.role] || { roleLabel: u.role, subtitle: u.role };
  return {
    id: u.id,
    fullName: u.fullName,
    email: u.email,
    role: u.role,
    initials: toInitials(u.fullName),
    roleLabel: meta.roleLabel,
    subtitle: meta.subtitle,
  };
}

export function buildMissingSeedSupportRecords(seed: ReturnType<typeof createSeedState>) {
  const userIds = new Set(seed.users.map((u) => u.id));
  const extraUsers: UserRecord[] = [];
  const demoPass = hashPassword('Demo@1234');

  for (const rma of seed.rmas) {
    if (!userIds.has(rma.customerId)) {
      userIds.add(rma.customerId);
      extraUsers.push({
        id: rma.customerId,
        fullName: rma.customerName,
        email: rma.customerEmail,
        role: UserRole.CUSTOMER,
        passwordSalt: demoPass.salt,
        passwordHash: demoPass.hash,
      });
    }
  }

  const productsMap = new Map<
    string,
    {
      id: string;
      sku: string;
      name: string;
      brand?: string;
      category: string;
      price: number;
      mrp?: number;
      sellable_stock: number;
      refurb_stock: number;
      scrap_count: number;
      return_window_days: number;
      is_returnable: boolean;
      reference_image_url: string | null;
      description?: string;
      specs?: Array<{ label: string; value: string }>;
      variants?: ProductVariant[];
    }
  >();

  for (const ap of ASSET_CATALOG_PRODUCTS) {
    productsMap.set(ap.sku, {
      id: ap.id,
      sku: ap.sku,
      name: ap.name,
      brand: ap.brand,
      category: ap.category,
      price: ap.price,
      mrp: ap.mrp,
      sellable_stock: ap.sellableStock,
      refurb_stock: ap.refurbStock,
      scrap_count: ap.scrapCount,
      return_window_days: ap.returnWindowDays,
      is_returnable: ap.isReturnable,
      reference_image_url: ap.referenceImageUrl,
      description: ap.description,
      specs: ap.specs,
      variants: ap.variants,
    });
  }

  for (const inv of Object.values(seed.inventory)) {
    productsMap.set(inv.sku, {
      id: `prod-${inv.sku.toLowerCase().replace(/^sku-/, '')}`,
      sku: inv.sku,
      name: inv.productName,
      category: 'Hardware',
      price: 0,
      sellable_stock: inv.sellable_stock,
      refurb_stock: inv.refurb_stock,
      scrap_count: inv.scrap_count,
      return_window_days: 30,
      is_returnable: true,
      reference_image_url: null,
    });
  }

  for (const order of seed.orders) {
    for (const item of order.orderItems) {
      const existing = productsMap.get(item.sku);
      productsMap.set(item.sku, {
        id: item.productId,
        sku: item.sku,
        name: item.productName,
        category: item.category,
        price: item.unitPrice,
        sellable_stock: existing?.sellable_stock ?? 25,
        refurb_stock: existing?.refurb_stock ?? 0,
        scrap_count: existing?.scrap_count ?? 0,
        return_window_days: item.returnWindowDays,
        is_returnable: item.isReturnable,
        reference_image_url: item.referenceImageUrl,
      });
    }
  }

  const orderIds = new Set(seed.orders.map((o) => o.id));
  const extraOrders: OrderRecord[] = [];
  for (const rma of seed.rmas) {
    if (!productsMap.has(rma.sku)) {
      productsMap.set(rma.sku, {
        id: rma.productId,
        sku: rma.sku,
        name: rma.productName,
        category: rma.category,
        price: rma.unitPrice,
        sellable_stock: 20,
        refurb_stock: 0,
        scrap_count: 0,
        return_window_days: 30,
        is_returnable: true,
        reference_image_url: rma.referenceImageUrl,
      });
    }
    if (!orderIds.has(rma.orderId)) {
      orderIds.add(rma.orderId);
      extraOrders.push({
        id: rma.orderId,
        orderNumber: rma.orderNumber,
        customerId: rma.customerId,
        deliveredDate: rma.createdAt.slice(0, 10),
        totalAmount: rma.unitPrice * rma.quantity,
        orderItems: [
          {
            id: rma.orderItemId,
            productId: rma.productId,
            productName: rma.productName,
            sku: rma.sku,
            category: rma.category,
            unitPrice: rma.unitPrice,
            quantityPurchased: rma.quantity,
            quantityReturned: rma.quantity,
            isReturnable: true,
            returnWindowDays: 30,
            referenceImageUrl: rma.referenceImageUrl,
          },
        ],
      });
    }
  }

  return {
    allUsers: [...seed.users, ...extraUsers],
    allProducts: Array.from(productsMap.values()),
    allOrders: [...seed.orders, ...extraOrders],
  };
}

// ============================================================================
// SUPABASE REPOSITORY IMPLEMENTATION
// ============================================================================

class SupabaseRmaRepository implements RmaRepository {
  public readonly mode = 'supabase' as const;
  private readonly client: SupabaseClient;
  private readonly bucketName = process.env.SUPABASE_STORAGE_BUCKET || 'rma-proofs';
  private readonly inMemoryFallbackUploads = new Map<string, { buffer: Buffer; mimeType: string }>();

  constructor(url: string, serviceRoleKey: string) {
    this.client = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async ensureSeeded(): Promise<void> {
    const { count, error } = await this.client
      .from('users')
      .select('id', { count: 'exact', head: true });

    if (error) {
      throw new Error(
        `Supabase schema check failed (${error.message}). Make sure you have executed supabase/schema.sql in the Supabase SQL Editor.`
      );
    }

    if ((count ?? 0) > 0) {
      return;
    }

    const seed = createSeedState();
    const { allUsers, allProducts, allOrders } = buildMissingSeedSupportRecords(seed);

    const { error: usersErr } = await this.client.from('users').insert(
      allUsers.map((u) => ({
        id: u.id,
        full_name: u.fullName,
        email: u.email.toLowerCase(),
        role: u.role,
        password_salt: u.passwordSalt,
        password_hash: u.passwordHash,
      }))
    );
    if (usersErr) throw new Error(`Failed seeding users: ${usersErr.message}`);

    const { error: prodErr } = await this.client.from('products').insert(allProducts);
    if (prodErr) throw new Error(`Failed seeding products: ${prodErr.message}`);

    const { error: ordErr } = await this.client.from('orders').insert(
      allOrders.map((o) => ({
        id: o.id,
        order_number: o.orderNumber,
        customer_id: o.customerId,
        delivered_date: o.deliveredDate,
        total_amount: o.totalAmount,
      }))
    );
    if (ordErr) throw new Error(`Failed seeding orders: ${ordErr.message}`);

    const orderItemRows = allOrders.flatMap((o) =>
      o.orderItems.map((item) => ({
        id: item.id,
        order_id: o.id,
        product_id: item.productId,
        product_name: item.productName,
        sku: item.sku,
        category: item.category,
        unit_price: item.unitPrice,
        quantity_purchased: item.quantityPurchased,
        quantity_returned: item.quantityReturned,
        is_returnable: item.isReturnable,
        return_window_days: item.returnWindowDays,
        reference_image_url: item.referenceImageUrl,
      }))
    );
    const { error: oiErr } = await this.client.from('order_items').insert(orderItemRows);
    if (oiErr) throw new Error(`Failed seeding order_items: ${oiErr.message}`);

    const rmaRows = seed.rmas.map((r) => this.mapRmaToRow(r));
    const { error: rmaErr } = await this.client.from('rma_requests').insert(rmaRows);
    if (rmaErr) throw new Error(`Failed seeding rma_requests: ${rmaErr.message}`);

    const auditRows = seed.rmas.flatMap((r) =>
      r.auditLogs.map((log) => ({
        id: log.id,
        rma_id: r.id,
        from_status: log.fromStatus,
        to_status: log.toStatus,
        actor_type: log.actorType,
        actor_name: log.actorName,
        remarks: log.remarks,
        timestamp: log.timestamp,
      }))
    );
    const { error: auditErr } = await this.client.from('rma_audit_logs').insert(auditRows);
    if (auditErr) throw new Error(`Failed seeding rma_audit_logs: ${auditErr.message}`);

    console.log('[Supabase] Seeded demo users, products, orders, RMAs, and audit logs.');
  }

  async getWorkspacePersonas(): Promise<WorkspacePersona[]> {
    const { data, error } = await this.client
      .from('users')
      .select('id, full_name, email, role')
      .order('created_at', { ascending: true });

    if (error) throw new Error(`Failed loading workspace personas: ${error.message}`);

    // Return one primary persona per operational role (prioritizing seeded demo accounts)
    const preferredOrder = [UserRole.CUSTOMER, UserRole.SUPPORT_AGENT, UserRole.WAREHOUSE_OPS];
    const rows = (data || []).map((row) => ({
      id: String(row.id),
      fullName: String(row.full_name),
      email: String(row.email),
      role: row.role as UserRole,
      passwordSalt: '',
      passwordHash: '',
    }));

    const picked: WorkspacePersona[] = [];
    const primaryIds = new Set(['usr-rahul', 'usr-priya', 'usr-vikram']);
    for (const role of preferredOrder) {
      const match =
        rows.find((u) => u.role === role && primaryIds.has(u.id)) ||
        rows.find((u) => u.role === role);
      if (match) picked.push(toWorkspacePersona(match));
    }
    return picked;
  }

  async getShopProducts(): Promise<ShopProduct[]> {
    const { data, error } = await this.client
      .from('products')
      .select('*')
      .order('price', { ascending: false });

    if (error) throw new Error(`Failed loading shop products: ${error.message}`);
    return (data || []).map((row) => {
      const id = String(row.id);
      const name = String(row.name);
      const price = Number(row.price || 0);
      const sellableStock = Number(row.sellable_stock || 0);
      const refImg = row.reference_image_url ? String(row.reference_image_url) : null;
      const variants =
        Array.isArray(row.variants) && row.variants.length > 0
          ? (row.variants as ProductVariant[])
          : defaultVariantsForBasicProduct({ id, name, price, sellableStock, referenceImageUrl: refImg });
      return {
        id,
        sku: String(row.sku),
        name,
        brand: row.brand ? String(row.brand) : undefined,
        category: String(row.category),
        price,
        mrp: row.mrp ? Number(row.mrp) : undefined,
        sellableStock,
        returnWindowDays: Number(row.return_window_days ?? 30),
        isReturnable: Boolean(row.is_returnable),
        referenceImageUrl: refImg,
        description: row.description ? String(row.description) : undefined,
        specs: Array.isArray(row.specs) ? (row.specs as Array<{ label: string; value: string }>) : undefined,
        variants,
      };
    });
  }

  async createCustomerOrder(
    customerId: string,
    items: Array<{ productId: string; variantId?: string; quantity: number }>
  ): Promise<OrderRecord> {
    if (!items || items.length === 0) {
      throw new Error('At least one product is required to place an order.');
    }

    const orderItems: OrderItemRecord[] = [];
    let totalAmount = 0;

    for (const reqItem of items) {
      const qty = Math.max(1, Math.floor(Number(reqItem.quantity || 1)));
      const { data: prod, error } = await this.client
        .from('products')
        .select('*')
        .eq('id', reqItem.productId)
        .maybeSingle();

      if (error) throw new Error(`Failed loading product ${reqItem.productId}: ${error.message}`);
      if (!prod) throw new Error(`Product "${reqItem.productId}" not found.`);

      const variants = Array.isArray(prod.variants) ? (prod.variants as ProductVariant[]) : [];
      const chosenVariant =
        (reqItem.variantId && variants.find((v) => v.id === reqItem.variantId)) || variants[0] || null;

      const stock = chosenVariant ? Number(chosenVariant.stock) : Number(prod.sellable_stock || 0);
      if (stock < qty) {
        throw new Error(`Insufficient stock for ${prod.name} (${stock} available, ${qty} requested).`);
      }

      const nextVariants = variants.map((v) =>
        chosenVariant && v.id === chosenVariant.id ? { ...v, stock: Math.max(0, v.stock - qty) } : v
      );
      const nextTotalStock = Math.max(0, Number(prod.sellable_stock || 0) - qty);

      const currentVersion = Number(prod.version ?? 1);
      const { data: updRows, error: stockErr } = await this.client
        .from('products')
        .update({
          sellable_stock: nextTotalStock,
          variants: nextVariants.length > 0 ? nextVariants : prod.variants,
          version: currentVersion + 1,
        })
        .eq('id', prod.id)
        .eq('version', currentVersion)
        .select('id');

      if (stockErr) throw new Error(`Failed updating stock for ${prod.name}: ${stockErr.message}`);
      if (!updRows || updRows.length === 0) {
        throw new OptimisticLockException('ProductInventory', String(prod.sku));
      }

      const unitPrice = chosenVariant ? Number(chosenVariant.price) : Number(prod.price);
      const variantName = chosenVariant ? `${chosenVariant.name} · ${chosenVariant.storage}` : null;
      const refImage =
        (chosenVariant && chosenVariant.images && chosenVariant.images[0]) ||
        (prod.reference_image_url ? String(prod.reference_image_url) : null);
      totalAmount += unitPrice * qty;
      orderItems.push({
        id: `oi-${crypto.randomUUID().slice(0, 8)}`,
        productId: String(prod.id),
        productName: String(prod.name),
        sku: String(prod.sku),
        category: String(prod.category),
        unitPrice,
        quantityPurchased: qty,
        quantityReturned: 0,
        isReturnable: Boolean(prod.is_returnable),
        returnWindowDays: Number(prod.return_window_days ?? 30),
        referenceImageUrl: refImage,
        variantId: chosenVariant ? chosenVariant.id : null,
        variantName,
      });
    }

    const todayIso = new Date().toISOString().slice(0, 10);
    const orderId = `ord-${crypto.randomUUID().slice(0, 6)}`;
    const orderNumber = `ORD-2026-${Math.floor(1000 + Math.random() * 9000)}`;
    totalAmount = Number(totalAmount.toFixed(2));

    const { error: ordErr } = await this.client.from('orders').insert({
      id: orderId,
      order_number: orderNumber,
      customer_id: customerId,
      delivered_date: todayIso,
      total_amount: totalAmount,
      status: 'DELIVERED',
    });
    if (ordErr) throw new Error(`Failed creating order: ${ordErr.message}`);

    const { error: oiErr } = await this.client.from('order_items').insert(
      orderItems.map((item) => ({
        id: item.id,
        order_id: orderId,
        product_id: item.productId,
        product_name: item.productName,
        sku: item.sku,
        category: item.category,
        unit_price: item.unitPrice,
        quantity_purchased: item.quantityPurchased,
        quantity_returned: 0,
        is_returnable: item.isReturnable,
        return_window_days: item.returnWindowDays,
        reference_image_url: item.referenceImageUrl,
        variant_id: item.variantId || null,
        variant_name: item.variantName || null,
      }))
    );
    if (oiErr) throw new Error(`Failed creating order items: ${oiErr.message}`);

    return {
      id: orderId,
      orderNumber,
      customerId,
      deliveredDate: todayIso,
      totalAmount,
      orderItems,
    };
  }

  async dispatchReplacementUnit(
    productId: string,
    exchangeVariant: string | null | undefined,
    quantity: number
  ): Promise<string | null> {
    const qty = Math.max(1, Math.floor(quantity));
    const { data: prod } = await this.client
      .from('products')
      .select('id, sellable_stock, variants, version')
      .eq('id', productId)
      .maybeSingle();
    if (!prod) return null;

    const currentStock = Number(prod.sellable_stock || 0);
    if (currentStock < qty) {
      return `Replacement dispatch backordered (${currentStock} in stock)`;
    }

    const variants = Array.isArray(prod.variants) ? (prod.variants as ProductVariant[]) : [];
    const targetVar = exchangeVariant
      ? variants.find((v) => exchangeVariant.includes(v.name) || v.id === exchangeVariant)
      : variants[0];
    const nextVariants = variants.map((v) =>
      targetVar && v.id === targetVar.id ? { ...v, stock: Math.max(0, v.stock - qty) } : v
    );
    const currentVersion = Number(prod.version ?? 1);
    await this.client
      .from('products')
      .update({
        sellable_stock: currentStock - qty,
        variants: nextVariants.length > 0 ? nextVariants : prod.variants,
        version: currentVersion + 1,
      })
      .eq('id', prod.id)
      .eq('version', currentVersion);

    return `Outbound exchange unit dispatched (${exchangeVariant || targetVar?.name || 'Standard'}, sellable_stock -${qty})`;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const { data, error } = await this.client
      .from('users')
      .select('id, full_name, email, role, password_salt, password_hash')
      .eq('email', email.toLowerCase())
      .maybeSingle();

    if (error) throw new Error(`Database error looking up user: ${error.message}`);
    if (!data) return null;
    return {
      id: String(data.id),
      fullName: String(data.full_name),
      email: String(data.email),
      role: data.role as UserRole,
      passwordSalt: String(data.password_salt),
      passwordHash: String(data.password_hash),
    };
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const { data, error } = await this.client
      .from('users')
      .select('id, full_name, email, role, password_salt, password_hash')
      .eq('id', id)
      .maybeSingle();

    if (error) throw new Error(`Database error looking up user by id: ${error.message}`);
    if (!data) return null;
    return {
      id: String(data.id),
      fullName: String(data.full_name),
      email: String(data.email),
      role: data.role as UserRole,
      passwordSalt: String(data.password_salt),
      passwordHash: String(data.password_hash),
    };
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    const { error } = await this.client.from('users').insert({
      id: user.id,
      full_name: user.fullName,
      email: user.email.toLowerCase(),
      role: user.role,
      password_salt: user.passwordSalt,
      password_hash: user.passwordHash,
    });
    if (error) throw new Error(`Failed creating user: ${error.message}`);
    return user;
  }

  async createSampleOrderForCustomer(customerId: string): Promise<void> {
    const { data: prod } = await this.client
      .from('products')
      .select('*')
      .eq('is_returnable', true)
      .limit(1)
      .maybeSingle();

    if (!prod) return;

    const todayIso = new Date().toISOString().slice(0, 10);
    const orderId = `ord-${crypto.randomUUID().slice(0, 6)}`;
    const orderNumber = `ORD-2026-${Math.floor(9000 + Math.random() * 900)}`;

    const { error: ordErr } = await this.client.from('orders').insert({
      id: orderId,
      order_number: orderNumber,
      customer_id: customerId,
      delivered_date: todayIso,
      total_amount: Number(prod.price),
    });
    if (ordErr) throw new Error(`Failed creating sample order: ${ordErr.message}`);

    const { error: oiErr } = await this.client.from('order_items').insert({
      id: `oi-${crypto.randomUUID().slice(0, 8)}`,
      order_id: orderId,
      product_id: String(prod.id),
      product_name: String(prod.name),
      sku: String(prod.sku),
      category: String(prod.category),
      unit_price: Number(prod.price),
      quantity_purchased: 1,
      quantity_returned: 0,
      is_returnable: Boolean(prod.is_returnable),
      return_window_days: Number(prod.return_window_days),
      reference_image_url: prod.reference_image_url ? String(prod.reference_image_url) : null,
    });
    if (oiErr) throw new Error(`Failed creating sample order item: ${oiErr.message}`);
  }

  async getOrdersByCustomerId(customerId: string): Promise<OrderRecord[]> {
    const { data, error } = await this.client
      .from('orders')
      .select('id, order_number, customer_id, delivered_date, total_amount, order_items(*)')
      .eq('customer_id', customerId)
      .order('delivered_date', { ascending: false });

    if (error) throw new Error(`Failed loading customer orders: ${error.message}`);
    return (data || []).map((row) => this.mapRowToOrder(row));
  }

  async findOrderForCustomer(orderId: string, customerId: string): Promise<OrderRecord | null> {
    const { data, error } = await this.client
      .from('orders')
      .select('id, order_number, customer_id, delivered_date, total_amount, order_items(*)')
      .eq('id', orderId)
      .eq('customer_id', customerId)
      .maybeSingle();

    if (error) throw new Error(`Failed finding order: ${error.message}`);
    return data ? this.mapRowToOrder(data) : null;
  }

  async incrementOrderItemReturned(orderItemId: string, deltaQty: number): Promise<void> {
    const { data: current, error: readErr } = await this.client
      .from('order_items')
      .select('order_id, quantity_returned')
      .eq('id', orderItemId)
      .single();

    if (readErr) throw new Error(`Failed reading order item: ${readErr.message}`);
    const nextReturned = Number(current.quantity_returned || 0) + deltaQty;

    const { error: updErr } = await this.client
      .from('order_items')
      .update({ quantity_returned: nextReturned })
      .eq('id', orderItemId);

    if (updErr) throw new Error(`Failed updating order item returned quantity: ${updErr.message}`);

    const { data: siblings } = await this.client
      .from('order_items')
      .select('quantity_purchased, quantity_returned')
      .eq('order_id', current.order_id);

    if (siblings && siblings.length > 0) {
      const allReturned = siblings.every(
        (s) => Number(s.quantity_returned || 0) >= Number(s.quantity_purchased || 0)
      );
      const anyReturned = siblings.some((s) => Number(s.quantity_returned || 0) > 0);
      const orderStatus = allReturned ? 'RETURNED' : anyReturned ? 'PARTIALLY_RETURNED' : 'DELIVERED';
      await this.client.from('orders').update({ status: orderStatus }).eq('id', current.order_id);
    }
  }

  async getCustomerReturnStats(
    customerId: string
  ): Promise<{ returnsLast30Days: number; fraudRiskScore: number }> {
    const thirtyDaysAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const [userRes, rmaCountRes] = await Promise.all([
      this.client.from('users').select('fraud_risk_score').eq('id', customerId).maybeSingle(),
      this.client
        .from('rma_requests')
        .select('id', { count: 'exact', head: true })
        .eq('customer_id', customerId)
        .gte('created_at', thirtyDaysAgoIso),
    ]);

    if (userRes.error) throw new Error(`Failed reading user fraud score: ${userRes.error.message}`);
    if (rmaCountRes.error) throw new Error(`Failed counting 30-day RMAs: ${rmaCountRes.error.message}`);

    return {
      returnsLast30Days: rmaCountRes.count ?? 0,
      fraudRiskScore: Number(userRes.data?.fraud_risk_score ?? 0),
    };
  }

  async updateUserFraudRiskScore(customerId: string, newScore: number): Promise<void> {
    const clamped = Math.max(0, Math.min(100, Math.round(newScore)));
    const { error } = await this.client
      .from('users')
      .update({ fraud_risk_score: clamped })
      .eq('id', customerId);
    if (error) throw new Error(`Failed updating customer fraud risk score: ${error.message}`);
  }

  async getUserStoreCreditBalance(userId: string): Promise<number> {
    const { data, error } = await this.client
      .from('users')
      .select('store_credit_balance')
      .eq('id', userId)
      .maybeSingle();
    if (error) return 0;
    return Number((data as { store_credit_balance?: number } | null)?.store_credit_balance ?? 0);
  }

  async adjustUserStoreCreditBalance(userId: string, delta: number): Promise<number> {
    const current = await this.getUserStoreCreditBalance(userId);
    const next = Number(Math.max(0, current + delta).toFixed(2));
    await this.client.from('users').update({ store_credit_balance: next }).eq('id', userId);
    return next;
  }

  async getRmasByCustomerId(customerId: string): Promise<RmaRecord[]> {
    const { data, error } = await this.client
      .from('rma_requests')
      .select('*, rma_audit_logs(*)')
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false });

    if (error) throw new Error(`Failed loading customer RMAs: ${error.message}`);
    return (data || []).map((row) => this.mapRowToRma(row));
  }

  async getAllRmas(): Promise<RmaRecord[]> {
    const { data, error } = await this.client
      .from('rma_requests')
      .select('*, rma_audit_logs(*)')
      .order('created_at', { ascending: false });

    if (error) throw new Error(`Failed loading RMAs: ${error.message}`);
    return (data || []).map((row) => this.mapRowToRma(row));
  }

  async findRmaByIdOrCode(idOrCode: string): Promise<RmaRecord | null> {
    const trimmed = idOrCode.trim();
    const { data, error } = await this.client
      .from('rma_requests')
      .select('*, rma_audit_logs(*)')
      .or(`id.eq.${trimmed},rma_code.ilike.${trimmed}`)
      .maybeSingle();

    if (error) throw new Error(`Failed finding RMA: ${error.message}`);
    return data ? this.mapRowToRma(data) : null;
  }

  async allocateNextRmaCode(): Promise<{ seq: number; rmaId: string; rmaCode: string }> {
    const { data, error } = await this.client.from('rma_requests').select('rma_code');
    if (error) throw new Error(`Failed allocating RMA code: ${error.message}`);
    const pseudoList = (data || []).map((r) => ({ rmaCode: String(r.rma_code) })) as RmaRecord[];
    return allocateNextRmaCode(pseudoList);
  }

  async createRma(rma: RmaRecord): Promise<RmaRecord> {
    const { error: rmaErr } = await this.client.from('rma_requests').insert(this.mapRmaToRow(rma));
    if (rmaErr) throw new Error(`Failed creating RMA: ${rmaErr.message}`);

    if (rma.auditLogs.length > 0) {
      const { error: logErr } = await this.client.from('rma_audit_logs').insert(
        rma.auditLogs.map((log) => ({
          id: log.id,
          rma_id: rma.id,
          from_status: log.fromStatus,
          to_status: log.toStatus,
          actor_type: log.actorType,
          actor_name: log.actorName,
          remarks: log.remarks,
          timestamp: log.timestamp,
        }))
      );
      if (logErr) throw new Error(`Failed creating RMA audit logs: ${logErr.message}`);
    }

    return rma;
  }

  async updateRmaAndAppendLogs(rma: RmaRecord, newLogs: AuditLogEntry[]): Promise<RmaRecord> {
    const currentVersion = rma.version ?? 1;
    const { data: updatedRows, error: updErr } = await this.client
      .from('rma_requests')
      .update({
        status: rma.status,
        resolution_type: rma.resolutionType,
        restocking_fee: rma.restockingFee,
        refund_amount: rma.refundAmount,
        warehouse_inspection: rma.warehouseInspection,
        updated_at: rma.updatedAt,
        version: currentVersion + 1,
      })
      .eq('id', rma.id)
      .eq('version', currentVersion)
      .select('id');

    if (updErr) throw new Error(`Failed updating RMA: ${updErr.message}`);
    if (!updatedRows || updatedRows.length === 0) {
      throw new OptimisticLockException('RmaRequest', rma.rmaCode || rma.id);
    }
    rma.version = currentVersion + 1;

    if (newLogs.length > 0) {
      const { error: logErr } = await this.client.from('rma_audit_logs').insert(
        newLogs.map((log) => ({
          id: log.id,
          rma_id: rma.id,
          from_status: log.fromStatus,
          to_status: log.toStatus,
          actor_type: log.actorType,
          actor_name: log.actorName,
          remarks: log.remarks,
          timestamp: log.timestamp,
        }))
      );
      if (logErr) throw new Error(`Failed appending audit logs: ${logErr.message}`);
    }

    return rma;
  }

  async getInventoryBySku(sku: string, fallbackProductName = sku): Promise<InventoryRecord> {
    const { data, error } = await this.client
      .from('products')
      .select('sku, name, sellable_stock, refurb_stock, scrap_count, version')
      .eq('sku', sku)
      .maybeSingle();

    if (error) throw new Error(`Failed loading inventory: ${error.message}`);
    if (!data) {
      return {
        sku,
        productName: fallbackProductName,
        sellable_stock: 0,
        refurb_stock: 0,
        scrap_count: 0,
        version: 1,
      };
    }

    return {
      sku: String(data.sku),
      productName: String(data.name),
      sellable_stock: Number(data.sellable_stock || 0),
      refurb_stock: Number(data.refurb_stock || 0),
      scrap_count: Number(data.scrap_count || 0),
      version: Number(data.version || 1),
    };
  }

  async updateInventoryBySku(sku: string, updated: InventoryRecord): Promise<InventoryRecord> {
    const currentVersion = updated.version ?? 1;
    const { data: rows, error } = await this.client
      .from('products')
      .update({
        sellable_stock: updated.sellable_stock,
        refurb_stock: updated.refurb_stock,
        scrap_count: updated.scrap_count,
        version: currentVersion + 1,
        updated_at: new Date().toISOString(),
      })
      .eq('sku', sku)
      .eq('version', currentVersion)
      .select('sku');

    if (error) throw new Error(`Failed updating inventory for ${sku}: ${error.message}`);
    if (!rows || rows.length === 0) {
      throw new OptimisticLockException('ProductInventory', sku);
    }
    return { ...updated, version: currentVersion + 1 };
  }

  async uploadProofImage(fileBuffer: Buffer, mimeType: string): Promise<string> {
    const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
    const fileId = `proof-${crypto.randomUUID().slice(0, 12)}`;
    const storagePath = `evidence/${fileId}.${ext}`;

    const { error } = await this.client.storage
      .from(this.bucketName)
      .upload(storagePath, fileBuffer, { contentType: mimeType, upsert: false });

    if (error) {
      console.warn(
        `[Supabase Storage] Upload to bucket "${this.bucketName}" failed (${error.message}). Falling back to /api/uploads/${fileId}.`
      );
      this.inMemoryFallbackUploads.set(fileId, { buffer: fileBuffer, mimeType });
      return `/api/uploads/${fileId}`;
    }

    const { data } = this.client.storage.from(this.bucketName).getPublicUrl(storagePath);
    return data.publicUrl;
  }

  getInMemoryUpload(id: string): { buffer: Buffer; mimeType: string } | undefined {
    return this.inMemoryFallbackUploads.get(id);
  }

  private mapRowToOrder(row: Record<string, unknown>): OrderRecord {
    const items = Array.isArray(row.order_items) ? row.order_items : [];
    return {
      id: String(row.id),
      orderNumber: String(row.order_number),
      customerId: String(row.customer_id),
      deliveredDate: String(row.delivered_date),
      totalAmount: Number(row.total_amount),
      orderItems: items.map((item: Record<string, unknown>): OrderItemRecord => ({
        id: String(item.id),
        productId: String(item.product_id),
        productName: String(item.product_name),
        sku: String(item.sku),
        category: String(item.category),
        unitPrice: Number(item.unit_price),
        quantityPurchased: Number(item.quantity_purchased),
        quantityReturned: Number(item.quantity_returned),
        isReturnable: Boolean(item.is_returnable),
        returnWindowDays: Number(item.return_window_days),
        referenceImageUrl: item.reference_image_url ? String(item.reference_image_url) : null,
        variantId: item.variant_id ? String(item.variant_id) : null,
        variantName: item.variant_name ? String(item.variant_name) : null,
      })),
    };
  }

  private mapRmaToRow(r: RmaRecord) {
    return {
      id: r.id,
      rma_code: r.rmaCode,
      order_id: r.orderId,
      order_number: r.orderNumber,
      order_item_id: r.orderItemId,
      customer_id: r.customerId,
      customer_name: r.customerName,
      customer_email: r.customerEmail,
      product_id: r.productId,
      product_name: r.productName,
      sku: r.sku,
      category: r.category,
      quantity: r.quantity,
      unit_price: r.unitPrice,
      refund_amount: r.refundAmount,
      restocking_fee: r.restockingFee,
      status: r.status,
      reason_code: r.reasonCode,
      customer_notes: r.customerNotes,
      proof_image_url: r.proofImageUrl,
      reference_image_url: r.referenceImageUrl,
      variant_name: r.variantName || null,
      exchange_variant: r.exchangeVariant || null,
      tracking_number: r.trackingNumber,
      ai_recommended_action: r.aiRecommendedAction,
      ai_reasoning_summary: r.aiReasoningSummary,
      vision_damage_detected: r.visionDamageDetected,
      vision_confidence_score: r.visionConfidenceScore,
      vision_findings: r.visionFindings,
      fraud_risk_score: r.fraudRiskScore,
      cited_policy_clauses: r.citedPolicyClauses,
      resolution_type: r.resolutionType,
      warehouse_inspection: r.warehouseInspection,
      created_at: r.createdAt,
      updated_at: r.updatedAt,
    };
  }

  private mapRowToRma(row: Record<string, unknown>): RmaRecord {
    const rawLogs = Array.isArray(row.rma_audit_logs) ? row.rma_audit_logs : [];
    const auditLogs: AuditLogEntry[] = rawLogs
      .map((l: Record<string, unknown>) => ({
        id: String(l.id),
        fromStatus: l.from_status ? (String(l.from_status) as RmaStatus) : null,
        toStatus: String(l.to_status) as RmaStatus,
        actorType: String(l.actor_type) as ActorType,
        actorName: String(l.actor_name),
        remarks: String(l.remarks || ''),
        timestamp: String(l.timestamp),
      }))
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    const citedClauses = Array.isArray(row.cited_policy_clauses)
      ? row.cited_policy_clauses.map((c) => String(c))
      : [];

    const inspection = row.warehouse_inspection
      ? (row.warehouse_inspection as WarehouseInspectionRecord)
      : null;

    return {
      id: String(row.id),
      rmaCode: String(row.rma_code),
      orderId: String(row.order_id),
      orderNumber: String(row.order_number),
      orderItemId: String(row.order_item_id),
      customerId: String(row.customer_id),
      customerName: String(row.customer_name),
      customerEmail: String(row.customer_email),
      productId: String(row.product_id),
      productName: String(row.product_name),
      sku: String(row.sku),
      category: String(row.category),
      quantity: Number(row.quantity),
      unitPrice: Number(row.unit_price),
      refundAmount: Number(row.refund_amount),
      restockingFee: Number(row.restocking_fee),
      status: String(row.status) as RmaStatus,
      reasonCode: String(row.reason_code) as ReasonCode,
      customerNotes: String(row.customer_notes || ''),
      proofImageUrl: row.proof_image_url ? String(row.proof_image_url) : null,
      referenceImageUrl: row.reference_image_url ? String(row.reference_image_url) : null,
      variantName: row.variant_name ? String(row.variant_name) : null,
      exchangeVariant: row.exchange_variant ? String(row.exchange_variant) : null,
      trackingNumber: String(row.tracking_number || 'N/A'),
      aiRecommendedAction: String(row.ai_recommended_action) as AiRecommendedAction,
      aiReasoningSummary: String(row.ai_reasoning_summary || ''),
      visionDamageDetected: Boolean(row.vision_damage_detected),
      visionConfidenceScore: Number(row.vision_confidence_score || 0),
      visionFindings: String(row.vision_findings || ''),
      fraudRiskScore: Number(row.fraud_risk_score || 0),
      citedPolicyClauses: citedClauses,
      resolutionType: String(row.resolution_type) as ResolutionType,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      version: Number(row.version ?? 1),
      auditLogs,
      warehouseInspection: inspection,
    };
  }
}

// ============================================================================
// IN-MEMORY FALLBACK REPOSITORY (when SUPABASE_URL is not configured yet)
// ============================================================================

class InMemoryRmaRepository implements RmaRepository {
  public readonly mode = 'memory' as const;
  private readonly store = createSeedState();
  private readonly uploads = new Map<string, { buffer: Buffer; mimeType: string }>();

  async ensureSeeded(): Promise<void> {
    // Already initialized by createSeedState()
  }

  async getWorkspacePersonas(): Promise<WorkspacePersona[]> {
    const preferredOrder = [UserRole.CUSTOMER, UserRole.SUPPORT_AGENT, UserRole.WAREHOUSE_OPS];
    const picked: WorkspacePersona[] = [];
    for (const role of preferredOrder) {
      const match = this.store.users.find((u) => u.role === role);
      if (match) picked.push(toWorkspacePersona(match));
    }
    return picked;
  }

  async getShopProducts(): Promise<ShopProduct[]> {
    const { allProducts } = buildMissingSeedSupportRecords(this.store);
    return allProducts.map((p) => {
      const inv = this.store.inventory[p.sku];
      const sellableStock = inv ? inv.sellable_stock : p.sellable_stock;
      return {
        id: p.id,
        sku: p.sku,
        name: p.name,
        brand: p.brand,
        category: p.category,
        price: p.price,
        mrp: p.mrp,
        sellableStock,
        returnWindowDays: p.return_window_days,
        isReturnable: p.is_returnable,
        referenceImageUrl: p.reference_image_url,
        description: p.description,
        specs: p.specs,
        variants:
          p.variants && p.variants.length > 0
            ? p.variants
            : defaultVariantsForBasicProduct({
                id: p.id,
                name: p.name,
                price: p.price,
                sellableStock,
                referenceImageUrl: p.reference_image_url,
              }),
      };
    });
  }

  async createCustomerOrder(
    customerId: string,
    items: Array<{ productId: string; variantId?: string; quantity: number }>
  ): Promise<OrderRecord> {
    if (!items || items.length === 0) {
      throw new Error('At least one product is required to place an order.');
    }

    const catalog = await this.getShopProducts();
    const orderItems: OrderItemRecord[] = [];
    let totalAmount = 0;

    for (const reqItem of items) {
      const qty = Math.max(1, Math.floor(Number(reqItem.quantity || 1)));
      const prod = catalog.find((p) => p.id === reqItem.productId);
      if (!prod) throw new Error(`Product "${reqItem.productId}" not found.`);
      const variants = prod.variants || [];
      const chosenVariant =
        (reqItem.variantId && variants.find((v) => v.id === reqItem.variantId)) || variants[0] || null;
      const available = chosenVariant ? chosenVariant.stock : prod.sellableStock;
      if (available < qty) {
        throw new Error(`Insufficient stock for ${prod.name}.`);
      }
      if (chosenVariant) {
        chosenVariant.stock -= qty;
      }
      if (this.store.inventory[prod.sku]) {
        this.store.inventory[prod.sku].sellable_stock -= qty;
      }
      const unitPrice = chosenVariant ? chosenVariant.price : prod.price;
      const variantName = chosenVariant ? `${chosenVariant.name} · ${chosenVariant.storage}` : null;
      const refImage =
        (chosenVariant && chosenVariant.images && chosenVariant.images[0]) || prod.referenceImageUrl;
      totalAmount += unitPrice * qty;
      orderItems.push({
        id: `oi-${crypto.randomUUID().slice(0, 8)}`,
        productId: prod.id,
        productName: prod.name,
        sku: prod.sku,
        category: prod.category,
        unitPrice,
        quantityPurchased: qty,
        quantityReturned: 0,
        isReturnable: prod.isReturnable,
        returnWindowDays: prod.returnWindowDays,
        referenceImageUrl: refImage,
        variantId: chosenVariant ? chosenVariant.id : null,
        variantName,
      });
    }

    const todayIso = new Date().toISOString().slice(0, 10);
    const newOrder: OrderRecord = {
      id: `ord-${crypto.randomUUID().slice(0, 6)}`,
      orderNumber: `ORD-2026-${Math.floor(1000 + Math.random() * 9000)}`,
      customerId,
      deliveredDate: todayIso,
      totalAmount: Number(totalAmount.toFixed(2)),
      orderItems,
    };
    this.store.orders.unshift(newOrder);
    return newOrder;
  }

  async dispatchReplacementUnit(
    productId: string,
    exchangeVariant: string | null | undefined,
    quantity: number
  ): Promise<string | null> {
    const qty = Math.max(1, Math.floor(quantity));
    const catalog = await this.getShopProducts();
    const prod = catalog.find((p) => p.id === productId);
    if (!prod) return null;
    if (this.store.inventory[prod.sku]) {
      this.store.inventory[prod.sku].sellable_stock = Math.max(
        0,
        this.store.inventory[prod.sku].sellable_stock - qty
      );
    }
    return `Outbound exchange unit dispatched (${exchangeVariant || 'Standard'}, sellable_stock -${qty})`;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    return this.store.users.find((u) => u.email.toLowerCase() === email.toLowerCase()) || null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    return this.store.users.find((u) => u.id === id) || null;
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    this.store.users.push(user);
    return user;
  }

  async createSampleOrderForCustomer(customerId: string): Promise<void> {
    const todayIso = new Date().toISOString().slice(0, 10);
    this.store.orders.unshift({
      id: `ord-${crypto.randomUUID().slice(0, 6)}`,
      orderNumber: `ORD-2026-${Math.floor(9000 + Math.random() * 900)}`,
      customerId,
      deliveredDate: todayIso,
      totalAmount: 24999.0,
      orderItems: [
        {
          id: `oi-${crypto.randomUUID().slice(0, 8)}`,
          productId: 'prod-anc-900',
          productName: 'AeroPro Studio ANC Headphones',
          sku: 'SKU-ANC-900',
          category: 'Audio Hardware',
          unitPrice: 24999.0,
          quantityPurchased: 1,
          quantityReturned: 0,
          isReturnable: true,
          returnWindowDays: 30,
          referenceImageUrl: '/images/product_anc_headphones_1796909282855.jpg',
        },
      ],
    });
  }

  async getOrdersByCustomerId(customerId: string): Promise<OrderRecord[]> {
    return this.store.orders.filter((o) => o.customerId === customerId);
  }

  async findOrderForCustomer(orderId: string, customerId: string): Promise<OrderRecord | null> {
    return this.store.orders.find((o) => o.id === orderId && o.customerId === customerId) || null;
  }

  async incrementOrderItemReturned(orderItemId: string, deltaQty: number): Promise<void> {
    for (const order of this.store.orders) {
      const item = order.orderItems.find((i) => i.id === orderItemId);
      if (item) {
        item.quantityReturned += deltaQty;
        return;
      }
    }
  }

  async getCustomerReturnStats(
    customerId: string
  ): Promise<{ returnsLast30Days: number; fraudRiskScore: number }> {
    const thirtyDaysAgoMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const returnsLast30Days = this.store.rmas.filter(
      (r) => r.customerId === customerId && new Date(r.createdAt).getTime() >= thirtyDaysAgoMs
    ).length;
    return { returnsLast30Days, fraudRiskScore: 15 };
  }

  async updateUserFraudRiskScore(_customerId: string, _newScore: number): Promise<void> {
    // No-op in memory fallback
  }

  async getUserStoreCreditBalance(userId: string): Promise<number> {
    const user = this.store.users.find((u) => u.id === userId);
    return Number(user?.storeCreditBalance ?? 0);
  }

  async adjustUserStoreCreditBalance(userId: string, delta: number): Promise<number> {
    const user = this.store.users.find((u) => u.id === userId);
    if (!user) return 0;
    const next = Number(Math.max(0, (user.storeCreditBalance ?? 0) + delta).toFixed(2));
    user.storeCreditBalance = next;
    return next;
  }

  async getRmasByCustomerId(customerId: string): Promise<RmaRecord[]> {
    return this.store.rmas
      .filter((r) => r.customerId === customerId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  async getAllRmas(): Promise<RmaRecord[]> {
    return [...this.store.rmas].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  async findRmaByIdOrCode(idOrCode: string): Promise<RmaRecord | null> {
    const lookup = idOrCode.trim().toUpperCase();
    return (
      this.store.rmas.find(
        (r) => r.id.toUpperCase() === lookup || r.rmaCode.toUpperCase() === lookup
      ) || null
    );
  }

  async allocateNextRmaCode(): Promise<{ seq: number; rmaId: string; rmaCode: string }> {
    return allocateNextRmaCode(this.store.rmas);
  }

  async createRma(rma: RmaRecord): Promise<RmaRecord> {
    this.store.rmas.unshift(rma);
    return rma;
  }

  async updateRmaAndAppendLogs(rma: RmaRecord, _newLogs: AuditLogEntry[]): Promise<RmaRecord> {
    return rma;
  }

  async getInventoryBySku(sku: string, fallbackProductName = sku): Promise<InventoryRecord> {
    return (
      this.store.inventory[sku] || {
        sku,
        productName: fallbackProductName,
        sellable_stock: 0,
        refurb_stock: 0,
        scrap_count: 0,
      }
    );
  }

  async updateInventoryBySku(sku: string, updated: InventoryRecord): Promise<InventoryRecord> {
    this.store.inventory[sku] = updated;
    return updated;
  }

  async uploadProofImage(fileBuffer: Buffer, mimeType: string): Promise<string> {
    const imgId = `proof-${crypto.randomUUID().slice(0, 12)}`;
    this.uploads.set(imgId, { buffer: fileBuffer, mimeType });
    return `/api/uploads/${imgId}`;
  }

  getInMemoryUpload(id: string): { buffer: Buffer; mimeType: string } | undefined {
    return this.uploads.get(id);
  }
}

import { MySqlRmaRepository } from './mysqlStore';

export function createRepository(): RmaRepository {
  const isTestRunner =
    process.env.npm_lifecycle_event === 'test' ||
    process.argv.some((arg) => arg.endsWith('.test.ts') || arg.endsWith('.test.js'));
  const dbClient = String(process.env.DB_CLIENT || '').trim().toLowerCase();
  if (dbClient === 'memory' || (isTestRunner && process.env.TEST_LIVE_DB !== 'true')) {
    return new InMemoryRmaRepository();
  }

  const mysqlHost = String(process.env.MYSQL_HOST || '').trim();
  const mysqlUser = String(process.env.MYSQL_USER || '').trim();
  const mysqlDatabase = String(process.env.MYSQL_DATABASE || 'intellireturn_rma').trim();

  if (mysqlHost && mysqlUser) {
    console.log(`[Store] Using MySQL backend (${mysqlHost}:${process.env.MYSQL_PORT || 3306}/${mysqlDatabase}).`);
    return new MySqlRmaRepository({
      host: mysqlHost,
      port: Number(process.env.MYSQL_PORT || 3306),
      user: mysqlUser,
      password: String(process.env.MYSQL_PASSWORD || ''),
      database: mysqlDatabase,
    });
  }

  const supabaseUrl = String(process.env.SUPABASE_URL || '').trim();
  const serviceRoleKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (supabaseUrl && serviceRoleKey) {
    console.log('[Store] Using Supabase PostgreSQL + Storage backend.');
    return new SupabaseRmaRepository(supabaseUrl, serviceRoleKey);
  }

  console.warn(
    '[Store] Neither MYSQL_HOST nor SUPABASE_URL is set. Using in-memory fallback store.'
  );
  return new InMemoryRmaRepository();
}

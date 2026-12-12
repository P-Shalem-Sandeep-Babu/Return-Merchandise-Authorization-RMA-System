import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql, { type Pool, type PoolConnection, type RowDataPacket } from 'mysql2/promise';
import {
  ASSET_CATALOG_PRODUCTS,
  defaultVariantsForBasicProduct,
} from './catalogData';
import {
  ActorType,
  AiRecommendedAction,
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
import { createSeedState, type UserRecord } from './seedData';
import {
  buildMissingSeedSupportRecords,
  toWorkspacePersona,
  type RmaRepository,
  type WorkspacePersona,
} from './supabaseStore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function toMysqlDateTime(isoOrDate?: string): string {
  const d = isoOrDate ? new Date(isoOrDate) : new Date();
  const valid = Number.isNaN(d.getTime()) ? new Date() : d;
  return valid.toISOString().slice(0, 23).replace('T', ' ');
}

function toIsoTimestamp(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Date) return val.toISOString();
  const s = String(val).trim();
  if (s.includes('T') && s.endsWith('Z')) return s;
  const parsed = new Date(s.replace(' ', 'T') + (s.endsWith('Z') ? '' : 'Z'));
  return Number.isNaN(parsed.getTime()) ? s : parsed.toISOString();
}

function parseJsonColumn<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return val as T;
}

export interface MySqlConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export class MySqlRmaRepository implements RmaRepository {
  public readonly mode = 'mysql' as const;
  private readonly cfg: MySqlConfig;
  private pool: Pool | null = null;
  private readonly uploadsDir = path.resolve(__dirname, '../uploads');

  constructor(cfg: MySqlConfig) {
    this.cfg = cfg;
  }

  private getPool(): Pool {
    if (!this.pool) {
      this.pool = mysql.createPool({
        host: this.cfg.host,
        port: this.cfg.port,
        user: this.cfg.user,
        password: this.cfg.password,
        database: this.cfg.database,
        waitForConnections: true,
        connectionLimit: 10,
        dateStrings: true,
        allowPublicKeyRetrieval: true,
      });
    }
    return this.pool;
  }

  async ensureSeeded(): Promise<void> {
    // 1. Ensure database exists
    const bootstrapConn = await mysql.createConnection({
      host: this.cfg.host,
      port: this.cfg.port,
      user: this.cfg.user,
      password: this.cfg.password,
      allowPublicKeyRetrieval: true,
    });
    try {
      const safeDb = this.cfg.database.replace(/[^a-zA-Z0-9_]/g, '');
      await bootstrapConn.query(
        `CREATE DATABASE IF NOT EXISTS \`${safeDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );
    } finally {
      await bootstrapConn.end();
    }

    const pool = this.getPool();

    // 2. Ensure schema tables exist
    const schemaPath = path.resolve(__dirname, '../mysql/schema.sql');
    if (fs.existsSync(schemaPath)) {
      const rawSql = fs.readFileSync(schemaPath, 'utf8');
      const statements = rawSql
        .split(';')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !s.toUpperCase().startsWith('CREATE DATABASE') && !s.toUpperCase().startsWith('USE '));
      for (const stmt of statements) {
        await pool.query(stmt);
      }
    }

    // 2.5 Migrate missing columns safely for existing installations
    const columnMigrations: Array<{ table: string; column: string; ddl: string }> = [
      { table: 'products', column: 'brand', ddl: 'ALTER TABLE `products` ADD COLUMN `brand` VARCHAR(100) NULL AFTER `name`' },
      { table: 'products', column: 'mrp', ddl: 'ALTER TABLE `products` ADD COLUMN `mrp` DECIMAL(12, 2) NULL AFTER `price`' },
      { table: 'products', column: 'description', ddl: 'ALTER TABLE `products` ADD COLUMN `description` TEXT NULL AFTER `reference_image_url`' },
      { table: 'products', column: 'specs', ddl: 'ALTER TABLE `products` ADD COLUMN `specs` JSON NULL AFTER `description`' },
      { table: 'products', column: 'variants', ddl: 'ALTER TABLE `products` ADD COLUMN `variants` JSON NULL AFTER `specs`' },
      { table: 'order_items', column: 'variant_id', ddl: 'ALTER TABLE `order_items` ADD COLUMN `variant_id` VARCHAR(80) NULL AFTER `reference_image_url`' },
      { table: 'order_items', column: 'variant_name', ddl: 'ALTER TABLE `order_items` ADD COLUMN `variant_name` VARCHAR(160) NULL AFTER `variant_id`' },
      { table: 'rma_requests', column: 'variant_name', ddl: 'ALTER TABLE `rma_requests` ADD COLUMN `variant_name` VARCHAR(160) NULL AFTER `reference_image_url`' },
      { table: 'rma_requests', column: 'exchange_variant', ddl: 'ALTER TABLE `rma_requests` ADD COLUMN `exchange_variant` VARCHAR(160) NULL AFTER `variant_name`' },
      { table: 'users', column: 'store_credit_balance', ddl: 'ALTER TABLE `users` ADD COLUMN `store_credit_balance` DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER `fraud_risk_score`' },
      { table: 'rma_requests', column: 'fraud_signals', ddl: 'ALTER TABLE `rma_requests` ADD COLUMN `fraud_signals` JSON NULL AFTER `fraud_risk_score`' },
      { table: 'rma_requests', column: 'store_credit_credited', ddl: 'ALTER TABLE `rma_requests` ADD COLUMN `store_credit_credited` TINYINT(1) NOT NULL DEFAULT 0 AFTER `fraud_signals`' },
    ];
    for (const mig of columnMigrations) {
      const [colRows] = await pool.query<RowDataPacket[]>(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
        [this.cfg.database, mig.table, mig.column]
      );
      if (colRows.length === 0) {
        await pool.query(mig.ddl);
        if (mig.table === 'users' && mig.column === 'store_credit_balance') {
          await pool.query('UPDATE `users` SET `store_credit_balance` = 1500.00 WHERE `id` = ? AND `store_credit_balance` = 0', ['usr-rahul']);
        }
      }
    }

    // 2.6 Ensure rich multi-variant assets catalog is synced
    for (const ap of ASSET_CATALOG_PRODUCTS) {
      await pool.query(
        `INSERT INTO products (
          id, sku, name, brand, category, price, mrp, sellable_stock, refurb_stock, scrap_count,
          return_window_days, is_returnable, reference_image_url, description, specs, variants, version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        ON DUPLICATE KEY UPDATE
          brand = VALUES(brand),
          mrp = VALUES(mrp),
          reference_image_url = VALUES(reference_image_url),
          description = VALUES(description),
          specs = VALUES(specs),
          variants = COALESCE(variants, VALUES(variants))`,
        [
          ap.id,
          ap.sku,
          ap.name,
          ap.brand || null,
          ap.category,
          ap.price,
          ap.mrp || null,
          ap.sellableStock,
          ap.refurbStock,
          ap.scrapCount,
          ap.returnWindowDays,
          ap.isReturnable ? 1 : 0,
          ap.referenceImageUrl,
          ap.description || null,
          JSON.stringify(ap.specs || []),
          JSON.stringify(ap.variants || []),
        ]
      );
    }

    // 3. Seed if users table is empty
    const [countRows] = await pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM users');
    const userCount = Number(countRows[0]?.cnt ?? 0);
    if (userCount > 0) {
      return;
    }

    const seed = createSeedState();
    const { allUsers, allProducts, allOrders } = buildMissingSeedSupportRecords(seed);

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      for (const u of allUsers) {
        await conn.query(
          `INSERT INTO users (id, full_name, email, role, password_salt, password_hash, fraud_risk_score, store_credit_balance)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
          [u.id, u.fullName, u.email.toLowerCase(), u.role, u.passwordSalt, u.passwordHash, Number(u.storeCreditBalance ?? 0)]
        );
      }

      for (const p of allProducts) {
        await conn.query(
          `INSERT INTO products (id, sku, name, brand, category, price, mrp, sellable_stock, refurb_stock, scrap_count, return_window_days, is_returnable, reference_image_url, description, specs, variants, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
           ON DUPLICATE KEY UPDATE name = VALUES(name)`,
          [
            p.id,
            p.sku,
            p.name,
            p.brand || null,
            p.category,
            p.price,
            p.mrp || null,
            p.sellable_stock,
            p.refurb_stock,
            p.scrap_count,
            p.return_window_days,
            p.is_returnable ? 1 : 0,
            p.reference_image_url,
            p.description || null,
            p.specs ? JSON.stringify(p.specs) : null,
            p.variants ? JSON.stringify(p.variants) : null,
          ]
        );
      }

      for (const o of allOrders) {
        const allReturned =
          o.orderItems.length > 0 &&
          o.orderItems.every((i) => i.quantityReturned >= i.quantityPurchased);
        const anyReturned = o.orderItems.some((i) => i.quantityReturned > 0);
        const orderStatus = allReturned ? 'RETURNED' : anyReturned ? 'PARTIALLY_RETURNED' : 'DELIVERED';

        await conn.query(
          `INSERT INTO orders (id, order_number, customer_id, delivered_date, total_amount, status)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [o.id, o.orderNumber, o.customerId, o.deliveredDate, o.totalAmount, orderStatus]
        );

        for (const item of o.orderItems) {
          await conn.query(
            `INSERT INTO order_items (id, order_id, product_id, product_name, sku, category, unit_price, quantity_purchased, quantity_returned, is_returnable, return_window_days, reference_image_url)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              item.id,
              o.id,
              item.productId,
              item.productName,
              item.sku,
              item.category,
              item.unitPrice,
              item.quantityPurchased,
              item.quantityReturned,
              item.isReturnable ? 1 : 0,
              item.returnWindowDays,
              item.referenceImageUrl,
            ]
          );
        }
      }

      for (const r of seed.rmas) {
        await this.insertRmaRow(conn, r);
        for (const log of r.auditLogs) {
          await conn.query(
            `INSERT INTO rma_audit_logs (id, rma_id, from_status, to_status, actor_type, actor_name, remarks, timestamp)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              log.id,
              r.id,
              log.fromStatus,
              log.toStatus,
              log.actorType,
              log.actorName,
              log.remarks,
              toMysqlDateTime(log.timestamp),
            ]
          );
        }
      }

      await conn.commit();
      console.log(`[MySQL] Seeded database "${this.cfg.database}" with demo users, products, orders, RMAs, and audit logs.`);
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async getWorkspacePersonas(): Promise<WorkspacePersona[]> {
    const [rows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT id, full_name, email, role FROM users ORDER BY created_at ASC'
    );
    const preferredOrder = [UserRole.CUSTOMER, UserRole.SUPPORT_AGENT, UserRole.WAREHOUSE_OPS];
    const users: UserRecord[] = rows.map((row) => ({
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
        users.find((u) => u.role === role && primaryIds.has(u.id)) ||
        users.find((u) => u.role === role);
      if (match) picked.push(toWorkspacePersona(match));
    }
    return picked;
  }

  async getShopProducts(): Promise<ShopProduct[]> {
    const [rows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT * FROM products ORDER BY price DESC'
    );
    return rows.map((row) => {
      const id = String(row.id);
      const name = String(row.name);
      const price = Number(row.price || 0);
      const sellableStock = Number(row.sellable_stock || 0);
      const refImg = row.reference_image_url ? String(row.reference_image_url) : null;
      const parsedVariants = parseJsonColumn<ProductVariant[] | null>(row.variants, null);
      const variants =
        parsedVariants && parsedVariants.length > 0
          ? parsedVariants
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
        specs: parseJsonColumn<Array<{ label: string; value: string }> | undefined>(row.specs, undefined),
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

    const conn = await this.getPool().getConnection();
    try {
      await conn.beginTransaction();
      const orderItems: OrderItemRecord[] = [];
      let totalAmount = 0;

      for (const reqItem of items) {
        const qty = Math.max(1, Math.floor(Number(reqItem.quantity || 1)));
        const [rows] = await conn.query<RowDataPacket[]>(
          'SELECT * FROM products WHERE id = ? LIMIT 1 FOR UPDATE',
          [reqItem.productId]
        );
        const prod = rows[0];
        if (!prod) {
          throw new Error(`Product "${reqItem.productId}" not found.`);
        }

        const variants = parseJsonColumn<ProductVariant[]>(prod.variants, []);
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
        const [updRes] = await conn.query<mysql.ResultSetHeader>(
          'UPDATE products SET sellable_stock = ?, variants = ?, version = ? WHERE id = ? AND version = ?',
          [
            nextTotalStock,
            nextVariants.length > 0 ? JSON.stringify(nextVariants) : null,
            currentVersion + 1,
            prod.id,
            currentVersion,
          ]
        );
        if (updRes.affectedRows === 0) {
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

      await conn.query(
        `INSERT INTO orders (id, order_number, customer_id, delivered_date, total_amount, status)
         VALUES (?, ?, ?, ?, ?, 'DELIVERED')`,
        [orderId, orderNumber, customerId, todayIso, totalAmount]
      );

      for (const item of orderItems) {
        await conn.query(
          `INSERT INTO order_items (id, order_id, product_id, product_name, sku, category, unit_price, quantity_purchased, quantity_returned, is_returnable, return_window_days, reference_image_url, variant_id, variant_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
          [
            item.id,
            orderId,
            item.productId,
            item.productName,
            item.sku,
            item.category,
            item.unitPrice,
            item.quantityPurchased,
            item.isReturnable ? 1 : 0,
            item.returnWindowDays,
            item.referenceImageUrl,
            item.variantId || null,
            item.variantName || null,
          ]
        );
      }

      await conn.commit();
      return {
        id: orderId,
        orderNumber,
        customerId,
        deliveredDate: todayIso,
        totalAmount,
        orderItems,
      };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async dispatchReplacementUnit(
    productId: string,
    exchangeVariant: string | null | undefined,
    quantity: number
  ): Promise<string | null> {
    const qty = Math.max(1, Math.floor(quantity));
    const [rows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT id, sellable_stock, variants, version FROM products WHERE id = ? LIMIT 1',
      [productId]
    );
    const prod = rows[0];
    if (!prod) return null;

    const currentStock = Number(prod.sellable_stock || 0);
    if (currentStock < qty) {
      return `Replacement dispatch backordered (${currentStock} in stock)`;
    }

    const variants = parseJsonColumn<ProductVariant[]>(prod.variants, []);
    const targetVar = exchangeVariant
      ? variants.find((v) => exchangeVariant.includes(v.name) || v.id === exchangeVariant)
      : variants[0];
    const nextVariants = variants.map((v) =>
      targetVar && v.id === targetVar.id ? { ...v, stock: Math.max(0, v.stock - qty) } : v
    );
    const currentVersion = Number(prod.version ?? 1);

    await this.getPool().query(
      'UPDATE products SET sellable_stock = ?, variants = ?, version = ? WHERE id = ? AND version = ?',
      [
        currentStock - qty,
        nextVariants.length > 0 ? JSON.stringify(nextVariants) : null,
        currentVersion + 1,
        prod.id,
        currentVersion,
      ]
    );

    return `Outbound exchange unit dispatched (${exchangeVariant || targetVar?.name || 'Standard'}, sellable_stock -${qty})`;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const [rows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT id, full_name, email, role, password_salt, password_hash, store_credit_balance FROM users WHERE email = ? LIMIT 1',
      [email.toLowerCase()]
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      fullName: String(row.full_name),
      email: String(row.email),
      role: row.role as UserRole,
      passwordSalt: String(row.password_salt),
      passwordHash: String(row.password_hash),
      storeCreditBalance: Number(row.store_credit_balance ?? 0),
    };
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const [rows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT id, full_name, email, role, password_salt, password_hash, store_credit_balance FROM users WHERE id = ? LIMIT 1',
      [id]
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      fullName: String(row.full_name),
      email: String(row.email),
      role: row.role as UserRole,
      passwordSalt: String(row.password_salt),
      passwordHash: String(row.password_hash),
      storeCreditBalance: Number(row.store_credit_balance ?? 0),
    };
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    await this.getPool().query(
      `INSERT INTO users (id, full_name, email, role, password_salt, password_hash, fraud_risk_score, store_credit_balance)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      [
        user.id,
        user.fullName,
        user.email.toLowerCase(),
        user.role,
        user.passwordSalt,
        user.passwordHash,
        Number(user.storeCreditBalance ?? 0),
      ]
    );
    return user;
  }

  async createSampleOrderForCustomer(customerId: string): Promise<void> {
    const [prodRows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT * FROM products WHERE is_returnable = 1 LIMIT 1'
    );
    const prod = prodRows[0];
    if (!prod) return;

    const todayIso = new Date().toISOString().slice(0, 10);
    const orderId = `ord-${crypto.randomUUID().slice(0, 6)}`;
    const orderNumber = `ORD-2026-${Math.floor(9000 + Math.random() * 900)}`;

    await this.getPool().query(
      `INSERT INTO orders (id, order_number, customer_id, delivered_date, total_amount, status)
       VALUES (?, ?, ?, ?, ?, 'DELIVERED')`,
      [orderId, orderNumber, customerId, todayIso, Number(prod.price)]
    );

    await this.getPool().query(
      `INSERT INTO order_items (id, order_id, product_id, product_name, sku, category, unit_price, quantity_purchased, quantity_returned, is_returnable, return_window_days, reference_image_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`,
      [
        `oi-${crypto.randomUUID().slice(0, 8)}`,
        orderId,
        String(prod.id),
        String(prod.name),
        String(prod.sku),
        String(prod.category),
        Number(prod.price),
        prod.is_returnable ? 1 : 0,
        Number(prod.return_window_days),
        prod.reference_image_url ? String(prod.reference_image_url) : null,
      ]
    );
  }

  async getOrdersByCustomerId(customerId: string): Promise<OrderRecord[]> {
    const [orderRows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT * FROM orders WHERE customer_id = ? ORDER BY delivered_date DESC',
      [customerId]
    );
    if (orderRows.length === 0) return [];

    const orderIds = orderRows.map((o) => String(o.id));
    const [itemRows] = await this.getPool().query<RowDataPacket[]>(
      `SELECT * FROM order_items WHERE order_id IN (${orderIds.map(() => '?').join(',')})`,
      orderIds
    );

    const itemsByOrder = new Map<string, OrderItemRecord[]>();
    for (const row of itemRows) {
      const oid = String(row.order_id);
      const list = itemsByOrder.get(oid) || [];
      list.push(this.mapOrderItem(row));
      itemsByOrder.set(oid, list);
    }

    return orderRows.map((o) => ({
      id: String(o.id),
      orderNumber: String(o.order_number),
      customerId: String(o.customer_id),
      deliveredDate: String(o.delivered_date).slice(0, 10),
      totalAmount: Number(o.total_amount),
      orderItems: itemsByOrder.get(String(o.id)) || [],
    }));
  }

  async findOrderForCustomer(orderId: string, customerId: string): Promise<OrderRecord | null> {
    const [orderRows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT * FROM orders WHERE id = ? AND customer_id = ? LIMIT 1',
      [orderId, customerId]
    );
    const o = orderRows[0];
    if (!o) return null;

    const [itemRows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT * FROM order_items WHERE order_id = ?',
      [orderId]
    );

    return {
      id: String(o.id),
      orderNumber: String(o.order_number),
      customerId: String(o.customer_id),
      deliveredDate: String(o.delivered_date).slice(0, 10),
      totalAmount: Number(o.total_amount),
      orderItems: itemRows.map((r) => this.mapOrderItem(r)),
    };
  }

  async incrementOrderItemReturned(orderItemId: string, deltaQty: number): Promise<void> {
    const pool = this.getPool();
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT order_id, quantity_returned FROM order_items WHERE id = ? LIMIT 1',
      [orderItemId]
    );
    const current = rows[0];
    if (!current) throw new Error(`Order item ${orderItemId} not found.`);

    const nextReturned = Number(current.quantity_returned || 0) + deltaQty;
    await pool.query('UPDATE order_items SET quantity_returned = ? WHERE id = ?', [
      nextReturned,
      orderItemId,
    ]);

    const [siblings] = await pool.query<RowDataPacket[]>(
      'SELECT quantity_purchased, quantity_returned FROM order_items WHERE order_id = ?',
      [current.order_id]
    );
    if (siblings.length > 0) {
      const allReturned = siblings.every(
        (s) => Number(s.quantity_returned || 0) >= Number(s.quantity_purchased || 0)
      );
      const anyReturned = siblings.some((s) => Number(s.quantity_returned || 0) > 0);
      const orderStatus = allReturned ? 'RETURNED' : anyReturned ? 'PARTIALLY_RETURNED' : 'DELIVERED';
      await pool.query('UPDATE orders SET status = ? WHERE id = ?', [orderStatus, current.order_id]);
    }
  }

  async getCustomerReturnStats(
    customerId: string
  ): Promise<{ returnsLast30Days: number; fraudRiskScore: number }> {
    const thirtyDaysAgo = toMysqlDateTime(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString());
    const [userRows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT fraud_risk_score FROM users WHERE id = ? LIMIT 1',
      [customerId]
    );
    const [countRows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT COUNT(*) AS cnt FROM rma_requests WHERE customer_id = ? AND created_at >= ?',
      [customerId, thirtyDaysAgo]
    );
    return {
      returnsLast30Days: Number(countRows[0]?.cnt ?? 0),
      fraudRiskScore: Number(userRows[0]?.fraud_risk_score ?? 0),
    };
  }

  async updateUserFraudRiskScore(customerId: string, newScore: number): Promise<void> {
    const clamped = Math.max(0, Math.min(100, Math.round(newScore)));
    await this.getPool().query('UPDATE users SET fraud_risk_score = ? WHERE id = ?', [
      clamped,
      customerId,
    ]);
  }

  async getUserStoreCreditBalance(userId: string): Promise<number> {
    const [rows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT store_credit_balance FROM users WHERE id = ? LIMIT 1',
      [userId]
    );
    return Number(rows[0]?.store_credit_balance ?? 0);
  }

  async adjustUserStoreCreditBalance(userId: string, delta: number): Promise<number> {
    const conn = await this.getPool().getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query<RowDataPacket[]>(
        'SELECT store_credit_balance FROM users WHERE id = ? LIMIT 1 FOR UPDATE',
        [userId]
      );
      const current = Number(rows[0]?.store_credit_balance ?? 0);
      const next = Number(Math.max(0, current + delta).toFixed(2));
      await conn.query('UPDATE users SET store_credit_balance = ? WHERE id = ?', [next, userId]);
      await conn.commit();
      return next;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async getRmasByCustomerId(customerId: string): Promise<RmaRecord[]> {
    const [rows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT * FROM rma_requests WHERE customer_id = ? ORDER BY created_at DESC',
      [customerId]
    );
    return this.attachAuditLogs(rows);
  }

  async getAllRmas(): Promise<RmaRecord[]> {
    const [rows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT * FROM rma_requests ORDER BY created_at DESC'
    );
    return this.attachAuditLogs(rows);
  }

  async findRmaByIdOrCode(idOrCode: string): Promise<RmaRecord | null> {
    const trimmed = idOrCode.trim();
    const [rows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT * FROM rma_requests WHERE id = ? OR UPPER(rma_code) = UPPER(?) LIMIT 1',
      [trimmed, trimmed]
    );
    if (rows.length === 0) return null;
    const list = await this.attachAuditLogs(rows);
    return list[0] || null;
  }

  async allocateNextRmaCode(): Promise<{ seq: number; rmaId: string; rmaCode: string }> {
    const [rows] = await this.getPool().query<RowDataPacket[]>('SELECT rma_code FROM rma_requests');
    const pseudoList = rows.map((r) => ({ rmaCode: String(r.rma_code) })) as RmaRecord[];
    return allocateNextRmaCode(pseudoList);
  }

  async createRma(rma: RmaRecord): Promise<RmaRecord> {
    const conn = await this.getPool().getConnection();
    try {
      await conn.beginTransaction();
      await this.insertRmaRow(conn, rma);
      for (const log of rma.auditLogs) {
        await conn.query(
          `INSERT INTO rma_audit_logs (id, rma_id, from_status, to_status, actor_type, actor_name, remarks, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            log.id,
            rma.id,
            log.fromStatus,
            log.toStatus,
            log.actorType,
            log.actorName,
            log.remarks,
            toMysqlDateTime(log.timestamp),
          ]
        );
      }
      await conn.commit();
      return rma;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async updateRmaAndAppendLogs(rma: RmaRecord, newLogs: AuditLogEntry[]): Promise<RmaRecord> {
    const currentVersion = rma.version ?? 1;
    const conn = await this.getPool().getConnection();
    try {
      await conn.beginTransaction();
      const [result] = await conn.query<mysql.ResultSetHeader>(
        `UPDATE rma_requests
         SET status = ?, resolution_type = ?, restocking_fee = ?, refund_amount = ?,
             tracking_number = ?, warehouse_inspection = ?, store_credit_credited = ?, updated_at = ?, version = ?
         WHERE id = ? AND version = ?`,
        [
          rma.status,
          rma.resolutionType,
          rma.restockingFee,
          rma.refundAmount,
          rma.trackingNumber,
          rma.warehouseInspection ? JSON.stringify(rma.warehouseInspection) : null,
          rma.storeCreditCredited ? 1 : 0,
          toMysqlDateTime(rma.updatedAt),
          currentVersion + 1,
          rma.id,
          currentVersion,
        ]
      );

      if (result.affectedRows === 0) {
        throw new OptimisticLockException('RmaRequest', rma.rmaCode || rma.id);
      }
      rma.version = currentVersion + 1;

      for (const log of newLogs) {
        await conn.query(
          `INSERT INTO rma_audit_logs (id, rma_id, from_status, to_status, actor_type, actor_name, remarks, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            log.id,
            rma.id,
            log.fromStatus,
            log.toStatus,
            log.actorType,
            log.actorName,
            log.remarks,
            toMysqlDateTime(log.timestamp),
          ]
        );
      }
      await conn.commit();
      return rma;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async getInventoryBySku(sku: string, fallbackProductName = sku): Promise<InventoryRecord> {
    const [rows] = await this.getPool().query<RowDataPacket[]>(
      'SELECT sku, name, sellable_stock, refurb_stock, scrap_count, version FROM products WHERE sku = ? LIMIT 1',
      [sku]
    );
    const data = rows[0];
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
    const [result] = await this.getPool().query<mysql.ResultSetHeader>(
      `UPDATE products
       SET sellable_stock = ?, refurb_stock = ?, scrap_count = ?, version = ?
       WHERE sku = ? AND version = ?`,
      [
        updated.sellable_stock,
        updated.refurb_stock,
        updated.scrap_count,
        currentVersion + 1,
        sku,
        currentVersion,
      ]
    );
    if (result.affectedRows === 0) {
      throw new OptimisticLockException('ProductInventory', sku);
    }
    return { ...updated, version: currentVersion + 1 };
  }

  async uploadProofImage(fileBuffer: Buffer, mimeType: string): Promise<string> {
    if (!fs.existsSync(this.uploadsDir)) {
      fs.mkdirSync(this.uploadsDir, { recursive: true });
    }
    const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
    const fileId = `proof-${crypto.randomUUID().slice(0, 12)}`;
    const filePath = path.join(this.uploadsDir, `${fileId}.${ext}`);
    fs.writeFileSync(filePath, fileBuffer);
    return `/api/uploads/${fileId}`;
  }

  getInMemoryUpload(id: string): { buffer: Buffer; mimeType: string } | undefined {
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
    const candidates: Array<{ ext: string; mime: string }> = [
      { ext: 'jpg', mime: 'image/jpeg' },
      { ext: 'png', mime: 'image/png' },
      { ext: 'webp', mime: 'image/webp' },
    ];
    for (const c of candidates) {
      const p = path.join(this.uploadsDir, `${safeId}.${c.ext}`);
      if (fs.existsSync(p)) {
        return { buffer: fs.readFileSync(p), mimeType: c.mime };
      }
    }
    return undefined;
  }

  private async insertRmaRow(conn: PoolConnection, r: RmaRecord): Promise<void> {
    await conn.query(
      `INSERT INTO rma_requests (
        id, rma_code, order_id, order_number, order_item_id, customer_id, customer_name, customer_email,
        product_id, product_name, sku, category, quantity, unit_price, refund_amount, restocking_fee,
        status, reason_code, customer_notes, proof_image_url, reference_image_url, variant_name, exchange_variant, tracking_number,
        ai_recommended_action, ai_reasoning_summary, vision_damage_detected, vision_confidence_score,
        vision_findings, fraud_risk_score, fraud_signals, store_credit_credited, cited_policy_clauses, resolution_type, warehouse_inspection,
        version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        r.id,
        r.rmaCode,
        r.orderId,
        r.orderNumber,
        r.orderItemId,
        r.customerId,
        r.customerName,
        r.customerEmail,
        r.productId,
        r.productName,
        r.sku,
        r.category,
        r.quantity,
        r.unitPrice,
        r.refundAmount,
        r.restockingFee,
        r.status,
        r.reasonCode,
        r.customerNotes,
        r.proofImageUrl,
        r.referenceImageUrl,
        r.variantName || null,
        r.exchangeVariant || null,
        r.trackingNumber,
        r.aiRecommendedAction,
        r.aiReasoningSummary,
        r.visionDamageDetected ? 1 : 0,
        r.visionConfidenceScore,
        r.visionFindings,
        r.fraudRiskScore,
        r.fraudSignals ? JSON.stringify(r.fraudSignals) : null,
        r.storeCreditCredited ? 1 : 0,
        JSON.stringify(r.citedPolicyClauses),
        r.resolutionType,
        r.warehouseInspection ? JSON.stringify(r.warehouseInspection) : null,
        toMysqlDateTime(r.createdAt),
        toMysqlDateTime(r.updatedAt),
      ]
    );
  }

  private mapOrderItem(item: RowDataPacket): OrderItemRecord {
    return {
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
    };
  }

  private async attachAuditLogs(rmaRows: RowDataPacket[]): Promise<RmaRecord[]> {
    if (rmaRows.length === 0) return [];
    const rmaIds = rmaRows.map((r) => String(r.id));
    const [logRows] = await this.getPool().query<RowDataPacket[]>(
      `SELECT * FROM rma_audit_logs WHERE rma_id IN (${rmaIds.map(() => '?').join(',')}) ORDER BY timestamp ASC`,
      rmaIds
    );

    const logsByRma = new Map<string, AuditLogEntry[]>();
    for (const l of logRows) {
      const rid = String(l.rma_id);
      const list = logsByRma.get(rid) || [];
      list.push({
        id: String(l.id),
        fromStatus: l.from_status ? (String(l.from_status) as RmaStatus) : null,
        toStatus: String(l.to_status) as RmaStatus,
        actorType: String(l.actor_type) as ActorType,
        actorName: String(l.actor_name),
        remarks: String(l.remarks || ''),
        timestamp: toIsoTimestamp(l.timestamp),
      });
      logsByRma.set(rid, list);
    }

    return rmaRows.map((row) => ({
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
      fraudSignals: parseJsonColumn<string[] | undefined>(row.fraud_signals, undefined),
      storeCreditCredited: Boolean(row.store_credit_credited),
      citedPolicyClauses: parseJsonColumn<string[]>(row.cited_policy_clauses, []),
      resolutionType: String(row.resolution_type) as ResolutionType,
      createdAt: toIsoTimestamp(row.created_at),
      updatedAt: toIsoTimestamp(row.updated_at),
      version: Number(row.version ?? 1),
      auditLogs: logsByRma.get(String(row.id)) || [],
      warehouseInspection: parseJsonColumn<WarehouseInspectionRecord | null>(
        row.warehouse_inspection,
        null
      ),
    }));
  }
}

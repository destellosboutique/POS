import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import pool, { pingDatabase, withTransaction } from './db.js';
import {
  generateId,
  normalizeUsername,
  optionalAuth,
  requireAuth,
  sha256Hex,
  signAuthToken,
} from './authMiddleware.js';

const app = express();
const PORT = Number(process.env.PORT || 4000);

app.use(
  cors({
    origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : true,
    credentials: true,
  })
);
app.use(express.json({ limit: '15mb' }));

// -----------------------------------------------------------------------------
// Constantes y Helpers de Mapeo (paridad con src/types/boutique.ts)
// -----------------------------------------------------------------------------
const DEFAULT_BRANCH_LIST = [
  { id: 'branch_1', name: 'Sucursal 1', city: '', address: '', phone: '' },
  { id: 'branch_2', name: 'Sucursal 2', city: '', address: '', phone: '' },
  { id: 'branch_3', name: 'Sucursal 3', city: '', address: '', phone: '' },
];

const DEFAULT_PRODUCT_CATEGORIES = [
  'Vestidos XV años',
  'Accesorios',
  'Tiaras',
  'Calzado',
  'General',
];

const DEFAULT_BRANDING_CONFIG = {
  companyName: 'Atelier Aurelia',
  companyLogoUrl: '',
  updatedByUid: 'system',
};

const FULL_ADMIN_PERMISSIONS = {
  viewInventory: true,
  addProduct: true,
  restockInventory: true,
  discardStock: true,
  performSales: true,
  viewOtherBranchesStock: true,
  manageCustomers: true,
  manageLayaways: true,
  cancelLayaways: true,
};

const DEFAULT_SELLER_PERMISSIONS = {
  viewInventory: true,
  addProduct: false,
  restockInventory: false,
  discardStock: false,
  performSales: true,
  viewOtherBranchesStock: false,
  manageCustomers: true,
  manageLayaways: true,
  cancelLayaways: false,
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function truncateStr(val, maxLen) {
  const s = String(val ?? '').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function parseJsonSafe(val, fallback) {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

function toIso(val) {
  if (!val) return undefined;
  if (val instanceof Date) return val.toISOString();
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function formatCurrency(amount) {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(Number(amount)) ? Number(amount) : 0);
}

function getBranchFolioPrefix(branchId) {
  const match = /^branch_(\d+)$/.exec(String(branchId || ''));
  if (match) return `SUC${match[1]}`;
  const clean = String(branchId || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return clean.slice(0, 6) || 'SUC';
}

function formatConsecutiveFolio(branchId, sequence) {
  const prefix = getBranchFolioPrefix(branchId);
  const padded = String(Math.max(1, Math.floor(sequence))).padStart(5, '0');
  return `${prefix}-${padded}`;
}

function formatLayawayFolio(branchId, sequence) {
  const prefix = getBranchFolioPrefix(branchId);
  const padded = String(Math.max(1, Math.floor(sequence))).padStart(4, '0');
  return `APT-${prefix}-${padded}`;
}

function formatCashShiftFolio(branchId, date = new Date()) {
  const prefix = getBranchFolioPrefix(branchId);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `CAJA-${prefix}-${y}${m}${d}-${hh}${mm}`;
}

function formatSaleReturnFolio(branchId, sequence) {
  const prefix = getBranchFolioPrefix(branchId);
  const padded = String(Math.max(1, Math.floor(sequence))).padStart(5, '0');
  return `DEV-${prefix}-${padded}`;
}

function formatInventoryAuditFolio(branchId, sequence) {
  const prefix = getBranchFolioPrefix(branchId);
  const padded = String(Math.max(1, Math.floor(sequence))).padStart(5, '0');
  return `AUD-${prefix}-${padded}`;
}

function mapUserRow(row, { exposePinHash = false } = {}) {
  return {
    id: row.id,
    nombreCompleto: row.nombre_completo,
    usuario: row.usuario,
    pinHash: exposePinHash ? row.pin_hash : '',
    rol: row.rol,
    sucursalAsignada: row.sucursal_asignada,
    permisos: parseJsonSafe(row.permisos, DEFAULT_SELLER_PERMISSIONS),
    modoOscuro: Boolean(row.modo_oscuro),
    activo: Boolean(row.activo),
    operatingScope: row.operating_scope || 'general',
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    lastLoginAt: toIso(row.last_login_at),
  };
}

function mapProductRow(row, stockMap = {}) {
  const prod = {
    id: row.id,
    sku: row.sku,
    barcodeSKU: row.barcode_sku,
    name: row.name,
    category: row.category_name,
    size: row.size,
    color: row.color,
    price: Number(row.price || 0),
    stock: stockMap,
    active: row.active === undefined || row.active === null ? true : Boolean(row.active),
    createdByUid: row.created_by_uid || 'system',
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
  if (row.codigo_modelo) prod.codigoModelo = row.codigo_modelo;
  if (row.codigo_actual) prod.codigoActual = row.codigo_actual;
  if (row.marca) prod.marca = row.marca;
  if (row.especificaciones) prod.especificaciones = row.especificaciones;
  if (row.estatus_original) prod.estatusOriginal = row.estatus_original;
  if (row.costo_referencia !== null && row.costo_referencia !== undefined) {
    prod.costoReferencia = Number(row.costo_referencia);
  }
  return prod;
}

function mapCustomerRow(row) {
  return {
    id: row.id,
    nombreCompleto: row.nombre_completo,
    telefono: row.telefono || '',
    email: row.email || '',
    fechaEvento: row.fecha_evento || '',
    notas: row.notas || '',
    datosFiscales: {
      rfc: row.rfc || '',
      razonSocial: row.razon_social || '',
      codigoPostal: row.codigo_postal || '',
      regimenFiscal: row.regimen_fiscal || '',
      usoCfdi: row.uso_cfdi || '',
    },
    createdByUid: row.created_by_uid || 'system',
    createdByName: row.created_by_name || '',
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapSaleItemRow(row) {
  const unitPrice = Number(row.unit_price || 0);
  const isPromo = Boolean(row.is_promo);
  const originalPrice =
    row.original_price !== undefined &&
    row.original_price !== null &&
    Number(row.original_price) > 0
      ? Number(row.original_price)
      : unitPrice;
  return {
    id: row.id !== undefined && row.id !== null ? row.id : undefined,
    productId: row.product_id || '',
    sku: row.sku,
    name: row.name,
    size: row.size,
    color: row.color,
    unitPrice,
    originalPrice,
    isPromo,
    promotionId: row.promotion_id || undefined,
    quantity: Number(row.quantity || 0),
    lineTotal: Number(row.line_total || 0),
  };
}

function mapPromotionItemRow(row) {
  return {
    id: row.id !== undefined && row.id !== null ? row.id : undefined,
    matchType: row.match_type === 'category' ? 'category' : 'product',
    productId: row.product_id || undefined,
    sku: row.sku || undefined,
    productName: row.product_name || undefined,
    category: row.category || undefined,
    quantity: Math.max(1, Number(row.quantity || 1)),
    isGift: Boolean(row.is_gift),
  };
}

function mapPromotionRow(row, items = []) {
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    branchId: row.branch_id || null,
    branchName: row.branch_name || undefined,
    benefitType: row.benefit_type === 'package_price' ? 'package_price' : 'gift_items',
    packagePrice:
      row.package_price !== null && row.package_price !== undefined
        ? Number(row.package_price)
        : undefined,
    startDate: row.start_date || undefined,
    endDate: row.end_date || undefined,
    active: Boolean(row.active),
    items,
    createdByUid: row.created_by_uid || 'system',
    createdByName: row.created_by_name || undefined,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapInventoryAuditItemRow(row) {
  return {
    id: row.id !== undefined && row.id !== null ? row.id : undefined,
    productId: row.product_id || '',
    sku: row.sku,
    name: row.name,
    category: row.category || '',
    brand: row.brand || '',
    size: row.size || 'Única',
    color: row.color || '',
    systemQty: Number(row.system_qty || 0),
    countedQty: Number(row.counted_qty || 0),
    difference: Number(row.difference || 0),
  };
}

function mapInventoryAuditRow(row, items = []) {
  return {
    id: row.id,
    folio: row.folio,
    branchId: row.branch_id,
    branchName: row.branch_name,
    categoryFilter: row.category_filter || 'Todas',
    brandFilter: row.brand_filter || 'Todas',
    auditedByUid: row.audited_by_uid || 'system',
    auditedByName: row.audited_by_name,
    auditedByUsuario: row.audited_by_usuario || '',
    totalProducts: Number(row.total_products || 0),
    totalSystemUnits: Number(row.total_system_units || 0),
    totalCountedUnits: Number(row.total_counted_units || 0),
    discrepancyCount: Number(row.discrepancy_count || 0),
    appliedAdjustment: Boolean(row.applied_adjustment),
    notes: row.notes || '',
    items,
    createdAt: toIso(row.created_at),
  };
}

function mapSaleRow(row, items = []) {
  return {
    id: row.id,
    folio: row.folio,
    branchId: row.branch_id,
    branchName: row.branch_name,
    sellerUid: row.seller_uid || 'system',
    sellerName: row.seller_name,
    sellerUsuario: row.seller_usuario || '',
    items,
    subtotal: Number(row.subtotal || 0),
    discountType: row.discount_type || 'none',
    discountValue: Number(row.discount_value || 0),
    discountAmount: Number(row.discount_amount || 0),
    total: Number(row.total || 0),
    paymentMethod: row.payment_method,
    cashAmount: Number(row.cash_amount || 0),
    cardAmount: Number(row.card_amount || 0),
    transferAmount: Number(row.transfer_amount || 0),
    cashReceived: Number(row.cash_received || 0),
    changeGiven: Number(row.change_given || 0),
    cardReference: row.card_reference || '',
    transferReference: row.transfer_reference || '',
    customerId: row.customer_id || undefined,
    customerName: row.customer_name || undefined,
    status: row.status || 'completada',
    cancelledAt: toIso(row.cancelled_at),
    cancelledByUid: row.cancelled_by_uid || undefined,
    cancelledByName: row.cancelled_by_name || undefined,
    cancellationReason: row.cancellation_reason || undefined,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapSaleReturnItemRow(row) {
  return {
    id: row.id !== undefined && row.id !== null ? row.id : undefined,
    saleItemId: row.sale_item_id !== undefined && row.sale_item_id !== null ? row.sale_item_id : undefined,
    itemIndex: Number(row.item_index || 0),
    productId: row.product_id || '',
    sku: row.sku,
    name: row.name,
    size: row.size,
    color: row.color,
    unitPrice: Number(row.unit_price || 0),
    quantity: Number(row.quantity || 0),
    lineTotal: Number(row.line_total || 0),
  };
}

function mapSaleReturnRow(row, items = []) {
  const totalRefund = Number(row.total_refund || 0);
  const itemsSum = items.reduce((sum, it) => sum + Number(it.lineTotal || 0), 0);
  const rawSubtotal =
    row.items_subtotal !== undefined && row.items_subtotal !== null && Number(row.items_subtotal) > 0
      ? Number(row.items_subtotal)
      : Math.max(totalRefund, Number(itemsSum.toFixed(2)));
  const rawRetained =
    row.retained_amount !== undefined && row.retained_amount !== null
      ? Number(row.retained_amount)
      : Number(Math.max(0, rawSubtotal - totalRefund).toFixed(2));

  return {
    id: row.id,
    folio: row.folio,
    saleId: row.sale_id,
    saleFolio: row.sale_folio,
    branchId: row.branch_id,
    branchName: row.branch_name,
    processedByUid: row.processed_by_uid || 'system',
    processedByName: row.processed_by_name,
    processedByUsuario: row.processed_by_usuario || '',
    refundMethod: row.refund_method,
    itemsSubtotal: Number(rawSubtotal.toFixed(2)),
    retainedAmount: Number(Math.max(0, rawRetained).toFixed(2)),
    totalRefund: Number(totalRefund.toFixed(2)),
    reason: row.reason || '',
    items,
    createdAt: toIso(row.created_at),
  };
}

function mapLayawayRow(row, items = []) {
  return {
    id: row.id,
    folio: row.folio,
    branchId: row.branch_id,
    branchName: row.branch_name,
    customerId: row.customer_id,
    customerName: row.customer_name,
    customerPhone: row.customer_phone || '',
    sellerUid: row.seller_uid || 'system',
    sellerName: row.seller_name,
    sellerUsuario: row.seller_usuario || '',
    items,
    total: Number(row.total || 0),
    totalPaid: Number(row.total_paid || 0),
    remainingBalance: Number(row.remaining_balance || 0),
    status: row.status,
    notes: row.notes || '',
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    settledAt: toIso(row.settled_at),
    deliveredAt: toIso(row.delivered_at),
    deliveredByUid: row.delivered_by_uid || undefined,
    deliveredByName: row.delivered_by_name || undefined,
    cancelledAt: toIso(row.cancelled_at),
    cancelledByUid: row.cancelled_by_uid || undefined,
    cancelledByName: row.cancelled_by_name || undefined,
    cancellationReason: row.cancellation_reason || undefined,
  };
}

function mapLayawayPaymentRow(row) {
  return {
    id: row.id,
    receiptFolio: row.receipt_folio,
    layawayId: row.layaway_id,
    layawayFolio: row.layaway_folio,
    branchId: row.branch_id,
    branchName: row.branch_name,
    customerId: row.customer_id,
    customerName: row.customer_name,
    sellerUid: row.seller_uid || 'system',
    sellerName: row.seller_name,
    sellerUsuario: row.seller_usuario || '',
    amount: Number(row.amount || 0),
    paymentMethod: row.payment_method,
    cashReceived: Number(row.cash_received || 0),
    changeGiven: Number(row.change_given || 0),
    reference: row.reference || '',
    balanceBefore: Number(row.balance_before || 0),
    balanceAfter: Number(row.balance_after || 0),
    isInitialDeposit: Boolean(row.is_initial_deposit),
    createdAt: toIso(row.created_at),
  };
}

function mapCashClosureRow(row, liveSummary = null) {
  const s = liveSummary || {};
  return {
    id: row.id,
    folio: row.folio,
    branchId: row.branch_id,
    branchName: row.branch_name,
    status: row.status,
    openingFund: Number(row.opening_fund || 0),
    openedByUid: row.opened_by_uid || 'system',
    openedByName: row.opened_by_name,
    openedByUsuario: row.opened_by_usuario || '',
    openedAt: toIso(row.opened_at),
    updatedAt: toIso(row.updated_at),
    closedByUid: row.closed_by_uid || undefined,
    closedByName: row.closed_by_name || undefined,
    closedByUsuario: row.closed_by_usuario || undefined,
    closedAt: toIso(row.closed_at),
    directSalesCount: liveSummary ? s.directSalesCount : Number(row.direct_sales_count || 0),
    directSalesCash: liveSummary ? s.directSalesCash : Number(row.direct_sales_cash || 0),
    directSalesCard: liveSummary ? s.directSalesCard : Number(row.direct_sales_card || 0),
    directSalesTransfer: liveSummary ? s.directSalesTransfer : Number(row.direct_sales_transfer || 0),
    directSalesTotal: liveSummary ? s.directSalesTotal : Number(row.direct_sales_total || 0),
    layawayPaymentsCount: liveSummary ? s.layawayPaymentsCount : Number(row.layaway_payments_count || 0),
    layawayCash: liveSummary ? s.layawayCash : Number(row.layaway_cash || 0),
    layawayCard: liveSummary ? s.layawayCard : Number(row.layaway_card || 0),
    layawayTransfer: liveSummary ? s.layawayTransfer : Number(row.layaway_transfer || 0),
    layawayTotal: liveSummary ? s.layawayTotal : Number(row.layaway_total || 0),
    returnsCount: liveSummary ? s.returnsCount : Number(row.returns_count || 0),
    returnsCash: liveSummary ? s.returnsCash : Number(row.returns_cash || 0),
    returnsCard: liveSummary ? s.returnsCard : Number(row.returns_card || 0),
    returnsTransfer: liveSummary ? s.returnsTransfer : Number(row.returns_transfer || 0),
    returnsTotal: liveSummary ? s.returnsTotal : Number(row.returns_total || 0),
    expectedCashTotal: liveSummary ? s.expectedCashTotal : Number(row.expected_cash_total || 0),
    totalCard: liveSummary ? s.totalCard : Number(row.total_card || 0),
    totalTransfer: liveSummary ? s.totalTransfer : Number(row.total_transfer || 0),
    grandTotalIncome: liveSummary ? s.grandTotalIncome : Number(row.grand_total_income || 0),
    countedCash: row.counted_cash !== null && row.counted_cash !== undefined ? Number(row.counted_cash) : undefined,
    difference: row.difference !== null && row.difference !== undefined ? Number(row.difference) : undefined,
    observations: row.observations || '',
  };
}

function mapAuditLogRow(row) {
  return {
    id: row.id,
    userUid: row.user_uid || 'system',
    userName: row.user_name,
    userUsuario: row.user_usuario || '',
    branchId: row.branch_id,
    branchName: row.branch_name,
    actionType: row.action_type,
    description: row.description,
    createdAt: toIso(row.created_at),
  };
}

async function insertAuditLog(conn, payload) {
  const id = generateId('log');
  await conn.query(
    `INSERT INTO audit_logs (
      id, user_uid, user_name, user_usuario, branch_id, branch_name, action_type, description
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      payload.userUid || null,
      truncateStr(payload.userName || 'Sistema', 120),
      truncateStr(payload.userUsuario || '', 64),
      truncateStr(payload.branchId || 'all', 64),
      truncateStr(payload.branchName || 'General', 80),
      truncateStr(payload.actionType, 48),
      truncateStr(payload.description, 600),
    ]
  );
  return id;
}

function resolveActor(req, bodyActor) {
  if (bodyActor && typeof bodyActor === 'object' && bodyActor.id) {
    return {
      id: String(bodyActor.id),
      nombreCompleto: String(bodyActor.nombreCompleto || 'Usuario'),
      usuario: String(bodyActor.usuario || ''),
      sucursalAsignada: String(bodyActor.sucursalAsignada || 'branch_1'),
    };
  }
  if (req.authUser) {
    return {
      id: req.authUser.uid,
      nombreCompleto: req.authUser.usuario,
      usuario: req.authUser.usuario,
      sucursalAsignada: 'branch_1',
    };
  }
  return {
    id: null,
    nombreCompleto: 'Sistema',
    usuario: 'system',
    sucursalAsignada: 'branch_1',
  };
}

async function getAuthenticatedUserRecord(req, executor = pool) {
  const uid = req.authUser?.uid;
  if (!uid) {
    throw new HttpError(401, 'Sesión no autenticada.');
  }
  const [rows] = await executor.query(
    'SELECT id, usuario, nombre_completo, rol, sucursal_asignada, permisos, activo FROM users WHERE id = ? LIMIT 1',
    [uid]
  );
  if (rows.length === 0) {
    throw new HttpError(401, 'Usuario no encontrado o sesión inválida.');
  }
  const userRow = rows[0];
  if (!userRow.activo) {
    throw new HttpError(403, 'Tu cuenta se encuentra suspendida. Contacta a un administrador.');
  }
  return userRow;
}

function parseUserPermissions(rawPermisos) {
  if (!rawPermisos) return {};
  if (typeof rawPermisos === 'object') return rawPermisos;
  try {
    return JSON.parse(String(rawPermisos));
  } catch {
    return {};
  }
}

function assertAdminUserRecord(
  userRow,
  message = 'Acceso denegado. Esta operación es exclusiva para administradores.'
) {
  if (!userRow || userRow.rol !== 'admin') {
    throw new HttpError(403, message);
  }
}

function resolveAuthenticatedActor(userRow, fallbackActor) {
  if (userRow) {
    return {
      id: userRow.id,
      nombreCompleto: userRow.nombre_completo || fallbackActor?.nombreCompleto || userRow.usuario,
      usuario: userRow.usuario || fallbackActor?.usuario || '',
      sucursalAsignada: userRow.sucursal_asignada || 'branch_1',
    };
  }
  return fallbackActor;
}

async function loadProductsWithStock(executor, whereClause = '', params = []) {
  const [prodRows] = await executor.query(
    `SELECT * FROM products ${whereClause} ORDER BY updated_at DESC, created_at DESC`,
    params
  );
  if (prodRows.length === 0) return [];

  const prodIds = prodRows.map((p) => p.id);
  const placeholders = prodIds.map(() => '?').join(',');
  const [invRows] = await executor.query(
    `SELECT product_id, branch_id, quantity FROM branch_inventory WHERE product_id IN (${placeholders})`,
    prodIds
  );

  const stockByProd = new Map();
  for (const r of invRows) {
    let map = stockByProd.get(r.product_id);
    if (!map) {
      map = {};
      stockByProd.set(r.product_id, map);
    }
    map[r.branch_id] = Number(r.quantity || 0);
  }

  return prodRows.map((row) => mapProductRow(row, stockByProd.get(row.id) || {}));
}

async function syncProductInventory(conn, productId, stockMap, options = {}) {
  let validBranches = options.validBranches;
  if (!validBranches) {
    const [branchRows] = await conn.query('SELECT id FROM branches');
    validBranches = new Set(branchRows.map((b) => b.id));
  }
  const mode = options.mode === 'add' ? 'add' : 'set';
  const entries = Object.entries(stockMap && typeof stockMap === 'object' ? stockMap : {});

  for (const [branchId, rawQty] of entries) {
    if (!validBranches.has(branchId)) continue;
    const qty = Math.max(0, Math.floor(Number(rawQty) || 0));
    if (mode === 'add') {
      if (qty <= 0) continue;
      await conn.query(
        `INSERT INTO branch_inventory (product_id, branch_id, quantity)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity), updated_at = CURRENT_TIMESTAMP(3)`,
        [productId, branchId, qty]
      );
    } else {
      await conn.query(
        `INSERT INTO branch_inventory (product_id, branch_id, quantity)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE quantity = VALUES(quantity), updated_at = CURRENT_TIMESTAMP(3)`,
        [productId, branchId, qty]
      );
    }
  }
}

function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// -----------------------------------------------------------------------------
// 1. Health Check
// -----------------------------------------------------------------------------
app.get(
  '/api/health',
  asyncHandler(async (_req, res) => {
    try {
      await pingDatabase();
      res.json({
        status: 'ok',
        database: 'mariadb',
        connected: true,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      res.status(503).json({
        status: 'error',
        database: 'mariadb',
        connected: false,
        error: err instanceof Error ? err.message : 'Error de conexión con MariaDB',
      });
    }
  })
);

// -----------------------------------------------------------------------------
// 2. Autenticación Interna y Bootstrap de Administrador Inicial
// -----------------------------------------------------------------------------
async function handleBootstrap(req, res) {
  const { nombreCompleto, usuario, pin, pinHash: rawPinHash, defaultBranchId } = req.body || {};
  const cleanName = truncateStr(nombreCompleto, 120);
  const cleanUsuario = normalizeUsername(usuario);
  const computedPinHash =
    typeof rawPinHash === 'string' && /^[a-f0-9]{64}$/i.test(rawPinHash)
      ? rawPinHash.toLowerCase()
      : typeof pin === 'string' && pin.trim().length >= 4
        ? sha256Hex(pin.trim())
        : '';

  if (!cleanName || !cleanUsuario || !computedPinHash) {
    throw new HttpError(400, 'Nombre completo, usuario y contraseña/PIN son obligatorios.');
  }

  const result = await withTransaction(async (conn) => {
    const [countRows] = await conn.query('SELECT COUNT(*) AS total FROM users FOR UPDATE');
    if (Number(countRows[0]?.total || 0) > 0) {
      throw new HttpError(
        409,
        'Ya existe un administrador registrado. Inicia sesión con tus credenciales.'
      );
    }

    const [branchCountRows] = await conn.query('SELECT COUNT(*) AS total FROM branches');
    if (Number(branchCountRows[0]?.total || 0) === 0) {
      for (let i = 0; i < DEFAULT_BRANCH_LIST.length; i++) {
        const b = DEFAULT_BRANCH_LIST[i];
        await conn.query(
          `INSERT INTO branches (id, name, city, address, phone, is_active, sort_order)
           VALUES (?, ?, ?, ?, ?, TRUE, ?)`,
          [b.id, b.name, b.city, b.address, b.phone, i]
        );
      }
    }

    const [catCountRows] = await conn.query('SELECT COUNT(*) AS total FROM categories');
    if (Number(catCountRows[0]?.total || 0) === 0) {
      for (let i = 0; i < DEFAULT_PRODUCT_CATEGORIES.length; i++) {
        const catName = DEFAULT_PRODUCT_CATEGORIES[i];
        await conn.query(
          `INSERT INTO categories (id, name, sort_order) VALUES (?, ?, ?)`,
          [generateId('cat'), catName, i]
        );
      }
    }

    const adminId = generateId('usr');
    const assignedBranch = defaultBranchId || 'branch_1';

    await conn.query(
      `INSERT INTO users (
        id, nombre_completo, usuario, pin_hash, rol, sucursal_asignada,
        permisos, modo_oscuro, activo, operating_scope, last_login_at
      ) VALUES (?, ?, ?, ?, 'admin', ?, ?, FALSE, TRUE, 'general', CURRENT_TIMESTAMP(3))`,
      [
        adminId,
        cleanName,
        cleanUsuario,
        computedPinHash,
        assignedBranch,
        JSON.stringify(FULL_ADMIN_PERMISSIONS),
      ]
    );

    await conn.query(
      `INSERT INTO branding_settings (id, company_name, company_logo_url, updated_by_uid)
       VALUES ('branding', ?, ?, ?)
       ON DUPLICATE KEY UPDATE updated_by_uid = VALUES(updated_by_uid)`,
      [DEFAULT_BRANDING_CONFIG.companyName, DEFAULT_BRANDING_CONFIG.companyLogoUrl, adminId]
    );

    await insertAuditLog(conn, {
      userUid: adminId,
      userName: cleanName,
      userUsuario: cleanUsuario,
      branchId: 'all',
      branchName: 'Todas las sucursales',
      actionType: 'CREACION_USUARIO',
      description: `Registro inicial de Administrador Maestro ${cleanName} (@${cleanUsuario}).`,
    });

    const [createdRows] = await conn.query('SELECT * FROM users WHERE id = ?', [adminId]);
    const user = mapUserRow(createdRows[0]);
    const token = signAuthToken(user);
    return { user, token };
  });

  res.status(201).json(result);
}

app.post('/api/auth/bootstrap', asyncHandler(handleBootstrap));
app.post('/api/auth/bootstrap-admin', asyncHandler(handleBootstrap));

app.post(
  '/api/auth/login',
  asyncHandler(async (req, res) => {
    const { usuario, pin, pinHash: rawPinHash } = req.body || {};
    const cleanUsuario = normalizeUsername(usuario);
    const enteredHash =
      typeof rawPinHash === 'string' && /^[a-f0-9]{64}$/i.test(rawPinHash)
        ? rawPinHash.toLowerCase()
        : typeof pin === 'string'
          ? sha256Hex(pin.trim())
          : '';

    if (!cleanUsuario || !enteredHash) {
      throw new HttpError(400, 'Ingresa usuario y contraseña / PIN.');
    }

    const result = await withTransaction(async (conn) => {
      const [rows] = await conn.query('SELECT * FROM users WHERE usuario = ? LIMIT 1', [
        cleanUsuario,
      ]);
      if (rows.length === 0) {
        throw new HttpError(401, 'Usuario o contraseña / PIN incorrectos.');
      }

      const row = rows[0];
      if (String(row.pin_hash).toLowerCase() !== enteredHash) {
        throw new HttpError(401, 'Usuario o contraseña / PIN incorrectos.');
      }
      if (!row.activo) {
        throw new HttpError(
          403,
          'Tu cuenta se encuentra suspendida. Contacta a un administrador.'
        );
      }

      await conn.query(
        'UPDATE users SET last_login_at = CURRENT_TIMESTAMP(3), updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?',
        [row.id]
      );

      const [branchRows] = await conn.query('SELECT name FROM branches WHERE id = ?', [
        row.sucursal_asignada,
      ]);
      const branchName = branchRows[0]?.name || row.sucursal_asignada;

      await insertAuditLog(conn, {
        userUid: row.id,
        userName: row.nombre_completo,
        userUsuario: row.usuario,
        branchId: row.sucursal_asignada,
        branchName,
        actionType: 'INICIO_SESION',
        description: `Inicio de sesión interno de ${row.nombre_completo} (@${row.usuario}) en ${branchName}.`,
      });

      const user = mapUserRow(row);
      const token = signAuthToken(user);
      return { user, token };
    });

    res.json(result);
  })
);

app.post(
  '/api/auth/logout',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const actor = resolveActor(req, req.body?.actor);
    const branchName = req.body?.branchName || 'General';
    if (actor.id) {
      await withTransaction(async (conn) => {
        await insertAuditLog(conn, {
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: actor.sucursalAsignada,
          branchName,
          actionType: 'CIERRE_SESION',
          description: `Cierre de sesión de ${actor.nombreCompleto} (@${actor.usuario}) en ${branchName}.`,
        });
      });
    }
    res.status(204).end();
  })
);

// -----------------------------------------------------------------------------
// 3. Branding / Identidad de Empresa (/api/settings/branding)
// -----------------------------------------------------------------------------
app.get(
  '/api/settings/branding',
  asyncHandler(async (_req, res) => {
    const [rows] = await pool.query(
      "SELECT company_name, company_logo_url, updated_by_uid, updated_at FROM branding_settings WHERE id = 'branding' LIMIT 1"
    );
    if (rows.length === 0) {
      res.json(DEFAULT_BRANDING_CONFIG);
      return;
    }
    const r = rows[0];
    res.json({
      companyName: r.company_name || DEFAULT_BRANDING_CONFIG.companyName,
      companyLogoUrl: r.company_logo_url || '',
      updatedByUid: r.updated_by_uid || 'system',
      updatedAt: toIso(r.updated_at),
    });
  })
);

app.put(
  '/api/settings/branding',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { companyName, companyLogoUrl = '' } = req.body || {};
    const actor = resolveActor(req, req.body?.actor);
    const cleanName = truncateStr(companyName, 80);
    if (!cleanName) {
      throw new HttpError(400, 'El nombre de la empresa es obligatorio.');
    }

    await withTransaction(async (conn) => {
      await conn.query(
        `INSERT INTO branding_settings (id, company_name, company_logo_url, updated_by_uid)
         VALUES ('branding', ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           company_name = VALUES(company_name),
           company_logo_url = VALUES(company_logo_url),
           updated_by_uid = VALUES(updated_by_uid),
           updated_at = CURRENT_TIMESTAMP(3)`,
        [cleanName, String(companyLogoUrl || ''), actor.id]
      );

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: 'all',
        branchName: 'Todas las sucursales',
        actionType: 'CONFIGURACION_EMPRESA',
        description: `Actualización de identidad de empresa: "${cleanName}"${companyLogoUrl ? ' (con logotipo personalizado)' : ' (sin logotipo)'}.`,
      });
    });

    res.status(204).end();
  })
);

// -----------------------------------------------------------------------------
// 4. Sucursales (/api/branches y alias /api/settings/branches)
// -----------------------------------------------------------------------------
const getBranchesHandler = asyncHandler(async (_req, res) => {
  const [rows] = await pool.query(
    'SELECT id, name, city, address, phone, updated_at FROM branches WHERE is_active = TRUE ORDER BY sort_order ASC, id ASC'
  );
  if (rows.length === 0) {
    res.json(null);
    return;
  }
  const items = rows.map((r) => ({
    id: r.id,
    name: r.name,
    city: r.city || '',
    address: r.address || '',
    phone: r.phone || '',
  }));
  res.json({
    items,
    updatedAt: toIso(rows[0].updated_at),
    updatedByUid: 'system',
  });
});

const putBranchesBulkHandler = asyncHandler(async (req, res) => {
  const { items, auditDescription } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    throw new HttpError(400, 'Debe existir al menos una sucursal activa.');
  }
  const actor = resolveActor(req, req.body?.actor);

  await withTransaction(async (conn) => {
    const incomingIds = new Set();
    for (let i = 0; i < items.length; i++) {
      const b = items[i];
      if (!b?.id || !b?.name) continue;
      incomingIds.add(b.id);
      await conn.query(
        `INSERT INTO branches (id, name, city, address, phone, is_active, sort_order)
         VALUES (?, ?, ?, ?, ?, TRUE, ?)
         ON DUPLICATE KEY UPDATE
           name = VALUES(name),
           city = VALUES(city),
           address = VALUES(address),
           phone = VALUES(phone),
           is_active = TRUE,
           sort_order = VALUES(sort_order),
           updated_at = CURRENT_TIMESTAMP(3)`,
        [
          truncateStr(b.id, 64),
          truncateStr(b.name, 80),
          truncateStr(b.city || '', 80),
          truncateStr(b.address || '', 200),
          truncateStr(b.phone || '', 32),
          i,
        ]
      );
    }

    const [existingRows] = await conn.query('SELECT id FROM branches');
    for (const row of existingRows) {
      if (!incomingIds.has(row.id)) {
        await conn.query('UPDATE branches SET is_active = FALSE WHERE id = ?', [row.id]);
      }
    }

    await insertAuditLog(conn, {
      userUid: actor.id,
      userName: actor.nombreCompleto,
      userUsuario: actor.usuario,
      branchId: 'all',
      branchName: 'Todas las sucursales',
      actionType: 'CONFIGURACION_SUCURSALES',
      description: auditDescription || `Actualización de sucursales (${items.length} activas).`,
    });
  });

  res.status(204).end();
});

app.get('/api/branches', getBranchesHandler);
app.get('/api/settings/branches', getBranchesHandler);
app.put('/api/branches', requireAuth, putBranchesBulkHandler);
app.put('/api/settings/branches', requireAuth, putBranchesBulkHandler);

app.post(
  '/api/branches',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { id, name, city = '', address = '', phone = '' } = req.body || {};
    const branchId = truncateStr(id || generateId('branch'), 64);
    const cleanName = truncateStr(name, 80);
    if (!cleanName) throw new HttpError(400, 'El nombre de la sucursal es obligatorio.');

    await pool.query(
      `INSERT INTO branches (id, name, city, address, phone, is_active, sort_order)
       VALUES (?, ?, ?, ?, ?, TRUE, 99)`,
      [branchId, cleanName, truncateStr(city, 80), truncateStr(address, 200), truncateStr(phone, 32)]
    );

    res.status(201).json({ id: branchId, name: cleanName, city, address, phone });
  })
);

app.put(
  '/api/branches/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const branchId = req.params.id;
    const { name, city = '', address = '', phone = '' } = req.body || {};
    const cleanName = truncateStr(name, 80);
    if (!cleanName) throw new HttpError(400, 'El nombre de la sucursal es obligatorio.');

    const [result] = await pool.query(
      `UPDATE branches SET name = ?, city = ?, address = ?, phone = ?, is_active = TRUE WHERE id = ?`,
      [cleanName, truncateStr(city, 80), truncateStr(address, 200), truncateStr(phone, 32), branchId]
    );
    if (result.affectedRows === 0) throw new HttpError(404, 'Sucursal no encontrada.');
    res.json({ id: branchId, name: cleanName, city, address, phone });
  })
);

app.delete(
  '/api/branches/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const branchId = req.params.id;
    try {
      await pool.query('DELETE FROM branches WHERE id = ?', [branchId]);
    } catch {
      await pool.query('UPDATE branches SET is_active = FALSE WHERE id = ?', [branchId]);
    }
    res.status(204).end();
  })
);

// -----------------------------------------------------------------------------
// 5. Categorías (/api/categories y alias /api/settings/categories)
// -----------------------------------------------------------------------------
const getCategoriesHandler = asyncHandler(async (_req, res) => {
  const [rows] = await pool.query(
    'SELECT id, name, sort_order, updated_at FROM categories ORDER BY sort_order ASC, name ASC'
  );
  if (rows.length === 0) {
    res.json(null);
    return;
  }
  res.json({
    items: rows.map((r) => r.name),
    categories: rows.map((r) => ({ id: r.id, name: r.name, sortOrder: r.sort_order })),
    updatedAt: toIso(rows[0].updated_at),
  });
});

const putCategoriesBulkHandler = asyncHandler(async (req, res) => {
  const { items, auditDescription, renamed } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    throw new HttpError(400, 'Debe existir al menos una categoría.');
  }
  const actor = resolveActor(req, req.body?.actor);

  await withTransaction(async (conn) => {
    if (renamed && renamed.from && renamed.to && renamed.from !== renamed.to) {
      await conn.query('UPDATE products SET category_name = ? WHERE category_name = ?', [
        truncateStr(renamed.to, 64),
        truncateStr(renamed.from, 64),
      ]);
      await conn.query('UPDATE categories SET name = ? WHERE name = ?', [
        truncateStr(renamed.to, 64),
        truncateStr(renamed.from, 64),
      ]);
    }

    const cleanNames = [];
    for (let i = 0; i < items.length; i++) {
      const catName = truncateStr(items[i], 64);
      if (!catName) continue;
      cleanNames.push(catName);
      await conn.query(
        `INSERT INTO categories (id, name, sort_order, updated_by_uid)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           sort_order = VALUES(sort_order),
           updated_by_uid = VALUES(updated_by_uid),
           updated_at = CURRENT_TIMESTAMP(3)`,
        [generateId('cat'), catName, i, actor.id]
      );
    }

    if (cleanNames.length > 0) {
      const placeholders = cleanNames.map(() => '?').join(',');
      await conn.query(
        `DELETE FROM categories WHERE name NOT IN (${placeholders})`,
        cleanNames
      );
    }

    await insertAuditLog(conn, {
      userUid: actor.id,
      userName: actor.nombreCompleto,
      userUsuario: actor.usuario,
      branchId: 'all',
      branchName: 'Todas las sucursales',
      actionType: 'CONFIGURACION_CATEGORIAS',
      description: auditDescription || `Actualización de categorías (${cleanNames.length}).`,
    });
  });

  res.status(204).end();
});

app.get('/api/categories', getCategoriesHandler);
app.get('/api/settings/categories', getCategoriesHandler);
app.put('/api/categories', requireAuth, putCategoriesBulkHandler);
app.put('/api/settings/categories', requireAuth, putCategoriesBulkHandler);

app.post(
  '/api/categories',
  requireAuth,
  asyncHandler(async (req, res) => {
    const cleanName = truncateStr(req.body?.name, 64);
    if (!cleanName) throw new HttpError(400, 'El nombre de categoría es obligatorio.');
    const actor = resolveActor(req, req.body?.actor);
    const id = generateId('cat');
    await pool.query(
      'INSERT INTO categories (id, name, sort_order, updated_by_uid) VALUES (?, ?, 99, ?)',
      [id, cleanName, actor.id]
    );
    res.status(201).json({ id, name: cleanName });
  })
);

app.put(
  '/api/categories/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const cleanName = truncateStr(req.body?.name, 64);
    if (!cleanName) throw new HttpError(400, 'El nombre de categoría es obligatorio.');
    const [existing] = await pool.query('SELECT name FROM categories WHERE id = ?', [
      req.params.id,
    ]);
    if (existing.length === 0) throw new HttpError(404, 'Categoría no encontrada.');

    await withTransaction(async (conn) => {
      await conn.query('UPDATE categories SET name = ? WHERE id = ?', [cleanName, req.params.id]);
      await conn.query('UPDATE products SET category_name = ? WHERE category_id = ?', [
        cleanName,
        req.params.id,
      ]);
    });
    res.json({ id: req.params.id, name: cleanName });
  })
);

app.delete(
  '/api/categories/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    await pool.query('DELETE FROM categories WHERE id = ?', [req.params.id]);
    res.status(204).end();
  })
);

// -----------------------------------------------------------------------------
// 6. Usuarios y Permisos (/api/users)
// -----------------------------------------------------------------------------
app.get(
  '/api/users',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query('SELECT * FROM users ORDER BY created_at DESC');
    if (!req.authUser) {
      // Pre-login bootstrap check: sin exponer datos sensibles ni hashes
      res.json(
        rows.map((r) => ({
          id: r.id,
          nombreCompleto: '',
          usuario: r.usuario,
          pinHash: '',
          rol: r.rol,
          sucursalAsignada: r.sucursal_asignada,
          permisos: DEFAULT_SELLER_PERMISSIONS,
          modoOscuro: false,
          activo: Boolean(r.activo),
          createdAt: toIso(r.created_at),
        }))
      );
      return;
    }
    res.json(rows.map((r) => mapUserRow(r)));
  })
);

app.get(
  '/api/users/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query('SELECT * FROM users WHERE id = ? LIMIT 1', [req.params.id]);
    if (rows.length === 0) {
      res.json(null);
      return;
    }
    res.json(mapUserRow(rows[0]));
  })
);

app.post(
  '/api/users',
  requireAuth,
  asyncHandler(async (req, res) => {
    const {
      nombreCompleto,
      usuario,
      pinHash,
      pin,
      rol = 'vendedor',
      sucursalAsignada = 'branch_1',
      permisos = DEFAULT_SELLER_PERMISSIONS,
      activo = true,
      branchName = '',
    } = req.body || {};

    const actor = resolveActor(req, req.body?.actor);
    const cleanName = truncateStr(nombreCompleto, 120);
    const cleanUsuario = normalizeUsername(usuario);
    const finalHash =
      typeof pinHash === 'string' && /^[a-f0-9]{64}$/i.test(pinHash)
        ? pinHash.toLowerCase()
        : typeof pin === 'string' && pin.trim().length >= 4
          ? sha256Hex(pin.trim())
          : '';

    if (!cleanName || !cleanUsuario || !finalHash) {
      throw new HttpError(400, 'Nombre completo, usuario y contraseña/PIN son obligatorios.');
    }

    const userId = generateId('usr');
    const finalPerms = rol === 'admin' ? FULL_ADMIN_PERMISSIONS : permisos;

    const createdUser = await withTransaction(async (conn) => {
      const [dupRows] = await conn.query('SELECT id FROM users WHERE usuario = ?', [cleanUsuario]);
      if (dupRows.length > 0) {
        throw new HttpError(409, `El usuario "${cleanUsuario}" ya existe.`);
      }

      await conn.query(
        `INSERT INTO users (
          id, nombre_completo, usuario, pin_hash, rol, sucursal_asignada,
          permisos, modo_oscuro, activo, operating_scope
        ) VALUES (?, ?, ?, ?, ?, ?, ?, FALSE, ?, ?)`,
        [
          userId,
          cleanName,
          cleanUsuario,
          finalHash,
          rol === 'admin' ? 'admin' : 'vendedor',
          sucursalAsignada,
          JSON.stringify(finalPerms),
          Boolean(activo),
          rol === 'admin' ? 'general' : sucursalAsignada,
        ]
      );

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: sucursalAsignada,
        branchName: branchName || sucursalAsignada,
        actionType: 'CREACION_USUARIO',
        description: `Alta de usuario ${cleanName} (@${cleanUsuario}) con rol ${rol} asignado a ${branchName || sucursalAsignada}.`,
      });

      const [rows] = await conn.query('SELECT * FROM users WHERE id = ?', [userId]);
      return mapUserRow(rows[0]);
    });

    res.status(201).json(createdUser);
  })
);

app.put(
  '/api/users/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = req.params.id;
    const {
      nombreCompleto,
      usuario,
      pinHash,
      pin,
      rol,
      sucursalAsignada,
      permisos,
      activo,
      branchName = '',
    } = req.body || {};
    const actor = resolveActor(req, req.body?.actor);

    const cleanName = truncateStr(nombreCompleto, 120);
    const cleanUsuario = normalizeUsername(usuario);
    if (!cleanName || !cleanUsuario) {
      throw new HttpError(400, 'Nombre y usuario son obligatorios.');
    }

    const nextHash =
      typeof pinHash === 'string' && /^[a-f0-9]{64}$/i.test(pinHash)
        ? pinHash.toLowerCase()
        : typeof pin === 'string' && pin.trim().length >= 4
          ? sha256Hex(pin.trim())
          : null;

    await withTransaction(async (conn) => {
      const [existingRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [
        userId,
      ]);
      if (existingRows.length === 0) {
        throw new HttpError(404, 'Usuario no encontrado.');
      }

      const [dupRows] = await conn.query(
        'SELECT id FROM users WHERE usuario = ? AND id <> ?',
        [cleanUsuario, userId]
      );
      if (dupRows.length > 0) {
        throw new HttpError(409, `El usuario "${cleanUsuario}" ya está en uso.`);
      }

      const finalRole = rol === 'admin' ? 'admin' : 'vendedor';
      const finalPerms =
        finalRole === 'admin'
          ? FULL_ADMIN_PERMISSIONS
          : permisos || parseJsonSafe(existingRows[0].permisos, DEFAULT_SELLER_PERMISSIONS);

      await conn.query(
        `UPDATE users SET
          nombre_completo = ?,
          usuario = ?,
          pin_hash = COALESCE(?, pin_hash),
          rol = ?,
          sucursal_asignada = ?,
          permisos = ?,
          activo = ?,
          updated_at = CURRENT_TIMESTAMP(3)
        WHERE id = ?`,
        [
          cleanName,
          cleanUsuario,
          nextHash,
          finalRole,
          sucursalAsignada || existingRows[0].sucursal_asignada,
          JSON.stringify(finalPerms),
          activo !== undefined ? Boolean(activo) : Boolean(existingRows[0].activo),
          userId,
        ]
      );

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: sucursalAsignada || existingRows[0].sucursal_asignada,
        branchName: branchName || sucursalAsignada || existingRows[0].sucursal_asignada,
        actionType: 'EDICION_USUARIO',
        description: `Actualización de cuenta ${cleanName} (@${cleanUsuario}) — rol ${finalRole}, estado ${activo === false ? 'Inactivo' : 'Activo'}.`,
      });
    });

    res.status(204).end();
  })
);

app.patch(
  '/api/users/:id/theme',
  requireAuth,
  asyncHandler(async (req, res) => {
    await pool.query('UPDATE users SET modo_oscuro = ? WHERE id = ?', [
      Boolean(req.body?.modoOscuro),
      req.params.id,
    ]);
    res.status(204).end();
  })
);

app.patch(
  '/api/users/:id/operating-scope',
  requireAuth,
  asyncHandler(async (req, res) => {
    await pool.query('UPDATE users SET operating_scope = ? WHERE id = ?', [
      truncateStr(req.body?.operatingScope || 'general', 64),
      req.params.id,
    ]);
    res.status(204).end();
  })
);

app.patch(
  '/api/users/:id/permissions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = req.params.id;
    const { targetUser, nextPermissions, permLabel, enabled, branchName } = req.body || {};
    const actor = resolveActor(req, req.body?.actor);

    await withTransaction(async (conn) => {
      await conn.query('UPDATE users SET permisos = ? WHERE id = ?', [
        JSON.stringify(nextPermissions || DEFAULT_SELLER_PERMISSIONS),
        userId,
      ]);

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: targetUser?.sucursalAsignada || 'all',
        branchName: branchName || 'General',
        actionType: 'CAMBIO_PERMISOS',
        description: `Permiso "${permLabel || 'Permiso'}" ${enabled ? 'ACTIVADO' : 'DESACTIVADO'} para @${targetUser?.usuario || userId}.`,
      });
    });

    res.status(204).end();
  })
);

app.delete(
  '/api/users/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    await pool.query('DELETE FROM users WHERE id = ?', [req.params.id]);
    res.status(204).end();
  })
);

// -----------------------------------------------------------------------------
// 7. Inventario y Productos (/api/products, /api/products/bulk)
// -----------------------------------------------------------------------------
app.get(
  '/api/products',
  requireAuth,
  asyncHandler(async (req, res) => {
    const onlyActive = req.query.active === '1' || req.query.active === 'true';
    const list = await loadProductsWithStock(pool, onlyActive ? 'WHERE active = 1' : '', []);
    res.json(list);
  })
);

app.get(
  '/api/products/check-sku',
  requireAuth,
  asyncHandler(async (req, res) => {
    const sku = String(req.query.sku || '').trim();
    const excludeId = String(req.query.excludeId || '').trim();
    if (!sku) {
      res.json({ duplicate: null });
      return;
    }

    const [rows] = await pool.query(
      'SELECT id, name FROM products WHERE (sku = ? OR barcode_sku = ?) AND id <> ? LIMIT 1',
      [sku, sku, excludeId]
    );
    res.json({
      duplicate: rows.length > 0 ? { id: rows[0].id, name: rows[0].name } : null,
    });
  })
);

app.get(
  '/api/products/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const list = await loadProductsWithStock(pool, 'WHERE id = ?', [req.params.id]);
    if (list.length === 0) throw new HttpError(404, 'Producto no encontrado.');
    res.json(list[0]);
  })
);

app.post(
  '/api/products',
  requireAuth,
  asyncHandler(async (req, res) => {
    const {
      sku,
      name,
      category,
      size = 'Única',
      color = '',
      marca = '',
      price,
      stock = {},
      branchId = 'branch_1',
      branchName = 'Sucursal 1',
    } = req.body || {};
    const actor = resolveActor(req, req.body?.actor);

    const cleanSku = truncateStr(sku, 64);
    const cleanName = truncateStr(name, 140);
    const cleanCategory = truncateStr(category || 'General', 64);
    const cleanMarca = truncateStr(marca || '', 64);
    if (!cleanSku || !cleanName) {
      throw new HttpError(400, 'SKU / Código de barras y nombre son obligatorios.');
    }

    const prodId = generateId('prod');
    const created = await withTransaction(async (conn) => {
      const [dup] = await conn.query(
        'SELECT id FROM products WHERE sku = ? OR barcode_sku = ? LIMIT 1',
        [cleanSku, cleanSku]
      );
      if (dup.length > 0) {
        throw new HttpError(409, `El SKU / Código de barras "${cleanSku}" ya está registrado.`);
      }

      const [catRows] = await conn.query('SELECT id FROM categories WHERE name = ? LIMIT 1', [
        cleanCategory,
      ]);
      const categoryId = catRows[0]?.id || null;

      await conn.query(
        `INSERT INTO products (
          id, sku, barcode_sku, codigo_actual, name, category_id, category_name, size, color, marca, price, created_by_uid
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          prodId,
          cleanSku,
          cleanSku,
          cleanSku,
          cleanName,
          categoryId,
          cleanCategory,
          truncateStr(size, 32),
          truncateStr(color, 48),
          cleanMarca,
          Number(price || 0),
          actor.id,
        ]
      );

      await syncProductInventory(conn, prodId, stock);

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId,
        branchName,
        actionType: 'ALTA_PRODUCTO',
        description: `Alta de nuevo producto "${cleanName}" (Código de barras / SKU: ${cleanSku}, Categoría: ${cleanCategory}${cleanMarca ? `, Marca: ${cleanMarca}` : ''}, Talla: ${size}, Color: ${color}, Precio: ${formatCurrency(price)}).`,
      });

      const list = await loadProductsWithStock(conn, 'WHERE id = ?', [prodId]);
      return list[0];
    });

    res.status(201).json(created);
  })
);

const bulkImportProductsHandler = asyncHandler(async (req, res) => {
  const {
    existingCategories = [],
    categoriesToAdd = [],
    primaryBranchId = 'branch_1',
    primaryBranchName = 'Sucursal 1',
    items = [],
    summaryText = '',
    skipAuditLog = false,
  } = req.body || {};
  const actor = resolveActor(req, req.body?.actor);

  if (!Array.isArray(items) || items.length === 0) {
    throw new HttpError(400, 'No se recibieron productos para importar.');
  }
  if (items.length > 500) {
    throw new HttpError(
      400,
      'El tamaño máximo por lote es de 500 productos. Envía lotes más pequeños.'
    );
  }

  const result = await withTransaction(async (conn) => {
    const mergedCategories = [...existingCategories, ...categoriesToAdd].slice(0, 50);
    for (let i = 0; i < mergedCategories.length; i++) {
      const catName = truncateStr(mergedCategories[i], 64);
      if (!catName) continue;
      await conn.query(
        `INSERT INTO categories (id, name, sort_order, updated_by_uid)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE sort_order = VALUES(sort_order)`,
        [generateId('cat'), catName, i, actor.id]
      );
    }

    const [allCatRows] = await conn.query('SELECT id, name FROM categories');
    const catIdByName = new Map(allCatRows.map((c) => [c.name, c.id]));

    const [branchRows] = await conn.query('SELECT id FROM branches');
    const validBranches = new Set(branchRows.map((b) => b.id));

    const createdProducts = [];
    const updatedProducts = [];
    let insertedCount = 0;
    let updatedCount = 0;

    for (const item of items) {
      const cleanBarcode = truncateStr(item.barcodeSKU || item.sku, 64);
      if (!cleanBarcode) continue;

      const cleanCategory = truncateStr(item.category || 'General', 64);
      const extraAttrs = {};
      if (item.codigoModelo) extraAttrs.codigoModelo = item.codigoModelo;
      if (item.codigoActual) extraAttrs.codigoActual = item.codigoActual;
      if (item.marca) extraAttrs.marca = item.marca;
      if (item.especificaciones) extraAttrs.especificaciones = item.especificaciones;
      if (item.estatusOriginal) extraAttrs.estatusOriginal = item.estatusOriginal;
      if (item.costoReferencia !== undefined) extraAttrs.costoReferencia = item.costoReferencia;

      const incomingStock = item.stock && typeof item.stock === 'object' ? item.stock : {};
      const incomingUnitsTotal = Object.values(incomingStock).reduce(
        (acc, v) => acc + Math.max(0, Math.floor(Number(v) || 0)),
        0
      );

      // Nunca borrar ni sustituir catálogo existente: si el SKU ya existe, actualizar/sumar stock
      const [existingRows] = await conn.query(
        'SELECT * FROM products WHERE sku = ? OR barcode_sku = ? LIMIT 1 FOR UPDATE',
        [cleanBarcode, cleanBarcode]
      );

      if (existingRows.length > 0) {
        const existingProd = existingRows[0];
        await syncProductInventory(conn, existingProd.id, incomingStock, {
          mode: 'add',
          validBranches,
        });

        if (incomingUnitsTotal > 0 && !Boolean(existingProd.active)) {
          await conn.query(
            'UPDATE products SET active = 1, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?',
            [existingProd.id]
          );
        }

        const [freshInv] = await conn.query(
          'SELECT branch_id, quantity FROM branch_inventory WHERE product_id = ?',
          [existingProd.id]
        );
        const freshStockMap = {};
        for (const r of freshInv) {
          freshStockMap[r.branch_id] = Number(r.quantity || 0);
        }

        updatedCount += 1;
        updatedProducts.push(
          mapProductRow(
            {
              ...existingProd,
              active: incomingUnitsTotal > 0 ? 1 : existingProd.active,
            },
            freshStockMap
          )
        );
        continue;
      }

      const prodId = generateId('prod');
      await conn.query(
        `INSERT INTO products (
          id, sku, barcode_sku, codigo_modelo, codigo_actual, name,
          category_id, category_name, size, color, marca, especificaciones,
          estatus_original, costo_referencia, price, extra_attributes, active, created_by_uid
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        [
          prodId,
          cleanBarcode,
          cleanBarcode,
          truncateStr(item.codigoModelo || '', 64),
          truncateStr(item.codigoActual || cleanBarcode, 64),
          truncateStr(item.name, 140),
          catIdByName.get(cleanCategory) || null,
          cleanCategory,
          truncateStr(item.size || 'Única', 32),
          truncateStr(item.color || '', 48),
          truncateStr(item.marca || '', 64),
          truncateStr(item.especificaciones || '', 240),
          truncateStr(item.estatusOriginal || '', 64),
          item.costoReferencia !== undefined ? Number(item.costoReferencia) : null,
          Number(item.price || 0),
          Object.keys(extraAttrs).length > 0 ? JSON.stringify(extraAttrs) : null,
          actor.id,
        ]
      );

      await syncProductInventory(conn, prodId, incomingStock, {
        mode: 'set',
        validBranches,
      });

      insertedCount += 1;
      createdProducts.push({
        id: prodId,
        sku: cleanBarcode,
        barcodeSKU: cleanBarcode,
        name: truncateStr(item.name, 140),
        category: cleanCategory,
        size: truncateStr(item.size || 'Única', 32),
        color: truncateStr(item.color || '', 48),
        price: Number(item.price || 0),
        stock: incomingStock,
        active: true,
        createdByUid: actor.id || 'system',
        ...extraAttrs,
      });
    }

    if (!skipAuditLog) {
      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: primaryBranchId,
        branchName: primaryBranchName,
        actionType: 'IMPORTACION_EXCEL',
        description:
          summaryText ||
          `Importación masiva de Excel: ${insertedCount} SKU(s) nuevos y ${updatedCount} SKU(s) existentes actualizados.`,
      });
    }

    return {
      insertedCount,
      updatedCount,
      categoriesAdded: categoriesToAdd,
      createdProducts,
      updatedProducts,
    };
  });

  res.status(201).json(result);
});

app.post('/api/products/bulk', requireAuth, bulkImportProductsHandler);
app.post('/api/products/bulk-import', requireAuth, bulkImportProductsHandler);

app.put(
  '/api/products/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const productId = req.params.id;
    const {
      sku,
      name,
      category,
      size = 'Única',
      color = '',
      marca,
      price,
      stock = {},
      branchId = 'branch_1',
      branchName = 'Sucursal 1',
    } = req.body || {};
    const actor = resolveActor(req, req.body?.actor);

    const cleanSku = truncateStr(sku, 64);
    const cleanName = truncateStr(name, 140);
    const cleanCategory = truncateStr(category || 'General', 64);
    const hasMarcaField = marca !== undefined;
    const cleanMarca = hasMarcaField ? truncateStr(marca || '', 64) : null;

    await withTransaction(async (conn) => {
      const [existing] = await conn.query('SELECT id FROM products WHERE id = ? FOR UPDATE', [
        productId,
      ]);
      if (existing.length === 0) throw new HttpError(404, 'Producto no encontrado.');

      const [dup] = await conn.query(
        'SELECT id FROM products WHERE (sku = ? OR barcode_sku = ?) AND id <> ? LIMIT 1',
        [cleanSku, cleanSku, productId]
      );
      if (dup.length > 0) {
        throw new HttpError(409, `El SKU / Código de barras "${cleanSku}" pertenece a otro producto.`);
      }

      const [catRows] = await conn.query('SELECT id FROM categories WHERE name = ? LIMIT 1', [
        cleanCategory,
      ]);

      await conn.query(
        `UPDATE products SET
          sku = ?,
          barcode_sku = ?,
          name = ?,
          category_id = ?,
          category_name = ?,
          size = ?,
          color = ?,
          marca = COALESCE(?, marca),
          price = ?,
          updated_at = CURRENT_TIMESTAMP(3)
        WHERE id = ?`,
        [
          cleanSku,
          cleanSku,
          cleanName,
          catRows[0]?.id || null,
          cleanCategory,
          truncateStr(size, 32),
          truncateStr(color, 48),
          cleanMarca,
          Number(price || 0),
          productId,
        ]
      );

      await syncProductInventory(conn, productId, stock);

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId,
        branchName,
        actionType: 'ALTA_PRODUCTO',
        description: `Actualización de producto "${cleanName}" (Código de barras / SKU: ${cleanSku}${cleanMarca ? `, Marca: ${cleanMarca}` : ''}, Precio: ${formatCurrency(price)}).`,
      });
    });

    res.status(204).end();
  })
);

app.post(
  '/api/products/:id/stock-adjust',
  requireAuth,
  asyncHandler(async (req, res) => {
    const productId = req.params.id;
    const { mode, branchId, branchName, quantity, reason = '' } = req.body || {};
    const actor = resolveActor(req, req.body?.actor);
    const qty = Math.floor(Number(quantity) || 0);
    if (qty <= 0) throw new HttpError(400, 'La cantidad debe ser mayor a cero.');

    const isDiscard = mode === 'discard';
    const cleanReason = String(reason || '').trim();

    const result = await withTransaction(async (conn) => {
      const [prodRows] = await conn.query(
        'SELECT id, name, sku FROM products WHERE id = ? FOR UPDATE',
        [productId]
      );
      if (prodRows.length === 0) {
        throw new HttpError(404, 'El producto ya no existe en el catálogo.');
      }
      const prod = prodRows[0];

      const [invRows] = await conn.query(
        'SELECT quantity FROM branch_inventory WHERE product_id = ? AND branch_id = ? FOR UPDATE',
        [productId, branchId]
      );
      const previousStock = invRows.length > 0 ? Number(invRows[0].quantity) : 0;

      if (isDiscard && qty > previousStock) {
        throw new HttpError(
          400,
          `No puedes descartar ${qty} unidades; solo hay ${previousStock} disponibles en ${branchName}.`
        );
      }

      const nextStock = isDiscard ? previousStock - qty : previousStock + qty;

      await conn.query(
        `INSERT INTO branch_inventory (product_id, branch_id, quantity)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE quantity = VALUES(quantity), updated_at = CURRENT_TIMESTAMP(3)`,
        [productId, branchId, nextStock]
      );

      const noteSuffix = cleanReason ? ` Motivo: ${cleanReason}.` : '';
      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId,
        branchName,
        actionType: isDiscard ? 'DESCARTE_STOCK' : 'ENTRADA_STOCK',
        description: isDiscard
          ? `Descarte de ${qty} u. de "${prod.name}" (SKU ${prod.sku}) en ${branchName}. Stock: ${previousStock} -> ${nextStock}.${noteSuffix}`
          : `Entrada de ${qty} u. de "${prod.name}" (SKU ${prod.sku}) en ${branchName}. Stock: ${previousStock} -> ${nextStock}.${noteSuffix}`,
      });

      return { previousStock, nextStock };
    });

    res.json(result);
  })
);

app.patch(
  '/api/products/:id/active',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUserRecord = await getAuthenticatedUserRecord(req);
    assertAdminUserRecord(
      authUserRecord,
      'Acceso denegado. Solo los administradores pueden archivar o reactivar productos.'
    );

    const productId = req.params.id;
    const nextActive = Boolean(req.body?.active);
    const branchId = req.body?.branchId || authUserRecord.sucursal_asignada || 'all';
    const branchName = req.body?.branchName || 'Catálogo Maestro';
    const actor = resolveAuthenticatedActor(authUserRecord, resolveActor(req, req.body?.actor));

    const updatedProduct = await withTransaction(async (conn) => {
      const [existing] = await conn.query(
        'SELECT id, name, sku, active FROM products WHERE id = ? FOR UPDATE',
        [productId]
      );
      if (existing.length === 0) {
        throw new HttpError(404, 'Producto no encontrado.');
      }
      const prod = existing[0];

      await conn.query(
        'UPDATE products SET active = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?',
        [nextActive ? 1 : 0, productId]
      );

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId,
        branchName,
        actionType: nextActive ? 'REACTIVACION_PRODUCTO' : 'ARCHIVO_PRODUCTO',
        description: nextActive
          ? `Producto reactivado en catálogo: "${prod.name}" (SKU: ${prod.sku}).`
          : `Producto archivado / descontinuado (soft-delete): "${prod.name}" (SKU: ${prod.sku}). Historial conservado.`,
      });

      const list = await loadProductsWithStock(conn, 'WHERE id = ?', [productId]);
      return list[0];
    });

    res.json(updatedProduct);
  })
);

app.delete(
  '/api/products/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUserRecord = await getAuthenticatedUserRecord(req);
    assertAdminUserRecord(
      authUserRecord,
      'Acceso denegado. Solo los administradores pueden archivar productos del catálogo.'
    );

    const productId = req.params.id;
    const actor = resolveAuthenticatedActor(authUserRecord, resolveActor(req, req.body?.actor));

    await withTransaction(async (conn) => {
      const [existing] = await conn.query(
        'SELECT id, name, sku FROM products WHERE id = ? FOR UPDATE',
        [productId]
      );
      if (existing.length === 0) {
        throw new HttpError(404, 'Producto no encontrado.');
      }
      const prod = existing[0];

      await conn.query(
        'UPDATE products SET active = 0, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?',
        [productId]
      );

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: authUserRecord.sucursal_asignada || 'all',
        branchName: 'Catálogo Maestro',
        actionType: 'ARCHIVO_PRODUCTO',
        description: `Producto archivado / descontinuado: "${prod.name}" (SKU: ${prod.sku}). Historial conservado.`,
      });
    });

    res.status(204).end();
  })
);

app.delete(
  '/api/products',
  requireAuth,
  asyncHandler(async (req, res) => {
    const actor = resolveActor(req, req.body?.actor);
    const deletedCount = await withTransaction(async (conn) => {
      const [countRows] = await conn.query('SELECT COUNT(*) AS total FROM products');
      const total = Number(countRows[0]?.total || 0);
      if (total > 0) {
        await conn.query('DELETE FROM products');
        await insertAuditLog(conn, {
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: 'all',
          branchName: 'Todas las sucursales',
          actionType: 'VACIADO_INVENTARIO',
          description: `Vaciado total temporal de inventario ejecutado: ${total} producto(s) eliminado(s) de MariaDB.`,
        });
      }
      return total;
    });
    res.json({ deletedCount });
  })
);

// -----------------------------------------------------------------------------
// 7b. Auditorías Físicas de Inventario (/api/inventory-audits)
// -----------------------------------------------------------------------------
app.get(
  '/api/inventory-audits',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUserRecord = await getAuthenticatedUserRecord(req);
    assertAdminUserRecord(
      authUserRecord,
      'Acceso denegado. El módulo de auditorías es exclusivo para administradores.'
    );

    const branchId = req.query.branchId ? String(req.query.branchId) : null;
    const limitCount = Math.min(500, Math.max(1, Number(req.query.limit || 100)));

    const whereClause = branchId ? 'WHERE branch_id = ?' : '';
    const params = branchId ? [branchId, limitCount] : [limitCount];

    const [auditRows] = await pool.query(
      `SELECT * FROM inventory_audits ${whereClause} ORDER BY created_at DESC LIMIT ?`,
      params
    );
    if (auditRows.length === 0) {
      res.json([]);
      return;
    }

    const auditIds = auditRows.map((a) => a.id);
    const placeholders = auditIds.map(() => '?').join(',');
    const [itemRows] = await pool.query(
      `SELECT * FROM inventory_audit_items WHERE audit_id IN (${placeholders}) ORDER BY id ASC`,
      auditIds
    );

    const itemsByAudit = new Map();
    for (const r of itemRows) {
      let arr = itemsByAudit.get(r.audit_id);
      if (!arr) {
        arr = [];
        itemsByAudit.set(r.audit_id, arr);
      }
      arr.push(mapInventoryAuditItemRow(r));
    }

    res.json(auditRows.map((row) => mapInventoryAuditRow(row, itemsByAudit.get(row.id) || [])));
  })
);

app.get(
  '/api/inventory-audits/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUserRecord = await getAuthenticatedUserRecord(req);
    assertAdminUserRecord(
      authUserRecord,
      'Acceso denegado. El módulo de auditorías es exclusivo para administradores.'
    );

    const [auditRows] = await pool.query(
      'SELECT * FROM inventory_audits WHERE id = ? LIMIT 1',
      [req.params.id]
    );
    if (auditRows.length === 0) {
      throw new HttpError(404, 'Auditoría de inventario no encontrada.');
    }
    const [itemRows] = await pool.query(
      'SELECT * FROM inventory_audit_items WHERE audit_id = ? ORDER BY id ASC',
      [req.params.id]
    );
    res.json(mapInventoryAuditRow(auditRows[0], itemRows.map(mapInventoryAuditItemRow)));
  })
);

app.post(
  '/api/inventory-audits',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUserRecord = await getAuthenticatedUserRecord(req);
    assertAdminUserRecord(
      authUserRecord,
      'Acceso denegado. El módulo de auditorías es exclusivo para administradores.'
    );

    const {
      branchId,
      branchName = '',
      categoryFilter = 'Todas',
      brandFilter = 'Todas',
      appliedAdjustment = false,
      notes = '',
      items = [],
    } = req.body || {};
    const actor = resolveAuthenticatedActor(authUserRecord, resolveActor(req, req.body?.actor));

    if (!branchId) {
      throw new HttpError(400, 'La sucursal es obligatoria para registrar la auditoría.');
    }
    if (!Array.isArray(items) || items.length === 0) {
      throw new HttpError(400, 'La auditoría debe incluir al menos un producto.');
    }

    const cleanCategoryFilter = truncateStr(categoryFilter || 'Todas', 64) || 'Todas';
    const cleanBrandFilter = truncateStr(brandFilter || 'Todas', 64) || 'Todas';
    const cleanNotes = truncateStr(notes || '', 500);
    const shouldAdjust = Boolean(appliedAdjustment);

    const createdAudit = await withTransaction(async (conn) => {
      const [branchRows] = await conn.query('SELECT id, name FROM branches WHERE id = ? LIMIT 1', [
        branchId,
      ]);
      if (branchRows.length === 0) {
        throw new HttpError(404, 'La sucursal seleccionada no existe.');
      }
      const effectiveBranchName = truncateStr(branchName || branchRows[0].name || branchId, 80);

      const dedupedCountedByProd = new Map();
      for (const line of items) {
        const pid = String(line?.productId || '').trim();
        if (!pid) continue;
        const rawQty = Number(line?.countedQty);
        if (!Number.isFinite(rawQty) || rawQty < 0) {
          throw new HttpError(400, 'Todas las cantidades contadas deben ser números enteros >= 0.');
        }
        dedupedCountedByProd.set(pid, Math.max(0, Math.floor(rawQty)));
      }

      if (dedupedCountedByProd.size === 0) {
        throw new HttpError(400, 'La auditoría debe incluir al menos un producto válido.');
      }

      const productIds = Array.from(dedupedCountedByProd.keys());
      const placeholders = productIds.map(() => '?').join(',');

      const [prodRows] = await conn.query(
        `SELECT id, sku, barcode_sku, name, category_name, marca, size, color, active
         FROM products WHERE id IN (${placeholders})`,
        productIds
      );
      const prodMap = new Map();
      for (const p of prodRows) prodMap.set(p.id, p);

      const [invRows] = await conn.query(
        `SELECT product_id, quantity
         FROM branch_inventory
         WHERE branch_id = ? AND product_id IN (${placeholders}) FOR UPDATE`,
        [branchId, ...productIds]
      );
      const invMap = new Map();
      for (const r of invRows) invMap.set(r.product_id, Number(r.quantity || 0));

      const auditItems = [];
      let totalSystemUnits = 0;
      let totalCountedUnits = 0;
      let discrepancyCount = 0;

      for (const pid of productIds) {
        const prod = prodMap.get(pid);
        if (!prod) {
          throw new HttpError(404, `Uno de los productos auditados (${pid}) ya no existe en el catálogo.`);
        }
        if (prod.active !== undefined && !Boolean(prod.active)) {
          throw new HttpError(
            400,
            `El producto "${prod.name}" está archivado/descontinuado y no puede incluirse en auditorías activas.`
          );
        }
        const systemQty = Math.max(0, invMap.get(pid) ?? 0);
        const countedQty = dedupedCountedByProd.get(pid) ?? 0;
        const difference = countedQty - systemQty;

        totalSystemUnits += systemQty;
        totalCountedUnits += countedQty;
        if (difference !== 0) {
          discrepancyCount += 1;
        }

        auditItems.push({
          productId: prod.id,
          sku: truncateStr(prod.barcode_sku || prod.sku, 64),
          name: truncateStr(prod.name, 140),
          category: truncateStr(prod.category_name || '', 64),
          brand: truncateStr(prod.marca || '', 64),
          size: truncateStr(prod.size || 'Única', 32),
          color: truncateStr(prod.color || '', 48),
          systemQty,
          countedQty,
          difference,
        });

        if (shouldAdjust && difference !== 0) {
          await conn.query(
            `INSERT INTO branch_inventory (product_id, branch_id, quantity)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE quantity = VALUES(quantity), updated_at = CURRENT_TIMESTAMP(3)`,
            [prod.id, branchId, countedQty]
          );
        }
      }

      const counterKey = `audit_${branchId}`;
      const [counterRows] = await conn.query(
        'SELECT last_sequence FROM folio_counters WHERE counter_key = ? FOR UPDATE',
        [counterKey]
      );
      const nextSequence = (Number(counterRows[0]?.last_sequence) || 0) + 1;
      const assignedFolio = formatInventoryAuditFolio(branchId, nextSequence);

      await conn.query(
        `INSERT INTO folio_counters (counter_key, branch_id, last_sequence)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE last_sequence = VALUES(last_sequence), updated_at = CURRENT_TIMESTAMP(3)`,
        [counterKey, branchId, nextSequence]
      );

      const auditId = generateId('aud');
      await conn.query(
        `INSERT INTO inventory_audits (
          id, folio, branch_id, branch_name, category_filter, brand_filter,
          audited_by_uid, audited_by_name, audited_by_usuario,
          total_products, total_system_units, total_counted_units,
          discrepancy_count, applied_adjustment, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          auditId,
          assignedFolio,
          branchId,
          effectiveBranchName,
          cleanCategoryFilter,
          cleanBrandFilter,
          actor.id,
          truncateStr(actor.nombreCompleto, 120),
          truncateStr(actor.usuario, 64),
          auditItems.length,
          totalSystemUnits,
          totalCountedUnits,
          discrepancyCount,
          shouldAdjust ? 1 : 0,
          cleanNotes,
        ]
      );

      const ITEM_CHUNK = 250;
      for (let i = 0; i < auditItems.length; i += ITEM_CHUNK) {
        const chunk = auditItems.slice(i, i + ITEM_CHUNK);
        const valuePlaceholders = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
        const flatValues = [];
        for (const it of chunk) {
          flatValues.push(
            auditId,
            it.productId,
            it.sku,
            it.name,
            it.category,
            it.brand,
            it.size,
            it.color,
            it.systemQty,
            it.countedQty,
            it.difference
          );
        }
        await conn.query(
          `INSERT INTO inventory_audit_items (
            audit_id, product_id, sku, name, category, brand, size, color,
            system_qty, counted_qty, difference
          ) VALUES ${valuePlaceholders}`,
          flatValues
        );
      }

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId,
        branchName: effectiveBranchName,
        actionType: 'AUDITORIA_INVENTARIO',
        description: `Auditoría ${assignedFolio} en ${effectiveBranchName} (${auditItems.length} SKUs · Sist: ${totalSystemUnits} u. · Físico: ${totalCountedUnits} u. · Diferencias: ${discrepancyCount} · ${shouldAdjust ? 'Inventario ajustado al conteo físico' : 'Solo registro sin ajuste'}).`,
      });

      const [savedAuditRows] = await conn.query('SELECT * FROM inventory_audits WHERE id = ?', [
        auditId,
      ]);
      const [savedItemRows] = await conn.query(
        'SELECT * FROM inventory_audit_items WHERE audit_id = ? ORDER BY id ASC',
        [auditId]
      );
      return mapInventoryAuditRow(savedAuditRows[0], savedItemRows.map(mapInventoryAuditItemRow));
    });

    res.status(201).json(createdAudit);
  })
);

// -----------------------------------------------------------------------------
// 8. Clientes CRM y Datos Fiscales (/api/customers)
// -----------------------------------------------------------------------------
app.get(
  '/api/customers',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const [rows] = await pool.query('SELECT * FROM customers ORDER BY nombre_completo ASC');
    res.json(rows.map(mapCustomerRow));
  })
);

app.get(
  '/api/customers/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query('SELECT * FROM customers WHERE id = ? LIMIT 1', [
      req.params.id,
    ]);
    if (rows.length === 0) throw new HttpError(404, 'Cliente no encontrado.');
    res.json(mapCustomerRow(rows[0]));
  })
);

app.post(
  '/api/customers',
  requireAuth,
  asyncHandler(async (req, res) => {
    const {
      nombreCompleto,
      telefono = '',
      email = '',
      fechaEvento = '',
      notas = '',
      datosFiscales = {},
      branchId = 'branch_1',
      branchName = 'Sucursal 1',
    } = req.body || {};
    const actor = resolveActor(req, req.body?.actor);
    const cleanName = truncateStr(nombreCompleto, 120);
    if (!cleanName) throw new HttpError(400, 'El nombre del cliente es obligatorio.');

    const customerId = generateId('cli');
    const created = await withTransaction(async (conn) => {
      await conn.query(
        `INSERT INTO customers (
          id, nombre_completo, telefono, email, fecha_evento, notas,
          rfc, razon_social, codigo_postal, regimen_fiscal, uso_cfdi,
          created_by_uid, created_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          customerId,
          cleanName,
          truncateStr(telefono, 32),
          truncateStr(email, 120),
          truncateStr(fechaEvento, 20),
          truncateStr(notas, 500),
          truncateStr(datosFiscales.rfc || '', 16),
          truncateStr(datosFiscales.razonSocial || '', 160),
          truncateStr(datosFiscales.codigoPostal || '', 10),
          truncateStr(datosFiscales.regimenFiscal || '', 100),
          truncateStr(datosFiscales.usoCfdi || '', 100),
          actor.id,
          truncateStr(actor.nombreCompleto, 120),
        ]
      );

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId,
        branchName,
        actionType: 'CREACION_CLIENTE',
        description: `Alta de cliente "${cleanName}" (WhatsApp/Tel: ${telefono}${fechaEvento ? `, Evento: ${fechaEvento}` : ''}${datosFiscales.rfc ? `, RFC: ${datosFiscales.rfc}` : ''}).`,
      });

      const [rows] = await conn.query('SELECT * FROM customers WHERE id = ?', [customerId]);
      return mapCustomerRow(rows[0]);
    });

    res.status(201).json(created);
  })
);

app.put(
  '/api/customers/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const customerId = req.params.id;
    const {
      nombreCompleto,
      telefono = '',
      email = '',
      fechaEvento = '',
      notas = '',
      datosFiscales = {},
      branchId = 'branch_1',
      branchName = 'Sucursal 1',
    } = req.body || {};
    const actor = resolveActor(req, req.body?.actor);
    const cleanName = truncateStr(nombreCompleto, 120);
    if (!cleanName) throw new HttpError(400, 'El nombre del cliente es obligatorio.');

    const updated = await withTransaction(async (conn) => {
      const [existing] = await conn.query('SELECT id FROM customers WHERE id = ?', [customerId]);
      if (existing.length === 0) throw new HttpError(404, 'Cliente no encontrado.');

      await conn.query(
        `UPDATE customers SET
          nombre_completo = ?,
          telefono = ?,
          email = ?,
          fecha_evento = ?,
          notas = ?,
          rfc = ?,
          razon_social = ?,
          codigo_postal = ?,
          regimen_fiscal = ?,
          uso_cfdi = ?,
          updated_at = CURRENT_TIMESTAMP(3)
        WHERE id = ?`,
        [
          cleanName,
          truncateStr(telefono, 32),
          truncateStr(email, 120),
          truncateStr(fechaEvento, 20),
          truncateStr(notas, 500),
          truncateStr(datosFiscales.rfc || '', 16),
          truncateStr(datosFiscales.razonSocial || '', 160),
          truncateStr(datosFiscales.codigoPostal || '', 10),
          truncateStr(datosFiscales.regimenFiscal || '', 100),
          truncateStr(datosFiscales.usoCfdi || '', 100),
          customerId,
        ]
      );

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId,
        branchName,
        actionType: 'EDICION_CLIENTE',
        description: `Actualización de expediente de cliente "${cleanName}" (Tel: ${telefono}${datosFiscales.rfc ? `, RFC: ${datosFiscales.rfc}` : ''}).`,
      });

      const [rows] = await conn.query('SELECT * FROM customers WHERE id = ?', [customerId]);
      return mapCustomerRow(rows[0]);
    });

    res.json(updated);
  })
);

app.delete(
  '/api/customers/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const customerId = req.params.id;
    const {
      branchId = 'branch_1',
      branchName = 'Sucursal 1',
    } = req.body || {};
    const actor = resolveActor(req, req.body?.actor);

    await withTransaction(async (conn) => {
      const [existing] = await conn.query(
        'SELECT id, nombre_completo, telefono FROM customers WHERE id = ? FOR UPDATE',
        [customerId]
      );
      if (existing.length === 0) {
        throw new HttpError(404, 'Cliente no encontrado.');
      }

      const [layawayRows] = await conn.query(
        'SELECT COUNT(*) AS total FROM layaways WHERE customer_id = ? FOR UPDATE',
        [customerId]
      );
      if (Number(layawayRows[0]?.total || 0) > 0) {
        throw new HttpError(
          409,
          'No se puede quitar este cliente porque tiene apartados registrados en su historial.'
        );
      }

      await conn.query('DELETE FROM customers WHERE id = ?', [customerId]);

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId,
        branchName,
        actionType: 'ELIMINACION_CLIENTE',
        description: `Baja de cliente "${existing[0].nombre_completo}" (WhatsApp/Tel: ${existing[0].telefono}).`,
      });
    });

    res.status(204).end();
  })
);

// -----------------------------------------------------------------------------
// 9. Ventas Directas POS con Transacción SQL (/api/sales)
// -----------------------------------------------------------------------------
app.get(
  '/api/sales',
  requireAuth,
  asyncHandler(async (req, res) => {
    const branchId = req.query.branchId ? String(req.query.branchId) : null;
    const customerId = req.query.customerId ? String(req.query.customerId) : null;
    const limitCount = Math.min(5000, Math.max(1, Number(req.query.limit || 250)));

    const conditions = [];
    const params = [];
    if (customerId) {
      conditions.push('customer_id = ?');
      params.push(customerId);
    } else if (branchId) {
      conditions.push('branch_id = ?');
      params.push(branchId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const [saleRows] = await pool.query(
      `SELECT * FROM sales ${whereClause} ORDER BY created_at DESC LIMIT ?`,
      [...params, limitCount]
    );
    if (saleRows.length === 0) {
      res.json([]);
      return;
    }

    const saleIds = saleRows.map((s) => s.id);
    const placeholders = saleIds.map(() => '?').join(',');
    const [itemRows] = await pool.query(
      `SELECT * FROM sale_items WHERE sale_id IN (${placeholders}) ORDER BY id ASC`,
      saleIds
    );

    const itemsBySale = new Map();
    for (const r of itemRows) {
      let arr = itemsBySale.get(r.sale_id);
      if (!arr) {
        arr = [];
        itemsBySale.set(r.sale_id, arr);
      }
      arr.push(mapSaleItemRow(r));
    }

    res.json(saleRows.map((row) => mapSaleRow(row, itemsBySale.get(row.id) || [])));
  })
);

app.get(
  '/api/sales/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const [saleRows] = await pool.query('SELECT * FROM sales WHERE id = ? LIMIT 1', [
      req.params.id,
    ]);
    if (saleRows.length === 0) throw new HttpError(404, 'Venta no encontrada.');
    const [itemRows] = await pool.query(
      'SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id ASC',
      [req.params.id]
    );
    res.json(mapSaleRow(saleRows[0], itemRows.map(mapSaleItemRow)));
  })
);

app.post(
  '/api/sales',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUserRecord = await getAuthenticatedUserRecord(req);
    const {
      branchId,
      branchName,
      items = [],
      subtotal = 0,
      discountType = 'none',
      discountValue = 0,
      discountAmount = 0,
      total = 0,
      paymentMethod,
      cashAmount = 0,
      cardAmount = 0,
      transferAmount = 0,
      cashReceived = 0,
      changeGiven = 0,
      cardReference = '',
      transferReference = '',
      customer = null,
    } = req.body || {};
    const actor = resolveAuthenticatedActor(authUserRecord, resolveActor(req, req.body?.actor));

    if (!branchId || !Array.isArray(items) || items.length === 0) {
      throw new HttpError(400, 'La venta requiere sucursal y al menos un producto.');
    }

    if (authUserRecord.rol !== 'admin' && branchId !== authUserRecord.sucursal_asignada) {
      throw new HttpError(
        403,
        'Acceso denegado. Solo puedes registrar ventas en tu sucursal asignada.'
      );
    }

    if (!['Efectivo', 'Tarjeta', 'Transferencia', 'Mixto'].includes(paymentMethod)) {
      throw new HttpError(400, 'Método de pago inválido.');
    }

    const safeDiscountType = ['none', 'fixed', 'percent'].includes(discountType)
      ? discountType
      : 'none';
    const safeDiscountValue = Math.max(0, Number(Number(discountValue || 0).toFixed(2)));

    const createdSale = await withTransaction(async (conn) => {
      await assertOpenCashShiftInTx(conn, branchId, authUserRecord.id);

      const [counterRows] = await conn.query(
        'SELECT last_sequence FROM folio_counters WHERE counter_key = ? FOR UPDATE',
        [branchId]
      );
      const nextSequence = (Number(counterRows[0]?.last_sequence) || 0) + 1;
      const assignedFolio = formatConsecutiveFolio(branchId, nextSequence);

      await conn.query(
        `INSERT INTO folio_counters (counter_key, branch_id, last_sequence)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE last_sequence = VALUES(last_sequence), updated_at = CURRENT_TIMESTAMP(3)`,
        [branchId, branchId, nextSequence]
      );

      const validatedItems = [];
      for (const line of items) {
        const qty = Math.floor(Number(line.quantity) || 0);
        if (qty <= 0) throw new HttpError(400, 'Cantidad inválida en la venta.');

        const [prodRows] = await conn.query(
          'SELECT id, sku, name, size, color, price, active FROM products WHERE id = ? FOR UPDATE',
          [line.productId]
        );
        if (prodRows.length === 0) {
          throw new HttpError(
            404,
            `El producto "${line.productName || line.productId}" ya no existe en el catálogo.`
          );
        }
        const prod = prodRows[0];
        if (prod.active !== undefined && !Boolean(prod.active)) {
          throw new HttpError(
            409,
            `El producto "${prod.name}" está archivado/descontinuado y no está disponible para venta.`
          );
        }

        const [invRows] = await conn.query(
          'SELECT quantity FROM branch_inventory WHERE product_id = ? AND branch_id = ? FOR UPDATE',
          [line.productId, branchId]
        );
        const currentQty = invRows.length > 0 ? Number(invRows[0].quantity) : 0;
        if (currentQty < qty) {
          throw new HttpError(
            409,
            `Stock insuficiente para "${prod.name}" en ${branchName}. Disponible: ${currentQty}, solicitado: ${qty}.`
          );
        }

        await conn.query(
          `INSERT INTO branch_inventory (product_id, branch_id, quantity)
           VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE quantity = VALUES(quantity), updated_at = CURRENT_TIMESTAMP(3)`,
          [line.productId, branchId, currentQty - qty]
        );

        const isPromo = Boolean(line.isPromo);
        const promotionId = line.promotionId ? truncateStr(line.promotionId, 64) : null;
        if (isPromo && promotionId) {
          const [promoRows] = await conn.query(
            'SELECT id, branch_id, active FROM promotions WHERE id = ? LIMIT 1',
            [promotionId]
          );
          if (promoRows.length > 0) {
            const promoRow = promoRows[0];
            if (!Boolean(promoRow.active)) {
              throw new HttpError(409, 'La promoción seleccionada no está activa.');
            }
            if (promoRow.branch_id && promoRow.branch_id !== branchId) {
              throw new HttpError(
                409,
                `La promoción seleccionada no aplica para la sucursal ${branchName}.`
              );
            }
          }
        }
        const originalPrice = Number(prod.price || 0);
        const unitPrice = isPromo ? 0 : originalPrice;
        const lineTotal = isPromo ? 0 : Number((unitPrice * qty).toFixed(2));

        validatedItems.push({
          productId: prod.id,
          sku: prod.sku,
          name: prod.name,
          size: prod.size,
          color: prod.color,
          unitPrice,
          originalPrice,
          isPromo,
          promotionId,
          quantity: qty,
          lineTotal,
        });
      }

      const serverSubtotal = Number(
        validatedItems.reduce((sum, it) => sum + it.lineTotal, 0).toFixed(2)
      );
      let serverDiscountAmount = 0;
      if (safeDiscountType === 'percent' && serverSubtotal > 0) {
        const clampedPct = Math.min(100, safeDiscountValue);
        serverDiscountAmount = Number(((serverSubtotal * clampedPct) / 100).toFixed(2));
      } else if (safeDiscountType === 'fixed' && serverSubtotal > 0) {
        serverDiscountAmount = Number(Math.min(serverSubtotal, safeDiscountValue).toFixed(2));
      }
      const totalNum = Math.max(0, Number((serverSubtotal - serverDiscountAmount).toFixed(2)));

      let finalCashAmount = 0;
      let finalCardAmount = 0;
      let finalTransferAmount = 0;
      let finalCashReceived = totalNum;
      let finalChangeGiven = 0;
      let finalCardRef = '';
      let finalTransferRef = '';

      if (paymentMethod === 'Efectivo') {
        finalCashAmount = totalNum;
        finalCashReceived = Number(Number(cashReceived || 0).toFixed(2));
        if (finalCashReceived + 0.001 < totalNum) {
          throw new HttpError(400, 'El efectivo recibido es menor al total a cobrar.');
        }
        finalChangeGiven = Number(Math.max(0, finalCashReceived - totalNum).toFixed(2));
      } else if (paymentMethod === 'Tarjeta') {
        finalCardAmount = totalNum;
        finalCardRef = truncateStr(cardReference, 64);
      } else if (paymentMethod === 'Transferencia') {
        finalTransferAmount = totalNum;
        finalTransferRef = truncateStr(transferReference, 64);
      } else {
        const rawCard = Math.max(0, Number(Number(cardAmount || 0).toFixed(2)));
        const rawTransfer = Math.max(0, Number(Number(transferAmount || 0).toFixed(2)));
        const rawCash = Math.max(0, Number(Number(cashAmount || 0).toFixed(2)));
        if (rawCard + rawTransfer - 0.001 > totalNum) {
          throw new HttpError(
            400,
            'La suma de tarjeta y transferencia no puede exceder el total de la venta.'
          );
        }
        if (rawCash + rawCard + rawTransfer + 0.001 < totalNum) {
          throw new HttpError(
            400,
            'La suma de los métodos de pago mixtos debe cubrir el total de la venta.'
          );
        }
        finalCardAmount = rawCard;
        finalTransferAmount = rawTransfer;
        finalCashAmount = Number(Math.max(0, totalNum - rawCard - rawTransfer).toFixed(2));
        const cashHanded = Number(Number(cashReceived || 0).toFixed(2));
        finalCashReceived =
          finalCashAmount > 0 ? Math.max(finalCashAmount, cashHanded > 0 ? cashHanded : rawCash) : 0;
        if (finalCashAmount > 0 && cashHanded > 0 && cashHanded + 0.001 < finalCashAmount) {
          throw new HttpError(
            400,
            'El efectivo entregado es menor a la parte en efectivo del pago mixto.'
          );
        }
        finalChangeGiven =
          finalCashAmount > 0
            ? Number(Math.max(0, finalCashReceived - finalCashAmount).toFixed(2))
            : 0;
        finalCardRef = finalCardAmount > 0 ? truncateStr(cardReference, 64) : '';
        finalTransferRef = finalTransferAmount > 0 ? truncateStr(transferReference, 64) : '';
      }

      const saleId = generateId('sale');

      await conn.query(
        `INSERT INTO sales (
          id, folio, branch_id, branch_name, seller_uid, seller_name, seller_usuario,
          customer_id, customer_name, subtotal, discount_type, discount_value, discount_amount,
          total, payment_method, cash_amount, card_amount, transfer_amount,
          cash_received, change_given, card_reference, transfer_reference, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completada')`,
        [
          saleId,
          assignedFolio,
          branchId,
          truncateStr(branchName, 80),
          actor.id,
          truncateStr(actor.nombreCompleto, 120),
          truncateStr(actor.usuario, 64),
          customer?.id || null,
          truncateStr(customer?.nombreCompleto || '', 120),
          serverSubtotal,
          safeDiscountType,
          safeDiscountValue,
          serverDiscountAmount,
          totalNum,
          paymentMethod,
          finalCashAmount,
          finalCardAmount,
          finalTransferAmount,
          finalCashReceived,
          finalChangeGiven,
          finalCardRef,
          finalTransferRef,
        ]
      );

      const insertedItems = [];
      for (const item of validatedItems) {
        const [itemInsert] = await conn.query(
          `INSERT INTO sale_items (
            sale_id, product_id, sku, name, size, color, unit_price, original_price, is_promo, promotion_id, quantity, line_total
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            saleId,
            item.productId,
            item.sku,
            item.name,
            item.size,
            item.color,
            item.unitPrice,
            item.originalPrice,
            item.isPromo ? 1 : 0,
            item.promotionId || null,
            item.quantity,
            item.lineTotal,
          ]
        );
        insertedItems.push({ ...item, id: itemInsert.insertId });
      }

      const totalUnits = insertedItems.reduce((sum, it) => sum + it.quantity, 0);
      const promoUnits = insertedItems
        .filter((it) => it.isPromo)
        .reduce((sum, it) => sum + it.quantity, 0);
      const promoText = promoUnits > 0 ? `, ${promoUnits} promo/regalo` : '';
      const refText =
        paymentMethod === 'Mixto'
          ? ` (Efec: ${formatCurrency(finalCashAmount)}, Tarj: ${formatCurrency(finalCardAmount)}, Transf: ${formatCurrency(finalTransferAmount)})`
          : paymentMethod === 'Tarjeta' && finalCardRef
            ? ` (Ref. tarjeta: ${finalCardRef})`
            : paymentMethod === 'Transferencia' && finalTransferRef
              ? ` (Rastreo: ${finalTransferRef})`
              : '';

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId,
        branchName,
        actionType: 'VENTA_REALIZADA',
        description: `Venta folio ${assignedFolio} en ${branchName} por ${formatCurrency(totalNum)} (${totalUnits} u.${promoText}, ${paymentMethod}${refText}${customer ? `, Cliente: ${customer.nombreCompleto}` : ''}).`,
      });

      const [saleRows] = await conn.query('SELECT * FROM sales WHERE id = ?', [saleId]);
      return mapSaleRow(saleRows[0], insertedItems);
    });

    res.status(201).json(createdSale);
  })
);

app.post(
  '/api/sales/:id/cancel',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUserRecord = await getAuthenticatedUserRecord(req);
    const saleId = req.params.id;
    const reason = truncateStr(req.body?.reason || 'Cancelación operativa', 300);
    const actor = resolveAuthenticatedActor(authUserRecord, resolveActor(req, req.body?.actor));

    await withTransaction(async (conn) => {
      const [saleRows] = await conn.query('SELECT * FROM sales WHERE id = ? FOR UPDATE', [
        saleId,
      ]);
      if (saleRows.length === 0) throw new HttpError(404, 'La venta ya no existe.');
      const sale = saleRows[0];
      if (authUserRecord.rol !== 'admin' && sale.branch_id !== authUserRecord.sucursal_asignada) {
        throw new HttpError(
          403,
          'Acceso denegado. Solo puedes cancelar ventas de tu sucursal asignada.'
        );
      }
      if (sale.status === 'cancelada') {
        throw new HttpError(409, 'Esta venta ya fue cancelada previamente.');
      }
      if (sale.status === 'devuelta' || sale.status === 'devuelta_parcial') {
        throw new HttpError(
          409,
          'No se puede cancelar una venta que ya tiene devoluciones registradas.'
        );
      }

      const [itemRows] = await conn.query('SELECT * FROM sale_items WHERE sale_id = ?', [saleId]);
      let totalUnits = 0;

      for (const item of itemRows) {
        totalUnits += Number(item.quantity || 0);
        if (!item.product_id) continue;

        const [invRows] = await conn.query(
          'SELECT quantity FROM branch_inventory WHERE product_id = ? AND branch_id = ? FOR UPDATE',
          [item.product_id, sale.branch_id]
        );
        const currentQty = invRows.length > 0 ? Number(invRows[0].quantity) : 0;
        await conn.query(
          `INSERT INTO branch_inventory (product_id, branch_id, quantity)
           VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE quantity = VALUES(quantity), updated_at = CURRENT_TIMESTAMP(3)`,
          [item.product_id, sale.branch_id, currentQty + Number(item.quantity || 0)]
        );
      }

      await conn.query(
        `UPDATE sales SET
          status = 'cancelada',
          cancelled_at = CURRENT_TIMESTAMP(3),
          cancelled_by_uid = ?,
          cancelled_by_name = ?,
          cancellation_reason = ?,
          updated_at = CURRENT_TIMESTAMP(3)
        WHERE id = ?`,
        [actor.id, truncateStr(actor.nombreCompleto, 120), reason, saleId]
      );

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: sale.branch_id,
        branchName: sale.branch_name,
        actionType: 'VENTA_CANCELADA',
        description: `Venta folio ${sale.folio} cancelada (${formatCurrency(sale.total)}, ${totalUnits} u. devueltas a ${sale.branch_name}). Motivo: ${reason}`,
      });
    });

    res.status(204).end();
  })
);

// -----------------------------------------------------------------------------
// 9b. Devoluciones de Ventas (/api/sale-returns y /api/sales/:id/returns)
// -----------------------------------------------------------------------------
app.get(
  '/api/sale-returns',
  requireAuth,
  asyncHandler(async (req, res) => {
    const branchId = req.query.branchId ? String(req.query.branchId) : null;
    const saleId = req.query.saleId ? String(req.query.saleId) : null;
    const limitCount = Math.min(5000, Math.max(1, Number(req.query.limit || 250)));

    const conditions = [];
    const params = [];
    if (saleId) {
      conditions.push('sale_id = ?');
      params.push(saleId);
    } else if (branchId) {
      conditions.push('branch_id = ?');
      params.push(branchId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const [returnRows] = await pool.query(
      `SELECT * FROM sale_returns ${whereClause} ORDER BY created_at DESC LIMIT ?`,
      [...params, limitCount]
    );
    if (returnRows.length === 0) {
      res.json([]);
      return;
    }

    const returnIds = returnRows.map((r) => r.id);
    const placeholders = returnIds.map(() => '?').join(',');
    const [itemRows] = await pool.query(
      `SELECT * FROM sale_return_items WHERE return_id IN (${placeholders}) ORDER BY id ASC`,
      returnIds
    );

    const itemsByReturn = new Map();
    for (const r of itemRows) {
      let arr = itemsByReturn.get(r.return_id);
      if (!arr) {
        arr = [];
        itemsByReturn.set(r.return_id, arr);
      }
      arr.push(mapSaleReturnItemRow(r));
    }

    res.json(returnRows.map((row) => mapSaleReturnRow(row, itemsByReturn.get(row.id) || [])));
  })
);

app.post(
  '/api/sales/:id/returns',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUserRecord = await getAuthenticatedUserRecord(req);
    const saleId = req.params.id;
    const { refundMethod = 'Efectivo', reason = '', items = [] } = req.body || {};
    const rawRequestedRefund = req.body?.totalRefund ?? req.body?.total_refund;
    const actor = resolveAuthenticatedActor(authUserRecord, resolveActor(req, req.body?.actor));
    const cleanReason = truncateStr(reason, 300);

    if (!cleanReason) {
      throw new HttpError(400, 'El motivo de la devolución es obligatorio.');
    }
    if (!['Efectivo', 'Tarjeta', 'Transferencia'].includes(refundMethod)) {
      throw new HttpError(400, 'Método de reembolso inválido.');
    }
    if (!Array.isArray(items) || items.length === 0) {
      throw new HttpError(400, 'Debes seleccionar al menos un artículo para devolver.');
    }

    const createdReturn = await withTransaction(async (conn) => {
      const [saleRows] = await conn.query('SELECT * FROM sales WHERE id = ? FOR UPDATE', [
        saleId,
      ]);
      if (saleRows.length === 0) throw new HttpError(404, 'La venta seleccionada ya no existe.');
      const sale = saleRows[0];
      if (authUserRecord.rol !== 'admin' && sale.branch_id !== authUserRecord.sucursal_asignada) {
        throw new HttpError(
          403,
          'Acceso denegado. Solo puedes registrar devoluciones en tu sucursal asignada.'
        );
      }
      if (sale.status === 'cancelada') {
        throw new HttpError(409, 'No se puede devolver una venta que ya fue cancelada.');
      }
      if (sale.status === 'devuelta') {
        throw new HttpError(409, 'Esta venta ya fue devuelta en su totalidad.');
      }

      await assertOpenCashShiftInTx(conn, sale.branch_id, authUserRecord.id);

      const [saleItemRows] = await conn.query(
        'SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id ASC FOR UPDATE',
        [saleId]
      );
      if (saleItemRows.length === 0) {
        throw new HttpError(400, 'La venta no contiene artículos registrados.');
      }

      const [priorReturnRows] = await conn.query(
        'SELECT id, total_refund, items_subtotal, retained_amount FROM sale_returns WHERE sale_id = ? FOR UPDATE',
        [saleId]
      );

      let priorReturnItemRows = [];
      if (priorReturnRows.length > 0) {
        const retIds = priorReturnRows.map((r) => r.id);
        const ph = retIds.map(() => '?').join(',');
        const [riRows] = await conn.query(
          `SELECT * FROM sale_return_items WHERE return_id IN (${ph})`,
          retIds
        );
        priorReturnItemRows = riRows;
      }

      const returnedQtyByIndex = new Map();
      for (let i = 0; i < saleItemRows.length; i++) {
        returnedQtyByIndex.set(i, 0);
      }
      for (const ri of priorReturnItemRows) {
        let matchedIdx = -1;
        if (ri.sale_item_id !== null && ri.sale_item_id !== undefined) {
          matchedIdx = saleItemRows.findIndex((si) => String(si.id) === String(ri.sale_item_id));
        }
        if (matchedIdx < 0 && Number.isInteger(ri.item_index) && ri.item_index >= 0 && ri.item_index < saleItemRows.length) {
          matchedIdx = ri.item_index;
        }
        if (matchedIdx < 0 && ri.product_id) {
          matchedIdx = saleItemRows.findIndex((si) => si.product_id === ri.product_id);
        }
        if (matchedIdx >= 0) {
          returnedQtyByIndex.set(
            matchedIdx,
            (returnedQtyByIndex.get(matchedIdx) || 0) + Number(ri.quantity || 0)
          );
        }
      }

      const saleSubtotal = Number(sale.subtotal || 0);
      const saleTotal = Number(sale.total || 0);
      const discountRatio =
        Number(sale.discount_amount || 0) > 0 && saleSubtotal > 0 ? saleTotal / saleSubtotal : 1;

      const requestedQtyByIndex = new Map();
      for (const reqItem of items) {
        const qty = Math.floor(Number(reqItem.quantity) || 0);
        if (qty <= 0) continue;

        let idx = -1;
        if (reqItem.saleItemId !== undefined && reqItem.saleItemId !== null) {
          idx = saleItemRows.findIndex((si) => String(si.id) === String(reqItem.saleItemId));
        }
        if (
          idx < 0 &&
          typeof reqItem.itemIndex === 'number' &&
          reqItem.itemIndex >= 0 &&
          reqItem.itemIndex < saleItemRows.length
        ) {
          idx = reqItem.itemIndex;
        }
        if (idx < 0 && reqItem.productId) {
          idx = saleItemRows.findIndex((si) => si.product_id === reqItem.productId);
        }
        if (idx < 0) {
          throw new HttpError(400, 'Uno de los artículos a devolver no pertenece a la venta.');
        }
        requestedQtyByIndex.set(idx, (requestedQtyByIndex.get(idx) || 0) + qty);
      }

      if (requestedQtyByIndex.size === 0) {
        throw new HttpError(400, 'Debes indicar al menos 1 unidad para devolver.');
      }

      const validatedReturnItems = [];
      let rawRefundSum = 0;

      for (const [idx, qty] of requestedQtyByIndex.entries()) {
        const si = saleItemRows[idx];
        const alreadyReturned = returnedQtyByIndex.get(idx) || 0;
        const maxReturnable = Math.max(0, Number(si.quantity) - alreadyReturned);
        if (qty > maxReturnable) {
          throw new HttpError(
            409,
            `Cantidad inválida para "${si.name}": solo quedan ${maxReturnable} unidad(es) disponibles para devolución.`
          );
        }

        const effectiveUnitPrice = Number((Number(si.unit_price || 0) * discountRatio).toFixed(2));
        const lineTotal = Number((effectiveUnitPrice * qty).toFixed(2));
        rawRefundSum += lineTotal;

        validatedReturnItems.push({
          saleItemId: si.id,
          itemIndex: idx,
          productId: si.product_id || '',
          sku: si.sku,
          name: si.name,
          size: si.size,
          color: si.color,
          unitPrice: effectiveUnitPrice,
          quantity: qty,
          lineTotal,
        });
      }

      let allItemsReturned = true;
      for (let i = 0; i < saleItemRows.length; i++) {
        const si = saleItemRows[i];
        const nextReturned = (returnedQtyByIndex.get(i) || 0) + (requestedQtyByIndex.get(i) || 0);
        if (nextReturned < Number(si.quantity)) {
          allItemsReturned = false;
          break;
        }
      }

      const alreadyRefundedTotal = priorReturnRows.reduce(
        (sum, r) => sum + Number(r.total_refund || 0),
        0
      );
      const priorRetainedTotal = priorReturnRows.reduce(
        (sum, r) => sum + Math.max(0, Number(r.retained_amount || 0)),
        0
      );
      const maxRemainingRefund = Number(Math.max(0, saleTotal - alreadyRefundedTotal).toFixed(2));
      const netRemainingValue = Number(
        Math.max(0, saleTotal - alreadyRefundedTotal - priorRetainedTotal).toFixed(2)
      );
      const rawSumRounded = Number(rawRefundSum.toFixed(2));
      const itemsSubtotal = allItemsReturned
        ? Math.min(maxRemainingRefund, netRemainingValue > 0 ? netRemainingValue : rawSumRounded)
        : Math.min(maxRemainingRefund, rawSumRounded);

      if (itemsSubtotal <= 0) {
        throw new HttpError(400, 'El subtotal de los artículos a devolver debe ser mayor a $0.00.');
      }

      let totalRefund = itemsSubtotal;
      if (
        rawRequestedRefund !== undefined &&
        rawRequestedRefund !== null &&
        rawRequestedRefund !== ''
      ) {
        const parsedRefund = Number(rawRequestedRefund);
        if (!Number.isFinite(parsedRefund)) {
          throw new HttpError(400, 'El monto a reembolsar es inválido.');
        }
        const roundedRefund = Number(parsedRefund.toFixed(2));
        if (roundedRefund <= 0) {
          throw new HttpError(400, 'El monto a reembolsar debe ser mayor a $0.00.');
        }
        if (roundedRefund > itemsSubtotal + 0.009) {
          throw new HttpError(
            400,
            `El monto a reembolsar (${formatCurrency(roundedRefund)}) no puede ser mayor al subtotal de los artículos devueltos (${formatCurrency(itemsSubtotal)}).`
          );
        }
        totalRefund = Math.min(itemsSubtotal, roundedRefund);
      }

      if (totalRefund <= 0) {
        throw new HttpError(400, 'El importe calculado a reembolsar debe ser mayor a $0.00.');
      }
      const retainedAmount = Number(Math.max(0, itemsSubtotal - totalRefund).toFixed(2));

      const counterKey = `return_${sale.branch_id}`;
      const [counterRows] = await conn.query(
        'SELECT last_sequence FROM folio_counters WHERE counter_key = ? FOR UPDATE',
        [counterKey]
      );
      const nextSequence = (Number(counterRows[0]?.last_sequence) || 0) + 1;
      const returnFolio = formatSaleReturnFolio(sale.branch_id, nextSequence);

      await conn.query(
        `INSERT INTO folio_counters (counter_key, branch_id, last_sequence)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE last_sequence = VALUES(last_sequence), updated_at = CURRENT_TIMESTAMP(3)`,
        [counterKey, sale.branch_id, nextSequence]
      );

      // Reintegrar 100% de las unidades físicas en la sucursal de la venta
      for (const item of validatedReturnItems) {
        if (!item.productId) continue;
        const [invRows] = await conn.query(
          'SELECT quantity FROM branch_inventory WHERE product_id = ? AND branch_id = ? FOR UPDATE',
          [item.productId, sale.branch_id]
        );
        const currentQty = invRows.length > 0 ? Number(invRows[0].quantity) : 0;
        await conn.query(
          `INSERT INTO branch_inventory (product_id, branch_id, quantity)
           VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE quantity = VALUES(quantity), updated_at = CURRENT_TIMESTAMP(3)`,
          [item.productId, sale.branch_id, currentQty + item.quantity]
        );
      }

      const returnId = generateId('dev');
      await conn.query(
        `INSERT INTO sale_returns (
          id, folio, sale_id, sale_folio, branch_id, branch_name,
          processed_by_uid, processed_by_name, processed_by_usuario,
          refund_method, items_subtotal, retained_amount, total_refund, reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          returnId,
          returnFolio,
          sale.id,
          sale.folio,
          sale.branch_id,
          sale.branch_name,
          actor.id,
          truncateStr(actor.nombreCompleto, 120),
          truncateStr(actor.usuario, 64),
          refundMethod,
          itemsSubtotal,
          retainedAmount,
          totalRefund,
          cleanReason,
        ]
      );

      for (const item of validatedReturnItems) {
        await conn.query(
          `INSERT INTO sale_return_items (
            return_id, sale_item_id, item_index, product_id, sku, name, size, color, unit_price, quantity, line_total
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            returnId,
            item.saleItemId || null,
            item.itemIndex,
            item.productId || null,
            item.sku,
            item.name,
            item.size,
            item.color,
            item.unitPrice,
            item.quantity,
            item.lineTotal,
          ]
        );
      }

      const nextStatus = allItemsReturned ? 'devuelta' : 'devuelta_parcial';
      await conn.query(
        `UPDATE sales SET status = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?`,
        [nextStatus, sale.id]
      );

      const totalUnits = validatedReturnItems.reduce((sum, it) => sum + it.quantity, 0);
      const retentionNote =
        retainedAmount > 0
          ? `, retención/penalización: ${formatCurrency(retainedAmount)} sobre ${formatCurrency(itemsSubtotal)}`
          : '';
      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: sale.branch_id,
        branchName: sale.branch_name,
        actionType: 'DEVOLUCION_VENTA',
        description: `Devolución ${returnFolio} sobre ticket ${sale.folio} por ${formatCurrency(totalRefund)} (${totalUnits} u. reintegradas a ${sale.branch_name}, reembolso: ${refundMethod}${retentionNote}). Motivo: ${cleanReason}`,
      });

      const [retRows] = await conn.query('SELECT * FROM sale_returns WHERE id = ?', [returnId]);
      const [retItemRows] = await conn.query(
        'SELECT * FROM sale_return_items WHERE return_id = ? ORDER BY id ASC',
        [returnId]
      );
      return mapSaleReturnRow(retRows[0], retItemRows.map(mapSaleReturnItemRow));
    });

    res.status(201).json(createdReturn);
  })
);

// -----------------------------------------------------------------------------
// 10. Apartados y Abonos Libres con Transacción SQL (/api/layaways)
// -----------------------------------------------------------------------------
app.get(
  '/api/layaways',
  requireAuth,
  asyncHandler(async (req, res) => {
    const branchId = req.query.branchId ? String(req.query.branchId) : null;
    const customerId = req.query.customerId ? String(req.query.customerId) : null;
    const limitCount = Math.min(5000, Math.max(1, Number(req.query.limit || 300)));

    const conditions = [];
    const params = [];
    if (customerId) {
      conditions.push('customer_id = ?');
      params.push(customerId);
    } else if (branchId) {
      conditions.push('branch_id = ?');
      params.push(branchId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const [layawayRows] = await pool.query(
      `SELECT * FROM layaways ${whereClause} ORDER BY created_at DESC LIMIT ?`,
      [...params, limitCount]
    );
    if (layawayRows.length === 0) {
      res.json([]);
      return;
    }

    const ids = layawayRows.map((l) => l.id);
    const placeholders = ids.map(() => '?').join(',');
    const [itemRows] = await pool.query(
      `SELECT * FROM layaway_items WHERE layaway_id IN (${placeholders}) ORDER BY id ASC`,
      ids
    );

    const itemsByLayaway = new Map();
    for (const r of itemRows) {
      let arr = itemsByLayaway.get(r.layaway_id);
      if (!arr) {
        arr = [];
        itemsByLayaway.set(r.layaway_id, arr);
      }
      arr.push(mapSaleItemRow(r));
    }

    res.json(layawayRows.map((row) => mapLayawayRow(row, itemsByLayaway.get(row.id) || [])));
  })
);

app.get(
  '/api/layaways/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query('SELECT * FROM layaways WHERE id = ? LIMIT 1', [
      req.params.id,
    ]);
    if (rows.length === 0) throw new HttpError(404, 'Apartado no encontrado.');
    const [itemRows] = await pool.query(
      'SELECT * FROM layaway_items WHERE layaway_id = ? ORDER BY id ASC',
      [req.params.id]
    );
    res.json(mapLayawayRow(rows[0], itemRows.map(mapSaleItemRow)));
  })
);

app.get(
  '/api/layaway-payments',
  requireAuth,
  asyncHandler(async (req, res) => {
    const layawayId = req.query.layawayId ? String(req.query.layawayId) : null;
    const branchId = req.query.branchId ? String(req.query.branchId) : null;
    const limitCount = Math.min(5000, Math.max(1, Number(req.query.limit || 100)));

    const conditions = [];
    const params = [];
    if (layawayId) {
      conditions.push('layaway_id = ?');
      params.push(layawayId);
    } else if (branchId) {
      conditions.push('branch_id = ?');
      params.push(branchId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const [rows] = await pool.query(
      `SELECT * FROM layaway_payments ${whereClause} ORDER BY created_at DESC LIMIT ?`,
      [...params, limitCount]
    );
    res.json(rows.map(mapLayawayPaymentRow));
  })
);

app.post(
  '/api/layaways',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUserRecord = await getAuthenticatedUserRecord(req);
    const {
      branchId,
      branchName,
      customer,
      items = [],
      appliedPromotionId = null,
      initialDeposit = 0,
      paymentMethod = 'Efectivo',
      cashReceived = 0,
      changeGiven = 0,
      reference = '',
      notes = '',
    } = req.body || {};
    const actor = resolveAuthenticatedActor(authUserRecord, resolveActor(req, req.body?.actor));

    if (!branchId || !customer?.id || !Array.isArray(items) || items.length === 0) {
      throw new HttpError(400, 'El apartado requiere sucursal, cliente y al menos un producto.');
    }

    if (authUserRecord.rol !== 'admin' && branchId !== authUserRecord.sucursal_asignada) {
      throw new HttpError(
        403,
        'Acceso denegado. Solo puedes registrar apartados en tu sucursal asignada.'
      );
    }

    const result = await withTransaction(async (conn) => {
      await assertOpenCashShiftInTx(conn, branchId, authUserRecord.id);

      const counterKey = `layaway_${branchId}`;
      const [counterRows] = await conn.query(
        'SELECT last_sequence FROM folio_counters WHERE counter_key = ? FOR UPDATE',
        [counterKey]
      );
      const nextSequence = (Number(counterRows[0]?.last_sequence) || 0) + 1;
      const generatedFolio = formatLayawayFolio(branchId, nextSequence);

      await conn.query(
        `INSERT INTO folio_counters (counter_key, branch_id, last_sequence)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE last_sequence = VALUES(last_sequence), updated_at = CURRENT_TIMESTAMP(3)`,
        [counterKey, branchId, nextSequence]
      );

      let activePromo = null;
      if (appliedPromotionId) {
        const [promoRows] = await conn.query('SELECT * FROM promotions WHERE id = ? LIMIT 1', [
          String(appliedPromotionId),
        ]);
        if (
          promoRows.length > 0 &&
          Boolean(promoRows[0].active) &&
          (!promoRows[0].branch_id || promoRows[0].branch_id === branchId)
        ) {
          activePromo = promoRows[0];
        }
      }

      const validatedItems = [];
      for (const line of items) {
        const qty = Math.floor(Number(line.quantity) || 0);
        if (qty <= 0) throw new HttpError(400, 'Cantidad inválida en el apartado.');

        const [prodRows] = await conn.query(
          'SELECT id, sku, name, size, color, price, active FROM products WHERE id = ? FOR UPDATE',
          [line.productId]
        );
        if (prodRows.length === 0) {
          throw new HttpError(
            404,
            `El producto "${line.productName || line.productId}" ya no existe en el catálogo.`
          );
        }
        const prod = prodRows[0];
        if (prod.active !== undefined && !Boolean(prod.active)) {
          throw new HttpError(
            409,
            `El producto "${prod.name}" está archivado/descontinuado y no está disponible para apartado.`
          );
        }

        const [invRows] = await conn.query(
          'SELECT quantity FROM branch_inventory WHERE product_id = ? AND branch_id = ? FOR UPDATE',
          [line.productId, branchId]
        );
        const avail = invRows.length > 0 ? Number(invRows[0].quantity) : 0;
        if (avail < qty) {
          throw new HttpError(
            409,
            `Stock insuficiente para "${prod.name}" en ${branchName}. Disponible: ${avail}, solicitado: ${qty}.`
          );
        }

        await conn.query(
          `INSERT INTO branch_inventory (product_id, branch_id, quantity)
           VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE quantity = VALUES(quantity), updated_at = CURRENT_TIMESTAMP(3)`,
          [line.productId, branchId, avail - qty]
        );

        const isPromo = Boolean(line.isPromo);
        const promotionId = line.promotionId ? truncateStr(line.promotionId, 64) : null;
        const originalPrice = Number(prod.price || 0);
        const unitPrice = isPromo ? 0 : originalPrice;
        validatedItems.push({
          productId: prod.id,
          sku: prod.sku,
          name: prod.name,
          size: prod.size,
          color: prod.color,
          unitPrice,
          originalPrice,
          isPromo,
          promotionId,
          quantity: qty,
          lineTotal: isPromo ? 0 : Number((unitPrice * qty).toFixed(2)),
        });
      }

      if (
        activePromo &&
        activePromo.benefit_type === 'package_price' &&
        activePromo.package_price !== null &&
        activePromo.package_price !== undefined
      ) {
        const targetSum = Math.max(0, Number(Number(activePromo.package_price).toFixed(2)));
        const promoPaidIndices = validatedItems
          .map((it, idx) => (!it.isPromo && it.promotionId === activePromo.id ? idx : -1))
          .filter((idx) => idx >= 0);
        const regularPaidSum = promoPaidIndices.reduce(
          (sum, idx) => sum + validatedItems[idx].lineTotal,
          0
        );
        if (promoPaidIndices.length > 0 && regularPaidSum > targetSum) {
          const ratio = targetSum / regularPaidSum;
          for (const idx of promoPaidIndices) {
            const newLineTotal = Number((validatedItems[idx].lineTotal * ratio).toFixed(2));
            validatedItems[idx].lineTotal = newLineTotal;
            validatedItems[idx].unitPrice = Number(
              (newLineTotal / validatedItems[idx].quantity).toFixed(2)
            );
          }
          const scaledSum = promoPaidIndices.reduce(
            (sum, idx) => sum + validatedItems[idx].lineTotal,
            0
          );
          const diff = Number((targetSum - scaledSum).toFixed(2));
          if (diff !== 0) {
            const firstIdx = promoPaidIndices[0];
            validatedItems[firstIdx].lineTotal = Math.max(
              0,
              Number((validatedItems[firstIdx].lineTotal + diff).toFixed(2))
            );
            validatedItems[firstIdx].unitPrice = Number(
              (validatedItems[firstIdx].lineTotal / validatedItems[firstIdx].quantity).toFixed(2)
            );
          }
        }
      }

      const freshTotal = Number(
        validatedItems.reduce((sum, it) => sum + it.lineTotal, 0).toFixed(2)
      );
      const deposit = Number(initialDeposit || 0);
      if (deposit > freshTotal) {
        throw new HttpError(400, 'El anticipo supera el total actualizado de las prendas.');
      }

      const remainingRaw = Number(Math.max(0, freshTotal - deposit).toFixed(2));
      const isSettled = remainingRaw <= 0.009;
      const finalRemaining = isSettled ? 0 : remainingRaw;
      const finalPaid = isSettled ? freshTotal : deposit;

      const layawayId = generateId('apt');
      await conn.query(
        `INSERT INTO layaways (
          id, folio, branch_id, branch_name, customer_id, customer_name, customer_phone,
          seller_uid, seller_name, seller_usuario, total, total_paid, remaining_balance,
          status, notes, settled_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          layawayId,
          generatedFolio,
          branchId,
          truncateStr(branchName, 80),
          customer.id,
          truncateStr(customer.nombreCompleto, 120),
          truncateStr(customer.telefono || '', 32),
          actor.id,
          truncateStr(actor.nombreCompleto, 120),
          truncateStr(actor.usuario, 64),
          freshTotal,
          finalPaid,
          finalRemaining,
          isSettled ? 'liquidado' : 'activo',
          truncateStr(notes, 400),
          isSettled ? new Date() : null,
        ]
      );

      for (const item of validatedItems) {
        await conn.query(
          `INSERT INTO layaway_items (
            layaway_id, product_id, sku, name, size, color, unit_price, original_price, is_promo, promotion_id, quantity, line_total
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            layawayId,
            item.productId,
            item.sku,
            item.name,
            item.size,
            item.color,
            item.unitPrice,
            item.originalPrice,
            item.isPromo ? 1 : 0,
            item.promotionId || null,
            item.quantity,
            item.lineTotal,
          ]
        );
      }

      let receipt = null;
      if (finalPaid > 0) {
        const paymentId = generateId('abn');
        const receiptFolio = `AB-${getBranchFolioPrefix(branchId)}-${String(nextSequence).padStart(4, '0')}-01`;
        const finalCash = paymentMethod === 'Efectivo' ? Number(Number(cashReceived).toFixed(2)) : finalPaid;
        const finalChange = paymentMethod === 'Efectivo' ? Number(changeGiven || 0) : 0;
        const cleanRef = paymentMethod === 'Efectivo' ? '' : truncateStr(reference, 64);

        await conn.query(
          `INSERT INTO layaway_payments (
            id, receipt_folio, layaway_id, layaway_folio, branch_id, branch_name,
            customer_id, customer_name, seller_uid, seller_name, seller_usuario,
            amount, payment_method, cash_received, change_given, reference,
            balance_before, balance_after, is_initial_deposit
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE)`,
          [
            paymentId,
            receiptFolio,
            layawayId,
            generatedFolio,
            branchId,
            truncateStr(branchName, 80),
            customer.id,
            truncateStr(customer.nombreCompleto, 120),
            actor.id,
            truncateStr(actor.nombreCompleto, 120),
            truncateStr(actor.usuario, 64),
            finalPaid,
            paymentMethod,
            finalCash,
            finalChange,
            cleanRef,
            freshTotal,
            finalRemaining,
          ]
        );

        const [payRows] = await conn.query('SELECT * FROM layaway_payments WHERE id = ?', [
          paymentId,
        ]);
        receipt = mapLayawayPaymentRow(payRows[0]);
      }

      const units = validatedItems.reduce((s, it) => s + it.quantity, 0);
      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId,
        branchName,
        actionType: 'APARTADO_CREADO',
        description: `Nuevo apartado ${generatedFolio} para ${customer.nombreCompleto} (${units} u., Total: ${formatCurrency(freshTotal)}, Anticipo: ${formatCurrency(finalPaid)} en ${finalPaid > 0 ? paymentMethod : 'Sin anticipo'}).`,
      });

      return { folio: generatedFolio, receipt };
    });

    res.status(201).json(result);
  })
);

app.post(
  '/api/layaways/:id/payments',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUserRecord = await getAuthenticatedUserRecord(req);
    const layawayId = req.params.id;
    const {
      amount,
      paymentMethod = 'Efectivo',
      cashReceived = 0,
      changeGiven = 0,
      reference = '',
    } = req.body || {};
    const actor = resolveAuthenticatedActor(authUserRecord, resolveActor(req, req.body?.actor));
    const payAmount = Number(amount || 0);
    if (payAmount <= 0) throw new HttpError(400, 'El monto del abono debe ser mayor a cero.');

    const cleanRef = paymentMethod === 'Efectivo' ? '' : truncateStr(reference, 64);

    const result = await withTransaction(async (conn) => {
      const [rows] = await conn.query('SELECT * FROM layaways WHERE id = ? FOR UPDATE', [
        layawayId,
      ]);
      if (rows.length === 0) throw new HttpError(404, 'El apartado ya no existe.');
      const fresh = rows[0];

      if (authUserRecord.rol !== 'admin' && fresh.branch_id !== authUserRecord.sucursal_asignada) {
        throw new HttpError(
          403,
          'Acceso denegado. Solo puedes registrar abonos en tu sucursal asignada.'
        );
      }

      if (fresh.status !== 'activo') {
        throw new HttpError(409, 'Este apartado ya no admite abonos porque no está activo.');
      }

      await assertOpenCashShiftInTx(conn, fresh.branch_id, authUserRecord.id);

      const currentRemaining = Number(fresh.remaining_balance || 0);
      if (payAmount > currentRemaining + 0.001) {
        throw new HttpError(
          400,
          `El saldo pendiente actualizado es ${formatCurrency(currentRemaining)}.`
        );
      }

      const nextRemainingRaw = Number((currentRemaining - payAmount).toFixed(2));
      const isSettled = nextRemainingRaw <= 0.009;
      const nextRemaining = isSettled ? 0 : nextRemainingRaw;
      const nextTotalPaid = isSettled
        ? Number(fresh.total)
        : Number((Number(fresh.total_paid || 0) + payAmount).toFixed(2));

      await conn.query(
        `UPDATE layaways SET
          total_paid = ?,
          remaining_balance = ?,
          status = ?,
          settled_at = CASE WHEN ? THEN CURRENT_TIMESTAMP(3) ELSE settled_at END,
          updated_at = CURRENT_TIMESTAMP(3)
        WHERE id = ?`,
        [nextTotalPaid, nextRemaining, isSettled ? 'liquidado' : 'activo', isSettled, layawayId]
      );

      const paymentId = generateId('abn');
      const suffix = String(Math.floor(Date.now() % 10000)).padStart(4, '0');
      const receiptFolio = `AB-${String(fresh.folio).replace(/^APT-/, '')}-${suffix}`;
      const finalCash = paymentMethod === 'Efectivo' ? Number(Number(cashReceived).toFixed(2)) : payAmount;
      const finalChange = paymentMethod === 'Efectivo' ? Number(changeGiven || 0) : 0;

      await conn.query(
        `INSERT INTO layaway_payments (
          id, receipt_folio, layaway_id, layaway_folio, branch_id, branch_name,
          customer_id, customer_name, seller_uid, seller_name, seller_usuario,
          amount, payment_method, cash_received, change_given, reference,
          balance_before, balance_after, is_initial_deposit
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE)`,
        [
          paymentId,
          receiptFolio,
          fresh.id,
          fresh.folio,
          fresh.branch_id,
          fresh.branch_name,
          fresh.customer_id,
          fresh.customer_name,
          actor.id,
          truncateStr(actor.nombreCompleto, 120),
          truncateStr(actor.usuario, 64),
          payAmount,
          paymentMethod,
          finalCash,
          finalChange,
          cleanRef,
          currentRemaining,
          nextRemaining,
        ]
      );

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: fresh.branch_id,
        branchName: fresh.branch_name,
        actionType: isSettled ? 'APARTADO_LIQUIDADO' : 'ABONO_APARTADO',
        description: isSettled
          ? `Abono final de ${formatCurrency(payAmount)} (${paymentMethod}${cleanRef ? `, ref: ${cleanRef}` : ''}) en ${fresh.folio} de ${fresh.customer_name}. Apartado LIQUIDADO.`
          : `Abono de ${formatCurrency(payAmount)} (${paymentMethod}${cleanRef ? `, ref: ${cleanRef}` : ''}) en ${fresh.folio} de ${fresh.customer_name}. Saldo restante: ${formatCurrency(nextRemaining)}.`,
      });

      const [payRows] = await conn.query('SELECT * FROM layaway_payments WHERE id = ?', [
        paymentId,
      ]);
      return { receipt: mapLayawayPaymentRow(payRows[0]), settled: isSettled };
    });

    res.status(201).json(result);
  })
);

app.post(
  '/api/layaways/:id/deliver',
  requireAuth,
  asyncHandler(async (req, res) => {
    const layawayId = req.params.id;
    const actor = resolveActor(req, req.body?.actor);

    await withTransaction(async (conn) => {
      const [rows] = await conn.query('SELECT * FROM layaways WHERE id = ? FOR UPDATE', [
        layawayId,
      ]);
      if (rows.length === 0) throw new HttpError(404, 'Apartado no encontrado.');
      const fresh = rows[0];

      await conn.query(
        `UPDATE layaways SET
          status = 'entregado',
          delivered_at = CURRENT_TIMESTAMP(3),
          delivered_by_uid = ?,
          delivered_by_name = ?,
          updated_at = CURRENT_TIMESTAMP(3)
        WHERE id = ?`,
        [actor.id, truncateStr(actor.nombreCompleto, 120), layawayId]
      );

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: fresh.branch_id,
        branchName: fresh.branch_name,
        actionType: 'APARTADO_ENTREGADO',
        description: `Entrega física completada del apartado ${fresh.folio} para ${fresh.customer_name}.`,
      });
    });

    res.status(204).end();
  })
);

app.post(
  '/api/layaways/:id/cancel',
  requireAuth,
  asyncHandler(async (req, res) => {
    const layawayId = req.params.id;
    const reason = truncateStr(req.body?.reason || 'Cancelación operativa', 300);
    const actor = resolveActor(req, req.body?.actor);

    await withTransaction(async (conn) => {
      const [rows] = await conn.query('SELECT * FROM layaways WHERE id = ? FOR UPDATE', [
        layawayId,
      ]);
      if (rows.length === 0) throw new HttpError(404, 'El apartado ya no existe.');
      const fresh = rows[0];
      if (fresh.status === 'entregado' || fresh.status === 'cancelado') {
        throw new HttpError(409, 'Este apartado ya fue entregado o cancelado.');
      }

      const [itemRows] = await conn.query(
        'SELECT product_id, quantity FROM layaway_items WHERE layaway_id = ?',
        [layawayId]
      );

      for (const item of itemRows) {
        if (!item.product_id) continue;
        const [invRows] = await conn.query(
          'SELECT quantity FROM branch_inventory WHERE product_id = ? AND branch_id = ? FOR UPDATE',
          [item.product_id, fresh.branch_id]
        );
        const currentQty = invRows.length > 0 ? Number(invRows[0].quantity) : 0;
        await conn.query(
          `INSERT INTO branch_inventory (product_id, branch_id, quantity)
           VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE quantity = VALUES(quantity), updated_at = CURRENT_TIMESTAMP(3)`,
          [item.product_id, fresh.branch_id, currentQty + Number(item.quantity || 0)]
        );
      }

      await conn.query(
        `UPDATE layaways SET
          status = 'cancelado',
          cancelled_at = CURRENT_TIMESTAMP(3),
          cancelled_by_uid = ?,
          cancelled_by_name = ?,
          cancellation_reason = ?,
          updated_at = CURRENT_TIMESTAMP(3)
        WHERE id = ?`,
        [actor.id, truncateStr(actor.nombreCompleto, 120), reason, layawayId]
      );

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: fresh.branch_id,
        branchName: fresh.branch_name,
        actionType: 'APARTADO_CANCELADO',
        description: `Cancelación de apartado ${fresh.folio} (${fresh.customer_name}). Stock devuelto a ${fresh.branch_name}. Motivo: ${reason}.`,
      });
    });

    res.status(204).end();
  })
);

function roundCurrency2(val) {
  const num = Number(val || 0);
  return Number((Number.isFinite(num) ? num : 0).toFixed(2));
}

// Helper para exigir caja abierta individual del usuario dentro de transacciones críticas
async function assertOpenCashShiftInTx(conn, branchId, userId) {
  const [openRows] = await conn.query(
    "SELECT id FROM cash_closures WHERE branch_id = ? AND opened_by_uid = ? AND status = 'open' LIMIT 1 FOR UPDATE",
    [branchId, userId]
  );
  if (openRows.length === 0) {
    throw new HttpError(
      409,
      'No tienes una caja abierta en esta sucursal. Abre tu propio turno antes de registrar operaciones.'
    );
  }
  return openRows[0];
}

// Calcula el corte individual exacto de un turno únicamente con las operaciones del usuario que abrió la caja
async function computeCashShiftSummaryInDb(executor, shiftRow) {
  const openingFund = roundCurrency2(shiftRow.opening_fund || 0);
  const shiftOwnerUid = shiftRow.opened_by_uid || null;

  if (!shiftOwnerUid || !shiftRow.opened_at) {
    return {
      directSalesCount: 0,
      directSalesCash: 0,
      directSalesCard: 0,
      directSalesTransfer: 0,
      directSalesTotal: 0,
      layawayPaymentsCount: 0,
      layawayCash: 0,
      layawayCard: 0,
      layawayTransfer: 0,
      layawayTotal: 0,
      returnsCount: 0,
      returnsCash: 0,
      returnsCard: 0,
      returnsTransfer: 0,
      returnsTotal: 0,
      expectedCashTotal: openingFund,
      totalCard: 0,
      totalTransfer: 0,
      grandTotalIncome: 0,
    };
  }

  const [salesAggRows] = await executor.query(
    `SELECT
      COUNT(*) AS cnt,
      COALESCE(SUM(cash_amount), 0) AS cash_sum,
      COALESCE(SUM(card_amount), 0) AS card_sum,
      COALESCE(SUM(transfer_amount), 0) AS transfer_sum
    FROM sales
    WHERE branch_id = ?
      AND seller_uid = ?
      AND status <> 'cancelada'
      AND created_at >= ?`,
    [shiftRow.branch_id, shiftOwnerUid, shiftRow.opened_at]
  );

  const [layawayAggRows] = await executor.query(
    `SELECT
      COUNT(*) AS cnt,
      COALESCE(SUM(CASE WHEN payment_method = 'Efectivo' THEN amount ELSE 0 END), 0) AS cash_sum,
      COALESCE(SUM(CASE WHEN payment_method = 'Tarjeta' THEN amount ELSE 0 END), 0) AS card_sum,
      COALESCE(SUM(CASE WHEN payment_method = 'Transferencia' THEN amount ELSE 0 END), 0) AS transfer_sum
    FROM layaway_payments
    WHERE branch_id = ?
      AND seller_uid = ?
      AND created_at >= ?`,
    [shiftRow.branch_id, shiftOwnerUid, shiftRow.opened_at]
  );

  const [returnAggRows] = await executor.query(
    `SELECT
      COUNT(*) AS cnt,
      COALESCE(SUM(CASE WHEN refund_method = 'Efectivo' THEN total_refund ELSE 0 END), 0) AS cash_sum,
      COALESCE(SUM(CASE WHEN refund_method = 'Tarjeta' THEN total_refund ELSE 0 END), 0) AS card_sum,
      COALESCE(SUM(CASE WHEN refund_method = 'Transferencia' THEN total_refund ELSE 0 END), 0) AS transfer_sum
    FROM sale_returns
    WHERE branch_id = ?
      AND processed_by_uid = ?
      AND created_at >= ?`,
    [shiftRow.branch_id, shiftOwnerUid, shiftRow.opened_at]
  );

  const sAgg = salesAggRows[0] || {};
  const lAgg = layawayAggRows[0] || {};
  const rAgg = returnAggRows[0] || {};

  const directSalesCount = Number(sAgg.cnt || 0);
  const directSalesCash = roundCurrency2(sAgg.cash_sum);
  const directSalesCard = roundCurrency2(sAgg.card_sum);
  const directSalesTransfer = roundCurrency2(sAgg.transfer_sum);
  const directSalesTotal = roundCurrency2(directSalesCash + directSalesCard + directSalesTransfer);

  const layawayPaymentsCount = Number(lAgg.cnt || 0);
  const layawayCash = roundCurrency2(lAgg.cash_sum);
  const layawayCard = roundCurrency2(lAgg.card_sum);
  const layawayTransfer = roundCurrency2(lAgg.transfer_sum);
  const layawayTotal = roundCurrency2(layawayCash + layawayCard + layawayTransfer);

  const returnsCount = Number(rAgg.cnt || 0);
  const returnsCash = roundCurrency2(rAgg.cash_sum);
  const returnsCard = roundCurrency2(rAgg.card_sum);
  const returnsTransfer = roundCurrency2(rAgg.transfer_sum);
  const returnsTotal = roundCurrency2(returnsCash + returnsCard + returnsTransfer);

  const expectedCashTotal = roundCurrency2(
    openingFund + directSalesCash + layawayCash - returnsCash
  );
  const totalCard = roundCurrency2(directSalesCard + layawayCard - returnsCard);
  const totalTransfer = roundCurrency2(directSalesTransfer + layawayTransfer - returnsTransfer);
  const grandTotalIncome = roundCurrency2(directSalesTotal + layawayTotal - returnsTotal);

  return {
    directSalesCount,
    directSalesCash,
    directSalesCard,
    directSalesTransfer,
    directSalesTotal,
    layawayPaymentsCount,
    layawayCash,
    layawayCard,
    layawayTransfer,
    layawayTotal,
    returnsCount,
    returnsCash,
    returnsCard,
    returnsTransfer,
    returnsTotal,
    expectedCashTotal,
    totalCard,
    totalTransfer,
    grandTotalIncome,
  };
}

// -----------------------------------------------------------------------------
// 11. Cortes y Cierres de Caja (/api/cash-closures y alias /api/cash-registers)
// -----------------------------------------------------------------------------
const getCashClosuresHandler = asyncHandler(async (req, res) => {
  const authUserRecord = await getAuthenticatedUserRecord(req);
  const requestedBranchId =
    req.query.branchId && String(req.query.branchId) !== 'all'
      ? String(req.query.branchId)
      : null;

  if (authUserRecord.rol !== 'admin') {
    const assignedBranch = authUserRecord.sucursal_asignada;
    if (requestedBranchId && requestedBranchId !== assignedBranch) {
      res.json([]);
      return;
    }
    // Permite ver las cajas abiertas en su sucursal asignada (para detectar turnos activos y permitir relevo o caja paralela),
    // enriqueciendo totales únicamente para su propia caja abierta y ocultando totales de otros cajeros e historial cerrado.
    const [rows] = await pool.query(
      "SELECT * FROM cash_closures WHERE branch_id = ? AND status = 'open' ORDER BY opened_at DESC LIMIT 20",
      [assignedBranch]
    );
    const enriched = await Promise.all(
      rows.map(async (row) => {
        if (row.opened_by_uid === authUserRecord.id) {
          const liveSummary = await computeCashShiftSummaryInDb(pool, row);
          return mapCashClosureRow(row, liveSummary);
        }
        return mapCashClosureRow(row);
      })
    );
    res.json(enriched);
    return;
  }

  // Administrador: devuelve su propia caja abierta (si tiene), todas las cajas abiertas de todos los usuarios en cualquier sucursal, y el historial de cierres
  const whereClause = requestedBranchId ? "WHERE (status = 'open' OR branch_id = ?)" : '';
  const params = requestedBranchId ? [requestedBranchId] : [];
  const [rows] = await pool.query(
    `SELECT * FROM cash_closures ${whereClause} ORDER BY opened_at DESC LIMIT 150`,
    params
  );

  const enriched = await Promise.all(
    rows.map(async (row) => {
      if (row.status === 'open') {
        const liveSummary = await computeCashShiftSummaryInDb(pool, row);
        return mapCashClosureRow(row, liveSummary);
      }
      return mapCashClosureRow(row);
    })
  );
  res.json(enriched);
});

const getCashClosureByIdHandler = asyncHandler(async (req, res) => {
  const authUserRecord = await getAuthenticatedUserRecord(req);
  const [rows] = await pool.query('SELECT * FROM cash_closures WHERE id = ? LIMIT 1', [
    req.params.id,
  ]);
  if (rows.length === 0) throw new HttpError(404, 'Corte de caja no encontrado.');

  const row = rows[0];
  if (
    authUserRecord.rol !== 'admin' &&
    (row.status !== 'open' ||
      row.opened_by_uid !== authUserRecord.id ||
      row.branch_id !== authUserRecord.sucursal_asignada)
  ) {
    throw new HttpError(
      403,
      'Acceso denegado. Solo puedes consultar tu propia caja abierta actual.'
    );
  }

  const liveSummary =
    row.status === 'open' ? await computeCashShiftSummaryInDb(pool, row) : null;
  res.json(mapCashClosureRow(row, liveSummary));
});

const openCashClosureHandler = asyncHandler(async (req, res) => {
  const authUserRecord = await getAuthenticatedUserRecord(req);
  const { branchId, branchName, openingFund = 0 } = req.body || {};
  const actor = resolveAuthenticatedActor(authUserRecord, resolveActor(req, req.body?.actor));
  if (!branchId) throw new HttpError(400, 'La sucursal es obligatoria.');

  if (authUserRecord.rol !== 'admin' && branchId !== authUserRecord.sucursal_asignada) {
    throw new HttpError(
      403,
      'Acceso denegado. Solo puedes abrir tu caja en tu sucursal asignada.'
    );
  }

  const safeOpeningFund = Math.max(0, roundCurrency2(openingFund));
  const shiftId = generateId('caja');
  const folio = formatCashShiftFolio(branchId);

  await withTransaction(async (conn) => {
    const [existingOpen] = await conn.query(
      "SELECT id, folio FROM cash_closures WHERE branch_id = ? AND opened_by_uid = ? AND status = 'open' LIMIT 1 FOR UPDATE",
      [branchId, actor.id]
    );
    if (existingOpen.length > 0) {
      throw new HttpError(
        409,
        `Ya tienes una caja abierta (${existingOpen[0].folio}) en esta sucursal.`
      );
    }

    await conn.query(
      `INSERT INTO cash_closures (
        id, folio, branch_id, branch_name, status, opening_fund,
        opened_by_uid, opened_by_name, opened_by_usuario
      ) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
      [
        shiftId,
        folio,
        branchId,
        truncateStr(branchName || branchId, 80),
        safeOpeningFund,
        actor.id,
        truncateStr(actor.nombreCompleto, 120),
        truncateStr(actor.usuario, 64),
      ]
    );

    await insertAuditLog(conn, {
      userUid: actor.id,
      userName: actor.nombreCompleto,
      userUsuario: actor.usuario,
      branchId,
      branchName: branchName || branchId,
      actionType: 'APERTURA_CAJA',
      description: `Apertura de caja individual folio ${folio} de ${actor.nombreCompleto} (@${actor.usuario}) en ${branchName || branchId} con fondo inicial de ${formatCurrency(safeOpeningFund)}.`,
    });
  });

  res.status(201).json({ shiftId, folio });
});

const closeCashClosureHandler = asyncHandler(async (req, res) => {
  const authUserRecord = await getAuthenticatedUserRecord(req);
  const shiftId = req.params.id;
  const {
    shift,
    branchId,
    branchName,
    countedCash = 0,
    observations = '',
    closureMode = 'self',
  } = req.body || {};
  const actor = resolveAuthenticatedActor(authUserRecord, resolveActor(req, req.body?.actor));
  const countedNum = Math.max(0, roundCurrency2(countedCash));
  const normalizedMode =
    closureMode === 'handover' || closureMode === 'admin' ? closureMode : 'self';
  const rawObs = String(observations || '').trim();

  const closedShift = await withTransaction(async (conn) => {
    const [existing] = await conn.query('SELECT * FROM cash_closures WHERE id = ? FOR UPDATE', [
      shiftId,
    ]);
    if (existing.length === 0) throw new HttpError(404, 'Turno de caja no encontrado.');
    const row = existing[0];
    if (row.status !== 'open') {
      throw new HttpError(409, 'Este turno de caja ya fue cerrado previamente.');
    }

    const isOwner = Boolean(row.opened_by_uid && row.opened_by_uid === authUserRecord.id);

    if (authUserRecord.rol !== 'admin') {
      if (row.branch_id !== authUserRecord.sucursal_asignada) {
        throw new HttpError(
          403,
          'Acceso denegado. Solo puedes cerrar cajas dentro de tu sucursal asignada.'
        );
      }
      if (!isOwner) {
        const perms = parseUserPermissions(authUserRecord.permisos);
        if (
          normalizedMode !== 'handover' ||
          (!perms.performSales && !perms.manageLayaways)
        ) {
          throw new HttpError(
            403,
            'Acceso denegado. Solo puedes cerrar la caja de otro cajero mediante relevo de turno en tu sucursal.'
          );
        }
      }
    }

    const isAdminClosure =
      authUserRecord.rol === 'admin' &&
      (normalizedMode === 'admin' || (!isOwner && normalizedMode !== 'handover'));
    if (isAdminClosure && !rawObs) {
      throw new HttpError(400, 'Las observaciones del cierre administrativo son obligatorias.');
    }

    let finalObservations = rawObs;
    if (normalizedMode === 'handover' && !isOwner) {
      const handoverPrefix = `Cierre por relevo de turno realizado por ${actor.nombreCompleto} (@${actor.usuario})`;
      if (!rawObs) {
        finalObservations = handoverPrefix;
      } else if (!rawObs.toLowerCase().includes('relevo de turno')) {
        finalObservations = `${handoverPrefix} | ${rawObs}`;
      }
    }
    finalObservations = truncateStr(finalObservations, 500);

    // Cálculo autoritativo individual en servidor con las operaciones del dueño del turno
    const authoritativeSummary = await computeCashShiftSummaryInDb(conn, row);
    const rawDiff = roundCurrency2(countedNum - authoritativeSummary.expectedCashTotal);
    const diffNum = Math.abs(rawDiff) < 0.01 ? 0 : rawDiff;
    const diffLabel =
      diffNum === 0
        ? 'Cuadre exacto ($0.00)'
        : diffNum > 0
          ? `Sobrante de ${formatCurrency(diffNum)}`
          : `Faltante de ${formatCurrency(Math.abs(diffNum))}`;

    await conn.query(
      `UPDATE cash_closures SET
        status = 'closed',
        closed_by_uid = ?,
        closed_by_name = ?,
        closed_by_usuario = ?,
        closed_at = CURRENT_TIMESTAMP(3),
        direct_sales_count = ?,
        direct_sales_cash = ?,
        direct_sales_card = ?,
        direct_sales_transfer = ?,
        direct_sales_total = ?,
        layaway_payments_count = ?,
        layaway_cash = ?,
        layaway_card = ?,
        layaway_transfer = ?,
        layaway_total = ?,
        returns_count = ?,
        returns_cash = ?,
        returns_card = ?,
        returns_transfer = ?,
        returns_total = ?,
        expected_cash_total = ?,
        total_card = ?,
        total_transfer = ?,
        grand_total_income = ?,
        counted_cash = ?,
        difference = ?,
        observations = ?,
        updated_at = CURRENT_TIMESTAMP(3)
      WHERE id = ?`,
      [
        actor.id,
        truncateStr(actor.nombreCompleto, 120),
        truncateStr(actor.usuario, 64),
        authoritativeSummary.directSalesCount,
        authoritativeSummary.directSalesCash,
        authoritativeSummary.directSalesCard,
        authoritativeSummary.directSalesTransfer,
        authoritativeSummary.directSalesTotal,
        authoritativeSummary.layawayPaymentsCount,
        authoritativeSummary.layawayCash,
        authoritativeSummary.layawayCard,
        authoritativeSummary.layawayTransfer,
        authoritativeSummary.layawayTotal,
        authoritativeSummary.returnsCount,
        authoritativeSummary.returnsCash,
        authoritativeSummary.returnsCard,
        authoritativeSummary.returnsTransfer,
        authoritativeSummary.returnsTotal,
        authoritativeSummary.expectedCashTotal,
        authoritativeSummary.totalCard,
        authoritativeSummary.totalTransfer,
        authoritativeSummary.grandTotalIncome,
        countedNum,
        diffNum,
        finalObservations,
        shiftId,
      ]
    );

    const ownerNote = !isOwner
      ? normalizedMode === 'handover'
        ? ` (cierre por relevo de turno realizado por ${actor.nombreCompleto} sobre turno de ${row.opened_by_name})`
        : ` (cierre administrativo ejecutado por ${actor.nombreCompleto} sobre turno de ${row.opened_by_name})`
      : isAdminClosure
        ? ` (cierre administrativo ejecutado por ${actor.nombreCompleto})`
        : '';

    await insertAuditLog(conn, {
      userUid: actor.id,
      userName: actor.nombreCompleto,
      userUsuario: actor.usuario,
      branchId: row.branch_id || branchId,
      branchName: row.branch_name || branchName,
      actionType: 'CIERRE_CAJA',
      description: `Cierre de caja ${shift?.folio || row.folio} en ${row.branch_name || branchName}${ownerNote}. Esperado efectivo: ${formatCurrency(authoritativeSummary.expectedCashTotal)}, Contado: ${formatCurrency(countedNum)}, Resultado: ${diffLabel}. Ingresos del turno: ${formatCurrency(authoritativeSummary.grandTotalIncome)}.${finalObservations ? ` Obs: ${finalObservations}` : ''}`,
    });

    const [updatedRows] = await conn.query('SELECT * FROM cash_closures WHERE id = ?', [shiftId]);
    return mapCashClosureRow(updatedRows[0]);
  });

  res.json(closedShift);
});

app.get('/api/cash-closures', requireAuth, getCashClosuresHandler);
app.get('/api/cash-registers', requireAuth, getCashClosuresHandler);
app.get('/api/cash-closures/:id', requireAuth, getCashClosureByIdHandler);
app.get('/api/cash-registers/:id', requireAuth, getCashClosureByIdHandler);
app.post('/api/cash-closures/open', requireAuth, openCashClosureHandler);
app.post('/api/cash-registers/open', requireAuth, openCashClosureHandler);
app.post('/api/cash-closures/:id/close', requireAuth, closeCashClosureHandler);
app.post('/api/cash-registers/:id/close', requireAuth, closeCashClosureHandler);

app.delete(
  '/api/cash-closures/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUserRecord = await getAuthenticatedUserRecord(req);
    assertAdminUserRecord(
      authUserRecord,
      'Acceso denegado. Solo administradores pueden eliminar registros de cierre de caja.'
    );
    await pool.query('DELETE FROM cash_closures WHERE id = ?', [req.params.id]);
    res.status(204).end();
  })
);

// -----------------------------------------------------------------------------
// 12. Bitácora de Auditoría (/api/logs y alias /api/audit-logs)
// -----------------------------------------------------------------------------
function escapeSqlLikePattern(value) {
  return String(value).replace(/[!%_]/g, '!$&');
}

const getLogsHandler = asyncHandler(async (req, res) => {
  const authUserRecord = await getAuthenticatedUserRecord(req);
  assertAdminUserRecord(
    authUserRecord,
    'Acceso denegado. Solo los administradores pueden consultar la bitácora de auditoría.'
  );

  const rawPage = Number(req.query.page);
  const rawLimit = Number(req.query.limit);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(200, Math.max(1, Math.floor(rawLimit)))
    : 50;
  const requestedPage = Number.isFinite(rawPage)
    ? Math.max(1, Math.floor(rawPage))
    : 1;

  const search = truncateStr(req.query.search ?? req.query.q ?? '', 120);
  const userFilter = truncateStr(req.query.user ?? '', 64);
  const branchIdFilter = truncateStr(req.query.branchId ?? '', 64);
  const actionFilter = truncateStr(req.query.actionType ?? req.query.module ?? '', 48);
  const dateFrom = truncateStr(req.query.dateFrom ?? '', 16);
  const dateTo = truncateStr(req.query.dateTo ?? '', 16);

  const conditions = [];
  const params = [];

  if (search) {
    const likePattern = `%${escapeSqlLikePattern(search.toLowerCase())}%`;
    conditions.push(
      `(LOWER(description) LIKE ? ESCAPE '!' OR LOWER(user_name) LIKE ? ESCAPE '!' OR LOWER(user_usuario) LIKE ? ESCAPE '!' OR LOWER(action_type) LIKE ? ESCAPE '!' OR LOWER(branch_name) LIKE ? ESCAPE '!')`
    );
    params.push(likePattern, likePattern, likePattern, likePattern, likePattern);
  }

  if (userFilter && userFilter !== 'all') {
    conditions.push('(user_usuario = ? OR user_uid = ?)');
    params.push(userFilter, userFilter);
  }

  if (branchIdFilter && branchIdFilter !== 'all') {
    conditions.push('branch_id = ?');
    params.push(branchIdFilter);
  }

  if (actionFilter && actionFilter !== 'all') {
    conditions.push('action_type = ?');
    params.push(actionFilter);
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
    conditions.push('created_at >= ?');
    params.push(`${dateFrom} 00:00:00.000`);
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
    conditions.push('created_at <= ?');
    params.push(`${dateTo} 23:59:59.999`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [countRows] = await pool.query(
    `SELECT COUNT(*) AS total FROM audit_logs ${whereClause}`,
    params
  );
  const total = Number(countRows[0]?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * limit;

  const [rows] = await pool.query(
    `SELECT * FROM audit_logs ${whereClause} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  res.json({
    items: rows.map(mapAuditLogRow),
    total,
    page,
    limit,
    totalPages,
  });
});

const postLogHandler = asyncHandler(async (req, res) => {
  const { userUid, userName, userUsuario, branchId, branchName, actionType, description } =
    req.body || {};
  await insertAuditLog(pool, {
    userUid,
    userName,
    userUsuario,
    branchId,
    branchName,
    actionType,
    description,
  });
  res.status(201).json({ ok: true });
});

app.get('/api/logs', requireAuth, getLogsHandler);
app.get('/api/audit-logs', requireAuth, getLogsHandler);
app.post('/api/logs', requireAuth, postLogHandler);
app.post('/api/audit-logs', requireAuth, postLogHandler);

// -----------------------------------------------------------------------------
// 13. Paquetes y Promociones (/api/promotions)
// -----------------------------------------------------------------------------
async function loadPromotionById(executor, promotionId) {
  const [rows] = await executor.query(
    `SELECT p.*, b.name AS branch_name
     FROM promotions p
     LEFT JOIN branches b ON b.id = p.branch_id
     WHERE p.id = ?
     LIMIT 1`,
    [promotionId]
  );
  if (rows.length === 0) return null;
  const [itemRows] = await executor.query(
    'SELECT * FROM promotion_items WHERE promotion_id = ? ORDER BY sort_order ASC, id ASC',
    [promotionId]
  );
  return mapPromotionRow(rows[0], itemRows.map(mapPromotionItemRow));
}

function normalizePromotionBranchId(rawBranchId) {
  if (rawBranchId === null || rawBranchId === undefined) return null;
  const trimmed = String(rawBranchId).trim();
  if (!trimmed || trimmed.toLowerCase() === 'general' || trimmed.toLowerCase() === 'all') {
    return null;
  }
  return truncateStr(trimmed, 64);
}

function normalizePromotionItemsPayload(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new HttpError(400, 'La promoción debe incluir al menos un artículo o categoría.');
  }
  if (rawItems.length > 30) {
    throw new HttpError(400, 'La promoción admite máximo 30 reglas de artículos.');
  }
  return rawItems.map((it, idx) => {
    const matchType = it?.matchType === 'category' ? 'category' : 'product';
    const quantity = Math.min(100, Math.max(1, Math.floor(Number(it?.quantity) || 1)));
    const isGift = Boolean(it?.isGift);
    if (matchType === 'product') {
      const productId = truncateStr(it?.productId || '', 64);
      if (!productId) {
        throw new HttpError(400, `Selecciona un producto válido en la fila #${idx + 1}.`);
      }
      return {
        matchType: 'product',
        productId,
        sku: truncateStr(it?.sku || '', 64),
        productName: truncateStr(it?.productName || '', 140),
        category: truncateStr(it?.category || '', 64),
        quantity,
        isGift,
      };
    }
    const category = truncateStr(it?.category || '', 64);
    if (!category) {
      throw new HttpError(400, `Selecciona una categoría válida en la fila #${idx + 1}.`);
    }
    return {
      matchType: 'category',
      productId: null,
      sku: '',
      productName: '',
      category,
      quantity,
      isGift,
    };
  });
}

app.get(
  '/api/promotions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rawBranchFilter = req.query.branchId ?? req.query.branch_id;
    const requestedBranchId = normalizePromotionBranchId(rawBranchFilter);
    const activeOnly =
      req.query.activeOnly === '1' ||
      req.query.activeOnly === 'true' ||
      req.query.active === '1' ||
      req.query.active === 'true';

    const whereParts = [];
    const params = [];
    if (requestedBranchId) {
      whereParts.push('(p.branch_id IS NULL OR p.branch_id = ?)');
      params.push(requestedBranchId);
    }
    if (activeOnly) {
      whereParts.push('p.active = 1');
    }
    const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

    const [promoRows] = await pool.query(
      `SELECT p.*, b.name AS branch_name
       FROM promotions p
       LEFT JOIN branches b ON b.id = p.branch_id
       ${whereClause}
       ORDER BY p.created_at DESC
       LIMIT 500`,
      params
    );
    if (promoRows.length === 0) {
      res.json([]);
      return;
    }
    const ids = promoRows.map((p) => p.id);
    const ph = ids.map(() => '?').join(',');
    const [itemRows] = await pool.query(
      `SELECT * FROM promotion_items WHERE promotion_id IN (${ph}) ORDER BY sort_order ASC, id ASC`,
      ids
    );
    const itemsByPromo = new Map();
    for (const r of itemRows) {
      let arr = itemsByPromo.get(r.promotion_id);
      if (!arr) {
        arr = [];
        itemsByPromo.set(r.promotion_id, arr);
      }
      arr.push(mapPromotionItemRow(r));
    }
    res.json(promoRows.map((row) => mapPromotionRow(row, itemsByPromo.get(row.id) || [])));
  })
);

app.post(
  '/api/promotions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const {
      name = '',
      description = '',
      benefitType = 'gift_items',
      packagePrice,
      startDate = '',
      endDate = '',
      active = true,
      items = [],
    } = req.body || {};
    const rawBranchId =
      req.body?.branchId !== undefined ? req.body.branchId : req.body?.branch_id;
    const cleanBranchId = normalizePromotionBranchId(rawBranchId);
    const actor = resolveActor(req, req.body?.actor);

    const cleanName = truncateStr(name, 120);
    if (!cleanName) {
      throw new HttpError(400, 'El nombre de la promoción es obligatorio.');
    }
    const safeBenefit = benefitType === 'package_price' ? 'package_price' : 'gift_items';
    const cleanPackagePrice =
      safeBenefit === 'package_price'
        ? Math.max(0, Number(Number(packagePrice || 0).toFixed(2)))
        : null;
    const cleanStart = truncateStr(startDate || '', 20) || null;
    const cleanEnd = truncateStr(endDate || '', 20) || null;
    if (cleanStart && cleanEnd && cleanEnd < cleanStart) {
      throw new HttpError(400, 'La fecha de fin no puede ser anterior a la fecha de inicio.');
    }

    const normalizedItems = normalizePromotionItemsPayload(items);
    const promoId = generateId('promo');

    const created = await withTransaction(async (conn) => {
      let resolvedBranchName = 'General (Todas las sucursales)';
      if (cleanBranchId) {
        const [branchRows] = await conn.query(
          'SELECT id, name FROM branches WHERE id = ? LIMIT 1',
          [cleanBranchId]
        );
        if (branchRows.length === 0) {
          throw new HttpError(400, 'La sucursal seleccionada para la promoción no existe.');
        }
        resolvedBranchName = branchRows[0].name || cleanBranchId;
      }

      await conn.query(
        `INSERT INTO promotions (
          id, name, description, branch_id, benefit_type, package_price, start_date, end_date, active, created_by_uid, created_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          promoId,
          cleanName,
          truncateStr(description || '', 400),
          cleanBranchId,
          safeBenefit,
          cleanPackagePrice,
          cleanStart,
          cleanEnd,
          active ? 1 : 0,
          actor.id,
          truncateStr(actor.nombreCompleto || '', 120),
        ]
      );

      for (let idx = 0; idx < normalizedItems.length; idx++) {
        const it = normalizedItems[idx];
        await conn.query(
          `INSERT INTO promotion_items (
            promotion_id, match_type, product_id, sku, product_name, category, quantity, is_gift, sort_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            promoId,
            it.matchType,
            it.productId || null,
            it.sku || '',
            it.productName || '',
            it.category || '',
            it.quantity,
            it.isGift ? 1 : 0,
            idx,
          ]
        );
      }

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: cleanBranchId || actor.sucursalAsignada || 'all',
        branchName: cleanBranchId ? resolvedBranchName : 'General',
        actionType: 'PROMOCION_CREADA',
        description: `Promoción creada "${cleanName}" (${cleanBranchId ? `Sucursal: ${resolvedBranchName}` : 'General - Todas las sucursales'}, ${safeBenefit === 'package_price' ? `Paquete ${formatCurrency(cleanPackagePrice || 0)}` : 'Artículos de regalo'}, ${normalizedItems.length} regla(s)).`,
      });

      return loadPromotionById(conn, promoId);
    });

    res.status(201).json(created);
  })
);

app.put(
  '/api/promotions/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const promoId = req.params.id;
    const {
      name = '',
      description = '',
      benefitType = 'gift_items',
      packagePrice,
      startDate = '',
      endDate = '',
      active = true,
      items = [],
    } = req.body || {};
    const rawBranchId =
      req.body?.branchId !== undefined ? req.body.branchId : req.body?.branch_id;
    const cleanBranchId = normalizePromotionBranchId(rawBranchId);
    const actor = resolveActor(req, req.body?.actor);

    const cleanName = truncateStr(name, 120);
    if (!cleanName) {
      throw new HttpError(400, 'El nombre de la promoción es obligatorio.');
    }
    const safeBenefit = benefitType === 'package_price' ? 'package_price' : 'gift_items';
    const cleanPackagePrice =
      safeBenefit === 'package_price'
        ? Math.max(0, Number(Number(packagePrice || 0).toFixed(2)))
        : null;
    const cleanStart = truncateStr(startDate || '', 20) || null;
    const cleanEnd = truncateStr(endDate || '', 20) || null;
    if (cleanStart && cleanEnd && cleanEnd < cleanStart) {
      throw new HttpError(400, 'La fecha de fin no puede ser anterior a la fecha de inicio.');
    }

    const normalizedItems = normalizePromotionItemsPayload(items);

    const updated = await withTransaction(async (conn) => {
      const [existing] = await conn.query('SELECT id FROM promotions WHERE id = ? FOR UPDATE', [
        promoId,
      ]);
      if (existing.length === 0) throw new HttpError(404, 'La promoción no existe.');

      let resolvedBranchName = 'General (Todas las sucursales)';
      if (cleanBranchId) {
        const [branchRows] = await conn.query(
          'SELECT id, name FROM branches WHERE id = ? LIMIT 1',
          [cleanBranchId]
        );
        if (branchRows.length === 0) {
          throw new HttpError(400, 'La sucursal seleccionada para la promoción no existe.');
        }
        resolvedBranchName = branchRows[0].name || cleanBranchId;
      }

      await conn.query(
        `UPDATE promotions SET
          name = ?,
          description = ?,
          branch_id = ?,
          benefit_type = ?,
          package_price = ?,
          start_date = ?,
          end_date = ?,
          active = ?,
          updated_at = CURRENT_TIMESTAMP(3)
        WHERE id = ?`,
        [
          cleanName,
          truncateStr(description || '', 400),
          cleanBranchId,
          safeBenefit,
          cleanPackagePrice,
          cleanStart,
          cleanEnd,
          active ? 1 : 0,
          promoId,
        ]
      );

      await conn.query('DELETE FROM promotion_items WHERE promotion_id = ?', [promoId]);
      for (let idx = 0; idx < normalizedItems.length; idx++) {
        const it = normalizedItems[idx];
        await conn.query(
          `INSERT INTO promotion_items (
            promotion_id, match_type, product_id, sku, product_name, category, quantity, is_gift, sort_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            promoId,
            it.matchType,
            it.productId || null,
            it.sku || '',
            it.productName || '',
            it.category || '',
            it.quantity,
            it.isGift ? 1 : 0,
            idx,
          ]
        );
      }

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: cleanBranchId || actor.sucursalAsignada || 'all',
        branchName: cleanBranchId ? resolvedBranchName : 'General',
        actionType: 'PROMOCION_EDITADA',
        description: `Promoción actualizada "${cleanName}" (${cleanBranchId ? `Sucursal: ${resolvedBranchName}` : 'General - Todas las sucursales'}, ${active ? 'Activa' : 'Inactiva'}).`,
      });

      return loadPromotionById(conn, promoId);
    });

    res.json(updated);
  })
);

app.patch(
  '/api/promotions/:id/toggle',
  requireAuth,
  asyncHandler(async (req, res) => {
    const promoId = req.params.id;
    const active = Boolean(req.body?.active);
    const actor = resolveActor(req, req.body?.actor);

    const updated = await withTransaction(async (conn) => {
      const [existing] = await conn.query(
        'SELECT id, name FROM promotions WHERE id = ? FOR UPDATE',
        [promoId]
      );
      if (existing.length === 0) throw new HttpError(404, 'La promoción no existe.');

      await conn.query(
        'UPDATE promotions SET active = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?',
        [active ? 1 : 0, promoId]
      );

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: actor.sucursalAsignada || 'all',
        branchName: 'General',
        actionType: 'PROMOCION_EDITADA',
        description: `Promoción "${existing[0].name}" ${active ? 'activada' : 'desactivada'}.`,
      });

      return loadPromotionById(conn, promoId);
    });

    res.json(updated);
  })
);

app.delete(
  '/api/promotions/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const promoId = req.params.id;
    const actor = resolveActor(req, req.body?.actor);

    await withTransaction(async (conn) => {
      const [existing] = await conn.query(
        'SELECT id, name FROM promotions WHERE id = ? FOR UPDATE',
        [promoId]
      );
      if (existing.length === 0) throw new HttpError(404, 'La promoción no existe.');

      await conn.query('DELETE FROM promotions WHERE id = ?', [promoId]);

      await insertAuditLog(conn, {
        userUid: actor.id,
        userName: actor.nombreCompleto,
        userUsuario: actor.usuario,
        branchId: actor.sucursalAsignada || 'all',
        branchName: 'General',
        actionType: 'PROMOCION_ELIMINADA',
        description: `Promoción eliminada "${existing[0].name}".`,
      });
    });

    res.status(204).end();
  })
);

// -----------------------------------------------------------------------------
// Manejo Global de Errores
// -----------------------------------------------------------------------------
app.use((err, _req, res, _next) => {
  const status = err instanceof HttpError ? err.status : 500;
  const message =
    err instanceof Error && err.message
      ? err.message
      : 'Error interno en el servidor API.';
  if (status >= 500) {
    console.error('[API Error]', err);
  }
  res.status(status).json({ error: message, message });
});

async function ensureProductsActiveColumn() {
  try {
    const [cols] = await pool.query(
      `SELECT COUNT(*) AS cnt
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'active'`
    );
    if (Number(cols[0]?.cnt || 0) === 0) {
      await pool.query('ALTER TABLE products ADD COLUMN active TINYINT(1) NOT NULL DEFAULT 1');
    }
    const [idxs] = await pool.query(
      `SELECT COUNT(*) AS cnt
       FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND INDEX_NAME = 'idx_products_active'`
    );
    if (Number(idxs[0]?.cnt || 0) === 0) {
      await pool.query('ALTER TABLE products ADD INDEX idx_products_active (active)');
    }
  } catch (err) {
    console.warn('[Schema Check] No se pudo verificar columna products.active:', err?.message || err);
  }
}

async function ensurePromotionsBranchColumn() {
  try {
    const [cols] = await pool.query(
      `SELECT COUNT(*) AS cnt
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'promotions' AND COLUMN_NAME = 'branch_id'`
    );
    if (Number(cols[0]?.cnt || 0) === 0) {
      await pool.query(
        'ALTER TABLE promotions ADD COLUMN branch_id VARCHAR(64) NULL AFTER description'
      );
    }
    const [idxs] = await pool.query(
      `SELECT COUNT(*) AS cnt
       FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'promotions' AND INDEX_NAME = 'idx_promotions_branch_active'`
    );
    if (Number(idxs[0]?.cnt || 0) === 0) {
      await pool.query(
        'ALTER TABLE promotions ADD INDEX idx_promotions_branch_active (branch_id, active)'
      );
    }
    const [fks] = await pool.query(
      `SELECT COUNT(*) AS cnt
       FROM information_schema.TABLE_CONSTRAINTS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'promotions' AND CONSTRAINT_NAME = 'fk_promotions_branch'`
    );
    if (Number(fks[0]?.cnt || 0) === 0) {
      await pool.query(
        'ALTER TABLE promotions ADD CONSTRAINT fk_promotions_branch FOREIGN KEY (branch_id) REFERENCES branches (id) ON UPDATE CASCADE ON DELETE CASCADE'
      );
    }
  } catch (err) {
    console.warn('[Schema Check] No se pudo verificar columna promotions.branch_id:', err?.message || err);
  }
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Atelier Boutique REST API listening on http://0.0.0.0:${PORT}`);
  void ensureProductsActiveColumn();
  void ensurePromotionsBranchColumn();
});

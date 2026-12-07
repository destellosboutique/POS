import * as XLSX from 'xlsx';
import {
  formatDateInputValue,
  formatDateTime,
  formatEventDate,
  getSalePaymentBreakdown,
  getSaleStatusLabel,
  toMillis,
} from './utils';
import type {
  BranchId,
  BranchInfo,
  Customer,
  Layaway,
  LayawayStatus,
  PaymentMethod,
  Product,
  RefundMethod,
  Sale,
  SaleStatus,
} from '../types/boutique';

export type ReportType = 'general' | 'inventory' | 'sales' | 'layaways';

export type LayawayReportStatusFilter = 'ALL' | LayawayStatus | 'vencido';

export interface ReportFilterOptions {
  reportType: ReportType;
  branchId: 'ALL' | BranchId;
  category: 'ALL' | string; // exact/normalized category string, or '__SIN_CATEGORIA__'
  brand: 'ALL' | string; // exact brand string, or '__SIN_MARCA__'
  color: 'ALL' | string; // normalized color key, or '__SIN_COLOR__'
  layawayStatus: LayawayReportStatusFilter;
  startDate: string; // YYYY-MM-DD or ''
  endDate: string; // YYYY-MM-DD or ''
}

export const NO_CATEGORY_TOKEN = '__SIN_CATEGORIA__';
export const NO_BRAND_TOKEN = '__SIN_MARCA__';
export const NO_COLOR_TOKEN = '__SIN_COLOR__';

export interface BrandSummaryRow {
  marca: string;
  skuCount: number;
  totalUnits: number;
  valuation: number;
}

export interface InventoryReportRow {
  id: string;
  sku: string;
  codigoModelo: string;
  name: string;
  category: string;
  marca: string;
  size: string;
  color: string;
  price: number;
  branchStocks: Record<BranchId, number>;
  totalStock: number;
  valuation: number;
}

export interface SalesReportRow {
  id: string;
  folio: string;
  createdAtMs: number;
  dateTimeLabel: string;
  dateIso: string;
  branchId: BranchId;
  branchName: string;
  sellerName: string;
  customerName: string;
  itemsSummary: string;
  unitsCount: number;
  paymentMethod: PaymentMethod;
  cashAmount: number;
  cardAmount: number;
  transferAmount: number;
  discountAmount: number;
  status: SaleStatus;
  statusLabel: string;
  total: number;
}

export type EffectiveLayawayStatus = LayawayStatus | 'vencido';

export const EFFECTIVE_LAYAWAY_STATUS_LABELS: Record<EffectiveLayawayStatus, string> = {
  activo: 'Activo',
  liquidado: 'Liquidado',
  entregado: 'Entregado',
  vencido: 'Vencido',
  cancelado: 'Cancelado',
};

export interface LayawaysReportRow {
  id: string;
  folio: string;
  createdAtMs: number;
  dateTimeLabel: string;
  dateIso: string;
  branchId: BranchId;
  branchName: string;
  customerName: string;
  customerPhone: string;
  itemsSummary: string;
  unitsCount: number;
  total: number;
  totalPaid: number;
  remainingBalance: number;
  dueDateIso: string;
  dueDateLabel: string;
  effectiveStatus: EffectiveLayawayStatus;
  statusLabel: string;
}

export interface PaymentBreakdownRow {
  method: RefundMethod;
  count: number;
  total: number;
  percentage: number;
}

export interface BranchExecutiveRow {
  branchId: BranchId;
  branchName: string;
  stockUnits: number;
  stockValuation: number;
  completedSalesCount: number;
  salesRevenue: number;
  activeLayawaysCount: number;
  layawayPendingBalance: number;
}

export interface ReportSummary {
  // Inventory
  inventorySkuCount: number;
  inventoryWithStockCount: number;
  inventoryTotalUnits: number;
  inventoryTotalValuation: number;
  // Sales
  completedSalesCount: number;
  completedSalesUnits: number;
  completedSalesRevenue: number;
  averageTicket: number;
  cancelledSalesCount: number;
  cancelledSalesAmount: number;
  paymentBreakdown: PaymentBreakdownRow[];
  // Layaways
  layawaysTotalCount: number;
  activeLayawaysCount: number;
  liquidatedLayawaysCount: number;
  deliveredLayawaysCount: number;
  overdueLayawaysCount: number;
  cancelledLayawaysCount: number;
  layawaysTotalAmount: number;
  layawaysTotalPaid: number;
  layawaysPendingBalance: number;
  // Branch comparison
  branchSummary: BranchExecutiveRow[];
}

export interface GeneratedReportData {
  generatedAtLabel: string;
  todayIso: string;
  branchScopeLabel: string;
  categoryScopeLabel: string;
  brandScopeLabel: string;
  colorScopeLabel: string;
  dateRangeLabel: string;
  layawayStatusScopeLabel: string;
  inventoryRows: InventoryReportRow[];
  brandSummaryRows: BrandSummaryRow[];
  salesRows: SalesReportRow[];
  layawayRows: LayawaysReportRow[];
  summary: ReportSummary;
}

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isDateWithinRange(dateIso: string, startDate: string, endDate: string): boolean {
  if (!startDate && !endDate) return true;
  if (!dateIso) return false;
  if (startDate && dateIso < startDate) return false;
  if (endDate && dateIso > endDate) return false;
  return true;
}

export function normalizeAttributeKey(value: string | null | undefined): string {
  return (value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');
}

export function formatTitleCaseAttribute(value: string): string {
  const collapsed = value.trim().replace(/\s+/g, ' ');
  if (!collapsed) return '';
  return collapsed
    .split(' ')
    .map((word) => {
      const lower = word.toLocaleLowerCase('es');
      return lower.charAt(0).toLocaleUpperCase('es') + lower.slice(1);
    })
    .join(' ');
}

export function extractUniqueBrands(products: Product[]): { brands: string[]; hasUnbranded: boolean } {
  const set = new Set<string>();
  let hasUnbranded = false;
  for (const p of products) {
    const clean = (p.marca || '').trim();
    if (clean) {
      set.add(clean);
    } else {
      hasUnbranded = true;
    }
  }
  const brands = Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  return { brands, hasUnbranded };
}

export function extractUniqueCategories(products: Product[]): {
  categories: string[];
  hasUncategorized: boolean;
} {
  const map = new Map<string, string>();
  let hasUncategorized = false;
  for (const p of products) {
    const collapsed = (p.category || '').trim().replace(/\s+/g, ' ');
    const key = collapsed.toLocaleLowerCase('es');
    if (key) {
      if (!map.has(key)) {
        map.set(key, collapsed);
      }
    } else {
      hasUncategorized = true;
    }
  }
  const categories = Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'es'));
  return { categories, hasUncategorized };
}

export function extractUniqueColors(products: Product[]): {
  colors: { value: string; label: string }[];
  hasUncolored: boolean;
} {
  const map = new Map<string, string>();
  let hasUncolored = false;
  for (const p of products) {
    const key = normalizeAttributeKey(p.color);
    if (key) {
      if (!map.has(key)) {
        map.set(key, formatTitleCaseAttribute(p.color));
      }
    } else {
      hasUncolored = true;
    }
  }
  const colors = Array.from(map.entries())
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'es'));
  return { colors, hasUncolored };
}

export function buildReportData(params: {
  products: Product[];
  sales: Sale[];
  layaways: Layaway[];
  customers: Customer[];
  branches: BranchInfo[];
  filters: ReportFilterOptions;
}): GeneratedReportData {
  const { products, sales, layaways, customers, branches, filters } = params;
  const todayIso = getLocalTodayIso();
  const generatedAtLabel = formatDateTime(new Date());

  const branchMap = new Map<BranchId, BranchInfo>();
  for (const b of branches) {
    branchMap.set(b.id, b);
  }

  const customerMap = new Map<string, Customer>();
  for (const c of customers) {
    customerMap.set(c.id, c);
  }

  const branchScopeLabel =
    filters.branchId === 'ALL'
      ? 'Todas las sucursales'
      : branchMap.get(filters.branchId)?.name || filters.branchId;

  const categoryScopeLabel =
    filters.category === 'ALL'
      ? 'Todas las categorías'
      : filters.category === NO_CATEGORY_TOKEN
        ? 'Sin categoría'
        : filters.category;

  const brandScopeLabel =
    filters.brand === 'ALL'
      ? 'Todas las marcas'
      : filters.brand === NO_BRAND_TOKEN
        ? 'Sin marca'
        : filters.brand;

  const colorScopeLabel =
    filters.color === 'ALL'
      ? 'Todos los colores'
      : filters.color === NO_COLOR_TOKEN
        ? 'Sin color'
        : formatTitleCaseAttribute(filters.color);

  const dateRangeLabel =
    filters.startDate && filters.endDate
      ? `${formatEventDate(filters.startDate)} al ${formatEventDate(filters.endDate)}`
      : filters.startDate
        ? `Desde ${formatEventDate(filters.startDate)}`
        : filters.endDate
          ? `Hasta ${formatEventDate(filters.endDate)}`
          : 'Todo el historial cargado';

  const layawayStatusScopeLabel =
    filters.layawayStatus === 'ALL'
      ? 'Todos los estatus'
      : EFFECTIVE_LAYAWAY_STATUS_LABELS[filters.layawayStatus];

  // 1. Inventory rows
  const applyInventoryAttrFilters = filters.reportType === 'inventory';
  const inventoryRows: InventoryReportRow[] = [];
  const brandAcc = new Map<string, BrandSummaryRow>();

  const targetCategoryKey =
    filters.category !== 'ALL' && filters.category !== NO_CATEGORY_TOKEN
      ? normalizeAttributeKey(filters.category)
      : '';
  const targetColorKey =
    filters.color !== 'ALL' && filters.color !== NO_COLOR_TOKEN
      ? normalizeAttributeKey(filters.color)
      : '';

  for (const p of products) {
    const rawBrand = (p.marca || '').trim();
    const displayBrand = rawBrand || 'Sin marca';
    const rawCategoryKey = normalizeAttributeKey(p.category);
    const rawColorKey = normalizeAttributeKey(p.color);

    if (applyInventoryAttrFilters) {
      if (filters.category !== 'ALL') {
        if (filters.category === NO_CATEGORY_TOKEN) {
          if (rawCategoryKey !== '') continue;
        } else if (rawCategoryKey !== targetCategoryKey) {
          continue;
        }
      }

      if (filters.brand !== 'ALL') {
        if (filters.brand === NO_BRAND_TOKEN) {
          if (rawBrand !== '') continue;
        } else if (rawBrand.toLowerCase() !== filters.brand.trim().toLowerCase()) {
          continue;
        }
      }

      if (filters.color !== 'ALL') {
        if (filters.color === NO_COLOR_TOKEN) {
          if (rawColorKey !== '') continue;
        } else if (rawColorKey !== targetColorKey) {
          continue;
        }
      }
    }

    const branchStocks: Record<BranchId, number> = {};
    let totalStock = 0;

    if (filters.branchId === 'ALL') {
      for (const b of branches) {
        const qty = Math.max(0, Number(p.stock?.[b.id]) || 0);
        branchStocks[b.id] = qty;
        totalStock += qty;
      }
      for (const [bKey, rawQty] of Object.entries(p.stock || {})) {
        if (!branchMap.has(bKey)) {
          const extra = Math.max(0, Number(rawQty) || 0);
          branchStocks[bKey] = extra;
          totalStock += extra;
        }
      }
    } else {
      const qty = Math.max(0, Number(p.stock?.[filters.branchId]) || 0);
      branchStocks[filters.branchId] = qty;
      totalStock = qty;
    }

    const price = Number(p.price) || 0;
    const valuation = Number((price * totalStock).toFixed(2));
    const displaySku = (p.codigoActual || p.barcodeSKU || p.sku || '').trim() || p.sku;

    inventoryRows.push({
      id: p.id,
      sku: displaySku,
      codigoModelo: (p.codigoModelo || '').trim() || '—',
      name: p.name,
      category: p.category,
      marca: displayBrand,
      size: p.size || '—',
      color: p.color || '—',
      price,
      branchStocks,
      totalStock,
      valuation,
    });

    const existingBrand = brandAcc.get(displayBrand) || {
      marca: displayBrand,
      skuCount: 0,
      totalUnits: 0,
      valuation: 0,
    };
    existingBrand.skuCount += 1;
    existingBrand.totalUnits += totalStock;
    existingBrand.valuation = Number((existingBrand.valuation + valuation).toFixed(2));
    brandAcc.set(displayBrand, existingBrand);
  }

  inventoryRows.sort((a, b) => {
    const brandCmp = a.marca.localeCompare(b.marca, 'es');
    if (brandCmp !== 0) return brandCmp;
    return a.name.localeCompare(b.name, 'es');
  });

  const brandSummaryRows = Array.from(brandAcc.values()).sort(
    (a, b) => b.totalUnits - a.totalUnits || b.valuation - a.valuation || a.marca.localeCompare(b.marca, 'es')
  );

  // 2. Sales rows
  const applyDateFilterToSales =
    filters.reportType === 'sales' || filters.reportType === 'general';

  const salesRows: SalesReportRow[] = [];
  for (const s of sales) {
    if (filters.branchId !== 'ALL' && s.branchId !== filters.branchId) continue;
    const dateIso = formatDateInputValue(s.createdAt);
    if (applyDateFilterToSales && !isDateWithinRange(dateIso, filters.startDate, filters.endDate)) {
      continue;
    }

    const unitsCount = s.items.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
    const itemsSummary =
      s.items.length > 0
        ? s.items
            .map((it) => {
              const isPromoItem = Boolean(
                it.isPromo || (it.unitPrice === 0 && (it.originalPrice || 0) > 0)
              );
              return `${it.quantity}× ${it.name}${it.size ? ` (${it.size})` : ''}${
                isPromoItem ? ' [PROMO / REGALO ($0.00)]' : ''
              }`;
            })
            .join(', ')
        : '—';

    const status: SaleStatus = s.status || 'completada';
    const split = getSalePaymentBreakdown(s);
    salesRows.push({
      id: s.id,
      folio: s.folio,
      createdAtMs: toMillis(s.createdAt),
      dateTimeLabel: formatDateTime(s.createdAt),
      dateIso,
      branchId: s.branchId,
      branchName: s.branchName || branchMap.get(s.branchId)?.name || s.branchId,
      sellerName: s.sellerName || '—',
      customerName: (s.customerName || '').trim() || 'Público general',
      itemsSummary,
      unitsCount,
      paymentMethod: s.paymentMethod,
      cashAmount: split.cash,
      cardAmount: split.card,
      transferAmount: split.transfer,
      discountAmount: Number(s.discountAmount) || 0,
      status,
      statusLabel: getSaleStatusLabel(status),
      total: Number(s.total) || 0,
    });
  }

  salesRows.sort((a, b) => b.createdAtMs - a.createdAtMs);

  // 3. Layaways rows
  const applyDateFilterToLayaways =
    filters.reportType === 'layaways' || filters.reportType === 'general';

  const layawayRows: LayawaysReportRow[] = [];
  for (const l of layaways) {
    if (filters.branchId !== 'ALL' && l.branchId !== filters.branchId) continue;
    const dateIso = formatDateInputValue(l.createdAt);
    if (applyDateFilterToLayaways && !isDateWithinRange(dateIso, filters.startDate, filters.endDate)) {
      continue;
    }

    const linkedCustomer = customerMap.get(l.customerId);
    const dueDateIso = (linkedCustomer?.fechaEvento || '').trim();
    const isOverdue =
      l.status === 'activo' &&
      Boolean(dueDateIso) &&
      /^\d{4}-\d{2}-\d{2}$/.test(dueDateIso) &&
      dueDateIso < todayIso;

    const effectiveStatus: EffectiveLayawayStatus = isOverdue ? 'vencido' : l.status;

    if (
      filters.reportType === 'layaways' &&
      filters.layawayStatus !== 'ALL' &&
      effectiveStatus !== filters.layawayStatus
    ) {
      continue;
    }

    const unitsCount = l.items.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
    const itemsSummary =
      l.items.length > 0
        ? l.items
            .map((it) => `${it.quantity}× ${it.name}${it.size ? ` (${it.size})` : ''}`)
            .join(', ')
        : '—';

    layawayRows.push({
      id: l.id,
      folio: l.folio,
      createdAtMs: toMillis(l.createdAt),
      dateTimeLabel: formatDateTime(l.createdAt),
      dateIso,
      branchId: l.branchId,
      branchName: l.branchName || branchMap.get(l.branchId)?.name || l.branchId,
      customerName: l.customerName,
      customerPhone: l.customerPhone || '—',
      itemsSummary,
      unitsCount,
      total: Number(l.total) || 0,
      totalPaid: Number(l.totalPaid) || 0,
      remainingBalance: Number(l.remainingBalance) || 0,
      dueDateIso,
      dueDateLabel: dueDateIso ? formatEventDate(dueDateIso) : 'Sin fecha límite',
      effectiveStatus,
      statusLabel: EFFECTIVE_LAYAWAY_STATUS_LABELS[effectiveStatus],
    });
  }

  layawayRows.sort((a, b) => b.createdAtMs - a.createdAtMs);

  // 4. Summary KPIs
  const inventoryWithStockCount = inventoryRows.filter((r) => r.totalStock > 0).length;
  const inventoryTotalUnits = inventoryRows.reduce((s, r) => s + r.totalStock, 0);
  const inventoryTotalValuation = Number(
    inventoryRows.reduce((s, r) => s + r.valuation, 0).toFixed(2)
  );

  const completedSales = salesRows.filter((r) => r.status !== 'cancelada');
  const cancelledSales = salesRows.filter((r) => r.status === 'cancelada');
  const completedSalesRevenue = Number(
    completedSales.reduce((s, r) => s + r.total, 0).toFixed(2)
  );
  const completedSalesUnits = completedSales.reduce((s, r) => s + r.unitsCount, 0);
  const averageTicket =
    completedSales.length > 0
      ? Number((completedSalesRevenue / completedSales.length).toFixed(2))
      : 0;
  const cancelledSalesAmount = Number(
    cancelledSales.reduce((s, r) => s + r.total, 0).toFixed(2)
  );

  const paymentMethods: RefundMethod[] = ['Efectivo', 'Tarjeta', 'Transferencia'];
  const paymentBreakdown: PaymentBreakdownRow[] = paymentMethods.map((method) => {
    let count = 0;
    let total = 0;
    for (const s of completedSales) {
      const portion =
        method === 'Efectivo'
          ? s.cashAmount
          : method === 'Tarjeta'
            ? s.cardAmount
            : s.transferAmount;
      if (portion > 0) {
        count += 1;
        total += portion;
      }
    }
    const roundedTotal = Number(total.toFixed(2));
    const percentage =
      completedSalesRevenue > 0
        ? Number(((roundedTotal / completedSalesRevenue) * 100).toFixed(1))
        : 0;
    return {
      method,
      count,
      total: roundedTotal,
      percentage,
    };
  });

  const nonCancelledLayaways = layawayRows.filter((l) => l.effectiveStatus !== 'cancelado');
  const activeLayawaysCount = layawayRows.filter((l) => l.effectiveStatus === 'activo').length;
  const overdueLayawaysCount = layawayRows.filter((l) => l.effectiveStatus === 'vencido').length;
  const liquidatedLayawaysCount = layawayRows.filter(
    (l) => l.effectiveStatus === 'liquidado'
  ).length;
  const deliveredLayawaysCount = layawayRows.filter(
    (l) => l.effectiveStatus === 'entregado'
  ).length;
  const cancelledLayawaysCount = layawayRows.filter(
    (l) => l.effectiveStatus === 'cancelado'
  ).length;

  const layawaysTotalAmount = Number(
    nonCancelledLayaways.reduce((s, l) => s + l.total, 0).toFixed(2)
  );
  const layawaysTotalPaid = Number(
    nonCancelledLayaways.reduce((s, l) => s + l.totalPaid, 0).toFixed(2)
  );
  const layawaysPendingBalance = Number(
    nonCancelledLayaways
      .filter((l) => l.effectiveStatus === 'activo' || l.effectiveStatus === 'vencido')
      .reduce((s, l) => s + l.remainingBalance, 0)
      .toFixed(2)
  );

  const scopedBranches =
    filters.branchId === 'ALL'
      ? branches
      : branches.filter((b) => b.id === filters.branchId);

  const branchSummary: BranchExecutiveRow[] = scopedBranches.map((b) => {
    const stockUnits = inventoryRows.reduce((s, r) => s + (r.branchStocks[b.id] || 0), 0);
    const stockValuation = Number(
      inventoryRows
        .reduce((s, r) => s + (r.branchStocks[b.id] || 0) * r.price, 0)
        .toFixed(2)
    );
    const bSales = completedSales.filter((s) => s.branchId === b.id);
    const salesRevenue = Number(bSales.reduce((s, r) => s + r.total, 0).toFixed(2));
    const bActiveLayaways = layawayRows.filter(
      (l) =>
        l.branchId === b.id &&
        (l.effectiveStatus === 'activo' || l.effectiveStatus === 'vencido')
    );
    const layawayPendingBalance = Number(
      bActiveLayaways.reduce((s, l) => s + l.remainingBalance, 0).toFixed(2)
    );

    return {
      branchId: b.id,
      branchName: b.name,
      stockUnits,
      stockValuation,
      completedSalesCount: bSales.length,
      salesRevenue,
      activeLayawaysCount: bActiveLayaways.length,
      layawayPendingBalance,
    };
  });

  return {
    generatedAtLabel,
    todayIso,
    branchScopeLabel,
    categoryScopeLabel,
    brandScopeLabel,
    colorScopeLabel,
    dateRangeLabel,
    layawayStatusScopeLabel,
    inventoryRows,
    brandSummaryRows,
    salesRows,
    layawayRows,
    summary: {
      inventorySkuCount: inventoryRows.length,
      inventoryWithStockCount,
      inventoryTotalUnits,
      inventoryTotalValuation,
      completedSalesCount: completedSales.length,
      completedSalesUnits,
      completedSalesRevenue,
      averageTicket,
      cancelledSalesCount: cancelledSales.length,
      cancelledSalesAmount,
      paymentBreakdown,
      layawaysTotalCount: layawayRows.length,
      activeLayawaysCount,
      liquidatedLayawaysCount,
      deliveredLayawaysCount,
      overdueLayawaysCount,
      cancelledLayawaysCount,
      layawaysTotalAmount,
      layawaysTotalPaid,
      layawaysPendingBalance,
      branchSummary,
    },
  };
}

function autoFitSheetColumns(ws: XLSX.WorkSheet, rows: (string | number)[][], minWidth = 10, maxWidth = 46) {
  const colWidths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, idx) => {
      const len = String(cell ?? '').length + 3;
      colWidths[idx] = Math.min(maxWidth, Math.max(colWidths[idx] || minWidth, len));
    });
  }
  ws['!cols'] = colWidths.map((wch) => ({ wch }));
}

function formatCurrencyColumns(ws: XLSX.WorkSheet, headerRowIdx: number, rowCount: number, colIndices: number[]) {
  for (let r = headerRowIdx + 1; r < headerRowIdx + 1 + rowCount; r++) {
    for (const c of colIndices) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (cell && typeof cell.v === 'number') {
        cell.z = '$#,##0.00';
      }
    }
  }
}

function buildInventorySheet(
  data: GeneratedReportData,
  branches: BranchInfo[],
  branchFilter: 'ALL' | BranchId,
  companyName: string
): XLSX.WorkSheet {
  const showAllBranches = branchFilter === 'ALL';
  const header = [
    'SKU',
    'Código Modelo',
    'Nombre',
    'Categoría',
    'Marca',
    'Talla',
    'Color',
    'Precio Unitario',
    ...(showAllBranches
      ? [...branches.map((b) => `Stock ${b.name}`), 'Stock Total']
      : [`Stock ${data.branchScopeLabel}`]),
    'Valoración',
  ];

  const metaRows: (string | number)[][] = [
    [`${companyName} — Reporte de Productos en Tienda (Inventario)`],
    [
      `Sucursal: ${data.branchScopeLabel}`,
      `Categoría: ${data.categoryScopeLabel}`,
      `Marca: ${data.brandScopeLabel}`,
      `Color: ${data.colorScopeLabel}`,
      `Generado: ${data.generatedAtLabel}`,
    ],
    [],
    header,
  ];

  const dataRows: (string | number)[][] = data.inventoryRows.map((row) => [
    row.sku,
    row.codigoModelo,
    row.name,
    row.category,
    row.marca,
    row.size,
    row.color,
    row.price,
    ...(showAllBranches
      ? [...branches.map((b) => row.branchStocks[b.id] || 0), row.totalStock]
      : [row.totalStock]),
    row.valuation,
  ]);

  const branchTotals = showAllBranches
    ? branches.map((b) => data.inventoryRows.reduce((s, r) => s + (r.branchStocks[b.id] || 0), 0))
    : [];

  const totalsRow: (string | number)[] = [
    'TOTALES',
    '',
    `${data.inventoryRows.length} SKU(s)`,
    '',
    '',
    '',
    '',
    '',
    ...(showAllBranches ? [...branchTotals, data.summary.inventoryTotalUnits] : [data.summary.inventoryTotalUnits]),
    data.summary.inventoryTotalValuation,
  ];

  const allRows = [...metaRows, ...dataRows, totalsRow];
  const ws = XLSX.utils.aoa_to_sheet(allRows);
  autoFitSheetColumns(ws, allRows);
  const priceCol = 7;
  const valuationCol = header.length - 1;
  formatCurrencyColumns(ws, 3, dataRows.length + 1, [priceCol, valuationCol]);
  return ws;
}

function buildBrandSummarySheet(data: GeneratedReportData, companyName: string): XLSX.WorkSheet {
  const header = ['Marca', 'SKUs en Catálogo', 'Unidades en Stock', 'Valoración Total'];
  const metaRows: (string | number)[][] = [
    [`${companyName} — Resumen de Existencias por Marca`],
    [
      `Sucursal: ${data.branchScopeLabel}`,
      `Categoría: ${data.categoryScopeLabel}`,
      `Marca: ${data.brandScopeLabel}`,
      `Color: ${data.colorScopeLabel}`,
      `Generado: ${data.generatedAtLabel}`,
    ],
    [],
    header,
  ];
  const dataRows: (string | number)[][] = data.brandSummaryRows.map((row) => [
    row.marca,
    row.skuCount,
    row.totalUnits,
    row.valuation,
  ]);
  const totalsRow: (string | number)[] = [
    'TOTAL GENERAL',
    data.summary.inventorySkuCount,
    data.summary.inventoryTotalUnits,
    data.summary.inventoryTotalValuation,
  ];
  const allRows = [...metaRows, ...dataRows, totalsRow];
  const ws = XLSX.utils.aoa_to_sheet(allRows);
  autoFitSheetColumns(ws, allRows);
  formatCurrencyColumns(ws, 3, dataRows.length + 1, [3]);
  return ws;
}

function buildSalesSheet(data: GeneratedReportData, companyName: string): XLSX.WorkSheet {
  const header = [
    'Folio',
    'Fecha / Hora',
    'Sucursal',
    'Cajero',
    'Cliente',
    'Artículos',
    'Unidades',
    'Método de Pago',
    'Efectivo',
    'Tarjeta',
    'Transferencia',
    'Descuento',
    'Estatus',
    'Total',
  ];
  const metaRows: (string | number)[][] = [
    [`${companyName} — Reporte de Ventas Hechas`],
    [`Sucursal: ${data.branchScopeLabel}`, `Periodo: ${data.dateRangeLabel}`, `Generado: ${data.generatedAtLabel}`],
    [],
    header,
  ];
  const dataRows: (string | number)[][] = data.salesRows.map((row) => [
    row.folio,
    row.dateTimeLabel,
    row.branchName,
    row.sellerName,
    row.customerName,
    row.itemsSummary,
    row.unitsCount,
    row.paymentMethod === 'Mixto' ? 'Pago Mixto' : row.paymentMethod,
    row.cashAmount,
    row.cardAmount,
    row.transferAmount,
    row.discountAmount,
    row.statusLabel,
    row.total,
  ]);
  const nonCancelled = data.salesRows.filter((r) => r.status !== 'cancelada');
  const sumCash = Number(nonCancelled.reduce((s, r) => s + r.cashAmount, 0).toFixed(2));
  const sumCard = Number(nonCancelled.reduce((s, r) => s + r.cardAmount, 0).toFixed(2));
  const sumTransfer = Number(nonCancelled.reduce((s, r) => s + r.transferAmount, 0).toFixed(2));
  const totalsRow: (string | number)[] = [
    'TOTALES (No canceladas)',
    '',
    `${data.summary.completedSalesCount} ventas (${data.summary.cancelledSalesCount} canceladas)`,
    '',
    '',
    '',
    data.summary.completedSalesUnits,
    '',
    sumCash,
    sumCard,
    sumTransfer,
    '',
    '',
    data.summary.completedSalesRevenue,
  ];
  const allRows = [...metaRows, ...dataRows, totalsRow];
  const ws = XLSX.utils.aoa_to_sheet(allRows);
  autoFitSheetColumns(ws, allRows);
  formatCurrencyColumns(ws, 3, dataRows.length + 1, [8, 9, 10, 11, 13]);
  return ws;
}

function buildLayawaysSheet(data: GeneratedReportData, companyName: string): XLSX.WorkSheet {
  const header = [
    'Folio',
    'Fecha',
    'Sucursal',
    'Cliente',
    'Teléfono',
    'Artículos',
    'Unidades',
    'Total',
    'Monto Abonado',
    'Saldo Pendiente',
    'Fecha Límite',
    'Estatus',
  ];
  const metaRows: (string | number)[][] = [
    [`${companyName} — Reporte de Apartados Hechos`],
    [
      `Sucursal: ${data.branchScopeLabel}`,
      `Estatus: ${data.layawayStatusScopeLabel}`,
      `Periodo: ${data.dateRangeLabel}`,
      `Generado: ${data.generatedAtLabel}`,
    ],
    [],
    header,
  ];
  const dataRows: (string | number)[][] = data.layawayRows.map((row) => [
    row.folio,
    row.dateTimeLabel,
    row.branchName,
    row.customerName,
    row.customerPhone,
    row.itemsSummary,
    row.unitsCount,
    row.total,
    row.totalPaid,
    row.remainingBalance,
    row.dueDateLabel,
    row.statusLabel,
  ]);
  const totalsRow: (string | number)[] = [
    'TOTALES (Vigentes / Entregados)',
    '',
    `${data.summary.layawaysTotalCount} apartados`,
    '',
    '',
    '',
    '',
    data.summary.layawaysTotalAmount,
    data.summary.layawaysTotalPaid,
    data.summary.layawaysPendingBalance,
    '',
    '',
  ];
  const allRows = [...metaRows, ...dataRows, totalsRow];
  const ws = XLSX.utils.aoa_to_sheet(allRows);
  autoFitSheetColumns(ws, allRows);
  formatCurrencyColumns(ws, 3, dataRows.length + 1, [7, 8, 9]);
  return ws;
}

function buildGeneralSummarySheet(data: GeneratedReportData, companyName: string): XLSX.WorkSheet {
  const s = data.summary;
  const rows: (string | number)[][] = [
    [`${companyName} — Reporte General Ejecutivo`],
    [`Sucursal: ${data.branchScopeLabel}`, `Periodo: ${data.dateRangeLabel}`, `Generado: ${data.generatedAtLabel}`],
    [],
    ['INDICADORES CLAVE (KPIs GLOBALES)', 'Valor', 'Detalle'],
    ['Ventas completadas', s.completedSalesCount, `${s.completedSalesUnits} unidades vendidas`],
    ['Ingresos netos por ventas', s.completedSalesRevenue, `Ticket promedio: $${s.averageTicket.toFixed(2)}`],
    ['Ventas canceladas', s.cancelledSalesCount, `Monto cancelado: $${s.cancelledSalesAmount.toFixed(2)}`],
    ['Apartados activos', s.activeLayawaysCount, `Vencidos: ${s.overdueLayawaysCount}`],
    ['Apartados liquidados / entregados', s.liquidatedLayawaysCount + s.deliveredLayawaysCount, `${s.liquidatedLayawaysCount} liquidados · ${s.deliveredLayawaysCount} entregados`],
    ['Apartados cancelados', s.cancelledLayawaysCount, 'Prendas reintegradas'],
    ['Monto abonado en apartados', s.layawaysTotalPaid, `De $${s.layawaysTotalAmount.toFixed(2)} apartados`],
    ['Saldo pendiente por cobrar (apartados)', s.layawaysPendingBalance, 'Activos + vencidos'],
    ['SKUs en inventario', s.inventorySkuCount, `${s.inventoryWithStockCount} con existencias`],
    ['Unidades totales en inventario', s.inventoryTotalUnits, 'Existencias disponibles'],
    ['Valoración total del inventario', s.inventoryTotalValuation, 'Precio venta × stock'],
    [],
    ['DESGLOSE DE VENTAS POR MÉTODO DE PAGO', 'Operaciones', 'Total Cobrado', '% Participación'],
    ...s.paymentBreakdown.map((p) => [p.method, p.count, p.total, `${p.percentage}%`]),
    [],
    ['RESUMEN POR SUCURSAL', 'Stock (u.)', 'Valoración Stock', 'Ventas', 'Ingresos Ventas', 'Apartados Activos', 'Saldo Pendiente Apartados'],
    ...s.branchSummary.map((b) => [
      b.branchName,
      b.stockUnits,
      b.stockValuation,
      b.completedSalesCount,
      b.salesRevenue,
      b.activeLayawaysCount,
      b.layawayPendingBalance,
    ]),
  ];

  const ws = XLSX.utils.aoa_to_sheet(rows);
  autoFitSheetColumns(ws, rows);

  // Format currency cells in KPIs (col B rows 5,6,10,11,14) & payment breakdown (col C) & branch summary (cols C,E,G)
  for (const rIdx of [5, 6, 10, 11, 14]) {
    const c = ws[XLSX.utils.encode_cell({ r: rIdx, c: 1 })];
    if (c && typeof c.v === 'number') c.z = '$#,##0.00';
  }
  const paymentStart = 17;
  for (let i = 0; i < s.paymentBreakdown.length; i++) {
    const c = ws[XLSX.utils.encode_cell({ r: paymentStart + i, c: 2 })];
    if (c && typeof c.v === 'number') c.z = '$#,##0.00';
  }
  const branchStart = paymentStart + s.paymentBreakdown.length + 2;
  for (let i = 0; i < s.branchSummary.length; i++) {
    for (const cIdx of [2, 4, 6]) {
      const c = ws[XLSX.utils.encode_cell({ r: branchStart + i, c: cIdx })];
      if (c && typeof c.v === 'number') c.z = '$#,##0.00';
    }
  }

  return ws;
}

export function exportReportToExcel(params: {
  reportType: ReportType;
  data: GeneratedReportData;
  branches: BranchInfo[];
  branchFilter: 'ALL' | BranchId;
  companyName: string;
}): string {
  const { reportType, data, branches, branchFilter, companyName } = params;
  const wb = XLSX.utils.book_new();
  const safeCompany = (companyName || 'Boutique').replace(/[^a-zA-Z0-9_-]+/g, '_');

  if (reportType === 'general') {
    XLSX.utils.book_append_sheet(wb, buildGeneralSummarySheet(data, companyName), 'Resumen General');
    XLSX.utils.book_append_sheet(
      wb,
      buildInventorySheet(data, branches, branchFilter, companyName),
      'Inventario'
    );
    XLSX.utils.book_append_sheet(wb, buildBrandSummarySheet(data, companyName), 'Resumen por Marca');
    XLSX.utils.book_append_sheet(wb, buildSalesSheet(data, companyName), 'Ventas');
    XLSX.utils.book_append_sheet(wb, buildLayawaysSheet(data, companyName), 'Apartados');
  } else if (reportType === 'inventory') {
    XLSX.utils.book_append_sheet(
      wb,
      buildInventorySheet(data, branches, branchFilter, companyName),
      'Productos en Tienda'
    );
    XLSX.utils.book_append_sheet(wb, buildBrandSummarySheet(data, companyName), 'Resumen por Marca');
  } else if (reportType === 'sales') {
    XLSX.utils.book_append_sheet(wb, buildSalesSheet(data, companyName), 'Ventas Hechas');
  } else if (reportType === 'layaways') {
    XLSX.utils.book_append_sheet(wb, buildLayawaysSheet(data, companyName), 'Apartados Hechos');
  }

  const typeSlug: Record<ReportType, string> = {
    general: 'Reporte_General',
    inventory: 'Productos_Inventario',
    sales: 'Ventas_Hechas',
    layaways: 'Apartados_Hechos',
  };

  const fileName = `${safeCompany}_${typeSlug[reportType]}_${data.todayIso}.xlsx`;
  XLSX.writeFile(wb, fileName);
  return fileName;
}

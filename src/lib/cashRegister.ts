import { getSalePaymentBreakdown, toMillis } from './utils';
import type {
  AppTimestamp,
  CashRegisterShift,
  LayawayPayment,
  Sale,
  SaleReturn,
} from '../types/boutique';

export interface CashDenomination {
  key: string;
  label: string;
  shortLabel: string;
  value: number;
  kind: 'bill' | 'coin';
}

export const MXN_DENOMINATIONS: CashDenomination[] = [
  { key: 'bill_1000', label: 'Billete $1,000', shortLabel: '$1,000', value: 1000, kind: 'bill' },
  { key: 'bill_500', label: 'Billete $500', shortLabel: '$500', value: 500, kind: 'bill' },
  { key: 'bill_200', label: 'Billete $200', shortLabel: '$200', value: 200, kind: 'bill' },
  { key: 'bill_100', label: 'Billete $100', shortLabel: '$100', value: 100, kind: 'bill' },
  { key: 'bill_50', label: 'Billete $50', shortLabel: '$50', value: 50, kind: 'bill' },
  { key: 'bill_20', label: 'Billete $20', shortLabel: '$20', value: 20, kind: 'bill' },
  { key: 'coin_20', label: 'Moneda $20', shortLabel: '$20', value: 20, kind: 'coin' },
  { key: 'coin_10', label: 'Moneda $10', shortLabel: '$10', value: 10, kind: 'coin' },
  { key: 'coin_5', label: 'Moneda $5', shortLabel: '$5', value: 5, kind: 'coin' },
  { key: 'coin_2', label: 'Moneda $2', shortLabel: '$2', value: 2, kind: 'coin' },
  { key: 'coin_1', label: 'Moneda $1', shortLabel: '$1', value: 1, kind: 'coin' },
  { key: 'coin_050', label: 'Moneda $0.50', shortLabel: '$0.50', value: 0.5, kind: 'coin' },
];

export const BILL_DENOMINATIONS = MXN_DENOMINATIONS.filter((d) => d.kind === 'bill');
export const COIN_DENOMINATIONS = MXN_DENOMINATIONS.filter((d) => d.kind === 'coin');

export function roundCurrency(val: number): number {
  return Number((Number.isFinite(val) ? val : 0).toFixed(2));
}

export function createEmptyDenominationCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const d of MXN_DENOMINATIONS) {
    counts[d.key] = 0;
  }
  return counts;
}

export function computeDenominationTotals(counts: Record<string, number>) {
  const billsTotal = roundCurrency(
    BILL_DENOMINATIONS.reduce((sum, d) => sum + (counts[d.key] || 0) * d.value, 0)
  );
  const coinsTotal = roundCurrency(
    COIN_DENOMINATIONS.reduce((sum, d) => sum + (counts[d.key] || 0) * d.value, 0)
  );
  const grandTotal = roundCurrency(billsTotal + coinsTotal);
  const totalUnits = MXN_DENOMINATIONS.reduce((sum, d) => sum + (counts[d.key] || 0), 0);
  return { billsTotal, coinsTotal, grandTotal, totalUnits };
}

export interface IndividualShiftSummary {
  directSalesCount: number;
  directSalesCash: number;
  directSalesCard: number;
  directSalesTransfer: number;
  directSalesTotal: number;
  layawayPaymentsCount: number;
  layawayCash: number;
  layawayCard: number;
  layawayTransfer: number;
  layawayTotal: number;
  returnsCount: number;
  returnsCash: number;
  returnsCard: number;
  returnsTransfer: number;
  returnsTotal: number;
  expectedCashTotal: number;
  totalCard: number;
  totalTransfer: number;
  grandTotalIncome: number;
}

export function computeIndividualShiftSummary(
  targetShift: CashRegisterShift | null,
  sources: {
    sales: Sale[];
    layawayPayments: LayawayPayment[];
    saleReturns: SaleReturn[];
  }
): IndividualShiftSummary {
  if (!targetShift) {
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
      expectedCashTotal: 0,
      totalCard: 0,
      totalTransfer: 0,
      grandTotalIncome: 0,
    };
  }

  const openedMs = toMillis(targetShift.openedAt) || Date.now();
  const ownerUid = targetShift.openedByUid;
  const shiftBranch = targetShift.branchId;

  const shiftSales = sources.sales.filter((s) => {
    if (s.branchId !== shiftBranch) return false;
    if (ownerUid && s.sellerUid !== ownerUid) return false;
    if (s.status === 'cancelada') return false;
    const ms = toMillis(s.createdAt);
    if (!ms) return false;
    return ms >= openedMs;
  });

  const shiftLayawayPayments = sources.layawayPayments.filter((p) => {
    if (p.branchId !== shiftBranch) return false;
    if (ownerUid && p.sellerUid !== ownerUid) return false;
    const ms = toMillis(p.createdAt);
    if (!ms) return false;
    return ms >= openedMs;
  });

  const shiftReturns = sources.saleReturns.filter((r) => {
    if (r.branchId !== shiftBranch) return false;
    if (ownerUid && r.processedByUid !== ownerUid) return false;
    const ms = toMillis(r.createdAt);
    if (!ms) return false;
    return ms >= openedMs;
  });

  let directSalesCash = 0;
  let directSalesCard = 0;
  let directSalesTransfer = 0;

  for (const s of shiftSales) {
    const split = getSalePaymentBreakdown(s);
    directSalesCash += split.cash;
    directSalesCard += split.card;
    directSalesTransfer += split.transfer;
  }

  let layawayCash = 0;
  let layawayCard = 0;
  let layawayTransfer = 0;

  for (const p of shiftLayawayPayments) {
    const amt = Number(p.amount) || 0;
    if (p.paymentMethod === 'Efectivo') layawayCash += amt;
    else if (p.paymentMethod === 'Tarjeta') layawayCard += amt;
    else if (p.paymentMethod === 'Transferencia') layawayTransfer += amt;
  }

  let returnsCash = 0;
  let returnsCard = 0;
  let returnsTransfer = 0;

  for (const r of shiftReturns) {
    const amt = Number(r.totalRefund) || 0;
    if (r.refundMethod === 'Efectivo') returnsCash += amt;
    else if (r.refundMethod === 'Tarjeta') returnsCard += amt;
    else if (r.refundMethod === 'Transferencia') returnsTransfer += amt;
  }

  directSalesCash = roundCurrency(directSalesCash);
  directSalesCard = roundCurrency(directSalesCard);
  directSalesTransfer = roundCurrency(directSalesTransfer);
  const directSalesTotal = roundCurrency(directSalesCash + directSalesCard + directSalesTransfer);

  layawayCash = roundCurrency(layawayCash);
  layawayCard = roundCurrency(layawayCard);
  layawayTransfer = roundCurrency(layawayTransfer);
  const layawayTotal = roundCurrency(layawayCash + layawayCard + layawayTransfer);

  returnsCash = roundCurrency(returnsCash);
  returnsCard = roundCurrency(returnsCard);
  returnsTransfer = roundCurrency(returnsTransfer);
  const returnsTotal = roundCurrency(returnsCash + returnsCard + returnsTransfer);

  const expectedCashTotal = roundCurrency(
    (Number(targetShift.openingFund) || 0) + directSalesCash + layawayCash - returnsCash
  );
  const totalCard = roundCurrency(directSalesCard + layawayCard - returnsCard);
  const totalTransfer = roundCurrency(directSalesTransfer + layawayTransfer - returnsTransfer);
  const grandTotalIncome = roundCurrency(directSalesTotal + layawayTotal - returnsTotal);

  const localSummary: IndividualShiftSummary = {
    directSalesCount: shiftSales.length,
    directSalesCash,
    directSalesCard,
    directSalesTransfer,
    directSalesTotal,
    layawayPaymentsCount: shiftLayawayPayments.length,
    layawayCash,
    layawayCard,
    layawayTransfer,
    layawayTotal,
    returnsCount: shiftReturns.length,
    returnsCash,
    returnsCard,
    returnsTransfer,
    returnsTotal,
    expectedCashTotal,
    totalCard,
    totalTransfer,
    grandTotalIncome,
  };

  const hasServerSummary =
    typeof targetShift.grandTotalIncome === 'number' &&
    typeof targetShift.expectedCashTotal === 'number' &&
    typeof targetShift.directSalesCount === 'number';

  if (hasServerSummary) {
    const serverOps =
      (targetShift.directSalesCount || 0) +
      (targetShift.layawayPaymentsCount || 0) +
      (targetShift.returnsCount || 0);
    const localOps =
      localSummary.directSalesCount +
      localSummary.layawayPaymentsCount +
      localSummary.returnsCount;
    if (serverOps >= localOps) {
      return {
        directSalesCount: Number(targetShift.directSalesCount || 0),
        directSalesCash: Number(targetShift.directSalesCash || 0),
        directSalesCard: Number(targetShift.directSalesCard || 0),
        directSalesTransfer: Number(targetShift.directSalesTransfer || 0),
        directSalesTotal: Number(targetShift.directSalesTotal || 0),
        layawayPaymentsCount: Number(targetShift.layawayPaymentsCount || 0),
        layawayCash: Number(targetShift.layawayCash || 0),
        layawayCard: Number(targetShift.layawayCard || 0),
        layawayTransfer: Number(targetShift.layawayTransfer || 0),
        layawayTotal: Number(targetShift.layawayTotal || 0),
        returnsCount: Number(targetShift.returnsCount || 0),
        returnsCash: Number(targetShift.returnsCash || 0),
        returnsCard: Number(targetShift.returnsCard || 0),
        returnsTransfer: Number(targetShift.returnsTransfer || 0),
        returnsTotal: Number(targetShift.returnsTotal || 0),
        expectedCashTotal: Number(targetShift.expectedCashTotal || 0),
        totalCard: Number(targetShift.totalCard || 0),
        totalTransfer: Number(targetShift.totalTransfer || 0),
        grandTotalIncome: Number(targetShift.grandTotalIncome || 0),
      };
    }
  }

  return localSummary;
}

function toLocalIsoDateFromMs(ms: number): string {
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isLaggingCashShift(
  openedAt: AppTimestamp | null | undefined,
  nowMs: number = Date.now()
): boolean {
  const openedMs = toMillis(openedAt);
  if (!openedMs) return false;
  const elapsedMs = Math.max(0, nowMs - openedMs);
  if (elapsedMs > 12 * 60 * 60 * 1000) return true;
  const openedDay = toLocalIsoDateFromMs(openedMs);
  const today = toLocalIsoDateFromMs(nowMs);
  return openedDay < today;
}

export function formatElapsedDuration(
  openedAt: AppTimestamp | null | undefined,
  nowMs: number = Date.now()
): string {
  const openedMs = toMillis(openedAt);
  if (!openedMs) return 'Sincronizando...';
  const diffMs = Math.max(0, nowMs - openedMs);
  const totalMinutes = Math.floor(diffMs / 60000);
  if (totalMinutes < 1) return 'Menos de 1 min';
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) {
    return `${days} d ${hours} h`;
  }
  if (hours > 0) {
    return `${hours} h ${mins} min`;
  }
  return `${mins} min`;
}

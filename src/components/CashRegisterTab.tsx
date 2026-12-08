import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Banknote,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Coins,
  CreditCard,
  Eye,
  History,
  Lock,
  Minus,
  Plus,
  Printer,
  RotateCcw,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { layawayService, salesService } from '../services/dataProvider';
import {
  formatCurrency,
  formatDateTime,
  getSalePaymentBreakdown,
  toMillis,
  truncateStr,
} from '../lib/utils';
import { useAuth } from '../context/AuthContext';
import {
  FIELD_LIMITS,
  type BranchId,
  type CashRegisterShift,
  type LayawayPayment,
  type Sale,
  type SaleReturn,
} from '../types/boutique';
import { ThermalTicketModal } from './ThermalTicketModal';

interface CashRegisterTabProps {
  activeBranch: BranchId;
  sales: Sale[];
  onPrintingChange?: (printing: boolean) => void;
  onGoToRegister?: () => void;
}

type PrintableShift = CashRegisterShift & {
  openedLocallyAt?: Date;
  closedLocallyAt?: Date;
};

function round2(val: number): number {
  return Number((Number.isFinite(val) ? val : 0).toFixed(2));
}

interface CashDenomination {
  key: string;
  label: string;
  shortLabel: string;
  value: number;
  kind: 'bill' | 'coin';
}

const MXN_DENOMINATIONS: CashDenomination[] = [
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

const BILL_DENOMINATIONS = MXN_DENOMINATIONS.filter((d) => d.kind === 'bill');
const COIN_DENOMINATIONS = MXN_DENOMINATIONS.filter((d) => d.kind === 'coin');

function createEmptyDenominationCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const d of MXN_DENOMINATIONS) {
    counts[d.key] = 0;
  }
  return counts;
}

export function CashRegisterTab({
  activeBranch,
  sales,
  onPrintingChange,
  onGoToRegister,
}: CashRegisterTabProps) {
  const { profile, getBranchName } = useAuth();
  const isAdmin = profile?.rol === 'admin';

  const [shifts, setShifts] = useState<CashRegisterShift[]>([]);
  const [loadingShifts, setLoadingShifts] = useState(true);
  const [layawayPayments, setLayawayPayments] = useState<LayawayPayment[]>([]);
  const [loadingPayments, setLoadingPayments] = useState(true);
  const [saleReturns, setSaleReturns] = useState<SaleReturn[]>([]);
  const [loadingReturns, setLoadingReturns] = useState(true);

  const [countedCashInput, setCountedCashInput] = useState('');
  const [observations, setObservations] = useState('');
  const [closingSubmitting, setClosingSubmitting] = useState(false);
  const [showDenominationCounter, setShowDenominationCounter] = useState(true);
  const [denominationCounts, setDenominationCounts] = useState<Record<string, number>>(
    createEmptyDenominationCounts
  );

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [printingShift, setPrintingShift] = useState<PrintableShift | null>(null);
  const [inspectedShift, setInspectedShift] = useState<CashRegisterShift | null>(null);
  const [adminClosingShift, setAdminClosingShift] = useState<CashRegisterShift | null>(null);
  const [adminCountedCashInput, setAdminCountedCashInput] = useState('');
  const [adminObservations, setAdminObservations] = useState('');
  const [adminClosingSubmitting, setAdminClosingSubmitting] = useState(false);

  useEffect(() => {
    onPrintingChange?.(Boolean(printingShift));
    return () => {
      onPrintingChange?.(false);
    };
  }, [printingShift, onPrintingChange]);

  // Subscribe to cash_registers (admin sees all branches' open shifts + history; seller sees only own open shift)
  useEffect(() => {
    if (!profile) return;
    setLoadingShifts(true);

    const unsub = salesService.subscribeCashShifts(
      isAdmin ? 'all' : activeBranch,
      (list) => {
        const sorted = [...list].sort((a, b) => {
          const ta = toMillis(a.openedAt) || Date.now();
          const tb = toMillis(b.openedAt) || Date.now();
          return tb - ta;
        });
        setShifts(sorted);
        setLoadingShifts(false);
      },
      (err) => {
        setLoadingShifts(false);
        console.error(err);
      }
    );

    return () => unsub();
  }, [profile?.id, activeBranch, isAdmin]);

  // Subscribe to layaway_payments (admin loads across branches for live monitor; seller only activeBranch)
  useEffect(() => {
    if (!profile) return;
    setLoadingPayments(true);

    const unsub = layawayService.subscribeLayawayPayments(
      isAdmin ? { limitCount: 250 } : { branchId: activeBranch, limitCount: 250 },
      (list) => {
        setLayawayPayments(list);
        setLoadingPayments(false);
      },
      (err) => {
        setLoadingPayments(false);
        console.error(err);
      }
    );

    return () => unsub();
  }, [profile?.id, activeBranch, isAdmin]);

  // Subscribe to sale_returns (admin loads across branches for live monitor; seller only activeBranch)
  useEffect(() => {
    if (!profile) return;
    setLoadingReturns(true);

    const unsub = salesService.subscribeSaleReturns(
      isAdmin ? { limitCount: 250 } : { branchId: activeBranch, limitCount: 250 },
      (list) => {
        setSaleReturns(list);
        setLoadingReturns(false);
      },
      (err) => {
        setLoadingReturns(false);
        console.error(err);
      }
    );

    return () => unsub();
  }, [profile?.id, activeBranch, isAdmin]);

  // Reset form inputs when switching branch
  useEffect(() => {
    setCountedCashInput('');
    setDenominationCounts(createEmptyDenominationCounts());
    setObservations('');
    setFeedback(null);
    setInspectedShift(null);
    setAdminClosingShift(null);
  }, [activeBranch]);

  // Turno abierto individual del usuario autenticado en la sucursal activa
  const openShift = useMemo(
    () =>
      shifts.find(
        (s) =>
          s.status === 'open' &&
          s.openedByUid === profile?.id &&
          s.branchId === activeBranch
      ) || null,
    [shifts, profile?.id, activeBranch]
  );

  // Monitor de todas las cajas abiertas en turno (exclusivo Administrador)
  const activeOpenShifts = useMemo(
    () => (isAdmin ? shifts.filter((s) => s.status === 'open') : []),
    [shifts, isAdmin]
  );

  const closedShifts = useMemo(
    () =>
      isAdmin
        ? shifts.filter((s) => s.status === 'closed' && s.branchId === activeBranch)
        : [],
    [shifts, isAdmin, activeBranch]
  );

  const computeIndividualShiftSummary = (targetShift: CashRegisterShift | null) => {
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

    const shiftSales = sales.filter((s) => {
      if (s.branchId !== shiftBranch) return false;
      if (ownerUid && s.sellerUid !== ownerUid) return false;
      if (s.status === 'cancelada') return false;
      const ms = toMillis(s.createdAt);
      if (!ms) return false;
      return ms >= openedMs;
    });

    const shiftLayawayPayments = layawayPayments.filter((p) => {
      if (p.branchId !== shiftBranch) return false;
      if (ownerUid && p.sellerUid !== ownerUid) return false;
      const ms = toMillis(p.createdAt);
      if (!ms) return false;
      return ms >= openedMs;
    });

    const shiftReturns = saleReturns.filter((r) => {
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

    directSalesCash = round2(directSalesCash);
    directSalesCard = round2(directSalesCard);
    directSalesTransfer = round2(directSalesTransfer);
    const directSalesTotal = round2(directSalesCash + directSalesCard + directSalesTransfer);

    layawayCash = round2(layawayCash);
    layawayCard = round2(layawayCard);
    layawayTransfer = round2(layawayTransfer);
    const layawayTotal = round2(layawayCash + layawayCard + layawayTransfer);

    returnsCash = round2(returnsCash);
    returnsCard = round2(returnsCard);
    returnsTransfer = round2(returnsTransfer);
    const returnsTotal = round2(returnsCash + returnsCard + returnsTransfer);

    const expectedCashTotal = round2(
      (Number(targetShift.openingFund) || 0) + directSalesCash + layawayCash - returnsCash
    );
    const totalCard = round2(directSalesCard + layawayCard - returnsCard);
    const totalTransfer = round2(directSalesTransfer + layawayTransfer - returnsTransfer);
    const grandTotalIncome = round2(directSalesTotal + layawayTotal - returnsTotal);

    const localSummary = {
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
  };

  const shiftSummary = useMemo(
    () => computeIndividualShiftSummary(openShift),
    [openShift, sales, layawayPayments, saleReturns]
  );

  const adminClosingSummary = useMemo(
    () => computeIndividualShiftSummary(adminClosingShift),
    [adminClosingShift, sales, layawayPayments, saleReturns]
  );

  const denominationTotals = useMemo(() => {
    const billsTotal = round2(
      BILL_DENOMINATIONS.reduce(
        (sum, d) => sum + (denominationCounts[d.key] || 0) * d.value,
        0
      )
    );
    const coinsTotal = round2(
      COIN_DENOMINATIONS.reduce(
        (sum, d) => sum + (denominationCounts[d.key] || 0) * d.value,
        0
      )
    );
    const grandTotal = round2(billsTotal + coinsTotal);
    const totalUnits = MXN_DENOMINATIONS.reduce(
      (sum, d) => sum + (denominationCounts[d.key] || 0),
      0
    );
    return { billsTotal, coinsTotal, grandTotal, totalUnits };
  }, [denominationCounts]);

  const updateDenominationCount = (key: string, nextRaw: number) => {
    const cleanQty = Math.max(0, Math.floor(Number.isFinite(nextRaw) ? nextRaw : 0));
    setDenominationCounts((prev) => {
      const next = { ...prev, [key]: cleanQty };
      const nextTotal = round2(
        MXN_DENOMINATIONS.reduce((sum, d) => sum + (next[d.key] || 0) * d.value, 0)
      );
      setCountedCashInput(nextTotal.toFixed(2));
      return next;
    });
  };

  const handleClearDenominationCounter = () => {
    setDenominationCounts(createEmptyDenominationCounts());
    setCountedCashInput('');
  };

  const handleAppendDenominationSummary = () => {
    const parts = MXN_DENOMINATIONS.filter((d) => (denominationCounts[d.key] || 0) > 0).map(
      (d) => `${denominationCounts[d.key]}x${d.shortLabel}`
    );
    if (parts.length === 0) return;
    const summaryText = `Arqueo: ${parts.join(', ')} = ${formatCurrency(denominationTotals.grandTotal)}`;
    setObservations((prev) => {
      const trimmed = prev.trim();
      const combined = trimmed ? `${trimmed} | ${summaryText}` : summaryText;
      return truncateStr(combined, FIELD_LIMITS.OBSERVATIONS_MAX);
    });
  };

  if (!profile) return null;

  const branchName = getBranchName(activeBranch);
  const countedCashTrimmed = countedCashInput.trim();
  const hasCountedCash = countedCashTrimmed !== '' && !Number.isNaN(Number(countedCashTrimmed));
  const countedCash = hasCountedCash ? Math.max(0, round2(Number(countedCashTrimmed))) : 0;
  const rawDiff = hasCountedCash ? round2(countedCash - shiftSummary.expectedCashTotal) : 0;
  const difference = Math.abs(rawDiff) < 0.01 ? 0 : rawDiff;

  const handleCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!openShift) return;
    if (!openShift.openedAt) {
      setFeedback({
        type: 'error',
        text: 'Espera un segundo a que se confirme la marca de tiempo de apertura en el servidor.',
      });
      return;
    }

    if (!hasCountedCash || countedCash < 0) {
      setFeedback({
        type: 'error',
        text: 'Ingresa el efectivo físico contado en el cajón para realizar el arqueo.',
      });
      return;
    }

    const cleanObs = truncateStr(observations, FIELD_LIMITS.OBSERVATIONS_MAX);
    const diffLabel =
      difference === 0
        ? 'Cuadre exacto ($0.00)'
        : difference > 0
          ? `Sobrante de ${formatCurrency(difference)}`
          : `Faltante de ${formatCurrency(Math.abs(difference))}`;

    setClosingSubmitting(true);
    try {
      const completedReport = await salesService.closeCashShift(
        {
          shift: openShift,
          branchId: activeBranch,
          branchName,
          summary: shiftSummary,
          countedCash,
          difference,
          observations: cleanObs,
        },
        {
          id: profile.id,
          nombreCompleto: profile.nombreCompleto,
          usuario: profile.usuario,
          sucursalAsignada: profile.sucursalAsignada,
        }
      );

      setCountedCashInput('');
      setDenominationCounts(createEmptyDenominationCounts());
      setObservations('');
      setPrintingShift(completedReport);
      setFeedback({
        type: 'success',
        text: `Cierre de caja ${openShift.folio} guardado (${diffLabel}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo cerrar la caja.',
      });
    } finally {
      setClosingSubmitting(false);
    }
  };

  const adminCountedTrimmed = adminCountedCashInput.trim();
  const hasAdminCountedCash =
    adminCountedTrimmed !== '' && !Number.isNaN(Number(adminCountedTrimmed));
  const adminCountedCash = hasAdminCountedCash
    ? Math.max(0, round2(Number(adminCountedTrimmed)))
    : 0;
  const adminRawDiff = hasAdminCountedCash
    ? round2(adminCountedCash - adminClosingSummary.expectedCashTotal)
    : 0;
  const adminDifference = Math.abs(adminRawDiff) < 0.01 ? 0 : adminRawDiff;

  const handleOpenAdminCloseModal = (targetShift: CashRegisterShift) => {
    setAdminClosingShift(targetShift);
    setAdminCountedCashInput('');
    setAdminObservations('');
  };

  const handleConfirmAdminCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !adminClosingShift) return;
    setFeedback(null);

    if (!hasAdminCountedCash || adminCountedCash < 0) {
      setFeedback({
        type: 'error',
        text: 'Ingresa el efectivo físico contado para ejecutar el cierre administrativo.',
      });
      return;
    }

    const cleanObs = truncateStr(
      adminObservations.trim() ||
        `Cierre administrativo ejecutado por ${profile.nombreCompleto} sobre turno de ${adminClosingShift.openedByName}.`,
      FIELD_LIMITS.OBSERVATIONS_MAX
    );

    const diffLabel =
      adminDifference === 0
        ? 'Cuadre exacto ($0.00)'
        : adminDifference > 0
          ? `Sobrante de ${formatCurrency(adminDifference)}`
          : `Faltante de ${formatCurrency(Math.abs(adminDifference))}`;

    setAdminClosingSubmitting(true);
    try {
      const completedReport = await salesService.closeCashShift(
        {
          shift: adminClosingShift,
          branchId: adminClosingShift.branchId,
          branchName: adminClosingShift.branchName || getBranchName(adminClosingShift.branchId),
          summary: adminClosingSummary,
          countedCash: adminCountedCash,
          difference: adminDifference,
          observations: cleanObs,
        },
        {
          id: profile.id,
          nombreCompleto: profile.nombreCompleto,
          usuario: profile.usuario,
          sucursalAsignada: profile.sucursalAsignada,
        }
      );

      const closedFolio = adminClosingShift.folio;
      const closedOwner = adminClosingShift.openedByName;
      setAdminClosingShift(null);
      setAdminCountedCashInput('');
      setAdminObservations('');
      setPrintingShift(completedReport);
      setFeedback({
        type: 'success',
        text: `Cierre administrativo ${closedFolio} (turno de ${closedOwner}) guardado (${diffLabel}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo completar el cierre administrativo.',
      });
    } finally {
      setAdminClosingSubmitting(false);
    }
  };

  const renderDiffStatus = (diffVal: number) => {
    if (Math.abs(diffVal) < 0.01) {
      return (
        <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-semibold">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>Cuadre exacto</span>
        </span>
      );
    }
    if (diffVal > 0) {
      return (
        <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400 font-semibold">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>Sobrante (+{formatCurrency(diffVal)})</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-red-700 dark:text-red-400 font-semibold">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span>Faltante (-{formatCurrency(Math.abs(diffVal))})</span>
      </span>
    );
  };

  return (
    <div className="space-y-6">
      <div className={printingShift ? 'space-y-6 no-print' : 'space-y-6'}>
        {feedback && (
          <div
            className={`rounded-lg border px-4 py-3 text-xs ${
              feedback.type === 'success'
                ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {loadingShifts || loadingPayments || loadingReturns ? (
          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 space-y-3">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-12 rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse"
              />
            ))}
          </div>
        ) : !openShift ? (
          /* Estado sin turno abierto (enfoque en monitoreo e historial) */
          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-4">
              <div className="w-11 h-11 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/50 flex items-center justify-center text-amber-700 dark:text-amber-400 shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                  Sin turno abierto a tu nombre — {branchName}
                </h2>
                <p className="text-xs sm:text-sm text-stone-500 dark:text-zinc-400 mt-1 max-w-xl">
                  Para comenzar a cobrar ventas, devoluciones o apartados en esta sucursal, abre tu propio turno registrando tu fondo inicial desde la pestaña <span className="font-medium text-stone-700 dark:text-zinc-300">Caja / Cobro</span>.
                  {isAdmin && ' Debajo puedes monitorear todas las cajas abiertas activas y revisar los cortes cerrados.'}
                </p>
              </div>
            </div>

            {onGoToRegister && (
              <button
                type="button"
                onClick={onGoToRegister}
                className="px-4 py-2.5 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Ir a Caja / Cobro para Abrir
              </button>
            )}
          </div>
        ) : (
          /* Active Shift Summary + Arqueo y Cierre */
          <div className="space-y-6">
            {/* Active Shift Banner */}
            <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/50 flex items-center justify-center text-emerald-700 dark:text-emerald-400 shrink-0">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                      Tu Turno Abierto · {branchName}
                    </h2>
                    <span className="font-mono-tabular text-xs font-semibold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 px-2 py-0.5 rounded-md">
                      {openShift.folio}
                    </span>
                  </div>
                  <p className="text-xs text-stone-500 dark:text-zinc-400 mt-1">
                    Responsable: <span className="font-medium text-stone-700 dark:text-zinc-300">{openShift.openedByName}</span> (@{openShift.openedByUsuario}) ·{' '}
                    <span className="font-mono-tabular">
                      {openShift.openedAt ? formatDateTime(openShift.openedAt) : 'Sincronizando...'}
                    </span>
                  </p>
                </div>
              </div>

              <div className="text-left sm:text-right border-t sm:border-t-0 pt-3 sm:pt-0 border-stone-100 dark:border-zinc-800">
                <span className="block text-[11px] uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                  Fondo inicial en caja
                </span>
                <span className="font-mono-tabular text-lg font-bold text-stone-900 dark:text-zinc-100">
                  {formatCurrency(openShift.openingFund)}
                </span>
              </div>
            </div>

            {/* KPI Summary Row */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
                <div className="flex items-center justify-between text-xs text-stone-500 dark:text-zinc-400">
                  <span>Total Efectivo esperado en caja</span>
                  <Banknote className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                </div>
                <p className="mt-2 font-mono-tabular text-2xl font-bold text-stone-900 dark:text-zinc-100">
                  {formatCurrency(shiftSummary.expectedCashTotal)}
                </p>
                <p className="mt-1 text-[11px] text-stone-500 dark:text-zinc-400 font-mono-tabular">
                  Fondo {formatCurrency(openShift.openingFund)} + Efec.{' '}
                  {formatCurrency(shiftSummary.directSalesCash + shiftSummary.layawayCash)}
                  {shiftSummary.returnsCash > 0 ? ` - Dev. ${formatCurrency(shiftSummary.returnsCash)}` : ''}
                </p>
              </div>

              <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
                <div className="flex items-center justify-between text-xs text-stone-500 dark:text-zinc-400">
                  <span>Total Tarjeta</span>
                  <CreditCard className="w-4 h-4 text-stone-600 dark:text-zinc-400" />
                </div>
                <p className="mt-2 font-mono-tabular text-2xl font-bold text-stone-900 dark:text-zinc-100">
                  {formatCurrency(shiftSummary.totalCard)}
                </p>
                <p className="mt-1 text-[11px] text-stone-500 dark:text-zinc-400 font-mono-tabular">
                  Ventas {formatCurrency(shiftSummary.directSalesCard)} + Abonos{' '}
                  {formatCurrency(shiftSummary.layawayCard)}
                  {shiftSummary.returnsCard > 0 ? ` - Dev. ${formatCurrency(shiftSummary.returnsCard)}` : ''}
                </p>
              </div>

              <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
                <div className="flex items-center justify-between text-xs text-stone-500 dark:text-zinc-400">
                  <span>Total Transferencia</span>
                  <ArrowRightLeft className="w-4 h-4 text-stone-600 dark:text-zinc-400" />
                </div>
                <p className="mt-2 font-mono-tabular text-2xl font-bold text-stone-900 dark:text-zinc-100">
                  {formatCurrency(shiftSummary.totalTransfer)}
                </p>
                <p className="mt-1 text-[11px] text-stone-500 dark:text-zinc-400 font-mono-tabular">
                  Ventas {formatCurrency(shiftSummary.directSalesTransfer)} + Abonos{' '}
                  {formatCurrency(shiftSummary.layawayTransfer)}
                  {shiftSummary.returnsTransfer > 0 ? ` - Dev. ${formatCurrency(shiftSummary.returnsTransfer)}` : ''}
                </p>
              </div>

              <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-4">
                <div className="flex items-center justify-between text-xs text-amber-800 dark:text-amber-300 font-medium">
                  <span>Ingresos netos del turno</span>
                  <Calculator className="w-4 h-4" />
                </div>
                <p className="mt-2 font-mono-tabular text-2xl font-bold text-stone-900 dark:text-zinc-100">
                  {formatCurrency(shiftSummary.grandTotalIncome)}
                </p>
                <p className="mt-1 text-[11px] text-stone-600 dark:text-zinc-400 font-mono-tabular">
                  {shiftSummary.directSalesCount} venta(s) · {shiftSummary.layawayPaymentsCount} abono(s)
                  {shiftSummary.returnsCount > 0 ? ` · ${shiftSummary.returnsCount} dev.` : ''}
                </p>
              </div>
            </div>

            {/* Breakdown Tables + Arqueo & Cierre Form */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left: Detailed Breakdown */}
              <div className="lg:col-span-7 rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
                <div className="px-5 py-4 border-b border-stone-200 dark:border-zinc-800">
                  <h3 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                    Desglose Individual en Tiempo Real
                  </h3>
                  <p className="text-xs text-stone-500 dark:text-zinc-400 mt-0.5">
                    Ventas directas, abonos de apartados y devoluciones realizados únicamente por ti desde la apertura de tu turno.
                  </p>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-medium text-stone-500 dark:text-zinc-400">
                        <th className="py-3 px-4">Concepto</th>
                        <th className="py-3 px-4 text-right whitespace-nowrap">Efectivo</th>
                        <th className="py-3 px-4 text-right whitespace-nowrap">Tarjeta</th>
                        <th className="py-3 px-4 text-right whitespace-nowrap">Transferencia</th>
                        <th className="py-3 px-4 text-right whitespace-nowrap">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                      <tr>
                        <td className="py-3 px-4">
                          <div className="font-medium text-stone-900 dark:text-zinc-100">
                            Ventas directas
                          </div>
                          <div className="text-xs text-stone-500 dark:text-zinc-400 font-mono-tabular">
                            {shiftSummary.directSalesCount} ticket(s) emitido(s)
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                          {formatCurrency(shiftSummary.directSalesCash)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                          {formatCurrency(shiftSummary.directSalesCard)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                          {formatCurrency(shiftSummary.directSalesTransfer)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                          {formatCurrency(shiftSummary.directSalesTotal)}
                        </td>
                      </tr>

                      <tr>
                        <td className="py-3 px-4">
                          <div className="font-medium text-stone-900 dark:text-zinc-100">
                            Abonos de apartados
                          </div>
                          <div className="text-xs text-stone-500 dark:text-zinc-400 font-mono-tabular">
                            {shiftSummary.layawayPaymentsCount} abono(s) recibido(s)
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                          {formatCurrency(shiftSummary.layawayCash)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                          {formatCurrency(shiftSummary.layawayCard)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                          {formatCurrency(shiftSummary.layawayTransfer)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                          {formatCurrency(shiftSummary.layawayTotal)}
                        </td>
                      </tr>

                      <tr>
                        <td className="py-3 px-4">
                          <div className="font-medium text-red-700 dark:text-red-400">
                            Devoluciones realizadas (-)
                          </div>
                          <div className="text-xs text-stone-500 dark:text-zinc-400 font-mono-tabular">
                            {shiftSummary.returnsCount} devolución(es) en el turno
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-red-700 dark:text-red-400 whitespace-nowrap">
                          {shiftSummary.returnsCash > 0 ? `-${formatCurrency(shiftSummary.returnsCash)}` : formatCurrency(0)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-red-700 dark:text-red-400 whitespace-nowrap">
                          {shiftSummary.returnsCard > 0 ? `-${formatCurrency(shiftSummary.returnsCard)}` : formatCurrency(0)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-red-700 dark:text-red-400 whitespace-nowrap">
                          {shiftSummary.returnsTransfer > 0 ? `-${formatCurrency(shiftSummary.returnsTransfer)}` : formatCurrency(0)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular font-semibold text-red-700 dark:text-red-400 whitespace-nowrap">
                          {shiftSummary.returnsTotal > 0 ? `-${formatCurrency(shiftSummary.returnsTotal)}` : formatCurrency(0)}
                        </td>
                      </tr>

                      <tr className="bg-stone-50/70 dark:bg-zinc-950/60">
                        <td className="py-3 px-4 font-medium text-stone-700 dark:text-zinc-300">
                          Fondo inicial en efectivo
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                          {formatCurrency(openShift.openingFund)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-stone-400 dark:text-zinc-600">
                          —
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-stone-400 dark:text-zinc-600">
                          —
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                          {formatCurrency(openShift.openingFund)}
                        </td>
                      </tr>

                      <tr className="bg-stone-100/70 dark:bg-zinc-800/50 font-semibold">
                        <td className="py-3.5 px-4 text-stone-900 dark:text-zinc-100">
                          Totales del turno (incluye fondo en efectivo)
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono-tabular text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          {formatCurrency(shiftSummary.expectedCashTotal)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono-tabular text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                          {formatCurrency(shiftSummary.totalCard)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono-tabular text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                          {formatCurrency(shiftSummary.totalTransfer)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono-tabular text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                          {formatCurrency(
                            round2(openShift.openingFund + shiftSummary.grandTotalIncome)
                          )}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Right: Arqueo y Cierre Form */}
              <form
                onSubmit={handleCloseShift}
                className="lg:col-span-5 rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4"
              >
                <div className="flex items-center gap-2.5 border-b border-stone-200 dark:border-zinc-800 pb-3.5">
                  <Lock className="w-4 h-4 text-amber-700 dark:text-amber-400" />
                  <h3 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                    Arqueo y Cierre de Caja
                  </h3>
                </div>

                <div className="rounded-lg bg-stone-50 dark:bg-zinc-950 border border-stone-200 dark:border-zinc-800 px-3.5 py-2.5 flex items-center justify-between text-sm">
                  <span className="text-stone-600 dark:text-zinc-400">
                    Efectivo esperado en cajón
                  </span>
                  <span className="font-mono-tabular font-bold text-stone-900 dark:text-zinc-100">
                    {formatCurrency(shiftSummary.expectedCashTotal)}
                  </span>
                </div>

                {/* Collapsible MXN Bills & Coins Counter */}
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowDenominationCounter((prev) => !prev)}
                    aria-expanded={showDenominationCounter}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-stone-100/80 dark:hover:bg-zinc-900/60 transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 text-xs font-semibold text-stone-800 dark:text-zinc-200">
                      <Coins className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
                      <span>Usar contador de billetes y monedas</span>
                    </span>
                    <span className="inline-flex items-center gap-2">
                      <span className="font-mono-tabular text-xs font-semibold text-stone-700 dark:text-zinc-300">
                        {formatCurrency(denominationTotals.grandTotal)}
                      </span>
                      {showDenominationCounter ? (
                        <ChevronUp className="w-4 h-4 text-stone-400" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-stone-400" />
                      )}
                    </span>
                  </button>

                  {showDenominationCounter && (
                    <div className="px-3.5 pb-3.5 pt-2 border-t border-stone-200 dark:border-zinc-800 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-stone-500 dark:text-zinc-400">
                          Arqueo rápido MXN (actualiza el efectivo contado)
                        </span>
                        <button
                          type="button"
                          onClick={handleClearDenominationCounter}
                          disabled={denominationTotals.totalUnits === 0 && !countedCashInput}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-600 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-zinc-100 disabled:opacity-40 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Limpiar conteo</span>
                        </button>
                      </div>

                      {/* Billetes */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-stone-600 dark:text-zinc-400">
                          <span className="inline-flex items-center gap-1.5">
                            <Banknote className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                            <span>Billetes</span>
                          </span>
                          <span className="font-mono-tabular text-stone-700 dark:text-zinc-300">
                            {formatCurrency(denominationTotals.billsTotal)}
                          </span>
                        </div>
                        <div className="divide-y divide-stone-200/70 dark:divide-zinc-800/80 rounded-lg border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
                          {BILL_DENOMINATIONS.map((denom) => {
                            const qty = denominationCounts[denom.key] || 0;
                            const rowSubtotal = round2(qty * denom.value);
                            return (
                              <div
                                key={denom.key}
                                className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                              >
                                <span className="font-medium text-stone-800 dark:text-zinc-200 min-w-[96px]">
                                  {denom.label}
                                </span>
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => updateDenominationCount(denom.key, qty - 1)}
                                    disabled={qty <= 0}
                                    aria-label={`Restar ${denom.label}`}
                                    className="w-6 h-6 rounded border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-stone-600 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                                  >
                                    <Minus className="w-3 h-3" />
                                  </button>
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    pattern="[0-9]*"
                                    aria-label={`Cantidad de ${denom.label}`}
                                    value={String(qty)}
                                    onFocus={(e) => e.currentTarget.select()}
                                    onChange={(e) => {
                                      const digits = e.target.value.replace(/\D+/g, '');
                                      updateDenominationCount(denom.key, digits ? Number(digits) : 0);
                                    }}
                                    className="w-12 rounded border border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 px-1.5 py-0.5 text-center font-mono-tabular text-xs text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-amber-600/50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => updateDenominationCount(denom.key, qty + 1)}
                                    aria-label={`Sumar ${denom.label}`}
                                    className="w-6 h-6 rounded border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-stone-600 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
                                  >
                                    <Plus className="w-3 h-3" />
                                  </button>
                                </div>
                                <span
                                  className={`font-mono-tabular text-right min-w-[78px] ${
                                    rowSubtotal > 0
                                      ? 'font-semibold text-stone-900 dark:text-zinc-100'
                                      : 'text-stone-400 dark:text-zinc-500'
                                  }`}
                                >
                                  {formatCurrency(rowSubtotal)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* Monedas */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-stone-600 dark:text-zinc-400">
                          <span className="inline-flex items-center gap-1.5">
                            <Coins className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                            <span>Monedas</span>
                          </span>
                          <span className="font-mono-tabular text-stone-700 dark:text-zinc-300">
                            {formatCurrency(denominationTotals.coinsTotal)}
                          </span>
                        </div>
                        <div className="divide-y divide-stone-200/70 dark:divide-zinc-800/80 rounded-lg border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
                          {COIN_DENOMINATIONS.map((denom) => {
                            const qty = denominationCounts[denom.key] || 0;
                            const rowSubtotal = round2(qty * denom.value);
                            return (
                              <div
                                key={denom.key}
                                className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                              >
                                <span className="font-medium text-stone-800 dark:text-zinc-200 min-w-[96px]">
                                  {denom.label}
                                </span>
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => updateDenominationCount(denom.key, qty - 1)}
                                    disabled={qty <= 0}
                                    aria-label={`Restar ${denom.label}`}
                                    className="w-6 h-6 rounded border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-stone-600 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                                  >
                                    <Minus className="w-3 h-3" />
                                  </button>
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    pattern="[0-9]*"
                                    aria-label={`Cantidad de ${denom.label}`}
                                    value={String(qty)}
                                    onFocus={(e) => e.currentTarget.select()}
                                    onChange={(e) => {
                                      const digits = e.target.value.replace(/\D+/g, '');
                                      updateDenominationCount(denom.key, digits ? Number(digits) : 0);
                                    }}
                                    className="w-12 rounded border border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 px-1.5 py-0.5 text-center font-mono-tabular text-xs text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-amber-600/50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => updateDenominationCount(denom.key, qty + 1)}
                                    aria-label={`Sumar ${denom.label}`}
                                    className="w-6 h-6 rounded border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-stone-600 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
                                  >
                                    <Plus className="w-3 h-3" />
                                  </button>
                                </div>
                                <span
                                  className={`font-mono-tabular text-right min-w-[78px] ${
                                    rowSubtotal > 0
                                      ? 'font-semibold text-stone-900 dark:text-zinc-100'
                                      : 'text-stone-400 dark:text-zinc-500'
                                  }`}
                                >
                                  {formatCurrency(rowSubtotal)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="counted-cash-input"
                    className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5"
                  >
                    Efectivo físico contado (MXN) *
                  </label>
                  <input
                    id="counted-cash-input"
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={countedCashInput}
                    onChange={(e) => setCountedCashInput(e.target.value)}
                    placeholder="0.00"
                    className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2.5 text-base font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                  />
                </div>

                {hasCountedCash && (
                  <div
                    className={`rounded-lg border px-3.5 py-3 text-xs flex items-center justify-between ${
                      difference === 0
                        ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30'
                        : difference > 0
                          ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30'
                          : 'border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30'
                    }`}
                  >
                    <span className="text-stone-700 dark:text-zinc-300 font-medium">
                      Resultado del arqueo
                    </span>
                    <span className="font-mono-tabular">{renderDiffStatus(difference)}</span>
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label
                      htmlFor="closure-observations"
                      className="block text-xs font-medium text-stone-700 dark:text-zinc-300"
                    >
                      Observaciones de cierre (opcional)
                    </label>
                    {denominationTotals.totalUnits > 0 && (
                      <button
                        type="button"
                        onClick={handleAppendDenominationSummary}
                        className="text-[11px] font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer whitespace-nowrap"
                      >
                        Añadir desglose a observaciones
                      </button>
                    )}
                  </div>
                  <textarea
                    id="closure-observations"
                    rows={2}
                    maxLength={FIELD_LIMITS.OBSERVATIONS_MAX}
                    value={observations}
                    onChange={(e) => setObservations(e.target.value)}
                    placeholder="Ej. Turno matutino sin incidencias, comprobantes de terminal adjuntos..."
                    className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                  />
                </div>

                <button
                  type="submit"
                  disabled={closingSubmitting || !hasCountedCash || !openShift.openedAt}
                  className="w-full py-3 px-4 rounded-lg bg-amber-700 hover:bg-amber-800 dark:bg-amber-600 dark:hover:bg-amber-500 text-white font-medium text-sm transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                >
                  {closingSubmitting
                    ? 'Guardando corte de caja...'
                    : 'Cerrar Caja y Generar Comprobante'}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* Admin Monitor: Cajas Abiertas en Turno (todos los usuarios y sucursales) */}
        {isAdmin && (
          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
            <div className="px-5 py-4 border-b border-stone-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Users className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <div>
                  <h3 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                    Cajas Abiertas en Turno (Todas las Sucursales)
                  </h3>
                  <p className="text-xs text-stone-500 dark:text-zinc-400">
                    Seguimiento en tiempo real de todos los cajeros con turno activo y opción de cierre administrativo.
                  </p>
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-xs font-mono-tabular font-semibold text-emerald-800 dark:text-emerald-300">
                {activeOpenShifts.length} caja(s) activa(s)
              </span>
            </div>

            {activeOpenShifts.length === 0 ? (
              <div className="px-6 py-10 text-center text-sm text-stone-500 dark:text-zinc-400">
                No hay ninguna caja abierta en turno en este momento.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-medium text-stone-500 dark:text-zinc-400">
                      <th className="py-3 px-4 whitespace-nowrap">Usuario responsable</th>
                      <th className="py-3 px-4 whitespace-nowrap">Sucursal</th>
                      <th className="py-3 px-4 whitespace-nowrap">Hora de apertura</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Fondo inicial</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Total acumulado al momento</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                    {activeOpenShifts.map((shift) => {
                      const liveSum = computeIndividualShiftSummary(shift);
                      const isOwnShift = shift.openedByUid === profile.id;
                      const opsCount =
                        liveSum.directSalesCount +
                        liveSum.layawayPaymentsCount +
                        liveSum.returnsCount;

                      return (
                        <tr
                          key={shift.id}
                          className="hover:bg-stone-50/80 dark:hover:bg-zinc-800/40 transition-colors"
                        >
                          <td className="py-3 px-4">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-stone-900 dark:text-zinc-100">
                                {shift.openedByName}
                              </span>
                              {isOwnShift && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-[10px] font-semibold text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900/60">
                                  Tu turno
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                              @{shift.openedByUsuario || 'usuario'} · {shift.folio}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-stone-700 dark:text-zinc-300 whitespace-nowrap">
                            {shift.branchName || getBranchName(shift.branchId)}
                          </td>
                          <td className="py-3 px-4 font-mono-tabular text-xs text-stone-600 dark:text-zinc-400 whitespace-nowrap">
                            {shift.openedAt ? formatDateTime(shift.openedAt) : 'Sincronizando...'}
                          </td>
                          <td className="py-3 px-4 text-right font-mono-tabular text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                            {formatCurrency(shift.openingFund)}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100">
                              {formatCurrency(liveSum.grandTotalIncome)}
                            </div>
                            <div className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                              Efec. caja: {formatCurrency(liveSum.expectedCashTotal)} · {opsCount} op(s)
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            {isOwnShift && shift.branchId === activeBranch ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs font-medium text-emerald-800 dark:text-emerald-300">
                                Activa arriba
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleOpenAdminCloseModal(shift)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-950/70 text-xs font-medium text-amber-900 dark:text-amber-300 transition-colors cursor-pointer"
                              >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                <span>Cierre Administrativo</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Historical Closures Table (Admin Only) */}
        {isAdmin && (
          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
            <div className="px-5 py-4 border-b border-stone-200 dark:border-zinc-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-stone-500 dark:text-zinc-400" />
                <h3 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                  Historial de Cortes de Caja — {branchName}
                </h3>
              </div>
              <span className="text-xs font-mono-tabular text-stone-500 dark:text-zinc-400">
                {closedShifts.length} corte(s)
              </span>
            </div>

            {closedShifts.length === 0 ? (
              <div className="px-6 py-12 text-center text-sm text-stone-500 dark:text-zinc-400">
                Aún no se han registrado cierres de caja en {branchName}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-medium text-stone-500 dark:text-zinc-400">
                      <th className="py-3 px-4 whitespace-nowrap">Folio</th>
                      <th className="py-3 px-4 whitespace-nowrap">Cierre</th>
                      <th className="py-3 px-4">Responsable</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Esperado Efec.</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Contado Físico</th>
                      <th className="py-3 px-4 whitespace-nowrap">Resultado</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Ingresos Turno</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Comprobante</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                    {closedShifts.map((shift) => {
                      const diffVal = Number(shift.difference) || 0;
                      return (
                        <tr
                          key={shift.id}
                          className="hover:bg-stone-50/80 dark:hover:bg-zinc-800/40 transition-colors"
                        >
                          <td className="py-3 px-4 font-mono-tabular text-xs font-semibold text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                            {shift.folio}
                          </td>
                          <td className="py-3 px-4 font-mono-tabular text-xs text-stone-600 dark:text-zinc-400 whitespace-nowrap">
                            {formatDateTime(shift.closedAt || shift.openedAt)}
                          </td>
                          <td className="py-3 px-4 text-stone-700 dark:text-zinc-300">
                            <div>{shift.closedByName || shift.openedByName}</div>
                            <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                              {shift.directSalesCount || 0} venta(s) ·{' '}
                              {shift.layawayPaymentsCount || 0} abono(s)
                              {(shift.returnsCount || 0) > 0 ? ` · ${shift.returnsCount} dev.` : ''}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right font-mono-tabular text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                            {formatCurrency(shift.expectedCashTotal || 0)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono-tabular font-medium text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                            {formatCurrency(shift.countedCash || 0)}
                          </td>
                          <td className="py-3 px-4 text-xs whitespace-nowrap font-mono-tabular">
                            {renderDiffStatus(diffVal)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                            {formatCurrency(shift.grandTotalIncome || 0)}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setInspectedShift(shift)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-stone-200 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>Ver desglose</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setPrintingShift(shift)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-stone-200 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                <span>Imprimir</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Historical Closure Breakdown Inspection Modal (Admin Only) */}
      {isAdmin && inspectedShift && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 no-print"
          role="dialog"
          aria-modal="true"
          aria-label={`Desglose de cierre ${inspectedShift.folio}`}
        >
          <div className="w-full max-w-2xl rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-stone-200 dark:border-zinc-800">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                    Desglose de Cierre ·{' '}
                    <span className="font-mono-tabular">{inspectedShift.folio}</span>
                  </h3>
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-stone-100 dark:bg-zinc-800 text-stone-700 dark:text-zinc-300">
                    {inspectedShift.branchName || branchName}
                  </span>
                </div>
                <p className="text-xs text-stone-500 dark:text-zinc-400 mt-1">
                  Apertura: {inspectedShift.openedByName} ({formatDateTime(inspectedShift.openedAt)}) · Cierre:{' '}
                  {inspectedShift.closedByName || inspectedShift.openedByName} (
                  {formatDateTime(inspectedShift.closedAt || inspectedShift.openedAt)})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedShift(null)}
                className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                aria-label="Cerrar detalle"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-5 overflow-y-auto">
              {/* Top KPI Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
                  <span className="block text-[11px] text-stone-500 dark:text-zinc-400">
                    Fondo inicial
                  </span>
                  <span className="mt-1 block font-mono-tabular text-sm font-bold text-stone-900 dark:text-zinc-100">
                    {formatCurrency(inspectedShift.openingFund || 0)}
                  </span>
                </div>
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
                  <span className="block text-[11px] text-stone-500 dark:text-zinc-400">
                    Esperado efectivo
                  </span>
                  <span className="mt-1 block font-mono-tabular text-sm font-bold text-stone-900 dark:text-zinc-100">
                    {formatCurrency(inspectedShift.expectedCashTotal || 0)}
                  </span>
                </div>
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
                  <span className="block text-[11px] text-stone-500 dark:text-zinc-400">
                    Efectivo contado
                  </span>
                  <span className="mt-1 block font-mono-tabular text-sm font-bold text-stone-900 dark:text-zinc-100">
                    {formatCurrency(inspectedShift.countedCash || 0)}
                  </span>
                </div>
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
                  <span className="block text-[11px] text-stone-500 dark:text-zinc-400">
                    Diferencia
                  </span>
                  <span className="mt-1 block font-mono-tabular text-xs">
                    {renderDiffStatus(Number(inspectedShift.difference) || 0)}
                  </span>
                </div>
              </div>

              {/* Detailed Breakdown Table */}
              <div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-zinc-800">
                <table className="w-full text-left border-collapse text-xs sm:text-sm">
                  <thead>
                    <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-medium text-stone-500 dark:text-zinc-400">
                      <th className="py-2.5 px-3.5">Concepto</th>
                      <th className="py-2.5 px-3.5 text-right whitespace-nowrap">Efectivo</th>
                      <th className="py-2.5 px-3.5 text-right whitespace-nowrap">Tarjeta</th>
                      <th className="py-2.5 px-3.5 text-right whitespace-nowrap">Transferencia</th>
                      <th className="py-2.5 px-3.5 text-right whitespace-nowrap">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                    <tr>
                      <td className="py-2.5 px-3.5">
                        <div className="font-medium text-stone-900 dark:text-zinc-100">
                          Ventas directas
                        </div>
                        <div className="text-[11px] text-stone-500 dark:text-zinc-400 font-mono-tabular">
                          {inspectedShift.directSalesCount || 0} ticket(s)
                        </div>
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular">
                        {formatCurrency(inspectedShift.directSalesCash || 0)}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular">
                        {formatCurrency(inspectedShift.directSalesCard || 0)}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular">
                        {formatCurrency(inspectedShift.directSalesTransfer || 0)}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular font-semibold">
                        {formatCurrency(inspectedShift.directSalesTotal || 0)}
                      </td>
                    </tr>

                    <tr>
                      <td className="py-2.5 px-3.5">
                        <div className="font-medium text-stone-900 dark:text-zinc-100">
                          Abonos de apartados
                        </div>
                        <div className="text-[11px] text-stone-500 dark:text-zinc-400 font-mono-tabular">
                          {inspectedShift.layawayPaymentsCount || 0} abono(s)
                        </div>
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular">
                        {formatCurrency(inspectedShift.layawayCash || 0)}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular">
                        {formatCurrency(inspectedShift.layawayCard || 0)}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular">
                        {formatCurrency(inspectedShift.layawayTransfer || 0)}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular font-semibold">
                        {formatCurrency(inspectedShift.layawayTotal || 0)}
                      </td>
                    </tr>

                    <tr>
                      <td className="py-2.5 px-3.5">
                        <div className="font-medium text-red-700 dark:text-red-400">
                          Devoluciones (-)
                        </div>
                        <div className="text-[11px] text-stone-500 dark:text-zinc-400 font-mono-tabular">
                          {inspectedShift.returnsCount || 0} devolución(es)
                        </div>
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular text-red-700 dark:text-red-400">
                        {(inspectedShift.returnsCash || 0) > 0
                          ? `-${formatCurrency(inspectedShift.returnsCash || 0)}`
                          : formatCurrency(0)}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular text-red-700 dark:text-red-400">
                        {(inspectedShift.returnsCard || 0) > 0
                          ? `-${formatCurrency(inspectedShift.returnsCard || 0)}`
                          : formatCurrency(0)}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular text-red-700 dark:text-red-400">
                        {(inspectedShift.returnsTransfer || 0) > 0
                          ? `-${formatCurrency(inspectedShift.returnsTransfer || 0)}`
                          : formatCurrency(0)}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular font-semibold text-red-700 dark:text-red-400">
                        {(inspectedShift.returnsTotal || 0) > 0
                          ? `-${formatCurrency(inspectedShift.returnsTotal || 0)}`
                          : formatCurrency(0)}
                      </td>
                    </tr>

                    <tr className="bg-stone-50/70 dark:bg-zinc-950/60">
                      <td className="py-2.5 px-3.5 font-medium text-stone-700 dark:text-zinc-300">
                        Fondo inicial de caja
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular">
                        {formatCurrency(inspectedShift.openingFund || 0)}
                      </td>
                      <td className="py-2.5 px-3.5 text-right text-stone-400 dark:text-zinc-600">—</td>
                      <td className="py-2.5 px-3.5 text-right text-stone-400 dark:text-zinc-600">—</td>
                      <td className="py-2.5 px-3.5 text-right font-mono-tabular">
                        {formatCurrency(inspectedShift.openingFund || 0)}
                      </td>
                    </tr>

                    <tr className="bg-stone-100/70 dark:bg-zinc-800/50 font-semibold">
                      <td className="py-3 px-3.5 text-stone-900 dark:text-zinc-100">
                        Ingresos netos del turno
                      </td>
                      <td className="py-3 px-3.5 text-right font-mono-tabular text-emerald-700 dark:text-emerald-400">
                        {formatCurrency(inspectedShift.expectedCashTotal || 0)}
                      </td>
                      <td className="py-3 px-3.5 text-right font-mono-tabular">
                        {formatCurrency(inspectedShift.totalCard || 0)}
                      </td>
                      <td className="py-3 px-3.5 text-right font-mono-tabular">
                        {formatCurrency(inspectedShift.totalTransfer || 0)}
                      </td>
                      <td className="py-3 px-3.5 text-right font-mono-tabular">
                        {formatCurrency(inspectedShift.grandTotalIncome || 0)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {inspectedShift.observations && (
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-950 px-3.5 py-2.5 text-xs text-stone-700 dark:text-zinc-300">
                  <span className="font-semibold">Observaciones: </span>
                  <span>{inspectedShift.observations}</span>
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-stone-200 dark:border-zinc-800 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setInspectedShift(null)}
                className="px-4 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs sm:text-sm font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 cursor-pointer"
              >
                Cerrar
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = inspectedShift;
                  setInspectedShift(null);
                  setPrintingShift(target);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-xs sm:text-sm font-medium cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>Imprimir Comprobante</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Administrative Closure Modal (Admin Only) */}
      {isAdmin && adminClosingShift && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 no-print"
          role="dialog"
          aria-modal="true"
          aria-label={`Cierre administrativo ${adminClosingShift.folio}`}
        >
          <div className="w-full max-w-xl rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-stone-200 dark:border-zinc-800">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                    Cierre Administrativo ·{' '}
                    <span className="font-mono-tabular">{adminClosingShift.folio}</span>
                  </h3>
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900/60 text-amber-800 dark:text-amber-300">
                    {adminClosingShift.branchName || getBranchName(adminClosingShift.branchId)}
                  </span>
                </div>
                <p className="text-xs text-stone-500 dark:text-zinc-400 mt-1">
                  Cajero: <strong className="text-stone-800 dark:text-zinc-200">{adminClosingShift.openedByName}</strong> (@{adminClosingShift.openedByUsuario}) · Apertura:{' '}
                  {adminClosingShift.openedAt ? formatDateTime(adminClosingShift.openedAt) : '—'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAdminClosingShift(null)}
                className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                aria-label="Cancelar cierre administrativo"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmAdminCloseShift} className="p-6 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
                  <span className="block text-[11px] text-stone-500 dark:text-zinc-400">Fondo inicial</span>
                  <span className="mt-1 block font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100">
                    {formatCurrency(adminClosingShift.openingFund)}
                  </span>
                </div>
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
                  <span className="block text-[11px] text-stone-500 dark:text-zinc-400">Esperado efec.</span>
                  <span className="mt-1 block font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100">
                    {formatCurrency(adminClosingSummary.expectedCashTotal)}
                  </span>
                </div>
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
                  <span className="block text-[11px] text-stone-500 dark:text-zinc-400">Tarjeta / Transf.</span>
                  <span className="mt-1 block font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100">
                    {formatCurrency(round2(adminClosingSummary.totalCard + adminClosingSummary.totalTransfer))}
                  </span>
                </div>
                <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/20 p-3">
                  <span className="block text-[11px] text-amber-800 dark:text-amber-300">Ingresos del turno</span>
                  <span className="mt-1 block font-mono-tabular font-bold text-stone-900 dark:text-zinc-100">
                    {formatCurrency(adminClosingSummary.grandTotalIncome)}
                  </span>
                </div>
              </div>

              <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/50 dark:bg-zinc-950/40 px-3.5 py-2.5 text-xs text-stone-600 dark:text-zinc-400 flex flex-wrap gap-x-4 gap-y-1 font-mono-tabular">
                <span>Ventas: {adminClosingSummary.directSalesCount} ({formatCurrency(adminClosingSummary.directSalesTotal)})</span>
                <span>Abonos: {adminClosingSummary.layawayPaymentsCount} ({formatCurrency(adminClosingSummary.layawayTotal)})</span>
                <span>Dev.: {adminClosingSummary.returnsCount} ({formatCurrency(adminClosingSummary.returnsTotal)})</span>
              </div>

              <div>
                <label
                  htmlFor="admin-counted-cash-input"
                  className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5"
                >
                  Efectivo físico contado (MXN) *
                </label>
                <input
                  id="admin-counted-cash-input"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={adminCountedCashInput}
                  onChange={(e) => setAdminCountedCashInput(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2.5 text-base font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                />
              </div>

              {hasAdminCountedCash && (
                <div
                  className={`rounded-lg border px-3.5 py-3 text-xs flex items-center justify-between ${
                    adminDifference === 0
                      ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30'
                      : adminDifference > 0
                        ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30'
                        : 'border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30'
                  }`}
                >
                  <span className="text-stone-700 dark:text-zinc-300 font-medium">
                    Resultado del arqueo
                  </span>
                  <span className="font-mono-tabular">{renderDiffStatus(adminDifference)}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="admin-closure-observations"
                  className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5"
                >
                  Observaciones de cierre administrativo (opcional)
                </label>
                <textarea
                  id="admin-closure-observations"
                  rows={2}
                  maxLength={FIELD_LIMITS.OBSERVATIONS_MAX}
                  value={adminObservations}
                  onChange={(e) => setAdminObservations(e.target.value)}
                  placeholder="Ej. Cierre administrativo ejecutado por turno pendiente de cierre del cajero..."
                  className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setAdminClosingShift(null)}
                  className="px-4 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs sm:text-sm font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={adminClosingSubmitting || !hasAdminCountedCash}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-700 hover:bg-amber-800 dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs sm:text-sm font-medium disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>
                    {adminClosingSubmitting
                      ? 'Cerrando turno...'
                      : 'Confirmar Cierre Administrativo'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Unified Thermal Printable Comprobante de Cierre de Caja Modal */}
      {printingShift && (
        <ThermalTicketModal
          document={{ type: 'cash_closure', shift: printingShift }}
          onClose={() => setPrintingShift(null)}
        />
      )}
    </div>
  );
}

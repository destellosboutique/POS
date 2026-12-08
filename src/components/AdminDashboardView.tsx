import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  BarChart3,
  BookmarkCheck,
  Building2,
  CheckCircle2,
  ClipboardList,
  Clock,
  DollarSign,
  FileSpreadsheet,
  Globe,
  Lock,
  Package,
  RotateCcw,
  ShoppingBag,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { layawayService, salesService } from '../services/dataProvider';
import {
  computeIndividualShiftSummary,
  formatElapsedDuration,
  isLaggingCashShift,
  roundCurrency,
} from '../lib/cashRegister';
import { formatCurrency, formatDateInputValue, formatDateTime, toMillis } from '../lib/utils';
import { useAuth } from '../context/AuthContext';
import { getLocalIsoDate, getMonthStartIsoDate } from './DatePickerInput';
import { ReportGeneratorModal } from './ReportGeneratorModal';
import type {
  BranchId,
  CashRegisterShift,
  Customer,
  Layaway,
  LayawayPayment,
  OperatingScope,
  Product,
  Sale,
  SaleReturn,
} from '../types/boutique';

interface AdminDashboardViewProps {
  products: Product[];
  loadingProducts: boolean;
  customers?: Customer[];
  onNavigate: (
    tab:
      | 'pos'
      | 'layaways'
      | 'catalog_branches'
      | 'inventory'
      | 'promotions'
      | 'audits'
      | 'settings'
  ) => void;
}

type DashboardPeriod = 'today' | '7d' | '30d' | 'month';

const PERIOD_OPTIONS: { id: DashboardPeriod; label: string; shortLabel: string }[] = [
  { id: 'today', label: 'Hoy', shortLabel: 'Hoy' },
  { id: '7d', label: 'Últimos 7 días', shortLabel: '7 días' },
  { id: '30d', label: 'Últimos 30 días', shortLabel: '30 días' },
  { id: 'month', label: 'Este mes', shortLabel: 'Mes' },
];

const LOW_STOCK_THRESHOLD = 2;

function buildIsoDateRange(startIso: string, endIso: string): string[] {
  const startMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startIso);
  const endMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endIso);
  if (!startMatch || !endMatch) return [endIso];

  const cursor = new Date(
    Number(startMatch[1]),
    Number(startMatch[2]) - 1,
    Number(startMatch[3])
  );
  const end = new Date(
    Number(endMatch[1]),
    Number(endMatch[2]) - 1,
    Number(endMatch[3])
  );
  if (cursor > end) return [endIso];

  const days: string[] = [];
  let guard = 0;
  while (cursor <= end && guard < 90) {
    const y = cursor.getFullYear();
    const m = String(cursor.getMonth() + 1).padStart(2, '0');
    const d = String(cursor.getDate()).padStart(2, '0');
    days.push(`${y}-${m}-${d}`);
    cursor.setDate(cursor.getDate() + 1);
    guard += 1;
  }
  return days;
}

function formatShortDayLabel(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}`;
}

export function AdminDashboardView({
  products,
  loadingProducts,
  customers = [],
  onNavigate,
}: AdminDashboardViewProps) {
  const { profile, branding, branchList, branchIds, getBranchName } = useAuth();

  const isAdmin = profile?.rol === 'admin';
  const lockedBranchId: BranchId = useMemo(() => {
    const assigned = profile?.sucursalAsignada || '';
    if (assigned && branchIds.includes(assigned)) return assigned;
    return assigned || branchIds[0] || 'branch_1';
  }, [profile?.sucursalAsignada, branchIds]);

  const [selectedView, setSelectedView] = useState<OperatingScope>(() =>
    isAdmin ? 'general' : lockedBranchId
  );
  const [period, setPeriod] = useState<DashboardPeriod>('today');
  const [hoveredTrendDay, setHoveredTrendDay] = useState<string | null>(null);

  const [sales, setSales] = useState<Sale[]>([]);
  const [loadingSales, setLoadingSales] = useState(true);
  const [saleReturns, setSaleReturns] = useState<SaleReturn[]>([]);
  const [loadingReturns, setLoadingReturns] = useState(true);
  const [layaways, setLayaways] = useState<Layaway[]>([]);
  const [loadingLayaways, setLoadingLayaways] = useState(true);
  const [layawayPayments, setLayawayPayments] = useState<LayawayPayment[]>([]);
  const [loadingPayments, setLoadingPayments] = useState(true);
  const [cashShifts, setCashShifts] = useState<CashRegisterShift[]>([]);
  const [loadingShifts, setLoadingShifts] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showReportModal, setShowReportModal] = useState(false);

  // Enforce role-based scope lock whenever profile/branches change
  useEffect(() => {
    if (!profile) return;
    if (profile.rol !== 'admin') {
      setSelectedView(lockedBranchId);
      return;
    }
    setSelectedView((prev) => {
      if (prev === 'general' || branchIds.includes(prev)) return prev;
      return 'general';
    });
  }, [profile, lockedBranchId, branchIds]);

  const effectiveView: OperatingScope = isAdmin
    ? selectedView === 'general' || branchIds.includes(selectedView)
      ? selectedView
      : 'general'
    : lockedBranchId;
  const scopeBranchId: BranchId | null = effectiveView !== 'general' ? effectiveView : null;

  useEffect(() => {
    if (!profile) return;

    const branchParam = isAdmin ? undefined : lockedBranchId;

    setLoadingSales(true);
    const unsubSales = salesService.subscribeSales(
      { branchId: branchParam, limitCount: 2000 },
      (list) => {
        setSales(list);
        setLoadingSales(false);
      },
      (err) => {
        setLoadingSales(false);
        console.error(err);
      }
    );

    setLoadingReturns(true);
    const unsubReturns = salesService.subscribeSaleReturns(
      { branchId: branchParam, limitCount: 2000 },
      (list) => {
        setSaleReturns(list);
        setLoadingReturns(false);
      },
      (err) => {
        setLoadingReturns(false);
        console.error(err);
      }
    );

    setLoadingLayaways(true);
    const unsubLayaways = layawayService.subscribeLayaways(
      { branchId: branchParam, limitCount: 2000 },
      (list) => {
        setLayaways(list);
        setLoadingLayaways(false);
      },
      (err) => {
        setLoadingLayaways(false);
        console.error(err);
      }
    );

    setLoadingPayments(true);
    const unsubPayments = layawayService.subscribeLayawayPayments(
      { branchId: branchParam, limitCount: 2000 },
      (list) => {
        setLayawayPayments(list);
        setLoadingPayments(false);
      },
      (err) => {
        setLoadingPayments(false);
        console.error(err);
      }
    );

    setLoadingShifts(true);
    const unsubShifts = salesService.subscribeCashShifts(
      isAdmin ? 'all' : lockedBranchId,
      (list) => {
        const sorted = [...list].sort(
          (a, b) => (toMillis(b.openedAt) || 0) - (toMillis(a.openedAt) || 0)
        );
        setCashShifts(sorted);
        setLoadingShifts(false);
      },
      (err) => {
        setLoadingShifts(false);
        console.error(err);
      }
    );

    return () => {
      unsubSales();
      unsubReturns();
      unsubLayaways();
      unsubPayments();
      unsubShifts();
    };
  }, [profile?.id, isAdmin, lockedBranchId]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);

  const todayStr = getLocalIsoDate(0);
  const periodStartStr = useMemo(() => {
    if (period === 'today') return todayStr;
    if (period === '7d') return getLocalIsoDate(-6);
    if (period === '30d') return getLocalIsoDate(-29);
    return getMonthStartIsoDate();
  }, [period, todayStr]);

  const trendStartStr = useMemo(() => {
    if (period === 'today') return getLocalIsoDate(-6);
    return periodStartStr;
  }, [period, periodStartStr]);

  const activeBranchSet = useMemo(() => new Set(branchIds), [branchIds]);

  const metrics = useMemo(() => {
    const belongsToActiveScope = (branchId: string) => {
      if (scopeBranchId) return branchId === scopeBranchId;
      if (activeBranchSet.size === 0) return true;
      return activeBranchSet.has(branchId);
    };

    const isInSelectedPeriod = (dateIso: string) =>
      Boolean(dateIso && dateIso >= periodStartStr && dateIso <= todayStr);

    // 1. Inventory valuation & low stock alerts (active products)
    const activeProducts = products.filter((p) => p.active !== false);
    let totalUnitsInStock = 0;
    let inventoryValue = 0;
    let productsWithStockCount = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;

    const lowStockAlerts: {
      product: Product;
      units: number;
      status: 'out' | 'low';
    }[] = [];

    for (const p of activeProducts) {
      let units = 0;
      if (scopeBranchId) {
        units = Math.max(0, Number(p.stock?.[scopeBranchId]) || 0);
      } else {
        for (const bId of branchIds) {
          units += Math.max(0, Number(p.stock?.[bId]) || 0);
        }
      }

      if (units > 0) productsWithStockCount += 1;
      totalUnitsInStock += units;
      inventoryValue += units * (Number(p.price) || 0);

      if (units === 0) {
        outOfStockCount += 1;
        lowStockAlerts.push({ product: p, units: 0, status: 'out' });
      } else if (units <= LOW_STOCK_THRESHOLD) {
        lowStockCount += 1;
        lowStockAlerts.push({ product: p, units, status: 'low' });
      }
    }

    inventoryValue = roundCurrency(inventoryValue);

    // Prioritize scarce low-stock items (1-2 units) first, then out-of-stock by highest value
    lowStockAlerts.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'low' ? -1 : 1;
      if (a.units !== b.units) return a.units - b.units;
      return (Number(b.product.price) || 0) - (Number(a.product.price) || 0);
    });

    // 2. Scoped sales & returns in period
    const scopedSales = sales.filter((s) => belongsToActiveScope(s.branchId));
    const scopedReturns = saleReturns.filter((r) => belongsToActiveScope(r.branchId));
    const scopedLayaways = layaways.filter((l) => belongsToActiveScope(l.branchId));
    const scopedPayments = layawayPayments.filter((p) => belongsToActiveScope(p.branchId));
    const scopedShifts = cashShifts.filter((c) => belongsToActiveScope(c.branchId));

    const periodCompletedSales = scopedSales.filter((s) => {
      if (s.status === 'cancelada') return false;
      return isInSelectedPeriod(formatDateInputValue(s.createdAt));
    });

    const grossSalesRevenue = roundCurrency(
      periodCompletedSales.reduce((sum, s) => sum + (Number(s.total) || 0), 0)
    );
    const periodSoldUnits = periodCompletedSales.reduce(
      (sum, s) => sum + s.items.reduce((itemSum, it) => itemSum + (Number(it.quantity) || 0), 0),
      0
    );

    const periodReturns = scopedReturns.filter((r) =>
      isInSelectedPeriod(formatDateInputValue(r.createdAt))
    );
    const periodReturnsTotal = roundCurrency(
      periodReturns.reduce((sum, r) => sum + (Number(r.totalRefund) || 0), 0)
    );

    const netSalesRevenue = roundCurrency(grossSalesRevenue - periodReturnsTotal);
    const averageTicket =
      periodCompletedSales.length > 0
        ? roundCurrency(grossSalesRevenue / periodCompletedSales.length)
        : 0;

    const periodCancelledSales = scopedSales.filter(
      (s) => s.status === 'cancelada' && isInSelectedPeriod(formatDateInputValue(s.createdAt))
    );
    const cancelledSalesAmount = roundCurrency(
      periodCancelledSales.reduce((sum, s) => sum + (Number(s.total) || 0), 0)
    );

    // 3. Layaways & payments in period
    const activeLayaways = scopedLayaways.filter((l) => l.status === 'activo');
    const reservedLayawayUnits = activeLayaways.reduce(
      (sum, l) => sum + l.items.reduce((itemSum, it) => itemSum + (Number(it.quantity) || 0), 0),
      0
    );
    const activeLayawaysBalance = roundCurrency(
      activeLayaways.reduce((sum, l) => sum + (Number(l.remainingBalance) || 0), 0)
    );
    const liquidatedLayaways = scopedLayaways.filter((l) => l.status === 'liquidado');
    const liquidatedLayawayUnits = liquidatedLayaways.reduce(
      (sum, l) => sum + l.items.reduce((itemSum, it) => itemSum + (Number(it.quantity) || 0), 0),
      0
    );

    const periodLayawayPayments = scopedPayments.filter((p) =>
      isInSelectedPeriod(formatDateInputValue(p.createdAt))
    );
    const periodLayawayPaymentsTotal = roundCurrency(
      periodLayawayPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
    );

    // 4. Open cash registers & shift status
    const openShifts = scopedShifts
      .filter((s) => s.status === 'open')
      .map((shift) => ({
        shift,
        summary: computeIndividualShiftSummary(shift, {
          sales,
          layawayPayments,
          saleReturns,
        }),
        lagging: isLaggingCashShift(shift.openedAt, nowMs),
      }));

    const openShiftsExpectedCash = roundCurrency(
      openShifts.reduce((sum, item) => sum + item.summary.expectedCashTotal, 0)
    );
    const closedShiftsInPeriodCount = scopedShifts.filter(
      (s) =>
        s.status === 'closed' &&
        isInSelectedPeriod(formatDateInputValue(s.closedAt || s.openedAt))
    ).length;

    // 5. Daily Sales Trend chart
    const trendDates = buildIsoDateRange(trendStartStr, todayStr);
    const salesByDay = new Map<string, { gross: number; count: number }>();
    const returnsByDay = new Map<string, number>();

    for (const d of trendDates) {
      salesByDay.set(d, { gross: 0, count: 0 });
      returnsByDay.set(d, 0);
    }

    for (const s of scopedSales) {
      if (s.status === 'cancelada') continue;
      const day = formatDateInputValue(s.createdAt);
      const bucket = salesByDay.get(day);
      if (bucket) {
        bucket.gross = roundCurrency(bucket.gross + (Number(s.total) || 0));
        bucket.count += 1;
      }
    }

    for (const r of scopedReturns) {
      const day = formatDateInputValue(r.createdAt);
      if (returnsByDay.has(day)) {
        returnsByDay.set(
          day,
          roundCurrency((returnsByDay.get(day) || 0) + (Number(r.totalRefund) || 0))
        );
      }
    }

    const trendPoints = trendDates.map((day) => {
      const s = salesByDay.get(day) || { gross: 0, count: 0 };
      const ret = returnsByDay.get(day) || 0;
      const net = roundCurrency(Math.max(0, s.gross - ret));
      return {
        day,
        label: formatShortDayLabel(day),
        gross: s.gross,
        returns: ret,
        net,
        salesCount: s.count,
      };
    });

    const maxTrendNet = trendPoints.reduce((m, p) => Math.max(m, p.net, p.gross), 0);
    const trendTotalNet = roundCurrency(trendPoints.reduce((sum, p) => sum + p.net, 0));

    // 6. Top selling products in selected period
    const productStatsMap = new Map<
      string,
      {
        key: string;
        name: string;
        sku: string;
        size: string;
        color: string;
        units: number;
        revenue: number;
      }
    >();

    for (const s of periodCompletedSales) {
      for (const item of s.items || []) {
        const key = item.productId || item.sku || item.name;
        const qty = Math.max(0, Number(item.quantity) || 0);
        const rev = Number(item.lineTotal) || qty * (Number(item.unitPrice) || 0);
        const existing = productStatsMap.get(key);
        if (existing) {
          existing.units += qty;
          existing.revenue = roundCurrency(existing.revenue + rev);
        } else {
          productStatsMap.set(key, {
            key,
            name: item.name,
            sku: item.sku || '',
            size: item.size || '',
            color: item.color || '',
            units: qty,
            revenue: roundCurrency(rev),
          });
        }
      }
    }

    const topProducts = Array.from(productStatsMap.values())
      .sort((a, b) => {
        if (b.units !== a.units) return b.units - a.units;
        return b.revenue - a.revenue;
      })
      .slice(0, 6);

    const maxTopProductUnits = topProducts.reduce((m, p) => Math.max(m, p.units), 0);

    return {
      activeProductsCount: activeProducts.length,
      totalUnitsInStock,
      inventoryValue,
      productsWithStockCount,
      lowStockCount,
      outOfStockCount,
      lowStockAlerts: lowStockAlerts.slice(0, 8),
      periodSalesCount: periodCompletedSales.length,
      grossSalesRevenue,
      periodSoldUnits,
      periodReturnsCount: periodReturns.length,
      periodReturnsTotal,
      netSalesRevenue,
      averageTicket,
      cancelledSalesCount: periodCancelledSales.length,
      cancelledSalesAmount,
      activeLayawaysCount: activeLayaways.length,
      reservedLayawayUnits,
      activeLayawaysBalance,
      liquidatedLayawaysCount: liquidatedLayaways.length,
      liquidatedLayawayUnits,
      periodLayawayPaymentsCount: periodLayawayPayments.length,
      periodLayawayPaymentsTotal,
      openShifts,
      openShiftsExpectedCash,
      closedShiftsInPeriodCount,
      trendPoints,
      maxTrendNet,
      trendTotalNet,
      topProducts,
      maxTopProductUnits,
      recentPeriodSales: periodCompletedSales.slice(0, 6),
    };
  }, [
    products,
    sales,
    saleReturns,
    layaways,
    layawayPayments,
    cashShifts,
    scopeBranchId,
    branchIds,
    activeBranchSet,
    periodStartStr,
    trendStartStr,
    todayStr,
    nowMs,
  ]);

  // Comparative breakdown across all active branches (used in Vista General)
  const branchBreakdown = useMemo(() => {
    const activeProducts = products.filter((p) => p.active !== false);
    const isInSelectedPeriod = (dateIso: string) =>
      Boolean(dateIso && dateIso >= periodStartStr && dateIso <= todayStr);

    const rows = branchList.map((branch) => {
      let stockUnits = 0;
      let stockValue = 0;
      let lowOrOutCount = 0;

      for (const p of activeProducts) {
        const u = Math.max(0, Number(p.stock?.[branch.id]) || 0);
        stockUnits += u;
        stockValue += u * (Number(p.price) || 0);
        if (u <= LOW_STOCK_THRESHOLD) lowOrOutCount += 1;
      }

      const branchPeriodSales = sales.filter(
        (s) =>
          s.branchId === branch.id &&
          s.status !== 'cancelada' &&
          isInSelectedPeriod(formatDateInputValue(s.createdAt))
      );
      const grossRevenue = roundCurrency(
        branchPeriodSales.reduce((sum, s) => sum + (Number(s.total) || 0), 0)
      );

      const branchPeriodReturns = saleReturns.filter(
        (r) =>
          r.branchId === branch.id &&
          isInSelectedPeriod(formatDateInputValue(r.createdAt))
      );
      const returnsTotal = roundCurrency(
        branchPeriodReturns.reduce((sum, r) => sum + (Number(r.totalRefund) || 0), 0)
      );
      const netRevenue = roundCurrency(grossRevenue - returnsTotal);

      const branchPaymentsTotal = roundCurrency(
        layawayPayments
          .filter(
            (p) =>
              p.branchId === branch.id &&
              isInSelectedPeriod(formatDateInputValue(p.createdAt))
          )
          .reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
      );

      const branchActiveLayaways = layaways.filter(
        (l) => l.branchId === branch.id && l.status === 'activo'
      );
      const reservedUnits = branchActiveLayaways.reduce(
        (sum, l) =>
          sum + l.items.reduce((itemSum, it) => itemSum + (Number(it.quantity) || 0), 0),
        0
      );
      const activeLayawaysBalance = roundCurrency(
        branchActiveLayaways.reduce((sum, l) => sum + (Number(l.remainingBalance) || 0), 0)
      );

      const openShiftsCount = cashShifts.filter(
        (c) => c.branchId === branch.id && c.status === 'open'
      ).length;

      return {
        branch,
        stockUnits,
        stockValue: roundCurrency(stockValue),
        lowOrOutCount,
        salesCount: branchPeriodSales.length,
        grossRevenue,
        returnsTotal,
        netRevenue,
        paymentsTotal: branchPaymentsTotal,
        activeLayawaysCount: branchActiveLayaways.length,
        reservedUnits,
        activeLayawaysBalance,
        openShiftsCount,
      };
    });

    const totalPositiveNet = rows.reduce((sum, r) => sum + Math.max(0, r.netRevenue), 0);
    const totalGross = rows.reduce((sum, r) => sum + Math.max(0, r.grossRevenue), 0);

    return rows
      .map((r) => {
        const sharePct =
          totalPositiveNet > 0
            ? (Math.max(0, r.netRevenue) / totalPositiveNet) * 100
            : totalGross > 0
              ? (Math.max(0, r.grossRevenue) / totalGross) * 100
              : 0;
        return {
          ...r,
          sharePct: Number(sharePct.toFixed(1)),
        };
      })
      .sort((a, b) => {
        if (b.netRevenue !== a.netRevenue) return b.netRevenue - a.netRevenue;
        if (b.grossRevenue !== a.grossRevenue) return b.grossRevenue - a.grossRevenue;
        return b.stockValue - a.stockValue;
      });
  }, [
    branchList,
    products,
    sales,
    saleReturns,
    layaways,
    layawayPayments,
    cashShifts,
    periodStartStr,
    todayStr,
  ]);

  if (!profile) return null;

  const companyName = branding.companyName?.trim() || 'Atelier Aurelia';
  const loadingAny =
    loadingProducts || loadingSales || loadingReturns || loadingLayaways || loadingPayments || loadingShifts;
  const activePeriodLabel =
    PERIOD_OPTIONS.find((p) => p.id === period)?.label || 'Hoy';
  const activeScopeLabel = scopeBranchId
    ? getBranchName(scopeBranchId)
    : 'Vista General (Todas las sucursales)';

  return (
    <>
      <div className={showReportModal ? 'space-y-6 no-print' : 'space-y-6'}>
        {/* Header + Branch View Selector + Period Selector */}
        <div className="flex flex-col gap-4">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div>
              <h1 className="text-2xl font-semibold text-stone-900 dark:text-zinc-100 tracking-tight">
                {isAdmin ? 'Dashboard Administrativo' : 'Dashboard de Sucursal'}
              </h1>
              <p className="text-sm text-stone-600 dark:text-zinc-400 mt-1">
                {companyName} ·{' '}
                <span className="font-medium text-stone-900 dark:text-zinc-200">
                  {activeScopeLabel}
                </span>{' '}
                · Período:{' '}
                <span className="font-medium text-stone-800 dark:text-zinc-200">
                  {activePeriodLabel}
                </span>{' '}
                (<span className="font-mono-tabular">{todayStr}</span>)
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setShowReportModal(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-700 text-white hover:bg-amber-800 dark:bg-amber-500 dark:text-zinc-950 dark:hover:bg-amber-400 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>Generar Reporte</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate('pos')}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ShoppingBag className="w-3.5 h-3.5" />
                <span>Punto de Venta</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('layaways')}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <BookmarkCheck className="w-3.5 h-3.5" />
                <span>Apartados</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('inventory')}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Package className="w-3.5 h-3.5" />
                <span>Inventario</span>
              </button>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ClipboardList className="w-3.5 h-3.5" />
                  <span>Configuración</span>
                </button>
              )}
            </div>
          </div>

          {/* Control Bar: View Scope Selector + Period Filter */}
          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-stone-600 dark:text-zinc-400">
                {scopeBranchId ? (
                  <Building2 className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                ) : (
                  <Globe className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                )}
                {!isAdmin || branchList.length > 6 ? (
                  <label htmlFor="dashboard-branch-scope-select">Vista:</label>
                ) : (
                  <span>Vista:</span>
                )}
              </div>

              {isAdmin ? (
                branchList.length <= 6 ? (
                  <div
                    role="group"
                    aria-label="Seleccionar vista del dashboard por sucursal"
                    className="flex flex-wrap items-center gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedView('general')}
                      className={`px-3 py-1.5 rounded-full border text-xs font-medium transition-colors cursor-pointer ${
                        effectiveView === 'general'
                          ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                          : 'border-stone-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800'
                      }`}
                    >
                      General
                    </button>
                    {branchList.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => setSelectedView(b.id)}
                        className={`px-3 py-1.5 rounded-full border text-xs font-medium transition-colors cursor-pointer ${
                          effectiveView === b.id
                            ? 'border-amber-700 bg-amber-700 text-white dark:border-amber-500 dark:bg-amber-500 dark:text-zinc-950'
                            : 'border-stone-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800'
                        }`}
                      >
                        {b.name}
                      </button>
                    ))}
                  </div>
                ) : (
                  <select
                    id="dashboard-branch-scope-select"
                    aria-label="Seleccionar vista del dashboard por sucursal"
                    value={effectiveView}
                    onChange={(e) => setSelectedView(e.target.value)}
                    className="rounded-lg border border-stone-300 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 px-3 py-1.5 text-xs font-semibold text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/30 cursor-pointer"
                  >
                    <option value="general">General (Todas las sucursales)</option>
                    {branchList.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                        {b.city ? ` — ${b.city}` : ''}
                      </option>
                    ))}
                  </select>
                )
              ) : (
                <div className="flex items-center gap-2">
                  <select
                    id="dashboard-branch-scope-select"
                    aria-label="Sucursal asignada"
                    value={lockedBranchId}
                    disabled
                    className="rounded-lg border border-stone-300 dark:border-zinc-700 bg-stone-100 dark:bg-zinc-800/80 px-3 py-1.5 text-xs font-semibold text-stone-700 dark:text-zinc-300 cursor-not-allowed opacity-90"
                  >
                    <option value={lockedBranchId}>{getBranchName(lockedBranchId)}</option>
                  </select>
                  <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-stone-100 dark:bg-zinc-800 text-[11px] font-medium text-stone-600 dark:text-zinc-300">
                    <Lock className="w-3 h-3" />
                    <span>Sucursal asignada</span>
                  </span>
                </div>
              )}
            </div>

            {/* Period selector */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-stone-500 dark:text-zinc-400 mr-1">
                Período:
              </span>
              {PERIOD_OPTIONS.map((opt) => {
                const active = period === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPeriod(opt.id)}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                        : 'border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 6 Primary KPI Cards */}
        <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {/* 1. Ventas netas, ingresos brutos, devoluciones y ticket promedio */}
          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-stone-500 dark:text-zinc-400">
                Ventas netas ({activePeriodLabel.toLowerCase()})
              </span>
              <DollarSign className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
            </div>
            <div>
              <div className="flex items-baseline gap-2.5 flex-wrap">
                <p className="text-3xl font-bold font-mono-tabular text-stone-900 dark:text-zinc-100">
                  {loadingSales || loadingReturns ? '—' : formatCurrency(metrics.netSalesRevenue)}
                </p>
                <span className="text-xs font-semibold font-mono-tabular text-emerald-700 dark:text-emerald-400">
                  {metrics.periodSalesCount} venta(s) · {metrics.periodSoldUnits} u.
                </span>
              </div>
              <div className="mt-2 pt-2 border-t border-stone-100 dark:border-zinc-800 grid grid-cols-3 gap-2 text-[11px] font-mono-tabular">
                <div>
                  <span className="block text-stone-400 dark:text-zinc-500">Bruto</span>
                  <span className="font-semibold text-stone-800 dark:text-zinc-200">
                    {formatCurrency(metrics.grossSalesRevenue)}
                  </span>
                </div>
                <div>
                  <span className="block text-stone-400 dark:text-zinc-500">Devoluciones</span>
                  <span className="font-semibold text-red-600 dark:text-red-400">
                    -{formatCurrency(metrics.periodReturnsTotal)}
                  </span>
                </div>
                <div>
                  <span className="block text-stone-400 dark:text-zinc-500">Ticket prom.</span>
                  <span className="font-semibold text-stone-800 dark:text-zinc-200">
                    {formatCurrency(metrics.averageTicket)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* 2. Apartados activos y abonos recibidos */}
          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-stone-500 dark:text-zinc-400">
                Apartados activos y abonos
              </span>
              <BookmarkCheck className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
            </div>
            <div>
              <div className="flex items-baseline gap-2.5 flex-wrap">
                <p className="text-3xl font-bold font-mono-tabular text-stone-900 dark:text-zinc-100">
                  {loadingPayments ? '—' : formatCurrency(metrics.periodLayawayPaymentsTotal)}
                </p>
                <span className="text-xs font-medium text-stone-500 dark:text-zinc-400 font-mono-tabular">
                  {metrics.periodLayawayPaymentsCount} abono(s) ({activePeriodLabel.toLowerCase()})
                </span>
              </div>
              <p className="text-xs text-stone-500 dark:text-zinc-400 mt-2 font-mono-tabular">
                {loadingLayaways ? '—' : metrics.activeLayawaysCount} apartado(s) activo(s) (
                {metrics.reservedLayawayUnits} u.) · Por cobrar{' '}
                <span className="font-semibold text-stone-800 dark:text-zinc-200">
                  {formatCurrency(metrics.activeLayawaysBalance)}
                </span>
              </p>
            </div>
          </div>

          {/* 3. Valor e inventario disponible / alertas de stock */}
          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-stone-500 dark:text-zinc-400">
                Inventario disponible y valor
              </span>
              <Package className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
            </div>
            <div>
              <div className="flex items-baseline gap-2.5 flex-wrap">
                <p className="text-3xl font-bold font-mono-tabular text-stone-900 dark:text-zinc-100">
                  {loadingProducts ? '—' : metrics.totalUnitsInStock.toLocaleString('es-MX')} u.
                </p>
                <span className="text-sm font-semibold font-mono-tabular text-amber-700 dark:text-amber-400">
                  {loadingProducts ? '' : formatCurrency(metrics.inventoryValue)}
                </span>
              </div>
              <p className="text-xs text-stone-500 dark:text-zinc-400 mt-2 font-mono-tabular">
                {metrics.productsWithStockCount} SKU(s) con existencia ·{' '}
                <span className="text-amber-700 dark:text-amber-400 font-semibold">
                  {metrics.lowStockCount} stock bajo
                </span>{' '}
                ·{' '}
                <span className="text-red-600 dark:text-red-400 font-semibold">
                  {metrics.outOfStockCount} agotado(s)
                </span>
              </p>
            </div>
          </div>

          {/* 4. Cajas abiertas / estado de turnos */}
          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-stone-500 dark:text-zinc-400">
                Cajas abiertas / Turnos
              </span>
              <Wallet className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
            </div>
            <div>
              <div className="flex items-baseline gap-2.5 flex-wrap">
                <p className="text-3xl font-bold font-mono-tabular text-stone-900 dark:text-zinc-100">
                  {loadingShifts ? '—' : metrics.openShifts.length}
                </p>
                <span className="text-xs font-semibold font-mono-tabular text-emerald-700 dark:text-emerald-400">
                  {metrics.openShifts.length > 0
                    ? `Efectivo esperado ${formatCurrency(metrics.openShiftsExpectedCash)}`
                    : 'Sin cajas abiertas'}
                </span>
              </div>
              <p className="text-xs text-stone-500 dark:text-zinc-400 mt-2 font-mono-tabular">
                {metrics.closedShiftsInPeriodCount} corte(s) cerrado(s) en el período
              </p>
            </div>
          </div>

          {/* 5. Apartados liquidados listos para entrega */}
          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-stone-500 dark:text-zinc-400">
                Apartados liquidados por entregar
              </span>
              <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
            </div>
            <div>
              <p className="text-3xl font-bold font-mono-tabular text-stone-900 dark:text-zinc-100">
                {loadingLayaways ? '—' : metrics.liquidatedLayawayUnits} u.
              </p>
              <p className="text-xs text-stone-500 dark:text-zinc-400 mt-2 font-mono-tabular">
                {metrics.liquidatedLayawaysCount} apartado(s) listo(s) para entrega al cliente
              </p>
            </div>
          </div>

          {/* 6. Devoluciones y cancelaciones del período */}
          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-stone-500 dark:text-zinc-400">
                Devoluciones y cancelaciones
              </span>
              <RotateCcw className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
            </div>
            <div>
              <div className="flex items-baseline gap-2.5 flex-wrap">
                <p className="text-3xl font-bold font-mono-tabular text-stone-900 dark:text-zinc-100">
                  {loadingReturns ? '—' : metrics.periodReturnsCount}
                </p>
                <span className="text-sm font-semibold font-mono-tabular text-red-600 dark:text-red-400">
                  {formatCurrency(metrics.periodReturnsTotal)}
                </span>
              </div>
              <p className="text-xs text-stone-500 dark:text-zinc-400 mt-2 font-mono-tabular">
                {metrics.cancelledSalesCount} venta(s) cancelada(s) (
                {formatCurrency(metrics.cancelledSalesAmount)})
              </p>
            </div>
          </div>
        </section>

        {/* Charts Row: Sales Trend & Top Selling Products */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Trend Chart */}
          <section className="lg:col-span-7 rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 flex flex-col justify-between">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
              <div className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                <div>
                  <h2 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                    Tendencia de ventas netas ({period === 'today' ? 'Últimos 7 días' : activePeriodLabel})
                  </h2>
                  <p className="text-[11px] text-stone-500 dark:text-zinc-400">
                    {activeScopeLabel} · Total acumulado en curva:{' '}
                    <span className="font-mono-tabular font-semibold text-stone-800 dark:text-zinc-200">
                      {formatCurrency(metrics.trendTotalNet)}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {loadingSales || loadingReturns ? (
              <div className="h-52 rounded-lg bg-stone-100 dark:bg-zinc-800 animate-pulse" />
            ) : (
              <div className="space-y-3">
                {/* Interactive Bar Chart */}
                <div className="relative h-52 flex items-end gap-1 sm:gap-1.5 pt-6 pb-1 px-1 border-b border-stone-200 dark:border-zinc-800">
                  {metrics.trendPoints.map((pt) => {
                    const heightPct =
                      metrics.maxTrendNet > 0
                        ? Math.max(pt.net > 0 ? 6 : 0, Math.round((pt.net / metrics.maxTrendNet) * 100))
                        : 0;
                    const isToday = pt.day === todayStr;
                    const isHovered = hoveredTrendDay === pt.day;
                    return (
                      <div
                        key={pt.day}
                        onMouseEnter={() => setHoveredTrendDay(pt.day)}
                        onMouseLeave={() => setHoveredTrendDay((cur) => (cur === pt.day ? null : cur))}
                        className="relative flex-1 h-full flex flex-col justify-end items-center group"
                      >
                        {isHovered && (
                          <div className="absolute -top-2 left-1/2 -translate-x-1/2 z-20 whitespace-nowrap rounded-md border border-stone-200 dark:border-zinc-700 bg-stone-900 text-white dark:bg-zinc-100 dark:text-zinc-900 px-2.5 py-1.5 text-[10px] shadow-md pointer-events-none">
                            <p className="font-semibold font-mono-tabular">{pt.day}</p>
                            <p className="font-mono-tabular">
                              Neto: {formatCurrency(pt.net)} ({pt.salesCount} vta.)
                            </p>
                            {pt.returns > 0 && (
                              <p className="font-mono-tabular text-red-300 dark:text-red-600">
                                Dev.: -{formatCurrency(pt.returns)}
                              </p>
                            )}
                          </div>
                        )}
                        <div
                          style={{ height: `${heightPct}%` }}
                          className={`w-full rounded-t-md transition-all duration-200 ${
                            pt.net === 0
                              ? 'bg-stone-100 dark:bg-zinc-800/60 min-h-[2px]'
                              : isToday
                                ? 'bg-amber-600 dark:bg-amber-400'
                                : 'bg-stone-800 dark:bg-zinc-300 group-hover:bg-amber-700 dark:group-hover:bg-amber-300'
                          }`}
                        />
                      </div>
                    );
                  })}
                </div>

                {/* X-axis labels */}
                <div className="flex items-center justify-between gap-1 text-[10px] font-mono-tabular text-stone-500 dark:text-zinc-400 px-1">
                  {metrics.trendPoints.length <= 10 ? (
                    metrics.trendPoints.map((pt) => (
                      <span
                        key={pt.day}
                        className={`flex-1 text-center truncate ${
                          pt.day === todayStr
                            ? 'font-semibold text-amber-700 dark:text-amber-400'
                            : ''
                        }`}
                      >
                        {pt.label}
                      </span>
                    ))
                  ) : (
                    <>
                      <span>{metrics.trendPoints[0]?.label}</span>
                      <span>
                        {
                          metrics.trendPoints[Math.floor(metrics.trendPoints.length / 2)]
                            ?.label
                        }
                      </span>
                      <span className="font-semibold text-amber-700 dark:text-amber-400">
                        {metrics.trendPoints[metrics.trendPoints.length - 1]?.label} (Hoy)
                      </span>
                    </>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Top Selling Products */}
          <section className="lg:col-span-5 rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-4">
              <div className="flex items-center gap-2">
                <Award className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                <div>
                  <h2 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                    Productos más vendidos
                  </h2>
                  <p className="text-[11px] text-stone-500 dark:text-zinc-400">
                    {activePeriodLabel} · {activeScopeLabel}
                  </p>
                </div>
              </div>
              <BarChart3 className="w-4 h-4 text-stone-400 dark:text-zinc-500 shrink-0" />
            </div>

            {loadingSales ? (
              <div className="space-y-3">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-10 rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse" />
                ))}
              </div>
            ) : metrics.topProducts.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center py-8 text-center text-xs text-stone-500 dark:text-zinc-400 gap-2">
                <p>No hay ventas completadas en este período y sucursal.</p>
                {period === 'today' && (
                  <button
                    type="button"
                    onClick={() => setPeriod('30d')}
                    className="text-amber-700 dark:text-amber-400 font-medium hover:underline cursor-pointer"
                  >
                    Ver últimos 30 días
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {metrics.topProducts.map((item, idx) => {
                  const pct =
                    metrics.maxTopProductUnits > 0
                      ? Math.max(8, Math.round((item.units / metrics.maxTopProductUnits) * 100))
                      : 0;
                  return (
                    <div key={item.key} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0 flex items-center gap-2">
                          <span className="w-5 h-5 rounded-md bg-stone-100 dark:bg-zinc-800 font-mono-tabular font-semibold text-[11px] text-stone-700 dark:text-zinc-300 flex items-center justify-center shrink-0">
                            {idx + 1}
                          </span>
                          <div className="min-w-0">
                            <p className="font-medium text-stone-900 dark:text-zinc-100 truncate">
                              {item.name}
                            </p>
                            <p className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400 truncate">
                              {[item.sku, item.size, item.color].filter(Boolean).join(' · ')}
                            </p>
                          </div>
                        </div>
                        <div className="text-right font-mono-tabular shrink-0">
                          <p className="font-semibold text-stone-900 dark:text-zinc-100">
                            {item.units} u.
                          </p>
                          <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                            {formatCurrency(item.revenue)}
                          </p>
                        </div>
                      </div>
                      <div className="h-1.5 rounded-full bg-stone-100 dark:bg-zinc-800 overflow-hidden">
                        <div
                          style={{ width: `${pct}%` }}
                          className="h-full rounded-full bg-amber-600 dark:bg-amber-400 transition-all duration-300"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Comparative Branch Breakdown — Shown in Vista General for Admins */}
        {isAdmin && !scopeBranchId && (
          <section className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
            <div className="px-5 py-4 border-b border-stone-200 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                <div>
                  <h2 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                    Desglose comparativo por sucursal ({activePeriodLabel})
                  </h2>
                  <p className="text-[11px] text-stone-500 dark:text-zinc-400">
                    Aporte de cada tienda al consolidado de ventas netas e inventario disponible. Haz clic en una sucursal para aislar su vista.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('catalog_branches')}
                className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline self-start sm:self-auto cursor-pointer"
              >
                Administrar sucursales
              </button>
            </div>

            {loadingAny ? (
              <div className="p-6 space-y-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-9 rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse" />
                ))}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-medium text-stone-500 dark:text-zinc-400">
                      <th className="py-3 px-4 whitespace-nowrap">Sucursal</th>
                      <th className="py-3 px-4 whitespace-nowrap min-w-36">Aporte al total</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Ventas netas</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Abonos</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Inventario</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Apartados activos</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Cajas abiertas</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Detalle</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80 text-xs">
                    {branchBreakdown.map((row) => (
                      <tr
                        key={row.branch.id}
                        className="hover:bg-stone-50/80 dark:hover:bg-zinc-800/40 transition-colors"
                      >
                        <td className="py-3 px-4">
                          <div className="font-semibold text-stone-900 dark:text-zinc-100">
                            {row.branch.name}
                          </div>
                          {row.branch.city && (
                            <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                              {row.branch.city}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2">
                            <div className="flex-1 h-2 rounded-full bg-stone-100 dark:bg-zinc-800 overflow-hidden">
                              <div
                                style={{ width: `${Math.min(100, Math.max(0, row.sharePct))}%` }}
                                className="h-full rounded-full bg-emerald-600 dark:bg-emerald-400"
                              />
                            </div>
                            <span className="font-mono-tabular font-semibold text-stone-700 dark:text-zinc-200 w-11 text-right">
                              {row.sharePct}%
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular whitespace-nowrap">
                          <div className="font-semibold text-stone-900 dark:text-zinc-100">
                            {formatCurrency(row.netRevenue)}
                          </div>
                          <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                            {row.salesCount} vta.
                            {row.returnsTotal > 0 ? ` · -${formatCurrency(row.returnsTotal)}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                          {formatCurrency(row.paymentsTotal)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular whitespace-nowrap">
                          <div className="font-medium text-stone-900 dark:text-zinc-100">
                            {row.stockUnits.toLocaleString('es-MX')} u.
                          </div>
                          <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                            {formatCurrency(row.stockValue)}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular whitespace-nowrap">
                          <div className="text-stone-900 dark:text-zinc-100">
                            {row.activeLayawaysCount} ({row.reservedUnits} u.)
                          </div>
                          <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                            Saldo {formatCurrency(row.activeLayawaysBalance)}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium ${
                              row.openShiftsCount > 0
                                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                : 'bg-stone-100 dark:bg-zinc-800 text-stone-600 dark:text-zinc-400'
                            }`}
                          >
                            {row.openShiftsCount} abierta(s)
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setSelectedView(row.branch.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-stone-300 dark:border-zinc-700 text-[11px] font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
                          >
                            <span>Filtrar</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* Operational Details Split: Low Stock Alerts & Open Cash Registers / Shifts */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Low Stock Alerts */}
          <section className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-stone-200 dark:border-zinc-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                <h2 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                  Alertas de stock bajo ({scopeBranchId ? getBranchName(scopeBranchId) : 'Consolidado'})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('inventory')}
                className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
              >
                Ir a Inventario
              </button>
            </div>
            {loadingProducts ? (
              <div className="p-5 space-y-2.5">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-9 rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse" />
                ))}
              </div>
            ) : metrics.lowStockAlerts.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-stone-500 dark:text-zinc-400">
                Todas las prendas activas tienen más de {LOW_STOCK_THRESHOLD} unidades en este alcance.
              </div>
            ) : (
              <div className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                {metrics.lowStockAlerts.map(({ product, units, status }) => (
                  <div
                    key={product.id}
                    className="px-5 py-3 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-stone-900 dark:text-zinc-100 truncate">
                        {product.name}
                      </p>
                      <p className="text-stone-500 dark:text-zinc-400 font-mono-tabular truncate mt-0.5">
                        {product.sku} · Talla {product.size} · {product.color}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-md font-mono-tabular font-semibold text-[11px] shrink-0 ${
                        status === 'out'
                          ? 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300'
                          : 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                      }`}
                    >
                      {units === 0 ? 'Agotado (0)' : `${units} u.`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Open Cash Registers / Shift Status */}
          <section className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-stone-200 dark:border-zinc-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                <h2 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                  Cajas abiertas en tiempo real ({metrics.openShifts.length})
                </h2>
              </div>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                >
                  Administrar cajas
                </button>
              )}
            </div>
            {loadingShifts ? (
              <div className="p-5 space-y-2.5">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-9 rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse" />
                ))}
              </div>
            ) : metrics.openShifts.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-stone-500 dark:text-zinc-400">
                No hay turnos de caja abiertos actualmente en {scopeBranchId ? getBranchName(scopeBranchId) : 'las sucursales'}.
              </div>
            ) : (
              <div className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                {metrics.openShifts.map(({ shift, summary, lagging }) => (
                  <div
                    key={shift.id}
                    className="px-5 py-3 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-semibold text-stone-900 dark:text-zinc-100">
                          {shift.openedByName}
                        </p>
                        <span className="font-mono-tabular text-[11px] text-stone-500 dark:text-zinc-400">
                          {getBranchName(shift.branchId)}
                        </span>
                        {lagging && (
                          <span className="px-1.5 py-0.5 rounded bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 text-[10px] font-semibold">
                            Turno rezagado
                          </span>
                        )}
                      </div>
                      <p className="text-stone-500 dark:text-zinc-400 font-mono-tabular mt-0.5">
                        {shift.folio} · Abierta {formatElapsedDuration(shift.openedAt, nowMs)} · Fondo{' '}
                        {formatCurrency(shift.openingFund)}
                      </p>
                    </div>
                    <div className="text-right font-mono-tabular shrink-0">
                      <p className="font-semibold text-emerald-700 dark:text-emerald-400">
                        {formatCurrency(summary.expectedCashTotal)}
                      </p>
                      <p className="text-[11px] text-stone-500 dark:text-zinc-400">
                        {summary.directSalesCount} vta. · {summary.layawayPaymentsCount} abono(s)
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Recent Sales Feed */}
        <section className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-stone-200 dark:border-zinc-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
              Últimas ventas ({activePeriodLabel})
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('pos')}
              className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
            >
              Ver en POS
            </button>
          </div>
          {metrics.recentPeriodSales.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-stone-500 dark:text-zinc-400">
              No hay ventas completadas registradas en este período y sucursal.
            </div>
          ) : (
            <div className="divide-y divide-stone-100 dark:divide-zinc-800/80">
              {metrics.recentPeriodSales.map((s) => (
                <div
                  key={s.id}
                  className="px-5 py-3 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100">
                      {s.folio} · {s.branchName}
                    </p>
                    <p className="text-stone-500 dark:text-zinc-400 truncate mt-0.5">
                      {s.sellerName} · {s.paymentMethod} · {formatDateTime(s.createdAt)}
                    </p>
                  </div>
                  <span className="font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100 shrink-0">
                    {formatCurrency(s.total)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {showReportModal && isAdmin && (
        <ReportGeneratorModal
          products={products}
          sales={sales}
          layaways={layaways}
          customers={customers}
          branches={branchList}
          branding={branding}
          operatingScope={effectiveView}
          onClose={() => setShowReportModal(false)}
        />
      )}
    </>
  );
}

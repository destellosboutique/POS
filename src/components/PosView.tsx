import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  Banknote,
  Barcode,
  CheckCircle2,
  Clock,
  CreditCard,
  Gift,
  Layers,
  Lock,
  Minus,
  Plus,
  Printer,
  Receipt,
  RotateCcw,
  Search,
  ShoppingBag,
  Trash2,
  Unlock,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { layawayService, salesService } from '../services/dataProvider';
import {
  computeDenominationTotals,
  computeIndividualShiftSummary,
  createEmptyDenominationCounts,
  formatElapsedDuration,
  isLaggingCashShift,
  roundCurrency,
} from '../lib/cashRegister';
import {
  formatCurrency,
  formatDateInputValue,
  formatDateTime,
  getSalePaymentBreakdown,
  getSaleStatusLabel,
  toMillis,
  truncateStr,
} from '../lib/utils';
import { useAuth } from '../context/AuthContext';
import { useHardware } from '../context/HardwareContext';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { playScanErrorBeep, playScanSuccessBeep } from '../lib/sound';
import {
  isPromotionApplicableToBranch,
  resolveAutoPromotionsForProduct,
} from '../lib/promotions';
import {
  FIELD_LIMITS,
  type BranchId,
  type CashRegisterShift,
  type Customer,
  type DiscountType,
  type LayawayPayment,
  type PaymentMethod,
  type Product,
  type Promotion,
  type RefundMethod,
  type Sale,
  type SaleReturn,
} from '../types/boutique';
import { CashRegisterTab } from './CashRegisterTab';
import { CustomerQuickModal } from './CustomerQuickModal';
import { DatePickerInput, getLocalIsoDate } from './DatePickerInput';
import {
  MxnDenominationCounter,
  formatDenominationBreakdownText,
} from './MxnDenominationCounter';
import { ThermalTicketModal } from './ThermalTicketModal';

function round2(value: number): number {
  return Number((Number.isFinite(value) ? value : 0).toFixed(2));
}

interface PosViewProps {
  products: Product[];
  loadingProducts: boolean;
  customers: Customer[];
  promotions?: Promotion[];
  onGoToInventory?: () => void;
}

interface CartLine {
  product: Product;
  quantity: number;
  isPromo?: boolean;
  promotionId?: string;
}

interface PromoNotice {
  promotionId: string;
  promotionName: string;
  addedGifts: { name: string; quantity: number }[];
  stockWarnings: string[];
}

function getCartLineKey(line: { product: Product; isPromo?: boolean }): string {
  return `${line.product.id}::${line.isPromo ? 'promo' : 'std'}`;
}

export function PosView({
  products,
  loadingProducts,
  customers,
  promotions = [],
  onGoToInventory,
}: PosViewProps) {
  const { profile, branches, branchIds, operatingScope, getBranchName } = useAuth();
  const { hardware } = useHardware();

  const [posTab, setPosTab] = useState<'register' | 'returns' | 'history' | 'closing'>('register');
  const [selectedBranch, setSelectedBranch] = useState<BranchId>(
    operatingScope !== 'general'
      ? operatingScope
      : profile?.sucursalAsignada || branchIds[0] || 'branch_1'
  );
  const [barcodeInput, setBarcodeInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [appliedPromoIds, setAppliedPromoIds] = useState<string[]>([]);
  const [promoNotices, setPromoNotices] = useState<PromoNotice[]>([]);

  const [discountType, setDiscountType] = useState<DiscountType>('none');
  const [discountInput, setDiscountInput] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Efectivo');
  const [cashReceivedInput, setCashReceivedInput] = useState('');
  const [mixedCashInput, setMixedCashInput] = useState('');
  const [mixedCashReceivedInput, setMixedCashReceivedInput] = useState('');
  const [mixedCardInput, setMixedCardInput] = useState('');
  const [mixedTransferInput, setMixedTransferInput] = useState('');
  const [cardReference, setCardReference] = useState('');
  const [transferReference, setTransferReference] = useState('');
  const [processingSale, setProcessingSale] = useState(false);

  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [showQuickCustomerModal, setShowQuickCustomerModal] = useState(false);
  const [isPrintingClosure, setIsPrintingClosure] = useState(false);

  const [scanMessage, setScanMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [completedSale, setCompletedSale] = useState<(Sale & { issuedLocallyAt?: Date }) | null>(
    null
  );
  const [scannedDetailProduct, setScannedDetailProduct] = useState<Product | null>(null);

  const [recentSales, setRecentSales] = useState<Sale[]>([]);
  const [loadingSales, setLoadingSales] = useState(true);
  const [saleReturns, setSaleReturns] = useState<SaleReturn[]>([]);
  const [loadingReturns, setLoadingReturns] = useState(true);
  const [historyFolioSearch, setHistoryFolioSearch] = useState('');
  const [historyDateFilter, setHistoryDateFilter] = useState('');
  const [cancelSaleTarget, setCancelSaleTarget] = useState<Sale | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancellingSale, setCancellingSale] = useState(false);

  // Returns tab state
  const [returnFolioSearch, setReturnFolioSearch] = useState('');
  const [selectedReturnSaleId, setSelectedReturnSaleId] = useState('');
  const [returnQuantities, setReturnQuantities] = useState<Record<string, number>>({});
  const [returnRefundMode, setReturnRefundMode] = useState<'full' | 'percent' | 'fixed'>('full');
  const [returnRefundPercentInput, setReturnRefundPercentInput] = useState('100');
  const [returnRefundFixedInput, setReturnRefundFixedInput] = useState('');
  const [returnRefundMethod, setReturnRefundMethod] = useState<RefundMethod>('Efectivo');
  const [returnReason, setReturnReason] = useState('');
  const [submittingReturn, setSubmittingReturn] = useState(false);
  const [returnFeedback, setReturnFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [completedReturn, setCompletedReturn] = useState<
    (SaleReturn & { issuedLocallyAt?: Date }) | null
  >(null);

  const [cashShifts, setCashShifts] = useState<CashRegisterShift[]>([]);
  const [loadingCashShift, setLoadingCashShift] = useState(true);
  const [branchLayawayPayments, setBranchLayawayPayments] = useState<LayawayPayment[]>([]);
  const [openingFundInput, setOpeningFundInput] = useState('');
  const [openingShiftSubmitting, setOpeningShiftSubmitting] = useState(false);
  const [openingShiftError, setOpeningShiftError] = useState<string | null>(null);

  // Shift handover (Relevo de Turno) state when other cashiers have open shifts in activeBranch
  const [openRegisterMode, setOpenRegisterMode] = useState<'parallel' | 'handover'>('parallel');
  const [selectedHandoverShiftId, setSelectedHandoverShiftId] = useState('');
  const [handoverDenomCounts, setHandoverDenomCounts] = useState<Record<string, number>>(
    createEmptyDenominationCounts
  );
  const [handoverCountedCashInput, setHandoverCountedCashInput] = useState('');
  const [handoverExtraNote, setHandoverExtraNote] = useState('');
  const [handoverSubmitting, setHandoverSubmitting] = useState(false);
  const [handoverError, setHandoverError] = useState<string | null>(null);
  const [handoverCompletedInfo, setHandoverCompletedInfo] = useState<{
    closedShift: CashRegisterShift & { closedLocallyAt?: Date };
    countedCash: number;
  } | null>(null);
  const [printingHandoverShift, setPrintingHandoverShift] = useState<
    (CashRegisterShift & { closedLocallyAt?: Date }) | null
  >(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const barcodeRef = useRef<HTMLInputElement>(null);

  const isAdmin = profile?.rol === 'admin';
  const fallbackBranch = branchIds[0] || 'branch_1';
  const validAdminBranch = branchIds.includes(selectedBranch) ? selectedBranch : fallbackBranch;
  const activeBranch: BranchId = isAdmin
    ? validAdminBranch
    : profile?.sucursalAsignada || fallbackBranch;

  useEffect(() => {
    if (isAdmin && operatingScope !== 'general') {
      setSelectedBranch(operatingScope);
    }
  }, [isAdmin, operatingScope]);

  const openShift = useMemo(
    () =>
      cashShifts.find(
        (s) =>
          s.status === 'open' &&
          s.openedByUid === profile?.id &&
          s.branchId === activeBranch
      ) || null,
    [cashShifts, profile?.id, activeBranch]
  );

  const otherOpenShiftsInBranch = useMemo(
    () =>
      cashShifts.filter(
        (s) =>
          s.status === 'open' &&
          s.branchId === activeBranch &&
          s.openedByUid !== profile?.id
      ),
    [cashShifts, activeBranch, profile?.id]
  );

  useEffect(() => {
    if (otherOpenShiftsInBranch.length === 0) {
      setOpenRegisterMode('parallel');
      setSelectedHandoverShiftId('');
      return;
    }
    if (!otherOpenShiftsInBranch.some((s) => s.id === selectedHandoverShiftId)) {
      setSelectedHandoverShiftId(otherOpenShiftsInBranch[0].id);
    }
  }, [otherOpenShiftsInBranch, selectedHandoverShiftId]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);

  // Subscribe to cash_closures for activeBranch to enforce mandatory open register & detect parallel/handover shifts
  useEffect(() => {
    if (!profile) return;
    setLoadingCashShift(true);
    setCashShifts([]);
    setOpeningFundInput('');
    setOpeningShiftError(null);
    setOpenRegisterMode('parallel');
    setSelectedHandoverShiftId('');
    setHandoverDenomCounts(createEmptyDenominationCounts());
    setHandoverCountedCashInput('');
    setHandoverExtraNote('');
    setHandoverError(null);
    setHandoverCompletedInfo(null);

    const unsub = salesService.subscribeCashShifts(
      activeBranch,
      (list) => {
        const sorted = [...list].sort((a, b) => {
          const ta = toMillis(a.openedAt) || Date.now();
          const tb = toMillis(b.openedAt) || Date.now();
          return tb - ta;
        });
        setCashShifts(sorted);
        setLoadingCashShift(false);
      },
      (err) => {
        setLoadingCashShift(false);
        console.error(err);
      }
    );

    return () => unsub();
  }, [profile?.id, activeBranch]);

  useEffect(() => {
    if (!profile) return;
    const unsub = layawayService.subscribeLayawayPayments(
      { branchId: activeBranch, limitCount: 250 },
      setBranchLayawayPayments,
      (err) => console.error(err)
    );
    return () => unsub();
  }, [profile?.id, activeBranch]);

  useEffect(() => {
    if (posTab === 'register' && openShift) {
      barcodeRef.current?.focus();
    }
  }, [posTab, activeBranch, openShift]);

  // Adjust cart quantities if admin switches active branch
  useEffect(() => {
    setCart((prev) => {
      const remainingByProduct = new Map<string, number>();
      return prev
        .map((line) => {
          const freshProduct = products.find((p) => p.id === line.product.id) || line.product;
          const avail = freshProduct.stock?.[activeBranch] ?? 0;
          const usedSoFar = remainingByProduct.get(freshProduct.id) ?? 0;
          const left = Math.max(0, avail - usedSoFar);
          if (left <= 0) return null;
          const clampedQty = Math.min(line.quantity, left);
          remainingByProduct.set(freshProduct.id, usedSoFar + clampedQty);
          return {
            product: freshProduct,
            quantity: clampedQty,
            isPromo: Boolean(line.isPromo),
            ...(line.promotionId ? { promotionId: line.promotionId } : {}),
          } as CartLine;
        })
        .filter((x): x is CartLine => x !== null);
    });
  }, [activeBranch, products]);

  // Subscribe to sales in real time
  useEffect(() => {
    if (!profile) return;
    setLoadingSales(true);

    const unsub = salesService.subscribeSales(
      isAdmin ? { limitCount: 250 } : { branchId: profile.sucursalAsignada, limitCount: 250 },
      (list) => {
        const sorted = [...list].sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
        setRecentSales(sorted);
        setLoadingSales(false);
      },
      (error) => {
        setLoadingSales(false);
        console.error(error);
      }
    );

    return () => unsub();
  }, [profile?.id, profile?.sucursalAsignada, isAdmin]);

  // Subscribe to sale_returns in real time
  useEffect(() => {
    if (!profile) return;
    setLoadingReturns(true);

    const unsub = salesService.subscribeSaleReturns(
      isAdmin ? { limitCount: 250 } : { branchId: profile.sucursalAsignada, limitCount: 250 },
      (list) => {
        const sorted = [...list].sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
        setSaleReturns(sorted);
        setLoadingReturns(false);
      },
      (error) => {
        setLoadingReturns(false);
        console.error(error);
      }
    );

    return () => unsub();
  }, [profile?.id, profile?.sucursalAsignada, isAdmin]);

  const filteredSales = useMemo(() => {
    const q = historyFolioSearch.trim().toLowerCase();
    return recentSales.filter((sale) => {
      if (!isAdmin && sale.branchId !== activeBranch) {
        return false;
      }
      if (isAdmin && operatingScope !== 'general' && sale.branchId !== operatingScope) {
        return false;
      }
      if (q) {
        const matchFolio = sale.folio.toLowerCase().includes(q);
        const matchSeller = sale.sellerName.toLowerCase().includes(q);
        if (!matchFolio && !matchSeller) return false;
      }
      if (historyDateFilter) {
        const saleDate = formatDateInputValue(sale.createdAt);
        if (saleDate !== historyDateFilter) return false;
      }
      return true;
    });
  }, [recentSales, historyFolioSearch, historyDateFilter, isAdmin, operatingScope, activeBranch]);

  const posCatalogProducts = useMemo(() => {
    const activeOnly = products.filter((p) => p.active !== false);
    if (isAdmin) return activeOnly;
    return activeOnly.filter((p) => (p.stock?.[activeBranch] ?? 0) > 0);
  }, [products, isAdmin, activeBranch]);

  const filteredProducts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return [];
    return posCatalogProducts.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.barcodeSKU || '').toLowerCase().includes(q) ||
        (p.codigoModelo || '').toLowerCase().includes(q) ||
        (p.codigoActual || '').toLowerCase().includes(q) ||
        (p.marca || '').toLowerCase().includes(q) ||
        (p.especificaciones || '').toLowerCase().includes(q) ||
        p.size.toLowerCase().includes(q) ||
        p.color.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
    );
  }, [posCatalogProducts, searchTerm]);

  const subtotal = useMemo(
    () =>
      cart.reduce(
        (acc, line) => acc + (line.isPromo ? 0 : line.product.price) * line.quantity,
        0
      ),
    [cart]
  );

  const promoSavings = useMemo(
    () =>
      round2(
        cart.reduce(
          (acc, line) => acc + (line.isPromo ? line.product.price * line.quantity : 0),
          0
        )
      ),
    [cart]
  );

  const totalCartUnits = useMemo(
    () => cart.reduce((acc, line) => acc + line.quantity, 0),
    [cart]
  );

  const existingQtyByProductId = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of cart) {
      map.set(line.product.id, (map.get(line.product.id) || 0) + line.quantity);
    }
    return map;
  }, [cart]);

  const discountVal = Math.max(0, Number(discountInput) || 0);
  const discountAmount = useMemo(() => {
    if (discountType === 'none' || subtotal <= 0) return 0;
    if (discountType === 'percent') {
      const clampedPct = Math.min(100, discountVal);
      return Number(((subtotal * clampedPct) / 100).toFixed(2));
    }
    return Number(Math.min(subtotal, discountVal).toFixed(2));
  }, [discountType, discountVal, subtotal]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId) || null,
    [customers, selectedCustomerId]
  );

  const matchingCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return customers.slice(0, 6);
    return customers
      .filter(
        (c) =>
          c.nombreCompleto.toLowerCase().includes(q) ||
          c.telefono.toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [customers, customerSearch]);

  const returnsBySaleId = useMemo(() => {
    const map = new Map<string, SaleReturn[]>();
    for (const ret of saleReturns) {
      const existing = map.get(ret.saleId) || [];
      existing.push(ret);
      map.set(ret.saleId, existing);
    }
    return map;
  }, [saleReturns]);

  const scopedReturns = useMemo(() => {
    return saleReturns.filter((ret) => {
      if (isAdmin && operatingScope !== 'general' && ret.branchId !== operatingScope) {
        return false;
      }
      if (!isAdmin && ret.branchId !== activeBranch) return false;
      return true;
    });
  }, [saleReturns, isAdmin, operatingScope, activeBranch]);

  const candidateReturnSales = useMemo(() => {
    const q = returnFolioSearch.trim().toLowerCase();
    return recentSales
      .filter((sale) => {
        if (isAdmin && operatingScope !== 'general' && sale.branchId !== operatingScope) {
          return false;
        }
        if (!isAdmin && sale.branchId !== activeBranch) return false;
        if (q) {
          const matchFolio = sale.folio.toLowerCase().includes(q);
          const matchCustomer = (sale.customerName || '').toLowerCase().includes(q);
          const matchSeller = sale.sellerName.toLowerCase().includes(q);
          return matchFolio || matchCustomer || matchSeller;
        }
        return sale.status === 'completada' || sale.status === 'devuelta_parcial';
      })
      .slice(0, 25);
  }, [recentSales, returnFolioSearch, isAdmin, operatingScope, activeBranch]);

  const selectedReturnSale = useMemo(
    () => recentSales.find((s) => s.id === selectedReturnSaleId) || null,
    [recentSales, selectedReturnSaleId]
  );

  const returnSaleBreakdown = useMemo(() => {
    if (!selectedReturnSale) {
      return {
        priorReturns: [] as SaleReturn[],
        alreadyRefundedTotal: 0,
        priorRetainedTotal: 0,
        maxRemainingRefund: 0,
        netRemainingValue: 0,
        discountRatio: 1,
        rows: [] as Array<{
          key: string;
          itemIndex: number;
          saleItemId?: number | string;
          productId: string;
          sku: string;
          name: string;
          size: string;
          color: string;
          unitPrice: number;
          originalPrice?: number;
          isPromo?: boolean;
          purchasedQty: number;
          alreadyReturnedQty: number;
          remainingQty: number;
        }>,
      };
    }

    const priorReturns = returnsBySaleId.get(selectedReturnSale.id) || [];
    const returnedByIndex = new Map<number, number>();
    let alreadyRefundedTotal = 0;
    let priorRetainedTotal = 0;

    for (const ret of priorReturns) {
      const retRefund = Number(ret.totalRefund) || 0;
      alreadyRefundedTotal = round2(alreadyRefundedTotal + retRefund);
      if (typeof ret.retainedAmount === 'number' && Number.isFinite(ret.retainedAmount)) {
        priorRetainedTotal = round2(priorRetainedTotal + Math.max(0, ret.retainedAmount));
      } else if (typeof ret.itemsSubtotal === 'number' && Number.isFinite(ret.itemsSubtotal)) {
        priorRetainedTotal = round2(
          priorRetainedTotal + Math.max(0, round2(ret.itemsSubtotal - retRefund))
        );
      } else {
        const rItemsSum = (ret.items || []).reduce((s, it) => s + (Number(it.lineTotal) || 0), 0);
        const diff = round2(rItemsSum - retRefund);
        if (diff > 0.01) {
          priorRetainedTotal = round2(priorRetainedTotal + diff);
        }
      }

      for (const retItem of ret.items) {
        let matchedIdx = -1;
        if (retItem.saleItemId !== undefined && retItem.saleItemId !== null) {
          matchedIdx = selectedReturnSale.items.findIndex(
            (si) => si.id !== undefined && String(si.id) === String(retItem.saleItemId)
          );
        }
        if (
          matchedIdx < 0 &&
          typeof retItem.itemIndex === 'number' &&
          retItem.itemIndex >= 0 &&
          retItem.itemIndex < selectedReturnSale.items.length
        ) {
          matchedIdx = retItem.itemIndex;
        }
        if (matchedIdx < 0) {
          matchedIdx = selectedReturnSale.items.findIndex(
            (si) => si.productId === retItem.productId
          );
        }
        if (matchedIdx >= 0) {
          returnedByIndex.set(
            matchedIdx,
            (returnedByIndex.get(matchedIdx) || 0) + (Number(retItem.quantity) || 0)
          );
        }
      }
    }

    const rows = selectedReturnSale.items.map((item, idx) => {
      const key = String(item.id ?? `${item.productId}_${idx}`);
      const alreadyReturnedQty = Math.min(item.quantity, returnedByIndex.get(idx) || 0);
      const remainingQty = Math.max(0, item.quantity - alreadyReturnedQty);
      const unitPrice = Number(item.unitPrice) || 0;
      const originalPrice = Number(item.originalPrice ?? item.unitPrice ?? 0) || 0;
      const isPromo = Boolean(item.isPromo || (unitPrice === 0 && originalPrice > 0));
      return {
        key,
        itemIndex: idx,
        saleItemId: item.id,
        productId: item.productId,
        sku: item.sku,
        name: item.name,
        size: item.size,
        color: item.color,
        unitPrice,
        originalPrice,
        isPromo,
        purchasedQty: Number(item.quantity) || 0,
        alreadyReturnedQty,
        remainingQty,
      };
    });

    const discountRatio =
      selectedReturnSale.discountAmount > 0 && selectedReturnSale.subtotal > 0
        ? selectedReturnSale.total / selectedReturnSale.subtotal
        : 1;
    const maxRemainingRefund = Math.max(0, round2(selectedReturnSale.total - alreadyRefundedTotal));
    const netRemainingValue = Math.max(
      0,
      round2(selectedReturnSale.total - alreadyRefundedTotal - priorRetainedTotal)
    );

    return {
      priorReturns,
      alreadyRefundedTotal,
      priorRetainedTotal,
      maxRemainingRefund,
      netRemainingValue,
      discountRatio,
      rows,
    };
  }, [selectedReturnSale, returnsBySaleId]);

  const returnRefundSummary = useMemo(() => {
    let selectedUnits = 0;
    let rawSum = 0;
    let allRemainingSelected =
      returnSaleBreakdown.rows.some((r) => r.remainingQty > 0);

    for (const row of returnSaleBreakdown.rows) {
      const qty = Math.max(0, Math.min(row.remainingQty, Math.floor(returnQuantities[row.key] || 0)));
      if (qty !== row.remainingQty) {
        allRemainingSelected = false;
      }
      if (qty > 0) {
        selectedUnits += qty;
        rawSum += round2(qty * row.unitPrice * returnSaleBreakdown.discountRatio);
      }
    }

    const rawSumRounded = round2(rawSum);
    const itemsSubtotal =
      selectedUnits === 0
        ? 0
        : allRemainingSelected
          ? Math.min(
              returnSaleBreakdown.maxRemainingRefund,
              returnSaleBreakdown.netRemainingValue > 0
                ? returnSaleBreakdown.netRemainingValue
                : rawSumRounded
            )
          : Math.min(returnSaleBreakdown.maxRemainingRefund, rawSumRounded);

    let finalTotalRefund = itemsSubtotal;
    let isValidRefund = itemsSubtotal > 0;
    let refundValidationError = '';

    if (itemsSubtotal <= 0) {
      finalTotalRefund = 0;
      isValidRefund = false;
      if (selectedUnits > 0) {
        refundValidationError =
          'Las prendas seleccionadas fueron de regalo/promoción ($0.00). Selecciona una prenda con importe pagado o cancela el ticket.';
      }
    } else if (returnRefundMode === 'percent') {
      const trimmedPct = returnRefundPercentInput.trim();
      const parsedPct = Number(trimmedPct);
      if (trimmedPct === '' || !Number.isFinite(parsedPct) || parsedPct < 1 || parsedPct > 100) {
        finalTotalRefund = 0;
        isValidRefund = false;
        refundValidationError = 'Ingresa un porcentaje válido entre 1% y 100%.';
      } else {
        const computed = Math.min(itemsSubtotal, round2((itemsSubtotal * parsedPct) / 100));
        if (computed <= 0) {
          finalTotalRefund = 0;
          isValidRefund = false;
          refundValidationError = 'El monto calculado a reembolsar debe ser mayor a $0.00.';
        } else {
          finalTotalRefund = computed;
          isValidRefund = true;
        }
      }
    } else if (returnRefundMode === 'fixed') {
      const trimmedFixed = returnRefundFixedInput.trim();
      const parsedFixed = Number(trimmedFixed);
      if (trimmedFixed === '' || !Number.isFinite(parsedFixed)) {
        finalTotalRefund = 0;
        isValidRefund = false;
        refundValidationError = 'Ingresa un monto fijo válido mayor a $0.00.';
      } else {
        const roundedFixed = round2(parsedFixed);
        if (roundedFixed <= 0) {
          finalTotalRefund = 0;
          isValidRefund = false;
          refundValidationError = 'El monto a reembolsar debe ser mayor a $0.00.';
        } else if (roundedFixed > itemsSubtotal + 0.009) {
          finalTotalRefund = roundedFixed;
          isValidRefund = false;
          refundValidationError = `El monto no puede superar ${formatCurrency(itemsSubtotal)}.`;
        } else {
          finalTotalRefund = Math.min(itemsSubtotal, roundedFixed);
          isValidRefund = finalTotalRefund > 0;
        }
      }
    }

    const retainedAmount =
      itemsSubtotal > 0 && isValidRefund
        ? round2(Math.max(0, itemsSubtotal - finalTotalRefund))
        : 0;
    const retainedPercent =
      itemsSubtotal > 0 && retainedAmount > 0
        ? round2((retainedAmount / itemsSubtotal) * 100)
        : 0;

    return {
      selectedUnits,
      allRemainingSelected,
      itemsSubtotal,
      finalTotalRefund,
      retainedAmount,
      retainedPercent,
      isValidRefund,
      refundValidationError,
    };
  }, [
    returnSaleBreakdown,
    returnQuantities,
    returnRefundMode,
    returnRefundPercentInput,
    returnRefundFixedInput,
  ]);

  if (!profile) return null;

  const showScanFeedback = (type: 'success' | 'error', text: string) => {
    setScanMessage({ type, text });
    setTimeout(() => {
      setScanMessage((prev) => (prev?.text === text ? null : prev));
    }, 3500);
  };

  const addProductToCart = (product: Product): boolean => {
    const branchName = getBranchName(activeBranch);
    const avail = product.stock?.[activeBranch] ?? 0;
    if (avail <= 0) {
      showScanFeedback(
        'error',
        `"${product.name}" no tiene existencias disponibles en ${branchName}.`
      );
      return false;
    }

    const totalInCart = existingQtyByProductId.get(product.id) ?? 0;
    if (totalInCart >= avail) {
      showScanFeedback(
        'error',
        `Stock máximo alcanzado para "${product.name}" (${avail} u. en ${branchName}).`
      );
      return false;
    }

    const nextQtyMap = new Map(existingQtyByProductId);
    nextQtyMap.set(product.id, totalInCart + 1);

    const applicableBranchPromotions = promotions.filter((promo) =>
      isPromotionApplicableToBranch(promo, activeBranch)
    );

    const promoMatches = resolveAutoPromotionsForProduct({
      triggerProduct: product,
      promotions: applicableBranchPromotions,
      products,
      activeBranch,
      branchName,
      currentQtyByProductId: nextQtyMap,
      alreadyAppliedPromoIds: new Set(appliedPromoIds),
    });

    const existingStd = cart.find((c) => c.product.id === product.id && !c.isPromo);
    setCart((prev) => {
      const currentTotal = prev
        .filter((c) => c.product.id === product.id)
        .reduce((sum, c) => sum + c.quantity, 0);
      if (currentTotal >= avail) return prev;

      const next = [...prev];
      const stdIdx = next.findIndex((c) => c.product.id === product.id && !c.isPromo);
      if (stdIdx >= 0) {
        next[stdIdx] = { ...next[stdIdx], product, quantity: next[stdIdx].quantity + 1 };
      } else {
        next.push({ product, quantity: 1, isPromo: false });
      }

      for (const match of promoMatches) {
        for (const gift of match.addedGifts) {
          const giftAvail = gift.product.stock?.[activeBranch] ?? 0;
          const usedForGift = next
            .filter((l) => l.product.id === gift.product.id)
            .reduce((sum, l) => sum + l.quantity, 0);
          const remaining = Math.max(0, giftAvail - usedForGift);
          const qtyToInsert = Math.min(gift.quantity, remaining);
          if (qtyToInsert <= 0) continue;

          const existingGiftIdx = next.findIndex(
            (l) => l.product.id === gift.product.id && Boolean(l.isPromo)
          );
          if (existingGiftIdx >= 0) {
            next[existingGiftIdx] = {
              ...next[existingGiftIdx],
              product: gift.product,
              quantity: next[existingGiftIdx].quantity + qtyToInsert,
              promotionId: match.promotion.id,
            };
          } else {
            next.push({
              product: gift.product,
              quantity: qtyToInsert,
              isPromo: true,
              promotionId: match.promotion.id,
            });
          }
        }
      }

      return next;
    });

    if (promoMatches.length > 0) {
      setAppliedPromoIds((prev) => {
        const nextSet = new Set(prev);
        for (const m of promoMatches) nextSet.add(m.promotion.id);
        return Array.from(nextSet);
      });

      const newNotices: PromoNotice[] = promoMatches.map((m) => ({
        promotionId: m.promotion.id,
        promotionName: m.promotion.name,
        addedGifts: m.addedGifts.map((g) => ({ name: g.product.name, quantity: g.quantity })),
        stockWarnings: m.stockWarnings,
      }));

      setPromoNotices((prev) => {
        const incomingIds = new Set(newNotices.map((n) => n.promotionId));
        return [...prev.filter((n) => !incomingIds.has(n.promotionId)), ...newNotices];
      });

      const primaryNotice = newNotices[0];
      const promoNames = newNotices.map((n) => n.promotionName).join(', ');
      const totalGiftsAdded = newNotices.reduce(
        (sum, n) => sum + n.addedGifts.reduce((s, g) => s + g.quantity, 0),
        0
      );
      const allWarnings = newNotices.flatMap((n) => n.stockWarnings);

      if (totalGiftsAdded > 0) {
        const warnSuffix =
          allWarnings.length > 0 ? ` · Sin stock en ${branchName}: ${allWarnings.join(', ')}.` : '';
        showScanFeedback(
          'success',
          `Promoción aplicada: ${promoNames} — Se agregaron los regalos incluidos al carrito.${warnSuffix}`
        );
      } else if (primaryNotice.stockWarnings.length > 0) {
        showScanFeedback(
          'error',
          `Promoción detectada: ${promoNames} — Sin existencias en ${branchName} (${allWarnings.join(', ')}).`
        );
      }
    } else {
      showScanFeedback(
        'success',
        existingStd
          ? `+1 ${product.name} agregado al carrito.`
          : `"${product.name}" agregado al carrito.`
      );
    }

    return true;
  };

  const processScannedCode = (rawCode: string) => {
    const code = rawCode.trim();
    if (!code) return;

    const normalizedCode = code.replace(/\s+/g, '').toLowerCase();
    const match = products.find(
      (p) =>
        (p.barcodeSKU || '').trim().replace(/\s+/g, '').toLowerCase() === normalizedCode ||
        p.sku.trim().replace(/\s+/g, '').toLowerCase() === normalizedCode ||
        (p.codigoActual || '').trim().replace(/\s+/g, '').toLowerCase() === normalizedCode
    );

    if (!match) {
      playScanErrorBeep();
      showScanFeedback('error', `Código "${code}" no encontrado en el catálogo.`);
      return;
    }

    if (match.active === false) {
      playScanErrorBeep();
      showScanFeedback(
        'error',
        `"${match.name}" está archivado / descontinuado y no está disponible para venta.`
      );
      return;
    }

    const avail = match.stock?.[activeBranch] ?? 0;
    if (avail <= 0) {
      playScanErrorBeep();
      showScanFeedback(
        'error',
        `"${match.name}" sin stock disponible en ${getBranchName(activeBranch)}.`
      );
      return;
    }

    if (hardware.posScanAction === 'show_detail') {
      playScanSuccessBeep();
      setScannedDetailProduct(match);
      showScanFeedback('success', `Artículo identificado: ${match.name}.`);
      return;
    }

    const added = addProductToCart(match);
    if (added) {
      playScanSuccessBeep();
    } else {
      playScanErrorBeep();
    }
  };

  useBarcodeScanner({
    enabled:
      Boolean(openShift) &&
      hardware.globalScannerEnabled &&
      posTab === 'register' &&
      !completedSale &&
      !completedReturn &&
      !printingHandoverShift &&
      !showQuickCustomerModal &&
      !cancelSaleTarget &&
      !scannedDetailProduct &&
      !isPrintingClosure,
    onScan: processScannedCode,
  });

  const handleBarcodeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = barcodeInput.trim();
    if (!code) return;

    processScannedCode(code);
    setBarcodeInput('');
    barcodeRef.current?.focus();
  };

  const updateCartQty = (lineKey: string, delta: number) => {
    const target = cart.find((line) => getCartLineKey(line) === lineKey);
    if (!target) return;
    const avail = target.product.stock?.[activeBranch] ?? 0;
    const otherQty = cart
      .filter((l) => l.product.id === target.product.id && getCartLineKey(l) !== lineKey)
      .reduce((sum, l) => sum + l.quantity, 0);

    if (delta > 0 && otherQty + target.quantity + delta > avail) {
      showScanFeedback(
        'error',
        `Solo hay ${avail} unidades disponibles en ${getBranchName(activeBranch)}.`
      );
      return;
    }

    setCart((prev) =>
      prev
        .map((line) => {
          if (getCartLineKey(line) !== lineKey) return line;
          const nextQty = line.quantity + delta;
          if (nextQty <= 0) return null;
          if (otherQty + nextQty > avail) return line;
          return { ...line, quantity: nextQty };
        })
        .filter((x): x is CartLine => x !== null)
    );
  };

  const toggleCartItemPromo = (lineKey: string) => {
    setCart((prev) => {
      const idx = prev.findIndex((line) => getCartLineKey(line) === lineKey);
      if (idx < 0) return prev;
      const line = prev[idx];
      const toggledIsPromo = !line.isPromo;
      const oppositeIdx = prev.findIndex(
        (other, i) =>
          i !== idx &&
          other.product.id === line.product.id &&
          Boolean(other.isPromo) === toggledIsPromo
      );
      if (oppositeIdx >= 0) {
        const next = [...prev];
        next[oppositeIdx] = {
          ...next[oppositeIdx],
          quantity: next[oppositeIdx].quantity + line.quantity,
        };
        next.splice(idx, 1);
        return next;
      }
      const next = [...prev];
      next[idx] = {
        ...line,
        isPromo: toggledIsPromo,
        promotionId: toggledIsPromo ? line.promotionId : undefined,
      };
      return next;
    });
  };

  const total = Math.max(0, round2(subtotal - discountAmount));
  const cashReceived = Math.max(0, round2(Number(cashReceivedInput) || 0));
  const changeGiven =
    paymentMethod === 'Efectivo' ? Math.max(0, round2(cashReceived - total)) : 0;

  // Mixed payment calculations
  const mixedCashEntered = Math.max(0, round2(Number(mixedCashInput) || 0));
  const mixedCardEntered = Math.max(0, round2(Number(mixedCardInput) || 0));
  const mixedTransferEntered = Math.max(0, round2(Number(mixedTransferInput) || 0));
  const mixedElectronicTotal = round2(mixedCardEntered + mixedTransferEntered);
  const mixedTotalEntered = round2(mixedCashEntered + mixedElectronicTotal);
  const mixedElectronicExceeds = mixedElectronicTotal > total + 0.009;
  const mixedRequiredCash = Math.max(0, round2(total - mixedElectronicTotal));
  const mixedRemainingToCover = Math.max(0, round2(total - mixedTotalEntered));
  const mixedHasExplicitHanded = mixedCashReceivedInput.trim() !== '';
  const mixedEffectiveCashReceived =
    mixedRequiredCash === 0
      ? 0
      : mixedHasExplicitHanded
        ? Math.max(0, round2(Number(mixedCashReceivedInput) || 0))
        : mixedCashEntered;
  const mixedCashInsufficient =
    mixedRequiredCash > 0 && mixedEffectiveCashReceived + 0.009 < mixedRequiredCash;
  const mixedChangeGiven =
    mixedRequiredCash > 0
      ? Math.max(0, round2(mixedEffectiveCashReceived - mixedRequiredCash))
      : 0;

  const canCheckout =
    cart.length > 0 &&
    (paymentMethod === 'Efectivo'
      ? cashReceived >= total
      : paymentMethod === 'Mixto'
        ? !mixedElectronicExceeds &&
          mixedTotalEntered + 0.009 >= total &&
          !mixedCashInsufficient
        : true);

  const handleOpenShift = async (e: React.FormEvent) => {
    e.preventDefault();
    setOpeningShiftError(null);

    if (openShift) return;

    const parsedFund = Number(openingFundInput === '' ? '0' : openingFundInput);
    if (!Number.isFinite(parsedFund) || parsedFund < 0) {
      setOpeningShiftError(
        'El fondo inicial en efectivo debe ser un monto igual o mayor a $0.00.'
      );
      return;
    }

    const cleanOpeningFund = round2(parsedFund);
    setOpeningShiftSubmitting(true);
    try {
      const { folio } = await salesService.openCashShift(
        {
          branchId: activeBranch,
          branchName: getBranchName(activeBranch),
          openingFund: cleanOpeningFund,
        },
        {
          id: profile.id,
          nombreCompleto: profile.nombreCompleto,
          usuario: profile.usuario,
          sucursalAsignada: profile.sucursalAsignada,
        }
      );
      setOpeningFundInput('');
      setHandoverCompletedInfo(null);
      showScanFeedback(
        'success',
        `Caja abierta (${folio}) con fondo inicial de ${formatCurrency(cleanOpeningFund)}.`
      );
    } catch (err) {
      setOpeningShiftError(
        err instanceof Error ? err.message : 'No se pudo abrir la caja en esta sucursal.'
      );
    } finally {
      setOpeningShiftSubmitting(false);
    }
  };

  const handleHandoverCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    setHandoverError(null);

    const targetShift =
      otherOpenShiftsInBranch.find((s) => s.id === selectedHandoverShiftId) ||
      otherOpenShiftsInBranch[0] ||
      null;
    if (!targetShift) {
      setHandoverError('Selecciona la caja abierta que deseas cerrar por relevo de turno.');
      return;
    }

    const trimmedCounted = handoverCountedCashInput.trim();
    const hasCounted = trimmedCounted !== '' && !Number.isNaN(Number(trimmedCounted));
    const countedCash = hasCounted ? Math.max(0, roundCurrency(Number(trimmedCounted))) : 0;
    if (!hasCounted || countedCash < 0) {
      setHandoverError(
        'Ingresa el efectivo físico contado en la gaveta para realizar el corte por relevo.'
      );
      return;
    }

    const handoverSummary = computeIndividualShiftSummary(targetShift, {
      sales: recentSales,
      layawayPayments: branchLayawayPayments,
      saleReturns,
    });
    const rawDiff = roundCurrency(countedCash - handoverSummary.expectedCashTotal);
    const difference = Math.abs(rawDiff) < 0.01 ? 0 : rawDiff;

    const handoverPrefix = `Cierre por relevo de turno realizado por ${profile.nombreCompleto} (@${profile.usuario})`;
    const cleanExtra = handoverExtraNote.trim();
    const finalObs = truncateStr(
      cleanExtra ? `${handoverPrefix} | ${cleanExtra}` : handoverPrefix,
      FIELD_LIMITS.OBSERVATIONS_MAX
    );

    setHandoverSubmitting(true);
    try {
      const closedReport = await salesService.closeCashShift(
        {
          shift: targetShift,
          branchId: activeBranch,
          branchName: getBranchName(activeBranch),
          summary: handoverSummary,
          countedCash,
          difference,
          observations: finalObs,
          closureMode: 'handover',
        },
        {
          id: profile.id,
          nombreCompleto: profile.nombreCompleto,
          usuario: profile.usuario,
          sucursalAsignada: profile.sucursalAsignada,
        }
      );

      setHandoverCompletedInfo({ closedShift: closedReport, countedCash });
      setOpeningFundInput(countedCash.toFixed(2));
      setOpeningShiftError(null);
      setOpenRegisterMode('parallel');
      setHandoverDenomCounts(createEmptyDenominationCounts());
      setHandoverCountedCashInput('');
      setHandoverExtraNote('');
      setHandoverError(null);
    } catch (err) {
      setHandoverError(
        err instanceof Error
          ? err.message
          : 'No se pudo completar el corte por relevo de turno.'
      );
    } finally {
      setHandoverSubmitting(false);
    }
  };

  const executeSaleTransaction = async () => {
    if (!openShift) {
      showScanFeedback(
        'error',
        'No hay una caja abierta en esta sucursal. Abre caja antes de registrar operaciones.'
      );
      return;
    }
    if (cart.length === 0) return;
    if (paymentMethod === 'Efectivo' && cashReceived < total) {
      showScanFeedback('error', 'El efectivo recibido es menor al total a cobrar.');
      return;
    }
    if (paymentMethod === 'Mixto') {
      if (mixedElectronicExceeds) {
        showScanFeedback(
          'error',
          'La suma de Tarjeta + Transferencia no puede exceder el total de la venta.'
        );
        return;
      }
      if (mixedTotalEntered + 0.009 < total) {
        showScanFeedback(
          'error',
          `Faltan ${formatCurrency(mixedRemainingToCover)} para cubrir el total de la venta.`
        );
        return;
      }
      if (mixedCashInsufficient) {
        showScanFeedback(
          'error',
          'El efectivo físico entregado no cubre la parte asignada a efectivo.'
        );
        return;
      }
    }

    setProcessingSale(true);
    const branchName = getBranchName(activeBranch);
    const cleanCardRef =
      paymentMethod === 'Tarjeta' || (paymentMethod === 'Mixto' && mixedCardEntered > 0)
        ? truncateStr(cardReference, FIELD_LIMITS.CARD_REF_MAX)
        : '';
    const cleanTransferRef =
      paymentMethod === 'Transferencia' ||
      (paymentMethod === 'Mixto' && mixedTransferEntered > 0)
        ? truncateStr(transferReference, FIELD_LIMITS.CARD_REF_MAX)
        : '';

    const finalCashAmount =
      paymentMethod === 'Efectivo'
        ? total
        : paymentMethod === 'Mixto'
          ? mixedRequiredCash
          : 0;
    const finalCardAmount =
      paymentMethod === 'Tarjeta'
        ? total
        : paymentMethod === 'Mixto'
          ? mixedCardEntered
          : 0;
    const finalTransferAmount =
      paymentMethod === 'Transferencia'
        ? total
        : paymentMethod === 'Mixto'
          ? mixedTransferEntered
          : 0;

    const finalCashReceived =
      paymentMethod === 'Efectivo'
        ? cashReceived
        : paymentMethod === 'Mixto'
          ? mixedEffectiveCashReceived
          : total;
    const finalChangeGiven =
      paymentMethod === 'Efectivo'
        ? changeGiven
        : paymentMethod === 'Mixto'
          ? mixedChangeGiven
          : 0;

    try {
      const createdSaleData = await salesService.createSale(
        {
          branchId: activeBranch,
          branchName: truncateStr(branchName, FIELD_LIMITS.BRANCH_NAME_MAX),
          items: cart.map((line) => ({
            productId: line.product.id,
            productName: line.product.name,
            quantity: line.quantity,
            isPromo: Boolean(line.isPromo),
            ...(line.promotionId ? { promotionId: line.promotionId } : {}),
          })),
          subtotal: round2(subtotal),
          discountType,
          discountValue: round2(discountVal),
          discountAmount,
          total,
          paymentMethod,
          cashAmount: finalCashAmount,
          cardAmount: finalCardAmount,
          transferAmount: finalTransferAmount,
          cashReceived: finalCashReceived,
          changeGiven: finalChangeGiven,
          cardReference: cleanCardRef,
          transferReference: cleanTransferRef,
          customer: selectedCustomer
            ? {
                id: selectedCustomer.id,
                nombreCompleto: truncateStr(
                  selectedCustomer.nombreCompleto,
                  FIELD_LIMITS.DISPLAY_NAME_MAX
                ),
              }
            : null,
        },
        {
          id: profile.id,
          nombreCompleto: profile.nombreCompleto,
          usuario: profile.usuario,
          sucursalAsignada: profile.sucursalAsignada,
        }
      );

      setCart([]);
      setAppliedPromoIds([]);
      setPromoNotices([]);
      setDiscountType('none');
      setDiscountInput('');
      setCashReceivedInput('');
      setMixedCashInput('');
      setMixedCashReceivedInput('');
      setMixedCardInput('');
      setMixedTransferInput('');
      setCardReference('');
      setTransferReference('');
      setSelectedCustomerId('');
      setCustomerSearch('');

      setCompletedSale(createdSaleData);
      showScanFeedback('success', `Venta ${createdSaleData.folio} registrada correctamente.`);
    } catch (err) {
      showScanFeedback(
        'error',
        err instanceof Error ? err.message : 'Ocurrió un error al procesar la venta.'
      );
    } finally {
      setProcessingSale(false);
    }
  };

  const selectSaleForReturn = (sale: Sale) => {
    setSelectedReturnSaleId(sale.id);
    setReturnQuantities({});
    setReturnRefundMode('full');
    setReturnRefundPercentInput('100');
    setReturnRefundFixedInput('');
    setReturnReason('');
    setReturnFeedback(null);
    setReturnRefundMethod(sale.paymentMethod === 'Mixto' ? 'Efectivo' : sale.paymentMethod);
  };

  const updateReturnQty = (key: string, maxQty: number, nextQtyRaw: number) => {
    const clean = Math.max(0, Math.min(maxQty, Math.floor(Number.isFinite(nextQtyRaw) ? nextQtyRaw : 0)));
    setReturnQuantities((prev) => ({
      ...prev,
      [key]: clean,
    }));
  };

  const fillAllRemainingReturns = () => {
    const next: Record<string, number> = {};
    for (const row of returnSaleBreakdown.rows) {
      if (row.remainingQty > 0) next[row.key] = row.remainingQty;
    }
    setReturnQuantities(next);
  };

  const executeSaleReturnTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openShift) {
      setReturnFeedback({
        type: 'error',
        text: 'No hay una caja abierta en esta sucursal. Abre caja antes de registrar operaciones.',
      });
      return;
    }
    if (!selectedReturnSale) return;
    if (selectedReturnSale.status === 'cancelada' || selectedReturnSale.status === 'devuelta') {
      setReturnFeedback({
        type: 'error',
        text: 'Esta venta no admite devoluciones adicionales.',
      });
      return;
    }

    const itemsToReturn = returnSaleBreakdown.rows
      .map((row) => ({
        row,
        qty: Math.max(0, Math.min(row.remainingQty, Math.floor(returnQuantities[row.key] || 0))),
      }))
      .filter((entry) => entry.qty > 0);

    if (itemsToReturn.length === 0) {
      setReturnFeedback({
        type: 'error',
        text: 'Selecciona al menos una prenda con cantidad mayor a cero para devolver.',
      });
      return;
    }

    if (!returnRefundSummary.isValidRefund || returnRefundSummary.finalTotalRefund <= 0) {
      setReturnFeedback({
        type: 'error',
        text:
          returnRefundSummary.refundValidationError ||
          'Verifica el monto a reembolsar antes de confirmar la devolución.',
      });
      return;
    }

    const cleanReason = truncateStr(returnReason, FIELD_LIMITS.RETURN_REASON_MAX);
    if (!cleanReason) {
      setReturnFeedback({
        type: 'error',
        text: 'Indica el motivo de la devolución.',
      });
      return;
    }

    setSubmittingReturn(true);
    setReturnFeedback(null);

    try {
      const createdReturn = await salesService.createSaleReturn(
        {
          sale: selectedReturnSale,
          items: itemsToReturn.map(({ row, qty }) => {
            const effectiveUnitPrice = round2(row.unitPrice * returnSaleBreakdown.discountRatio);
            return {
              saleItemId: row.saleItemId,
              itemIndex: row.itemIndex,
              productId: row.productId,
              sku: row.sku,
              name: row.name,
              size: row.size,
              color: row.color,
              unitPrice: effectiveUnitPrice,
              quantity: qty,
              lineTotal: round2(effectiveUnitPrice * qty),
            };
          }),
          refundMethod: returnRefundMethod,
          reason: cleanReason,
          totalRefund: returnRefundSummary.finalTotalRefund,
        },
        {
          id: profile.id,
          nombreCompleto: profile.nombreCompleto,
          usuario: profile.usuario,
          sucursalAsignada: profile.sucursalAsignada,
        }
      );

      setReturnQuantities({});
      setReturnRefundMode('full');
      setReturnRefundPercentInput('100');
      setReturnRefundFixedInput('');
      setReturnReason('');
      setCompletedReturn(createdReturn);
      setReturnFeedback({
        type: 'success',
        text: `Devolución ${createdReturn.folio} procesada por ${formatCurrency(createdReturn.totalRefund)}. Stock reintegrado en ${selectedReturnSale.branchName}.`,
      });
    } catch (err) {
      setReturnFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo procesar la devolución.',
      });
    } finally {
      setSubmittingReturn(false);
    }
  };

  const executeCancelSaleTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelSaleTarget || !isAdmin) return;
    const cleanReason = truncateStr(cancelReason, FIELD_LIMITS.CANCEL_REASON_MAX);
    if (!cleanReason) {
      showScanFeedback('error', 'Indica el motivo de la cancelación.');
      return;
    }

    setCancellingSale(true);
    const target = cancelSaleTarget;

    try {
      await salesService.cancelSale(
        {
          sale: target,
          reason: cleanReason,
        },
        {
          id: profile.id,
          nombreCompleto: profile.nombreCompleto,
          usuario: profile.usuario,
          sucursalAsignada: profile.sucursalAsignada,
        }
      );

      setCancelSaleTarget(null);
      setCancelReason('');
      setPosTab('history');
      showScanFeedback(
        'success',
        `Venta ${target.folio} cancelada. El stock en ${target.branchName} fue reintegrado.`
      );
    } catch (err) {
      showScanFeedback(
        'error',
        err instanceof Error ? err.message : 'No se pudo cancelar la venta.'
      );
    } finally {
      setCancellingSale(false);
    }
  };

  const renderCashShiftLoading = () => (
    <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-8 max-w-xl mx-auto space-y-4">
      <div className="h-6 w-56 rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse" />
      <div className="h-4 w-full rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse" />
      <div className="h-11 w-full rounded-lg bg-stone-100 dark:bg-zinc-800 animate-pulse" />
      <div className="h-11 w-full rounded-lg bg-stone-100 dark:bg-zinc-800 animate-pulse" />
    </div>
  );

  const renderMandatoryOpenShiftCard = () => {
    const branchLabel = getBranchName(activeBranch);
    const hasOtherOpenShifts = otherOpenShiftsInBranch.length > 0;
    const selectedHandoverShift =
      otherOpenShiftsInBranch.find((s) => s.id === selectedHandoverShiftId) ||
      otherOpenShiftsInBranch[0] ||
      null;
    const handoverDenomTotals = computeDenominationTotals(handoverDenomCounts);
    const handoverTrimmed = handoverCountedCashInput.trim();
    const hasHandoverCounted =
      handoverTrimmed !== '' && !Number.isNaN(Number(handoverTrimmed));

    const handleAppendHandoverDenomSummary = () => {
      const summaryText = formatDenominationBreakdownText(handoverDenomCounts);
      if (!summaryText) return;
      setHandoverExtraNote((prev) => {
        const trimmed = prev.trim();
        const combined = trimmed ? `${trimmed} | ${summaryText}` : summaryText;
        return truncateStr(combined, FIELD_LIMITS.OBSERVATIONS_MAX);
      });
    };

    return (
      <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-white dark:bg-zinc-900 p-6 sm:p-8 shadow-xs max-w-2xl mx-auto">
        <div className="space-y-5">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900/60 flex items-center justify-center text-amber-700 dark:text-amber-400 shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold text-stone-900 dark:text-zinc-100">
                  Apertura de Caja Obligatoria
                </h2>
                <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                  Tu caja cerrada
                </span>
              </div>
              <p className="text-sm text-stone-600 dark:text-zinc-400 mt-1">
                No tienes una caja abierta a tu nombre en{' '}
                <strong className="text-stone-900 dark:text-zinc-100">{branchLabel}</strong>. Abre tu propio turno indicando tu fondo inicial para habilitar cobros, devoluciones y apartados.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3.5 text-xs">
            <div>
              <span className="block text-stone-500 dark:text-zinc-400">Sucursal activa</span>
              <span className="font-semibold text-stone-900 dark:text-zinc-100">{branchLabel}</span>
            </div>
            <div>
              <span className="block text-stone-500 dark:text-zinc-400">Usuario en turno</span>
              <span className="font-semibold text-stone-900 dark:text-zinc-100">
                {profile.nombreCompleto}{' '}
                <span className="font-normal text-stone-500 dark:text-zinc-400">
                  (@{profile.usuario})
                </span>
              </span>
            </div>
          </div>

          {handoverCompletedInfo && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/80 dark:bg-emerald-950/30 p-3.5 text-xs text-emerald-900 dark:text-emerald-200 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>
                    Relevo completado: turno {handoverCompletedInfo.closedShift.folio} (
                    {handoverCompletedInfo.closedShift.openedByName}) cerrado correctamente.
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setPrintingHandoverShift(handoverCompletedInfo.closedShift)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-zinc-900 text-[11px] font-medium text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100/70 dark:hover:bg-emerald-950 cursor-pointer"
                >
                  <Printer className="w-3 h-3" />
                  <span>Imprimir corte anterior</span>
                </button>
              </div>
              <p className="text-[11px] text-emerald-800/90 dark:text-emerald-300/90">
                Se prellenó el efectivo contado ({formatCurrency(handoverCompletedInfo.countedCash)}) como sugerencia para tu fondo inicial. Confirma o ajusta el monto abajo y abre tu turno para comenzar a operar.
              </p>
            </div>
          )}

          {/* Active Branch Open Registers Informative Notice + Parallel vs Handover Choice */}
          {hasOtherOpenShifts && (
            <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/70 dark:bg-sky-950/25 p-4 space-y-3.5">
              <div className="flex items-start gap-3">
                <Users className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-xs font-semibold text-sky-950 dark:text-sky-200">
                    Aviso: ya hay {otherOpenShiftsInBranch.length} caja(s) abierta(s) en {branchLabel}
                  </p>
                  <p className="text-[11px] text-sky-800/90 dark:text-sky-300/90">
                    Puedes abrir tu propia caja en paralelo sin bloquear a tu compañero, o realizar un corte por relevo de turno si estás tomando la misma gaveta.
                  </p>
                  <div className="pt-1.5 space-y-1.5">
                    {otherOpenShiftsInBranch.map((s) => {
                      const lagging = isLaggingCashShift(s.openedAt, nowMs);
                      return (
                        <div
                          key={s.id}
                          className="rounded-lg border border-sky-200/80 dark:border-sky-900/50 bg-white/80 dark:bg-zinc-900/80 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-stone-900 dark:text-zinc-100">
                              {s.openedByName}
                            </span>{' '}
                            <span className="font-mono-tabular text-[11px] text-stone-500 dark:text-zinc-400">
                              (@{s.openedByUsuario}) · {s.folio}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono-tabular text-stone-600 dark:text-zinc-300">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                              <span>
                                Desde {s.openedAt ? formatDateTime(s.openedAt) : 'Recién abierta'} (
                                {formatElapsedDuration(s.openedAt, nowMs)})
                              </span>
                            </span>
                            {lagging && (
                              <span className="px-1.5 py-0.5 rounded bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300 font-semibold">
                                Turno rezagado
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setOpenRegisterMode('parallel');
                    setHandoverError(null);
                  }}
                  className={`rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                    openRegisterMode === 'parallel'
                      ? 'border-stone-900 bg-stone-900 text-white dark:border-amber-500 dark:bg-zinc-100 dark:text-zinc-900'
                      : 'border-sky-200 dark:border-sky-900/60 bg-white dark:bg-zinc-900 text-stone-800 dark:text-zinc-200 hover:border-stone-400 dark:hover:border-zinc-700'
                  }`}
                >
                  <p className="text-xs font-semibold">1. Abrir mi caja independiente</p>
                  <p
                    className={`text-[11px] mt-0.5 ${
                      openRegisterMode === 'parallel'
                        ? 'text-stone-300 dark:text-zinc-600'
                        : 'text-stone-500 dark:text-zinc-400'
                    }`}
                  >
                    Caja adicional en paralelo sin afectar al otro cajero.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOpenRegisterMode('handover');
                    setOpeningShiftError(null);
                  }}
                  className={`rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                    openRegisterMode === 'handover'
                      ? 'border-amber-700 bg-amber-700 text-white dark:border-amber-500 dark:bg-amber-600 dark:text-white'
                      : 'border-sky-200 dark:border-sky-900/60 bg-white dark:bg-zinc-900 text-stone-800 dark:text-zinc-200 hover:border-amber-400 dark:hover:border-amber-700'
                  }`}
                >
                  <p className="text-xs font-semibold">2. Hacer Corte por Relevo de Turno</p>
                  <p
                    className={`text-[11px] mt-0.5 ${
                      openRegisterMode === 'handover'
                        ? 'text-amber-100'
                        : 'text-stone-500 dark:text-zinc-400'
                    }`}
                  >
                    Cuenta la gaveta, cierra el turno anterior y abre el tuyo.
                  </p>
                </button>
              </div>
            </div>
          )}

          {openRegisterMode === 'handover' && hasOtherOpenShifts && selectedHandoverShift ? (
            <form onSubmit={handleHandoverCloseShift} className="space-y-4">
              {handoverError && (
                <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                  {handoverError}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5">
                  Caja abierta a relevar *
                </label>
                {otherOpenShiftsInBranch.length === 1 ? (
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-950 px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-stone-900 dark:text-zinc-100">
                      {selectedHandoverShift.openedByName} (@{selectedHandoverShift.openedByUsuario})
                    </span>
                    <span className="font-mono-tabular text-stone-600 dark:text-zinc-400">
                      {selectedHandoverShift.folio} · Apertura:{' '}
                      {selectedHandoverShift.openedAt
                        ? formatDateTime(selectedHandoverShift.openedAt)
                        : '—'}
                    </span>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {otherOpenShiftsInBranch.map((s) => {
                      const checked = s.id === selectedHandoverShift.id;
                      return (
                        <label
                          key={s.id}
                          className={`flex items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs cursor-pointer transition-colors ${
                            checked
                              ? 'border-amber-600 bg-amber-50/70 dark:border-amber-500 dark:bg-amber-950/30'
                              : 'border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:bg-stone-50 dark:hover:bg-zinc-900'
                          }`}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="radio"
                              name="handover-shift-select"
                              value={s.id}
                              checked={checked}
                              onChange={() => setSelectedHandoverShiftId(s.id)}
                              className="accent-amber-700"
                            />
                            <span className="font-semibold text-stone-900 dark:text-zinc-100 truncate">
                              {s.openedByName} (@{s.openedByUsuario})
                            </span>
                          </span>
                          <span className="font-mono-tabular text-[11px] text-stone-500 dark:text-zinc-400 whitespace-nowrap">
                            {s.folio} · {s.openedAt ? formatDateTime(s.openedAt) : '—'}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              <MxnDenominationCounter
                counts={handoverDenomCounts}
                hasCountedInput={Boolean(handoverCountedCashInput)}
                compact
                subtitle="Cuenta el efectivo físico que recibes en la gaveta"
                onChange={(nextCounts, nextTotal) => {
                  setHandoverDenomCounts(nextCounts);
                  setHandoverCountedCashInput(nextTotal.toFixed(2));
                  setHandoverError(null);
                }}
                onClear={() => setHandoverCountedCashInput('')}
              />

              <div>
                <label
                  htmlFor="pos-handover-counted-input"
                  className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5"
                >
                  Efectivo físico recibido en gaveta (MXN) *
                </label>
                <div className="relative">
                  <Banknote className="w-4 h-4 text-stone-400 dark:text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="pos-handover-counted-input"
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={handoverCountedCashInput}
                    onChange={(e) => {
                      setHandoverCountedCashInput(e.target.value);
                      setHandoverError(null);
                    }}
                    placeholder="0.00"
                    className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-10 pr-4 py-2.5 text-base font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                  />
                </div>
                <p className="text-[11px] text-stone-500 dark:text-zinc-400 mt-1.5">
                  Al confirmar, el sistema calculará y guardará la diferencia contra el corte de{' '}
                  <strong className="text-stone-700 dark:text-zinc-300">
                    {selectedHandoverShift.openedByName}
                  </strong>{' '}
                  anotando: «Cierre por relevo de turno realizado por {profile.nombreCompleto}».
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="pos-handover-notes"
                    className="block text-xs font-medium text-stone-700 dark:text-zinc-300"
                  >
                    Notas adicionales del relevo (opcional)
                  </label>
                  {handoverDenomTotals.totalUnits > 0 && (
                    <button
                      type="button"
                      onClick={handleAppendHandoverDenomSummary}
                      className="text-[11px] font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer whitespace-nowrap"
                    >
                      Añadir desglose a notas
                    </button>
                  )}
                </div>
                <input
                  id="pos-handover-notes"
                  type="text"
                  maxLength={240}
                  value={handoverExtraNote}
                  onChange={(e) => setHandoverExtraNote(e.target.value)}
                  placeholder="Ej. Gaveta recibida con cambio completo..."
                  className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                />
              </div>

              <button
                type="submit"
                disabled={handoverSubmitting || !hasHandoverCounted}
                className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-lg bg-amber-700 hover:bg-amber-800 dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-sm font-medium transition-colors disabled:opacity-50 cursor-pointer"
              >
                <ArrowRightLeft className="w-4 h-4" />
                <span>
                  {handoverSubmitting
                    ? 'Cerrando turno anterior por relevo...'
                    : 'Cerrar Turno Anterior por Relevo y Continuar'}
                </span>
              </button>
            </form>
          ) : (
            <>
              {openingShiftError && (
                <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                  {openingShiftError}
                </div>
              )}

              <form onSubmit={handleOpenShift} className="space-y-4">
                <div>
                  <label
                    htmlFor="pos-opening-fund-input"
                    className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5"
                  >
                    Fondo Inicial de Caja ($)
                  </label>
                  <div className="relative">
                    <Banknote className="w-4 h-4 text-stone-400 dark:text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="pos-opening-fund-input"
                      type="number"
                      min="0"
                      step="0.01"
                      value={openingFundInput}
                      onChange={(e) => {
                        setOpeningFundInput(e.target.value);
                        setOpeningShiftError(null);
                      }}
                      placeholder="0.00"
                      className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-10 pr-4 py-2.5 text-base font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                    />
                  </div>
                  <p className="text-[11px] text-stone-500 dark:text-zinc-400 mt-1.5">
                    Se registrará tu folio de apertura individual y se sumará a tu efectivo esperado al realizar el corte de caja.
                  </p>
                </div>

                <button
                  type="submit"
                  disabled={openingShiftSubmitting}
                  className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-sm font-medium transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Unlock className="w-4 h-4" />
                  <span>
                    {openingShiftSubmitting
                      ? 'Abriendo caja...'
                      : hasOtherOpenShifts
                        ? 'Abrir mi caja independiente y operar'
                        : 'Abrir Caja y Comenzar a Operar'}
                  </span>
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header & Branch Selector (hidden on print when any ticket/closure print modal is open) */}
      <div
        className={`flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 ${
          completedSale || completedReturn || isPrintingClosure || printingHandoverShift
            ? 'no-print'
            : ''
        }`}
      >
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold text-stone-900 dark:text-zinc-100 tracking-tight">
              Punto de Venta
            </h1>
            {!loadingCashShift &&
              (openShift ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-xs font-medium text-emerald-800 dark:text-emerald-300 font-mono-tabular">
                  <Unlock className="w-3 h-3" />
                  <span>Tu caja abierta · {openShift.folio}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 text-xs font-medium text-amber-800 dark:text-amber-300">
                  <Lock className="w-3 h-3" />
                  <span>Tu caja cerrada</span>
                </span>
              ))}
          </div>
          <p className="text-sm text-stone-600 dark:text-zinc-400 mt-1">
            Cobro en caja, devoluciones, tickets y corte por turno · Sucursal activa:{' '}
            <span className="font-medium text-stone-900 dark:text-zinc-200">
              {getBranchName(activeBranch)}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label
              htmlFor="pos-branch-select"
              className="text-xs font-medium text-stone-500 dark:text-zinc-400 whitespace-nowrap"
            >
              Sucursal:
            </label>
            <div className="relative flex items-center">
              <select
                id="pos-branch-select"
                value={activeBranch}
                disabled={!isAdmin}
                title={
                  isAdmin
                    ? 'Seleccionar sucursal de operación'
                    : 'Sucursal fija asignada a tu perfil'
                }
                onChange={(e) => setSelectedBranch(e.target.value as BranchId)}
                className="rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-sm text-stone-900 dark:text-zinc-100 disabled:opacity-75 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-amber-600/40"
              >
                {isAdmin ? (
                  <>
                    {branchIds.map((bId) => (
                      <option key={bId} value={bId}>
                        {branches[bId]?.name || bId}
                      </option>
                    ))}
                    {!branchIds.includes(activeBranch) && (
                      <option value={activeBranch}>{getBranchName(activeBranch)}</option>
                    )}
                  </>
                ) : (
                  <option value={activeBranch}>{getBranchName(activeBranch)}</option>
                )}
              </select>
            </div>
            {!isAdmin && (
              <span
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-900 text-[11px] font-medium text-stone-600 dark:text-zinc-400"
                title="Solo puedes operar en tu sucursal asignada"
              >
                <Lock className="w-3 h-3" />
                <span>Sucursal fija</span>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-stone-100 dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => setPosTab('register')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                posTab === 'register'
                  ? 'bg-white dark:bg-zinc-800 text-stone-900 dark:text-zinc-100 shadow-xs'
                  : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200'
              }`}
            >
              Caja / Cobro
            </button>
            <button
              type="button"
              onClick={() => setPosTab('returns')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                posTab === 'returns'
                  ? 'bg-white dark:bg-zinc-800 text-stone-900 dark:text-zinc-100 shadow-xs'
                  : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200'
              }`}
            >
              Devoluciones
            </button>
            <button
              type="button"
              onClick={() => setPosTab('history')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                posTab === 'history'
                  ? 'bg-white dark:bg-zinc-800 text-stone-900 dark:text-zinc-100 shadow-xs'
                  : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200'
              }`}
            >
              Historial de Tickets
            </button>
            <button
              type="button"
              onClick={() => setPosTab('closing')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                posTab === 'closing'
                  ? 'bg-white dark:bg-zinc-800 text-stone-900 dark:text-zinc-100 shadow-xs'
                  : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200'
              }`}
            >
              Cierre de Caja
            </button>
          </div>
        </div>
      </div>

      {posTab === 'closing' ? (
        <CashRegisterTab
          activeBranch={activeBranch}
          sales={recentSales}
          onPrintingChange={setIsPrintingClosure}
          onGoToRegister={() => setPosTab('register')}
        />
      ) : (
        <div
          className={
            completedSale || completedReturn || printingHandoverShift
              ? 'space-y-6 no-print'
              : 'space-y-6'
          }
        >
          {posTab === 'returns' ? (
            loadingCashShift ? (
              renderCashShiftLoading()
            ) : !openShift ? (
              renderMandatoryOpenShiftCard()
            ) : (
            <div className="space-y-6">
              {returnFeedback && (
                <div
                  className={`rounded-lg border px-4 py-3 text-xs flex items-center gap-2 ${
                    returnFeedback.type === 'success'
                      ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                      : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300'
                  }`}
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{returnFeedback.text}</span>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                {/* Left: Folio Search & Returnable Sales List */}
                <div className="lg:col-span-5 rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
                  <div className="p-4 border-b border-stone-200 dark:border-zinc-800 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold text-stone-900 dark:text-zinc-100 flex items-center gap-2">
                        <RotateCcw className="w-4 h-4 text-amber-700 dark:text-amber-400" />
                        <span>Buscar Ticket de Venta</span>
                      </h2>
                      <span className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                        {candidateReturnSales.length} disp.
                      </span>
                    </div>

                    <div className="relative">
                      <Search className="w-4 h-4 text-stone-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={returnFolioSearch}
                        onChange={(e) => setReturnFolioSearch(e.target.value)}
                        placeholder="Buscar por folio (ej. SUC1-00001) o cliente..."
                        className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-9 pr-9 py-2 text-sm font-mono-tabular text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                      />
                      {returnFolioSearch && (
                        <button
                          type="button"
                          onClick={() => setReturnFolioSearch('')}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-stone-700 dark:text-zinc-500 dark:hover:text-zinc-200 cursor-pointer"
                          aria-label="Limpiar búsqueda de folio"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {loadingSales ? (
                    <div className="p-4 space-y-2.5">
                      {[1, 2, 3].map((i) => (
                        <div
                          key={i}
                          className="h-14 rounded-lg bg-stone-100 dark:bg-zinc-800 animate-pulse"
                        />
                      ))}
                    </div>
                  ) : candidateReturnSales.length === 0 ? (
                    <div className="p-6 text-center text-xs text-stone-500 dark:text-zinc-400">
                      {returnFolioSearch.trim()
                        ? `No se encontraron ventas para "${returnFolioSearch.trim()}".`
                        : 'No hay ventas elegibles para devolución en este momento.'}
                    </div>
                  ) : (
                    <div className="divide-y divide-stone-100 dark:divide-zinc-800/80 max-h-[540px] overflow-y-auto">
                      {candidateReturnSales.map((sale) => {
                        const isSelected = sale.id === selectedReturnSaleId;
                        const statusLabel = getSaleStatusLabel(sale.status);
                        const blocked =
                          sale.status === 'cancelada' || sale.status === 'devuelta';
                        return (
                          <button
                            key={sale.id}
                            type="button"
                            onClick={() => selectSaleForReturn(sale)}
                            className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                              isSelected
                                ? 'bg-amber-50/80 dark:bg-amber-950/30 border-l-2 border-amber-700 dark:border-amber-400'
                                : 'hover:bg-stone-50 dark:hover:bg-zinc-800/40'
                            } ${blocked ? 'opacity-70' : ''}`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono-tabular text-xs font-semibold text-stone-900 dark:text-zinc-100">
                                {sale.folio}
                              </span>
                              <span className="font-mono-tabular text-xs font-bold text-stone-900 dark:text-zinc-100">
                                {formatCurrency(sale.total)}
                              </span>
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-stone-500 dark:text-zinc-400">
                              <span className="truncate">
                                {sale.branchName} · {sale.customerName || 'Público general'}
                              </span>
                              <span
                                className={`font-medium shrink-0 ${
                                  sale.status === 'cancelada'
                                    ? 'text-red-600 dark:text-red-400'
                                    : sale.status === 'devuelta_parcial'
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : sale.status === 'devuelta'
                                        ? 'text-stone-500 dark:text-zinc-400'
                                        : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                {statusLabel}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[10.5px] font-mono-tabular text-stone-400 dark:text-zinc-500">
                              {formatDateTime(sale.createdAt)} · {sale.items.length} art.
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Right: Selected Sale Return Processor */}
                <div className="lg:col-span-7 rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5">
                  {!selectedReturnSale ? (
                    <div className="py-16 text-center space-y-2">
                      <div className="mx-auto w-11 h-11 rounded-xl bg-stone-100 dark:bg-zinc-800 flex items-center justify-center text-amber-700 dark:text-amber-400">
                        <RotateCcw className="w-5 h-5" />
                      </div>
                      <h3 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                        Selecciona un ticket para procesar una devolución
                      </h3>
                      <p className="text-xs text-stone-500 dark:text-zinc-400 max-w-md mx-auto">
                        Busca por folio en la columna izquierda para devolver prendas parciales o totales, calcular el reembolso automáticamente y reintegrar existencias en sucursal.
                      </p>
                    </div>
                  ) : (
                    <form onSubmit={executeSaleReturnTransaction} className="space-y-5">
                      {/* Sale Summary Header */}
                      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 border-b border-stone-200 dark:border-zinc-800 pb-4">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-semibold font-mono-tabular text-stone-900 dark:text-zinc-100">
                              {selectedReturnSale.folio}
                            </h3>
                            <span
                              className={`text-xs font-medium px-2 py-0.5 rounded-md border ${
                                selectedReturnSale.status === 'cancelada'
                                  ? 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-400'
                                  : selectedReturnSale.status === 'devuelta_parcial'
                                    ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300'
                                    : selectedReturnSale.status === 'devuelta'
                                      ? 'border-stone-300 dark:border-zinc-700 bg-stone-100 dark:bg-zinc-800 text-stone-700 dark:text-zinc-300'
                                      : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {getSaleStatusLabel(selectedReturnSale.status)}
                            </span>
                          </div>
                          <p className="text-xs text-stone-500 dark:text-zinc-400 mt-1">
                            {selectedReturnSale.branchName} · Atendió {selectedReturnSale.sellerName} ·{' '}
                            {formatDateTime(selectedReturnSale.createdAt)}
                          </p>
                          {selectedReturnSale.customerName && (
                            <p className="text-xs text-stone-600 dark:text-zinc-300 mt-0.5">
                              Cliente: <span className="font-medium">{selectedReturnSale.customerName}</span>
                            </p>
                          )}
                        </div>

                        <div className="text-left sm:text-right font-mono-tabular">
                          <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                            Total ticket / Disponible por reembolsar
                          </div>
                          <div className="text-sm font-bold text-stone-900 dark:text-zinc-100">
                            {formatCurrency(selectedReturnSale.total)} ·{' '}
                            <span className="text-amber-700 dark:text-amber-400">
                              {formatCurrency(returnSaleBreakdown.maxRemainingRefund)}
                            </span>
                          </div>
                          {returnSaleBreakdown.alreadyRefundedTotal > 0 && (
                            <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                              Ya reembolsado: {formatCurrency(returnSaleBreakdown.alreadyRefundedTotal)}
                            </div>
                          )}
                        </div>
                      </div>

                      {selectedReturnSale.status === 'cancelada' ||
                      selectedReturnSale.status === 'devuelta' ? (
                        <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/30 p-4 text-xs text-red-800 dark:text-red-300">
                          {selectedReturnSale.status === 'cancelada'
                            ? 'Este ticket fue cancelado y su stock ya fue reintegrado en su totalidad.'
                            : 'Todas las prendas de este ticket ya fueron devueltas anteriormente.'}
                        </div>
                      ) : (
                        <>
                          {/* Items table */}
                          <div className="space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-medium text-stone-700 dark:text-zinc-300">
                                Selecciona unidades a devolver (reingreso a {selectedReturnSale.branchName})
                              </span>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={fillAllRemainingReturns}
                                  className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer whitespace-nowrap"
                                >
                                  Devolver todo disponible
                                </button>
                                <span className="text-stone-300 dark:text-zinc-700">|</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReturnQuantities({});
                                    setReturnRefundMode('full');
                                    setReturnRefundPercentInput('100');
                                    setReturnRefundFixedInput('');
                                  }}
                                  className="text-xs text-stone-500 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-zinc-200 cursor-pointer whitespace-nowrap"
                                >
                                  Limpiar
                                </button>
                              </div>
                            </div>

                            <div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-zinc-800">
                              <table className="w-full text-left border-collapse text-xs">
                                <thead>
                                  <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-stone-500 dark:text-zinc-400">
                                    <th className="py-2.5 px-3">Prenda</th>
                                    <th className="py-2.5 px-3 text-right whitespace-nowrap">P.U.</th>
                                    <th className="py-2.5 px-3 text-center whitespace-nowrap">Compr.</th>
                                    <th className="py-2.5 px-3 text-center whitespace-nowrap">Dev. prev.</th>
                                    <th className="py-2.5 px-3 text-center whitespace-nowrap">Disp.</th>
                                    <th className="py-2.5 px-3 text-center whitespace-nowrap">A devolver</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                                  {returnSaleBreakdown.rows.map((row) => {
                                    const currentQty = Math.max(
                                      0,
                                      Math.min(row.remainingQty, returnQuantities[row.key] || 0)
                                    );
                                    return (
                                      <tr key={row.key}>
                                        <td className="py-2.5 px-3">
                                          <div className="font-medium text-stone-900 dark:text-zinc-100 flex flex-wrap items-center gap-1.5">
                                            <span>{row.name}</span>
                                            {row.isPromo && (
                                              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-[10px] font-semibold text-emerald-800 dark:text-emerald-300">
                                                REGALO $0.00
                                              </span>
                                            )}
                                          </div>
                                          <div className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                                            {row.sku} · {row.size} · {row.color}
                                          </div>
                                        </td>
                                        <td className="py-2.5 px-3 text-right font-mono-tabular whitespace-nowrap">
                                          {row.isPromo && (row.originalPrice || 0) > 0 ? (
                                            <div>
                                              <div className="line-through text-[10px] text-stone-400 dark:text-zinc-500">
                                                {formatCurrency(row.originalPrice || 0)}
                                              </div>
                                              <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                                                {formatCurrency(row.unitPrice)}
                                              </div>
                                            </div>
                                          ) : (
                                            formatCurrency(row.unitPrice)
                                          )}
                                        </td>
                                        <td className="py-2.5 px-3 text-center font-mono-tabular">
                                          {row.purchasedQty}
                                        </td>
                                        <td className="py-2.5 px-3 text-center font-mono-tabular text-stone-500 dark:text-zinc-400">
                                          {row.alreadyReturnedQty}
                                        </td>
                                        <td className="py-2.5 px-3 text-center font-mono-tabular font-semibold">
                                          {row.remainingQty}
                                        </td>
                                        <td className="py-2.5 px-3">
                                          {row.remainingQty === 0 ? (
                                            <div className="text-center text-[11px] text-stone-400 dark:text-zinc-500">
                                              Agotado
                                            </div>
                                          ) : (
                                            <div className="flex items-center justify-center gap-1">
                                              <button
                                                type="button"
                                                disabled={currentQty <= 0}
                                                onClick={() =>
                                                  updateReturnQty(row.key, row.remainingQty, currentQty - 1)
                                                }
                                                className="w-6 h-6 rounded border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                                                aria-label="Restar unidad a devolver"
                                              >
                                                <Minus className="w-3 h-3" />
                                              </button>
                                              <input
                                                type="number"
                                                min={0}
                                                max={row.remainingQty}
                                                value={currentQty}
                                                onChange={(e) =>
                                                  updateReturnQty(
                                                    row.key,
                                                    row.remainingQty,
                                                    Number(e.target.value)
                                                  )
                                                }
                                                className="w-11 text-center rounded border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 py-1 font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100"
                                              />
                                              <button
                                                type="button"
                                                disabled={currentQty >= row.remainingQty}
                                                onClick={() =>
                                                  updateReturnQty(row.key, row.remainingQty, currentQty + 1)
                                                }
                                                className="w-6 h-6 rounded border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                                                aria-label="Sumar unidad a devolver"
                                              >
                                                <Plus className="w-3 h-3" />
                                              </button>
                                            </div>
                                          )}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </div>

                          {/* Refund Subtotal & Mode Selector (Full / Percentage / Fixed) */}
                          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-4 space-y-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-stone-200 dark:border-zinc-800">
                              <div>
                                <span className="text-xs font-medium text-stone-700 dark:text-zinc-300">
                                  Subtotal de prendas seleccionadas ({returnRefundSummary.selectedUnits} unidad(es))
                                </span>
                                {selectedReturnSale.discountAmount > 0 && (
                                  <p className="text-[11px] text-stone-500 dark:text-zinc-400">
                                    Ajustado proporcionalmente al descuento aplicado en el ticket.
                                  </p>
                                )}
                              </div>
                              <span className="font-mono-tabular text-base font-bold text-stone-900 dark:text-zinc-100">
                                {formatCurrency(returnRefundSummary.itemsSubtotal)}
                              </span>
                            </div>

                            <div className="space-y-2">
                              <label className="block text-xs font-medium text-stone-700 dark:text-zinc-300">
                                Modo de reembolso (penalización o retención parcial)
                              </label>
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                <button
                                  type="button"
                                  onClick={() => setReturnRefundMode('full')}
                                  className={`py-2 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                                    returnRefundMode === 'full'
                                      ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                                      : 'border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800'
                                  }`}
                                >
                                  100% Íntegro
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReturnRefundMode('percent');
                                    if (!returnRefundPercentInput.trim()) {
                                      setReturnRefundPercentInput('100');
                                    }
                                  }}
                                  className={`py-2 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                                    returnRefundMode === 'percent'
                                      ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                                      : 'border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800'
                                  }`}
                                >
                                  Porcentaje (%)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReturnRefundMode('fixed');
                                    if (!returnRefundFixedInput.trim() && returnRefundSummary.itemsSubtotal > 0) {
                                      setReturnRefundFixedInput(returnRefundSummary.itemsSubtotal.toFixed(2));
                                    }
                                  }}
                                  className={`py-2 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                                    returnRefundMode === 'fixed'
                                      ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                                      : 'border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800'
                                  }`}
                                >
                                  Monto Fijo ($)
                                </button>
                              </div>
                            </div>

                            {returnRefundMode === 'percent' && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center pt-1">
                                <div>
                                  <label
                                    htmlFor="return-refund-percent"
                                    className="block text-[11px] font-medium text-stone-600 dark:text-zinc-400 mb-1"
                                  >
                                    Porcentaje a reembolsar (1% a 100%)
                                  </label>
                                  <div className="relative">
                                    <input
                                      id="return-refund-percent"
                                      type="number"
                                      min={1}
                                      max={100}
                                      step="any"
                                      value={returnRefundPercentInput}
                                      onChange={(e) => setReturnRefundPercentInput(e.target.value)}
                                      placeholder="80"
                                      className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 pr-8 text-sm font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                                    />
                                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-mono-tabular text-stone-500 dark:text-zinc-400">
                                      %
                                    </span>
                                  </div>
                                </div>
                                <div className="text-xs text-stone-600 dark:text-zinc-400">
                                  {returnRefundSummary.retainedAmount > 0 ? (
                                    <span>
                                      Se retiene{' '}
                                      <strong className="font-mono-tabular text-red-700 dark:text-red-400">
                                        {formatCurrency(returnRefundSummary.retainedAmount)}
                                      </strong>{' '}
                                      ({returnRefundSummary.retainedPercent}% por penalización).
                                    </span>
                                  ) : (
                                    <span>Sin retención por penalización.</span>
                                  )}
                                </div>
                              </div>
                            )}

                            {returnRefundMode === 'fixed' && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center pt-1">
                                <div>
                                  <label
                                    htmlFor="return-refund-fixed"
                                    className="block text-[11px] font-medium text-stone-600 dark:text-zinc-400 mb-1"
                                  >
                                    Monto fijo a reembolsar (MXN, máx. {formatCurrency(returnRefundSummary.itemsSubtotal)})
                                  </label>
                                  <div className="relative">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono-tabular text-stone-500 dark:text-zinc-400">
                                      $
                                    </span>
                                    <input
                                      id="return-refund-fixed"
                                      type="number"
                                      min={0.01}
                                      max={returnRefundSummary.itemsSubtotal || undefined}
                                      step="0.01"
                                      value={returnRefundFixedInput}
                                      onChange={(e) => setReturnRefundFixedInput(e.target.value)}
                                      placeholder={
                                        returnRefundSummary.itemsSubtotal > 0
                                          ? returnRefundSummary.itemsSubtotal.toFixed(2)
                                          : '0.00'
                                      }
                                      className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 pl-7 pr-3 py-2 text-sm font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                                    />
                                  </div>
                                </div>
                                <div className="text-xs text-stone-600 dark:text-zinc-400">
                                  {returnRefundSummary.retainedAmount > 0 ? (
                                    <span>
                                      Se retiene{' '}
                                      <strong className="font-mono-tabular text-red-700 dark:text-red-400">
                                        {formatCurrency(returnRefundSummary.retainedAmount)}
                                      </strong>{' '}
                                      ({returnRefundSummary.retainedPercent}% por penalización).
                                    </span>
                                  ) : (
                                    <span>Ingresa entre $0.01 y {formatCurrency(returnRefundSummary.itemsSubtotal)}.</span>
                                  )}
                                </div>
                              </div>
                            )}

                            {returnRefundSummary.refundValidationError &&
                              returnRefundSummary.selectedUnits > 0 && (
                                <p className="text-xs font-medium text-red-600 dark:text-red-400">
                                  {returnRefundSummary.refundValidationError}
                                </p>
                              )}
                          </div>

                          {/* Refund Method & Final Total Summary */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div className="space-y-1.5">
                              <label className="block text-xs font-medium text-stone-700 dark:text-zinc-300">
                                Método de reembolso *
                              </label>
                              <div className="grid grid-cols-3 gap-1.5">
                                {(['Efectivo', 'Tarjeta', 'Transferencia'] as RefundMethod[]).map(
                                  (method) => (
                                    <button
                                      key={method}
                                      type="button"
                                      onClick={() => setReturnRefundMethod(method)}
                                      className={`py-2 px-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                                        returnRefundMethod === method
                                          ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                                          : 'border-stone-300 dark:border-zinc-700 text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800'
                                      }`}
                                    >
                                      {method === 'Transferencia' ? 'Transfer.' : method}
                                    </button>
                                  )
                                )}
                              </div>
                            </div>

                            <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/20 px-4 py-2.5 flex flex-col justify-center">
                              <span className="text-[11px] text-amber-800 dark:text-amber-300 font-medium">
                                Total final a reembolsar ({returnRefundSummary.selectedUnits} unidad(es))
                              </span>
                              <span className="font-mono-tabular text-xl font-bold text-stone-900 dark:text-zinc-100">
                                {formatCurrency(
                                  returnRefundSummary.isValidRefund
                                    ? returnRefundSummary.finalTotalRefund
                                    : 0
                                )}
                              </span>
                              {returnRefundSummary.retainedAmount > 0 && (
                                <span className="text-[11px] font-mono-tabular text-red-700 dark:text-red-400">
                                  Retención por penalización: -{formatCurrency(returnRefundSummary.retainedAmount)}
                                </span>
                              )}
                            </div>
                          </div>

                          <div>
                            <label
                              htmlFor="sale-return-reason"
                              className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5"
                            >
                              Motivo de la devolución *
                            </label>
                            <textarea
                              id="sale-return-reason"
                              rows={2}
                              required
                              maxLength={FIELD_LIMITS.RETURN_REASON_MAX}
                              value={returnReason}
                              onChange={(e) => setReturnReason(e.target.value)}
                              placeholder="Ej. Cambio de talla, prenda con detalle de costura, decisión de cliente..."
                              className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                            />
                          </div>

                          <div className="flex justify-end">
                            <button
                              type="submit"
                              disabled={
                                submittingReturn ||
                                returnRefundSummary.selectedUnits === 0 ||
                                !returnRefundSummary.isValidRefund ||
                                returnRefundSummary.finalTotalRefund <= 0 ||
                                !returnReason.trim()
                              }
                              className="px-5 py-2.5 rounded-lg bg-amber-700 hover:bg-amber-800 dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                            >
                              {submittingReturn
                                ? 'Procesando devolución...'
                                : 'Confirmar Devolución y Reintegrar Stock'}
                            </button>
                          </div>
                        </>
                      )}
                    </form>
                  )}
                </div>
              </div>

              {/* Recent Sale Returns Table */}
              <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
                <div className="px-5 py-3.5 border-b border-stone-200 dark:border-zinc-800 flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                    Devoluciones registradas ({scopedReturns.length})
                  </h3>
                </div>
                {loadingReturns ? (
                  <div className="p-5 space-y-2.5">
                    {[1, 2].map((i) => (
                      <div
                        key={i}
                        className="h-10 rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse"
                      />
                    ))}
                  </div>
                ) : scopedReturns.length === 0 ? (
                  <div className="px-6 py-10 text-center text-xs text-stone-500 dark:text-zinc-400">
                    Aún no se han registrado devoluciones en el alcance actual.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-stone-500 dark:text-zinc-400">
                          <th className="py-2.5 px-4 whitespace-nowrap">Folio Dev.</th>
                          <th className="py-2.5 px-4 whitespace-nowrap">Ticket Origen</th>
                          <th className="py-2.5 px-4 whitespace-nowrap">Fecha</th>
                          <th className="py-2.5 px-4 whitespace-nowrap">Sucursal</th>
                          <th className="py-2.5 px-4">Motivo / Prendas</th>
                          <th className="py-2.5 px-4 whitespace-nowrap">Reembolso</th>
                          <th className="py-2.5 px-4 text-right whitespace-nowrap">Monto</th>
                          <th className="py-2.5 px-4 text-right whitespace-nowrap">Comprobante</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                        {scopedReturns.slice(0, 40).map((ret) => (
                          <tr key={ret.id} className="hover:bg-stone-50/80 dark:hover:bg-zinc-800/40">
                            <td className="py-2.5 px-4 font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                              {ret.folio}
                            </td>
                            <td className="py-2.5 px-4 font-mono-tabular text-stone-700 dark:text-zinc-300 whitespace-nowrap">
                              {ret.saleFolio}
                            </td>
                            <td className="py-2.5 px-4 font-mono-tabular text-stone-600 dark:text-zinc-400 whitespace-nowrap">
                              {formatDateTime(ret.createdAt)}
                            </td>
                            <td className="py-2.5 px-4 text-stone-700 dark:text-zinc-300 whitespace-nowrap">
                              {ret.branchName}
                            </td>
                            <td className="py-2.5 px-4 max-w-xs">
                              <div className="text-stone-900 dark:text-zinc-100 truncate">
                                {ret.reason}
                              </div>
                              <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                                {ret.items.reduce((s, it) => s + it.quantity, 0)} unidad(es) · Procesó{' '}
                                {ret.processedByName}
                              </div>
                            </td>
                            <td className="py-2.5 px-4 whitespace-nowrap text-stone-700 dark:text-zinc-300">
                              {ret.refundMethod}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono-tabular font-semibold text-red-700 dark:text-red-400 whitespace-nowrap">
                              <div>-{formatCurrency(ret.totalRefund)}</div>
                              {(ret.retainedAmount ?? 0) > 0.009 && (
                                <div className="text-[10.5px] font-normal text-stone-500 dark:text-zinc-400">
                                  Retenido: {formatCurrency(ret.retainedAmount || 0)}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setCompletedReturn(ret)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-stone-200 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                <span>Reimprimir</span>
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
            )
          ) : posTab === 'history' ? (
          <div className="space-y-4">
            {/* Folio & Date Search Controls */}
            <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-stone-400 dark:text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={historyFolioSearch}
                  onChange={(e) => setHistoryFolioSearch(e.target.value)}
                  placeholder="Buscar ticket por folio (ej. SUC1-00001) o vendedor..."
                  className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-10 pr-4 py-2 text-sm text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <DatePickerInput
                  size="sm"
                  align="right"
                  ariaLabel="Filtrar ventas por fecha"
                  placeholder="Filtrar por fecha"
                  value={historyDateFilter}
                  onChange={setHistoryDateFilter}
                  className="w-44"
                />

                <button
                  type="button"
                  onClick={() => {
                    const today = getLocalIsoDate(0);
                    setHistoryDateFilter((prev) => (prev === today ? '' : today));
                  }}
                  className={`px-2.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    historyDateFilter === getLocalIsoDate(0)
                      ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                      : 'border-stone-300 dark:border-zinc-700 text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800'
                  }`}
                >
                  Hoy
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const yesterday = getLocalIsoDate(-1);
                    setHistoryDateFilter((prev) => (prev === yesterday ? '' : yesterday));
                  }}
                  className={`px-2.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    historyDateFilter === getLocalIsoDate(-1)
                      ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                      : 'border-stone-300 dark:border-zinc-700 text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800'
                  }`}
                >
                  Ayer
                </button>

                {(historyFolioSearch || historyDateFilter) && (
                  <button
                    type="button"
                    onClick={() => {
                      setHistoryFolioSearch('');
                      setHistoryDateFilter('');
                    }}
                    className="px-3 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 cursor-pointer whitespace-nowrap"
                  >
                    Limpiar filtros
                  </button>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
              {loadingSales ? (
                <div className="p-6 space-y-3">
                  {[1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="h-10 rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse"
                    />
                  ))}
                </div>
              ) : recentSales.length === 0 ? (
                <div className="px-6 py-16 text-center">
                  <div className="mx-auto w-12 h-12 rounded-xl bg-stone-100 dark:bg-zinc-800 flex items-center justify-center text-stone-500 dark:text-zinc-400 mb-4">
                    <Receipt className="w-6 h-6" />
                  </div>
                  <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                    Sin ventas registradas todavía
                  </h2>
                  <p className="mt-2 text-sm text-stone-500 dark:text-zinc-400 max-w-md mx-auto">
                    Los tickets de venta con folio consecutivo aparecerán aquí en tiempo real.
                  </p>
                  <button
                    type="button"
                    onClick={() => setPosTab('register')}
                    className="mt-6 px-4 py-2 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-sm font-medium cursor-pointer"
                  >
                    Ir a Caja
                  </button>
                </div>
              ) : filteredSales.length === 0 ? (
                <div className="px-6 py-12 text-center text-sm text-stone-500 dark:text-zinc-400">
                  No se encontraron tickets que coincidan con la búsqueda actual.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-medium text-stone-500 dark:text-zinc-400">
                        <th className="py-3 px-4 whitespace-nowrap">Folio</th>
                        <th className="py-3 px-4 whitespace-nowrap">Fecha y hora</th>
                        <th className="py-3 px-4 whitespace-nowrap">Sucursal</th>
                        <th className="py-3 px-4">Vendedor</th>
                        <th className="py-3 px-4 whitespace-nowrap">Método</th>
                        <th className="py-3 px-4 text-right whitespace-nowrap">Total</th>
                        <th className="py-3 px-4 text-right whitespace-nowrap">Acciones</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80 text-sm">
                      {filteredSales.map((sale) => {
                        const isCancelled = sale.status === 'cancelada';
                        const isReturned = sale.status === 'devuelta';
                        const isPartialReturn = sale.status === 'devuelta_parcial';
                        const canReturn = !isCancelled && !isReturned;
                        const split = getSalePaymentBreakdown(sale);
                        const mixSummaryParts: string[] = [];
                        if (split.cash > 0) mixSummaryParts.push(`Ef ${formatCurrency(split.cash)}`);
                        if (split.card > 0) mixSummaryParts.push(`Tj ${formatCurrency(split.card)}`);
                        if (split.transfer > 0) mixSummaryParts.push(`Tr ${formatCurrency(split.transfer)}`);

                        return (
                          <tr
                            key={sale.id}
                            className={`hover:bg-stone-50/80 dark:hover:bg-zinc-800/40 transition-colors ${
                              isCancelled ? 'opacity-75' : ''
                            }`}
                          >
                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="font-mono-tabular text-xs font-semibold text-stone-900 dark:text-zinc-100">
                                {sale.folio}
                              </div>
                              <div
                                className={`text-[11px] font-medium mt-0.5 ${
                                  isCancelled
                                    ? 'text-red-600 dark:text-red-400'
                                    : isPartialReturn
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : isReturned
                                        ? 'text-stone-500 dark:text-zinc-400'
                                        : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                {getSaleStatusLabel(sale.status)}
                              </div>
                            </td>
                            <td className="py-3 px-4 font-mono-tabular text-xs text-stone-600 dark:text-zinc-400 whitespace-nowrap">
                              {formatDateTime(sale.createdAt)}
                            </td>
                            <td className="py-3 px-4 text-stone-700 dark:text-zinc-300 whitespace-nowrap">
                              {sale.branchName}
                            </td>
                            <td className="py-3 px-4 text-stone-700 dark:text-zinc-300">
                              <div>{sale.sellerName}</div>
                              <div className="text-xs text-stone-500 dark:text-zinc-400">
                                {sale.items.length} artículo(s)
                                {sale.customerName ? ` · Cliente: ${sale.customerName}` : ''}
                              </div>
                              {isCancelled && sale.cancellationReason && (
                                <div className="text-[11px] text-red-600 dark:text-red-400 mt-0.5 truncate max-w-xs">
                                  Motivo: {sale.cancellationReason}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4 text-stone-700 dark:text-zinc-300 whitespace-nowrap">
                              <div>
                                {sale.paymentMethod === 'Mixto'
                                  ? 'Pago Mixto'
                                  : sale.paymentMethod}
                                {sale.paymentMethod !== 'Mixto' && sale.cardReference
                                  ? ` (${sale.cardReference})`
                                  : ''}
                                {sale.paymentMethod !== 'Mixto' && sale.transferReference
                                  ? ` (${sale.transferReference})`
                                  : ''}
                              </div>
                              {sale.paymentMethod === 'Mixto' && mixSummaryParts.length > 0 && (
                                <div className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                                  {mixSummaryParts.join(' · ')}
                                </div>
                              )}
                            </td>
                            <td
                              className={`py-3 px-4 text-right font-mono-tabular font-semibold whitespace-nowrap ${
                                isCancelled
                                  ? 'line-through text-stone-400 dark:text-zinc-500'
                                  : 'text-stone-900 dark:text-zinc-100'
                              }`}
                            >
                              {formatCurrency(sale.total)}
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setCompletedSale(sale)}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-stone-200 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                  <span>Reimprimir</span>
                                </button>
                                {canReturn && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      selectSaleForReturn(sale);
                                      setPosTab('returns');
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-amber-200 dark:border-amber-900/70 text-xs font-medium text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" />
                                    <span>Devolver</span>
                                  </button>
                                )}
                                {isAdmin && sale.status === 'completada' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setCancelSaleTarget(sale);
                                      setCancelReason('');
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-red-200 dark:border-red-900/70 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                                  >
                                    <Ban className="w-3.5 h-3.5" />
                                    <span>Cancelar</span>
                                  </button>
                                )}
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
          </div>
        ) : loadingCashShift ? (
          renderCashShiftLoading()
        ) : !openShift ? (
          renderMandatoryOpenShiftCard()
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left: Scanner + Product Catalog */}
            <div className="lg:col-span-7 xl:col-span-8 space-y-4">
              {/* Barcode Scanner Box */}
              <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-3">
                <div className="flex flex-col sm:flex-row gap-3">
                  <div className="relative flex-1">
                    <Barcode className="w-4 h-4 text-amber-700 dark:text-amber-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={barcodeRef}
                      type="text"
                      autoFocus
                      value={barcodeInput}
                      onChange={(e) => setBarcodeInput(e.target.value)}
                      onKeyDown={handleBarcodeKeyDown}
                      placeholder="Lector de Código de Barras (escanea SKU y presiona Enter)..."
                      className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 pl-10 pr-4 py-2.5 text-sm font-mono-tabular text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-600/50"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => barcodeRef.current?.focus()}
                    className="px-3.5 py-2.5 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Enfocar lector
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-stone-500 dark:text-zinc-400">
                  <span>
                    Lector global:{' '}
                    <span className="font-medium text-stone-800 dark:text-zinc-200">
                      {hardware.globalScannerEnabled ? 'Activo en segundo plano' : 'Solo en campo enfocado'}
                    </span>
                  </span>
                  <span>
                    Acción al escanear:{' '}
                    <span className="font-medium text-stone-800 dark:text-zinc-200">
                      {hardware.posScanAction === 'show_detail'
                        ? 'Mostrar detalle'
                        : 'Agregar al carrito automáticamente'}
                    </span>
                  </span>
                </div>

                {scanMessage && (
                  <div
                    className={`rounded-lg border px-3.5 py-2 text-xs ${
                      scanMessage.type === 'success'
                        ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                        : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300'
                    }`}
                  >
                    {scanMessage.text}
                  </div>
                )}

                {promoNotices.length > 0 && (
                  <div className="space-y-2">
                    {promoNotices.map((notice) => (
                      <div
                        key={notice.promotionId}
                        role="status"
                        className="rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/45 px-3.5 py-2.5 text-xs text-emerald-900 dark:text-emerald-200 flex items-start justify-between gap-3"
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <Gift className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                          <div className="space-y-1 min-w-0">
                            <p className="font-semibold">
                              {notice.addedGifts.length > 0
                                ? `Promoción aplicada: ${notice.promotionName} — Se agregaron los regalos incluidos al carrito`
                                : `Promoción detectada: ${notice.promotionName}`}
                            </p>
                            {notice.addedGifts.length > 0 && (
                              <p className="text-[11px] text-emerald-800 dark:text-emerald-300">
                                Regalos agregados ($0.00):{' '}
                                {notice.addedGifts
                                  .map((g) => `${g.quantity}× ${g.name}`)
                                  .join(', ')}
                              </p>
                            )}
                            {notice.stockWarnings.length > 0 && (
                              <p className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  Sin stock suficiente en {getBranchName(activeBranch)}:{' '}
                                  {notice.stockWarnings.join(', ')}
                                </span>
                              </p>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setPromoNotices((prev) =>
                              prev.filter((n) => n.promotionId !== notice.promotionId)
                            )
                          }
                          className="p-0.5 text-emerald-700 dark:text-emerald-400 hover:text-emerald-900 dark:hover:text-emerald-100 cursor-pointer shrink-0"
                          aria-label="Cerrar aviso de promoción"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="relative">
                  <Search className="w-4 h-4 text-stone-400 dark:text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Buscar producto por nombre, modelo, SKU, talla, color o categoría..."
                    className="w-full rounded-lg border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 pl-10 pr-10 py-2.5 text-sm text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                  />
                  {searchTerm && (
                    <button
                      type="button"
                      onClick={() => setSearchTerm('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-stone-400 hover:text-stone-700 dark:text-zinc-500 dark:hover:text-zinc-200 cursor-pointer"
                      aria-label="Limpiar búsqueda"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* Search Results Only (Clean POS Interface) */}
              {loadingProducts ? (
                <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 space-y-3">
                  {[1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="h-12 rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse"
                    />
                  ))}
                </div>
              ) : posCatalogProducts.length === 0 ? (
                <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-6 py-14 text-center">
                  <div className="mx-auto w-12 h-12 rounded-xl bg-stone-100 dark:bg-zinc-800 flex items-center justify-center text-stone-500 dark:text-zinc-400 mb-4">
                    <ShoppingBag className="w-6 h-6" />
                  </div>
                  <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                    {isAdmin
                      ? 'No hay productos disponibles para vender'
                      : `No hay productos con stock en ${getBranchName(activeBranch)}`}
                  </h2>
                  <p className="mt-2 text-sm text-stone-500 dark:text-zinc-400 max-w-md mx-auto">
                    {isAdmin
                      ? 'Primero registra productos en el módulo de Inventario Multisucursal para habilitar las ventas en caja.'
                      : 'Actualmente no hay existencias disponibles en tu sucursal local para vender en caja.'}
                  </p>
                  {isAdmin && onGoToInventory && (
                    <button
                      type="button"
                      onClick={onGoToInventory}
                      className="mt-6 px-4 py-2.5 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-sm font-medium cursor-pointer"
                    >
                      Ir a Inventario
                    </button>
                  )}
                </div>
              ) : !searchTerm.trim() ? (
                <div className="rounded-xl border border-dashed border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-6 py-14 text-center">
                  <div className="mx-auto w-11 h-11 rounded-xl bg-stone-100 dark:bg-zinc-800 flex items-center justify-center text-amber-700 dark:text-amber-400 mb-3.5">
                    <Search className="w-5 h-5" />
                  </div>
                  <h2 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                    Escanea o busca un artículo para agregarlo a la venta
                  </h2>
                  <p className="mt-1.5 text-xs text-stone-500 dark:text-zinc-400 max-w-md mx-auto">
                    Usa el lector de código de barras arriba o escribe el nombre, código de modelo, SKU, talla o color en el buscador ({posCatalogProducts.length.toLocaleString('es-MX')} {isAdmin ? 'productos disponibles en catálogo' : `productos con stock en ${getBranchName(activeBranch)}`}).
                  </p>
                </div>
              ) : filteredProducts.length === 0 ? (
                <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-10 text-center space-y-3">
                  <p className="text-sm text-stone-500 dark:text-zinc-400">
                    No se encontraron productos para &ldquo;{searchTerm}&rdquo;.
                  </p>
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="px-3.5 py-1.5 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 cursor-pointer"
                  >
                    Limpiar búsqueda
                  </button>
                </div>
              ) : (
                <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 flex items-center justify-between gap-2 text-xs text-stone-500 dark:text-zinc-400">
                    <span className="font-mono-tabular">
                      {filteredProducts.length > 30
                        ? `Mostrando 30 de ${filteredProducts.length} coincidencias (refina tu búsqueda si no ves la prenda)`
                        : `${filteredProducts.length} coincidencia(s) encontrada(s)`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSearchTerm('')}
                      className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                    >
                      Limpiar
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-medium text-stone-500 dark:text-zinc-400">
                          <th className="py-2.5 px-4">Producto</th>
                          <th className="py-2.5 px-4 whitespace-nowrap">SKU</th>
                          <th className="py-2.5 px-4 text-right whitespace-nowrap">Stock</th>
                          <th className="py-2.5 px-4 text-right whitespace-nowrap">Precio</th>
                          <th className="py-2.5 px-4 text-right whitespace-nowrap">Agregar</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80 text-sm">
                        {filteredProducts.slice(0, 30).map((product) => {
                          const localStock = product.stock?.[activeBranch] ?? 0;
                          const inCartQty = existingQtyByProductId.get(product.id) ?? 0;
                          const disabled = localStock <= 0 || inCartQty >= localStock;
                          return (
                            <tr
                              key={product.id}
                              className="hover:bg-stone-50/80 dark:hover:bg-zinc-800/40 transition-colors"
                            >
                              <td className="py-3 px-4">
                                <div className="font-medium text-stone-900 dark:text-zinc-100">
                                  {product.name}
                                </div>
                                <div className="text-xs text-stone-500 dark:text-zinc-400 mt-0.5">
                                  {product.category} · Talla {product.size} · {product.color}
                                  {product.codigoModelo ? ` · Mod. ${product.codigoModelo}` : ''}
                                </div>
                              </td>
                              <td className="py-3 px-4 font-mono-tabular text-xs text-stone-600 dark:text-zinc-400 whitespace-nowrap">
                                {product.sku}
                              </td>
                              <td className="py-3 px-4 text-right font-mono-tabular whitespace-nowrap">
                                <span
                                  className={
                                    localStock === 0
                                      ? 'text-red-600 dark:text-red-400 font-medium'
                                      : 'text-stone-800 dark:text-zinc-200 font-medium'
                                  }
                                >
                                  {localStock}
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                                {formatCurrency(product.price)}
                              </td>
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  disabled={disabled}
                                  onClick={() => addProductToCart(product)}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-xs font-medium disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap shrink-0"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                  <span>Agregar</span>
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {/* Right: Independent Scrollable Cart & Direct Checkout Module */}
            <aside className="lg:col-span-5 xl:col-span-4 rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-5 lg:sticky lg:top-4 lg:max-h-[calc(100vh-12rem)] lg:overflow-y-auto cart-scrollbar">
              <div className="flex items-center justify-between border-b border-stone-200 dark:border-zinc-800 pb-3.5">
                <div className="flex items-center gap-2 min-w-0">
                  <ShoppingBag className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                  <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100 truncate">
                    Carrito de Venta
                  </h2>
                  {totalCartUnits > 0 && (
                    <span className="text-xs font-mono-tabular text-stone-500 dark:text-zinc-400 shrink-0">
                      ({totalCartUnits})
                    </span>
                  )}
                </div>
                {cart.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCart([]);
                      setAppliedPromoIds([]);
                      setPromoNotices([]);
                    }}
                    className="text-xs text-stone-500 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400 cursor-pointer shrink-0"
                  >
                    Vaciar
                  </button>
                )}
              </div>

              {promoNotices.length > 0 && (
                <div className="space-y-1.5">
                  {promoNotices.map((notice) => (
                    <div
                      key={`cart_${notice.promotionId}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-1.5 min-w-0 text-emerald-800 dark:text-emerald-300">
                        <Gift className="w-3.5 h-3.5 shrink-0" />
                        <span className="font-medium truncate">
                          Promo: {notice.promotionName}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setPromoNotices((prev) =>
                            prev.filter((n) => n.promotionId !== notice.promotionId)
                          )
                        }
                        className="text-emerald-700 dark:text-emerald-400 hover:text-emerald-900 dark:hover:text-emerald-200 cursor-pointer shrink-0"
                        aria-label="Ocultar etiqueta de promoción"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {cart.length === 0 ? (
                <div className="py-8 text-center text-sm text-stone-500 dark:text-zinc-400">
                  Escanea un código de barras o busca artículos en el panel izquierdo para iniciar la venta.
                </div>
              ) : (
                <div className="space-y-3">
                  {cart.map((line) => {
                    const lineKey = getCartLineKey(line);
                    const avail = line.product.stock?.[activeBranch] ?? 0;
                    const totalProductQty = existingQtyByProductId.get(line.product.id) ?? line.quantity;
                    const isPromo = Boolean(line.isPromo);
                    return (
                      <div
                        key={lineKey}
                        className={`flex items-start justify-between gap-3 py-2.5 border-b border-stone-100 dark:border-zinc-800/80 last:border-b-0 ${
                          isPromo
                            ? 'rounded-lg bg-emerald-50/70 dark:bg-emerald-950/25 px-2.5 -mx-1 border border-emerald-200/80 dark:border-emerald-900/50'
                            : ''
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <p className="text-sm font-medium text-stone-900 dark:text-zinc-100 truncate">
                              {line.product.name}
                            </p>
                            {isPromo && (
                              <span className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-700 dark:bg-emerald-600 text-white text-[10px] font-semibold tracking-wide">
                                PROMO / REGALO
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono-tabular">
                            {isPromo ? (
                              <>
                                <span className="line-through text-stone-400 dark:text-zinc-500">
                                  {formatCurrency(line.product.price)}
                                </span>
                                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                  {formatCurrency(0)} c/u
                                </span>
                              </>
                            ) : (
                              <span className="text-stone-500 dark:text-zinc-400">
                                {formatCurrency(line.product.price)} c/u
                              </span>
                            )}
                            <span className="text-stone-400 dark:text-zinc-500">· Disp: {avail}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => toggleCartItemPromo(lineKey)}
                            title={
                              isPromo
                                ? 'Quitar regalo / promoción y cobrar precio normal'
                                : 'Marcar como regalo / promoción ($0.00 sin modificar catálogo)'
                            }
                            className={`mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium transition-colors cursor-pointer ${
                              isPromo
                                ? 'border-emerald-300 dark:border-emerald-800 bg-white dark:bg-zinc-900 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50'
                                : 'border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 text-stone-600 dark:text-zinc-300 hover:border-amber-400 hover:text-amber-800 dark:hover:text-amber-300'
                            }`}
                          >
                            <Gift className="w-3 h-3" />
                            <span>{isPromo ? 'Quitar regalo' : 'Regalo / Promoción'}</span>
                          </button>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => updateCartQty(lineKey, -1)}
                            className="w-7 h-7 rounded-md border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
                            aria-label="Disminuir cantidad"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="w-7 text-center font-mono-tabular text-sm font-semibold text-stone-900 dark:text-zinc-100">
                            {line.quantity}
                          </span>
                          <button
                            type="button"
                            disabled={totalProductQty >= avail}
                            onClick={() => updateCartQty(lineKey, 1)}
                            className="w-7 h-7 rounded-md border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                            aria-label="Aumentar cantidad"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => updateCartQty(lineKey, -line.quantity)}
                            className="p-1.5 text-stone-400 hover:text-red-600 dark:text-zinc-500 dark:hover:text-red-400 cursor-pointer"
                            aria-label="Quitar del carrito"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Discount Section */}
              <div className="pt-3 border-t border-stone-200 dark:border-zinc-800 space-y-2.5">
                <label className="block text-xs font-medium text-stone-600 dark:text-zinc-400">
                  Descuento opcional
                </label>
                <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-stone-100 dark:bg-zinc-950 border border-stone-200 dark:border-zinc-800">
                  {(
                    [
                      { id: 'none', label: 'Ninguno' },
                      { id: 'percent', label: 'Porcentaje %' },
                      { id: 'fixed', label: 'Fijo $' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setDiscountType(opt.id);
                        if (opt.id === 'none') setDiscountInput('');
                      }}
                      className={`py-1.5 px-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        discountType === opt.id
                          ? 'bg-white dark:bg-zinc-800 text-stone-900 dark:text-zinc-100 shadow-xs'
                          : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {discountType !== 'none' && (
                  <input
                    type="number"
                    min="0"
                    max={discountType === 'percent' ? 100 : subtotal}
                    step="0.01"
                    value={discountInput}
                    onChange={(e) => setDiscountInput(e.target.value)}
                    placeholder={discountType === 'percent' ? 'Ej. 10 (%)' : 'Ej. 500 ($)'}
                    className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                  />
                )}
              </div>

              {/* Totals Summary */}
              <div className="pt-3 border-t border-stone-200 dark:border-zinc-800 space-y-2 text-sm">
                <div className="flex justify-between text-stone-600 dark:text-zinc-400">
                  <span>Subtotal</span>
                  <span className="font-mono-tabular">{formatCurrency(subtotal)}</span>
                </div>
                {promoSavings > 0 && (
                  <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                    <span>Regalos / Promociones</span>
                    <span className="font-mono-tabular">-{formatCurrency(promoSavings)}</span>
                  </div>
                )}
                {discountAmount > 0 && (
                  <div className="flex justify-between text-amber-700 dark:text-amber-400">
                    <span>Descuento</span>
                    <span className="font-mono-tabular">-{formatCurrency(discountAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-lg font-bold text-stone-900 dark:text-zinc-100 pt-2 border-t border-stone-100 dark:border-zinc-800">
                  <span>Total</span>
                  <span className="font-mono-tabular">{formatCurrency(total)}</span>
                </div>
              </div>

              {/* Optional CRM Customer Association */}
              <div className="pt-3 border-t border-stone-200 dark:border-zinc-800 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-stone-600 dark:text-zinc-400">
                    Cliente (opcional, CRM)
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowQuickCustomerModal(true)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>Nuevo cliente</span>
                  </button>
                </div>

                {selectedCustomer ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <UserCheck className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="font-semibold text-stone-900 dark:text-zinc-100 truncate">
                          {selectedCustomer.nombreCompleto}
                        </p>
                        <p className="text-[11px] font-mono-tabular text-stone-600 dark:text-zinc-400">
                          {selectedCustomer.telefono}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCustomerId('');
                        setCustomerSearch('');
                      }}
                      className="p-1 text-stone-500 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400 cursor-pointer shrink-0"
                      aria-label="Desvincular cliente"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <input
                      type="text"
                      value={customerSearch}
                      onChange={(e) => setCustomerSearch(e.target.value)}
                      placeholder="Buscar cliente por nombre o WhatsApp..."
                      className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                    />
                    {customerSearch.trim().length > 0 && (
                      <div className="max-h-32 overflow-y-auto rounded-lg border border-stone-200 dark:border-zinc-800 divide-y divide-stone-100 dark:divide-zinc-800 bg-stone-50/60 dark:bg-zinc-950">
                        {matchingCustomers.length === 0 ? (
                          <div className="px-3 py-2 text-[11px] text-stone-500 dark:text-zinc-400">
                            Sin coincidencias. Usa &ldquo;Nuevo cliente&rdquo;.
                          </div>
                        ) : (
                          matchingCustomers.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => {
                                setSelectedCustomerId(c.id);
                                setCustomerSearch('');
                              }}
                              className="w-full text-left px-3 py-1.5 hover:bg-white dark:hover:bg-zinc-900 flex items-center justify-between gap-2 text-xs cursor-pointer"
                            >
                              <span className="font-medium text-stone-900 dark:text-zinc-100 truncate">
                                {c.nombreCompleto}
                              </span>
                              <span className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400 shrink-0">
                                {c.telefono}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Direct Payment Method & Checkout Action */}
              <div className="pt-3 border-t border-stone-200 dark:border-zinc-800 space-y-3">
                <label className="block text-xs font-medium text-stone-600 dark:text-zinc-400">
                  Método de pago
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('Efectivo')}
                    className={`flex flex-col items-center justify-center gap-1 py-2 px-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      paymentMethod === 'Efectivo'
                        ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                        : 'border-stone-300 dark:border-zinc-700 text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <Banknote className="w-3.5 h-3.5 shrink-0" />
                    <span>Efectivo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('Tarjeta')}
                    className={`flex flex-col items-center justify-center gap-1 py-2 px-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      paymentMethod === 'Tarjeta'
                        ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                        : 'border-stone-300 dark:border-zinc-700 text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <CreditCard className="w-3.5 h-3.5 shrink-0" />
                    <span>Tarjeta</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('Transferencia')}
                    className={`flex flex-col items-center justify-center gap-1 py-2 px-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      paymentMethod === 'Transferencia'
                        ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                        : 'border-stone-300 dark:border-zinc-700 text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" />
                    <span>Transfer.</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('Mixto')}
                    className={`flex flex-col items-center justify-center gap-1 py-2 px-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      paymentMethod === 'Mixto'
                        ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                        : 'border-stone-300 dark:border-zinc-700 text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5 shrink-0" />
                    <span>Mixto</span>
                  </button>
                </div>

                {paymentMethod === 'Efectivo' ? (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-stone-600 dark:text-zinc-400">
                        Monto recibido
                      </label>
                      <button
                        type="button"
                        disabled={total <= 0}
                        onClick={() => setCashReceivedInput(String(total))}
                        className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline disabled:opacity-40 cursor-pointer"
                      >
                        Monto exacto
                      </button>
                    </div>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={cashReceivedInput}
                      onChange={(e) => setCashReceivedInput(e.target.value)}
                      placeholder="0.00"
                      className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                    />
                    <div className="flex justify-between items-center rounded-lg bg-stone-50 dark:bg-zinc-950 border border-stone-200 dark:border-zinc-800 px-3.5 py-2.5 text-sm">
                      <span className="text-stone-600 dark:text-zinc-400">Cambio</span>
                      <span className="font-mono-tabular font-bold text-stone-900 dark:text-zinc-100">
                        {formatCurrency(changeGiven)}
                      </span>
                    </div>
                  </div>
                ) : paymentMethod === 'Tarjeta' ? (
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-stone-600 dark:text-zinc-400">
                      Referencia / Autorización de terminal (opcional)
                    </label>
                    <input
                      type="text"
                      maxLength={FIELD_LIMITS.CARD_REF_MAX}
                      value={cardReference}
                      onChange={(e) => setCardReference(e.target.value)}
                      placeholder="Ej. AUT-849201"
                      className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                    />
                  </div>
                ) : paymentMethod === 'Transferencia' ? (
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-stone-600 dark:text-zinc-400">
                      Clave de rastreo / Referencia bancaria (opcional)
                    </label>
                    <input
                      type="text"
                      maxLength={FIELD_LIMITS.CARD_REF_MAX}
                      value={transferReference}
                      onChange={(e) => setTransferReference(e.target.value)}
                      placeholder="Ej. SPEI-20261117-9941"
                      className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                    />
                  </div>
                ) : (
                  <div className="space-y-3 rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
                    {/* Efectivo */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="mixed-cash-amount"
                          className="text-xs font-medium text-stone-700 dark:text-zinc-300"
                        >
                          Efectivo (parte del pago)
                        </label>
                        {total > 0 && !mixedElectronicExceeds && (
                          <button
                            type="button"
                            onClick={() => setMixedCashInput(String(mixedRequiredCash))}
                            className="text-[11px] font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                          >
                            Completar ({formatCurrency(mixedRequiredCash)})
                          </button>
                        )}
                      </div>
                      <input
                        id="mixed-cash-amount"
                        type="number"
                        min="0"
                        step="0.01"
                        value={mixedCashInput}
                        onChange={(e) => setMixedCashInput(e.target.value)}
                        placeholder="0.00"
                        className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-1.5 text-sm font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                      />
                    </div>

                    {mixedRequiredCash > 0 && (
                      <div className="grid grid-cols-2 gap-2 items-end">
                        <div>
                          <label
                            htmlFor="mixed-cash-received"
                            className="block text-[11px] text-stone-600 dark:text-zinc-400 mb-1"
                          >
                            Efectivo entregado
                          </label>
                          <input
                            id="mixed-cash-received"
                            type="number"
                            min="0"
                            step="0.01"
                            value={mixedCashReceivedInput}
                            onChange={(e) => setMixedCashReceivedInput(e.target.value)}
                            placeholder={mixedRequiredCash.toFixed(2)}
                            className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                          />
                        </div>
                        <div className="rounded-lg bg-white dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800 px-2.5 py-1.5 flex items-center justify-between text-xs">
                          <span className="text-stone-500 dark:text-zinc-400">Cambio</span>
                          <span className="font-mono-tabular font-bold text-stone-900 dark:text-zinc-100">
                            {formatCurrency(mixedChangeGiven)}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Tarjeta */}
                    <div className="space-y-1.5">
                      <label
                        htmlFor="mixed-card-amount"
                        className="block text-xs font-medium text-stone-700 dark:text-zinc-300"
                      >
                        Tarjeta
                      </label>
                      <input
                        id="mixed-card-amount"
                        type="number"
                        min="0"
                        step="0.01"
                        value={mixedCardInput}
                        onChange={(e) => setMixedCardInput(e.target.value)}
                        placeholder="0.00"
                        className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-1.5 text-sm font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                      />
                      {mixedCardEntered > 0 && (
                        <input
                          type="text"
                          maxLength={FIELD_LIMITS.CARD_REF_MAX}
                          value={cardReference}
                          onChange={(e) => setCardReference(e.target.value)}
                          placeholder="Autorización / terminación (opcional)"
                          className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                        />
                      )}
                    </div>

                    {/* Transferencia */}
                    <div className="space-y-1.5">
                      <label
                        htmlFor="mixed-transfer-amount"
                        className="block text-xs font-medium text-stone-700 dark:text-zinc-300"
                      >
                        Transferencia
                      </label>
                      <input
                        id="mixed-transfer-amount"
                        type="number"
                        min="0"
                        step="0.01"
                        value={mixedTransferInput}
                        onChange={(e) => setMixedTransferInput(e.target.value)}
                        placeholder="0.00"
                        className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-1.5 text-sm font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                      />
                      {mixedTransferEntered > 0 && (
                        <input
                          type="text"
                          maxLength={FIELD_LIMITS.CARD_REF_MAX}
                          value={transferReference}
                          onChange={(e) => setTransferReference(e.target.value)}
                          placeholder="Clave de rastreo / Ref. bancaria (opcional)"
                          className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-mono-tabular text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                        />
                      )}
                    </div>

                    {/* Mixto Validation Summary */}
                    <div className="pt-2 border-t border-stone-200 dark:border-zinc-800 space-y-1 text-xs font-mono-tabular">
                      <div className="flex justify-between">
                        <span className="text-stone-600 dark:text-zinc-400">Suma combinada:</span>
                        <span className="font-semibold text-stone-900 dark:text-zinc-100">
                          {formatCurrency(mixedTotalEntered)} / {formatCurrency(total)}
                        </span>
                      </div>
                      {mixedElectronicExceeds ? (
                        <p className="text-red-600 dark:text-red-400 font-sans">
                          Tarjeta + Transferencia supera el total por{' '}
                          {formatCurrency(round2(mixedElectronicTotal - total))}.
                        </p>
                      ) : mixedRemainingToCover > 0 ? (
                        <p className="text-amber-700 dark:text-amber-400 font-sans">
                          Faltan {formatCurrency(mixedRemainingToCover)} por asignar.
                        </p>
                      ) : mixedCashInsufficient ? (
                        <p className="text-red-600 dark:text-red-400 font-sans">
                          El efectivo entregado debe cubrir {formatCurrency(mixedRequiredCash)}.
                        </p>
                      ) : total > 0 ? (
                        <p className="text-emerald-700 dark:text-emerald-400 font-sans">
                          Importe cubierto correctamente.
                        </p>
                      ) : (
                        <p className="text-emerald-700 dark:text-emerald-400 font-sans">
                          Venta promocional ($0.00) lista para emitir.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  disabled={processingSale || !canCheckout}
                  onClick={() => void executeSaleTransaction()}
                  className="w-full py-3 px-4 rounded-lg bg-amber-700 hover:bg-amber-800 dark:bg-amber-600 dark:hover:bg-amber-500 text-white font-medium text-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  {processingSale
                    ? 'Generando folio y ticket...'
                    : paymentMethod === 'Tarjeta'
                      ? 'Confirmar Venta con Tarjeta'
                      : paymentMethod === 'Transferencia'
                        ? 'Confirmar Transferencia y Emitir Ticket'
                        : paymentMethod === 'Mixto'
                          ? 'Confirmar Pago Mixto y Emitir Ticket'
                          : 'Finalizar Venta y Emitir Ticket'}
                </button>
              </div>
            </aside>
          </div>
          )}
        </div>
      )}

      {/* Unified Thermal Printable Digital Ticket Modal */}
      {completedSale && (
        <ThermalTicketModal
          document={{ type: 'sale', sale: completedSale }}
          closeLabel={posTab === 'register' ? 'Nueva venta' : 'Cerrar'}
          onClose={() => {
            setCompletedSale(null);
            if (posTab === 'register') {
              setTimeout(() => barcodeRef.current?.focus(), 0);
            }
          }}
        />
      )}

      {/* Thermal Printable Return Receipt Modal */}
      {completedReturn && (
        <ThermalTicketModal
          document={{ type: 'sale_return', saleReturn: completedReturn }}
          closeLabel="Cerrar"
          onClose={() => setCompletedReturn(null)}
        />
      )}

      {/* Thermal Printable Handover Cash Closure Receipt Modal */}
      {printingHandoverShift && (
        <ThermalTicketModal
          document={{ type: 'cash_closure', shift: printingHandoverShift }}
          closeLabel="Cerrar"
          onClose={() => setPrintingHandoverShift(null)}
        />
      )}

      {/* Scanned Product Detail Modal (when posScanAction === 'show_detail') */}
      {scannedDetailProduct && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 no-print"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] uppercase tracking-wider font-medium text-amber-700 dark:text-amber-400">
                  Artículo escaneado · {scannedDetailProduct.category}
                </p>
                <h3 className="text-lg font-semibold text-stone-900 dark:text-zinc-100 mt-0.5 truncate">
                  {scannedDetailProduct.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setScannedDetailProduct(null)}
                className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-zinc-100 cursor-pointer"
                aria-label="Cerrar detalle"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-950 p-4 space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-stone-500 dark:text-zinc-400">SKU / Código de barras</span>
                <span className="font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100">
                  {scannedDetailProduct.barcodeSKU || scannedDetailProduct.sku}
                </span>
              </div>
              {scannedDetailProduct.codigoActual && (
                <div className="flex justify-between gap-2">
                  <span className="text-stone-500 dark:text-zinc-400">Código anterior / Ref.</span>
                  <span className="font-mono-tabular text-stone-800 dark:text-zinc-200">
                    {scannedDetailProduct.codigoActual}
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-stone-500 dark:text-zinc-400">Talla y Color</span>
                <span className="text-stone-900 dark:text-zinc-100">
                  Talla {scannedDetailProduct.size} · {scannedDetailProduct.color}
                </span>
              </div>
              {scannedDetailProduct.marca && (
                <div className="flex justify-between gap-2">
                  <span className="text-stone-500 dark:text-zinc-400">Marca</span>
                  <span className="text-stone-900 dark:text-zinc-100">
                    {scannedDetailProduct.marca}
                  </span>
                </div>
              )}
              {scannedDetailProduct.especificaciones && (
                <div className="pt-1 border-t border-stone-200 dark:border-zinc-800 text-stone-600 dark:text-zinc-400">
                  {scannedDetailProduct.especificaciones}
                </div>
              )}
              <div className="pt-2 border-t border-stone-200 dark:border-zinc-800 flex justify-between items-baseline">
                <span className="text-stone-600 dark:text-zinc-300 font-medium">
                  Stock en {getBranchName(activeBranch)}
                </span>
                <span className="font-mono-tabular font-semibold text-emerald-700 dark:text-emerald-400">
                  {scannedDetailProduct.stock?.[activeBranch] ?? 0} disponible(s)
                </span>
              </div>
              <div className="flex justify-between items-baseline">
                <span className="text-stone-600 dark:text-zinc-300 font-medium">Precio de venta</span>
                <span className="font-mono-tabular text-lg font-bold text-stone-900 dark:text-zinc-100">
                  {formatCurrency(scannedDetailProduct.price)}
                </span>
              </div>
            </div>

            <div className="flex gap-3 pt-1">
              <button
                type="button"
                onClick={() => setScannedDetailProduct(null)}
                className="flex-1 px-4 py-2.5 rounded-lg border border-stone-300 dark:border-zinc-700 text-sm font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 cursor-pointer"
              >
                Cerrar
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = scannedDetailProduct;
                  setScannedDetailProduct(null);
                  addProductToCart(target);
                }}
                className="flex-1 px-4 py-2.5 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-sm font-medium cursor-pointer"
              >
                Agregar al carrito
              </button>
            </div>
          </div>
        </div>
      )}

      {showQuickCustomerModal && (
        <CustomerQuickModal
          activeBranch={activeBranch}
          onClose={() => setShowQuickCustomerModal(false)}
          onSaved={(created) => {
            setSelectedCustomerId(created.id);
            setCustomerSearch('');
            setShowQuickCustomerModal(false);
            showScanFeedback(
              'success',
              `Cliente "${created.nombreCompleto}" registrado y vinculado a la venta.`
            );
          }}
        />
      )}

      {cancelSaleTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 no-print"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={executeCancelSaleTransaction}
            className="w-full max-w-md rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                  Cancelar Venta {cancelSaleTarget.folio}
                </h3>
                <p className="text-xs text-stone-500 dark:text-zinc-400 mt-1">
                  Se reintegrará el stock vendido a {cancelSaleTarget.branchName} y el ticket quedará marcado como cancelado.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCancelSaleTarget(null)}
                className="p-1 rounded-lg text-stone-500 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-zinc-100 cursor-pointer"
                aria-label="Cerrar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-lg bg-stone-50 dark:bg-zinc-950 border border-stone-200 dark:border-zinc-800 p-3 text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-stone-500 dark:text-zinc-400">Importe de venta:</span>
                <span className="font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100">
                  {formatCurrency(cancelSaleTarget.total)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-stone-500 dark:text-zinc-400">Artículos a reintegrar:</span>
                <span className="font-mono-tabular text-stone-900 dark:text-zinc-100">
                  {cancelSaleTarget.items.reduce((s, it) => s + it.quantity, 0)} unidad(es)
                </span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5">
                Motivo de la cancelación *
              </label>
              <textarea
                rows={3}
                required
                maxLength={FIELD_LIMITS.CANCEL_REASON_MAX}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Ej. Error de captura en caja, cambio de prenda solicitado por cliente..."
                className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-red-600/40"
              />
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={cancellingSale}
                onClick={() => setCancelSaleTarget(null)}
                className="px-4 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-sm font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 cursor-pointer"
              >
                Cerrar
              </button>
              <button
                type="submit"
                disabled={cancellingSale || !cancelReason.trim()}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium disabled:opacity-50 cursor-pointer"
              >
                {cancellingSale ? 'Cancelando...' : 'Confirmar Cancelación'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

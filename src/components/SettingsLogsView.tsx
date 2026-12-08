import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock,
  Globe,
  Image as ImageIcon,
  LogOut,
  Monitor,
  Moon,
  Printer,
  RotateCcw,
  Save,
  ScanBarcode,
  Search,
  ShieldCheck,
  Sun,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  authService,
  layawayService,
  logService,
  salesService,
} from '../services/dataProvider';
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
  formatDateTime,
  getInitials,
  toMillis,
  truncateStr,
} from '../lib/utils';
import { useAuth } from '../context/AuthContext';
import {
  STICKER_SIZE_DIMENSIONS,
  TICKET_WIDTH_LABELS,
  useHardware,
  type PosScanActionOption,
  type StickerSizeOption,
  type TicketWidthOption,
} from '../context/HardwareContext';
import {
  ACTION_TYPE_LABELS,
  FIELD_LIMITS,
  USER_ROLE_LABELS,
  type ActionType,
  type AuditLog,
  type CashRegisterShift,
  type LayawayPayment,
  type OperatingScope,
  type Product,
  type Sale,
  type SaleReturn,
  type UserProfile,
} from '../types/boutique';
import {
  MxnDenominationCounter,
  formatDenominationBreakdownText,
} from './MxnDenominationCounter';
import { ThermalTicketModal } from './ThermalTicketModal';
import { BarcodeModal } from './BarcodeModal';
import {
  DatePickerInput,
  getLocalIsoDate,
  getMonthStartIsoDate,
} from './DatePickerInput';

type PrintableShift = CashRegisterShift & {
  openedLocallyAt?: Date;
  closedLocallyAt?: Date;
};

export function SettingsLogsView() {
  const {
    profile,
    branchList,
    branding,
    operatingScope,
    setOperatingScope,
    toggleTheme,
    logout,
    getBranchName,
  } = useAuth();

  const { hardware, updateHardware, resetHardware } = useHardware();

  const isAdmin = profile?.rol === 'admin';
  const isGeneralScope = operatingScope === 'general';
  const [activeSettingsTab, setActiveSettingsTab] = useState<'general' | 'open_registers'>(
    'general'
  );
  const [savingScope, setSavingScope] = useState(false);

  // Test hardware print modals
  const [showTestTicket, setShowTestTicket] = useState(false);
  const [showTestLabel, setShowTestLabel] = useState(false);

  // Branding editing state (Admin only)
  const [companyNameInput, setCompanyNameInput] = useState(branding.companyName);
  const [companyLogoInput, setCompanyLogoInput] = useState(branding.companyLogoUrl);
  const [isBrandingDirty, setIsBrandingDirty] = useState(false);
  const [savingBranding, setSavingBranding] = useState(false);
  const [brandingToast, setBrandingToast] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const logoFileInputRef = useRef<HTMLInputElement>(null);

  // Audit logs state (Admin only)
  const LOGS_PAGE_SIZE = 50;
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [logsPage, setLogsPage] = useState(1);
  const [totalLogs, setTotalLogs] = useState(0);
  const [logsTotalPages, setLogsTotalPages] = useState(1);
  const [logSearch, setLogSearch] = useState('');
  const [debouncedLogSearch, setDebouncedLogSearch] = useState('');
  const [filterUser, setFilterUser] = useState('');
  const [filterBranch, setFilterBranch] = useState<string>('all');
  const [filterAction, setFilterAction] = useState<string>('all');
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');
  const [knownUsers, setKnownUsers] = useState<UserProfile[]>([]);

  // Open Cash Registers Monitor state (Admin only)
  const [allCashShifts, setAllCashShifts] = useState<CashRegisterShift[]>([]);
  const [loadingAllShifts, setLoadingAllShifts] = useState(false);
  const [allSales, setAllSales] = useState<Sale[]>([]);
  const [allLayawayPayments, setAllLayawayPayments] = useState<LayawayPayment[]>([]);
  const [allSaleReturns, setAllSaleReturns] = useState<SaleReturn[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [adminClosingShift, setAdminClosingShift] = useState<CashRegisterShift | null>(null);
  const [adminDenomCounts, setAdminDenomCounts] = useState<Record<string, number>>(
    createEmptyDenominationCounts
  );
  const [adminCountedCashInput, setAdminCountedCashInput] = useState('');
  const [adminObservations, setAdminObservations] = useState('');
  const [adminClosingError, setAdminClosingError] = useState<string | null>(null);
  const [adminClosingSubmitting, setAdminClosingSubmitting] = useState(false);
  const [openRegistersFeedback, setOpenRegistersFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [printingClosureShift, setPrintingClosureShift] = useState<PrintableShift | null>(null);

  useEffect(() => {
    if (isBrandingDirty) return;
    setCompanyNameInput(branding.companyName);
    setCompanyLogoInput(branding.companyLogoUrl);
  }, [branding.companyName, branding.companyLogoUrl, isBrandingDirty]);

  useEffect(() => {
    if (!isAdmin) {
      setActiveSettingsTab('general');
      return;
    }
    setFilterBranch(operatingScope === 'general' ? 'all' : operatingScope);
    setLogsPage(1);
  }, [isAdmin, operatingScope]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedLogSearch(logSearch.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [logSearch]);

  useEffect(() => {
    if (!isAdmin) return;
    const unsub = authService.subscribeUsers(setKnownUsers, (err) => console.error(err));
    return () => unsub();
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return;
    setLoadingLogs(true);
    const unsub = logService.subscribePaginatedLogs(
      {
        page: logsPage,
        limit: LOGS_PAGE_SIZE,
        search: debouncedLogSearch,
        user: filterUser,
        branchId: filterBranch,
        actionType: filterAction,
        dateFrom: filterDateFrom,
        dateTo: filterDateTo,
      },
      (result) => {
        setLogs(result.items);
        setTotalLogs(result.total);
        setLogsTotalPages(Math.max(1, result.totalPages));
        if (result.page !== logsPage) {
          setLogsPage(result.page);
        }
        setLoadingLogs(false);
      },
      (err) => {
        setLoadingLogs(false);
        console.error(err);
      }
    );
    return () => unsub();
  }, [
    isAdmin,
    logsPage,
    debouncedLogSearch,
    filterUser,
    filterBranch,
    filterAction,
    filterDateFrom,
    filterDateTo,
  ]);

  useEffect(() => {
    if (!isAdmin) return;
    setLoadingAllShifts(true);

    const unsubShifts = salesService.subscribeCashShifts(
      'all',
      (list) => {
        const sorted = [...list].sort(
          (a, b) => (toMillis(b.openedAt) || Date.now()) - (toMillis(a.openedAt) || Date.now())
        );
        setAllCashShifts(sorted);
        setLoadingAllShifts(false);
      },
      (err) => {
        setLoadingAllShifts(false);
        console.error(err);
      }
    );
    const unsubSales = salesService.subscribeSales(
      { limitCount: 250 },
      setAllSales,
      (err) => console.error(err)
    );
    const unsubPayments = layawayService.subscribeLayawayPayments(
      { limitCount: 250 },
      setAllLayawayPayments,
      (err) => console.error(err)
    );
    const unsubReturns = salesService.subscribeSaleReturns(
      { limitCount: 250 },
      setAllSaleReturns,
      (err) => console.error(err)
    );

    return () => {
      unsubShifts();
      unsubSales();
      unsubPayments();
      unsubReturns();
    };
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, [isAdmin]);

  const activeOpenShifts = useMemo(
    () => (isAdmin ? allCashShifts.filter((s) => s.status === 'open') : []),
    [allCashShifts, isAdmin]
  );

  const adminClosingSummary = useMemo(
    () =>
      computeIndividualShiftSummary(adminClosingShift, {
        sales: allSales,
        layawayPayments: allLayawayPayments,
        saleReturns: allSaleReturns,
      }),
    [adminClosingShift, allSales, allLayawayPayments, allSaleReturns]
  );

  const adminDenomTotals = useMemo(
    () => computeDenominationTotals(adminDenomCounts),
    [adminDenomCounts]
  );

  const getLogUserIdentifier = (log: AuditLog): string =>
    log.userUsuario || log.userEmail || log.userUid || 'sistema';

  const uniqueUsersInLogs = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of knownUsers) {
      const id = u.usuario || u.id;
      if (id && !map.has(id)) {
        map.set(id, u.nombreCompleto);
      }
    }
    for (const l of logs) {
      const id = getLogUserIdentifier(l);
      if (!map.has(id)) {
        map.set(id, l.userName);
      }
    }
    return Array.from(map.entries()).map(([identifier, name]) => ({ identifier, name }));
  }, [knownUsers, logs]);

  if (!profile) return null;

  const isDark = profile.modoOscuro;

  const handleLogoFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBrandingToast(null);

    if (!file.type.startsWith('image/')) {
      setBrandingToast({
        type: 'error',
        text: 'Selecciona un archivo de imagen válido (PNG, JPG, WebP o SVG).',
      });
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result) return;

      const img = new window.Image();
      img.onload = () => {
        const maxDim = 240;
        let width = img.width || maxDim;
        let height = img.height || maxDim;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, width, height);

        let dataUrl = canvas.toDataURL('image/png');
        if (dataUrl.length > FIELD_LIMITS.COMPANY_LOGO_MAX) {
          dataUrl = canvas.toDataURL('image/webp', 0.85);
        }
        if (dataUrl.length > FIELD_LIMITS.COMPANY_LOGO_MAX) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.8);
        }
        if (dataUrl.length > FIELD_LIMITS.COMPANY_LOGO_MAX) {
          setBrandingToast({
            type: 'error',
            text: 'La imagen es demasiado pesada incluso comprimida. Intenta con un archivo más pequeño o una URL.',
          });
          return;
        }
        setCompanyLogoInput(dataUrl);
        setIsBrandingDirty(true);
      };
      img.onerror = () => {
        setBrandingToast({ type: 'error', text: 'No se pudo procesar la imagen seleccionada.' });
      };
      img.src = result;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;

    const cleanName = truncateStr(companyNameInput, FIELD_LIMITS.COMPANY_NAME_MAX);
    const cleanLogo = companyLogoInput.trim();

    if (!cleanName) {
      setBrandingToast({ type: 'error', text: 'El nombre de la empresa es obligatorio.' });
      return;
    }
    if (cleanLogo.length > FIELD_LIMITS.COMPANY_LOGO_MAX) {
      setBrandingToast({
        type: 'error',
        text: 'El logotipo excede el tamaño máximo permitido.',
      });
      return;
    }

    setSavingBranding(true);
    setBrandingToast(null);
    try {
      await authService.updateBranding(
        {
          companyName: cleanName,
          companyLogoUrl: cleanLogo,
        },
        {
          id: profile.id,
          nombreCompleto: profile.nombreCompleto,
          usuario: profile.usuario,
          sucursalAsignada: profile.sucursalAsignada,
        }
      );

      setCompanyNameInput(cleanName);
      setCompanyLogoInput(cleanLogo);
      setIsBrandingDirty(false);
      setBrandingToast({
        type: 'success',
        text: 'Nombre y logotipo de la empresa guardados en tiempo real.',
      });
      setTimeout(() => setBrandingToast(null), 4500);
    } catch (err) {
      setBrandingToast({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo guardar la identidad de la empresa.',
      });
    } finally {
      setSavingBranding(false);
    }
  };

  const clearLogFilters = () => {
    setLogSearch('');
    setDebouncedLogSearch('');
    setFilterUser('');
    setFilterBranch('all');
    setFilterAction('all');
    setFilterDateFrom('');
    setFilterDateTo('');
    setLogsPage(1);
  };

  const activeTestBranchId =
    operatingScope !== 'general'
      ? operatingScope
      : profile.sucursalAsignada || branchList[0]?.id || 'branch_1';

  const testCalibrationProduct: Product = {
    id: 'calibration-label-test',
    sku: 'PRUEBA-001-M-DOR',
    barcodeSKU: 'PRUEBA-001-M-DOR',
    name: 'Vestido Prueba Calibración',
    category: 'Prueba',
    size: 'M',
    color: 'Dorado',
    price: 4500,
    stock: { [activeTestBranchId]: 1 },
    createdByUid: profile.id,
  };

  const adminCountedTrimmed = adminCountedCashInput.trim();
  const hasAdminCountedCash =
    adminCountedTrimmed !== '' && !Number.isNaN(Number(adminCountedTrimmed));
  const adminCountedCash = hasAdminCountedCash
    ? Math.max(0, roundCurrency(Number(adminCountedTrimmed)))
    : 0;
  const adminRawDiff = hasAdminCountedCash
    ? roundCurrency(adminCountedCash - adminClosingSummary.expectedCashTotal)
    : 0;
  const adminDifference = Math.abs(adminRawDiff) < 0.01 ? 0 : adminRawDiff;

  const handleOpenAdminCloseModal = (targetShift: CashRegisterShift) => {
    setAdminClosingShift(targetShift);
    setAdminDenomCounts(createEmptyDenominationCounts());
    setAdminCountedCashInput('');
    setAdminObservations('');
    setAdminClosingError(null);
  };

  const handleAppendAdminDenomSummary = () => {
    const summaryText = formatDenominationBreakdownText(adminDenomCounts);
    if (!summaryText) return;
    setAdminObservations((prev) => {
      const trimmed = prev.trim();
      const combined = trimmed ? `${trimmed} | ${summaryText}` : summaryText;
      return truncateStr(combined, FIELD_LIMITS.OBSERVATIONS_MAX);
    });
  };

  const handleConfirmAdminCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !adminClosingShift) return;
    setAdminClosingError(null);
    setOpenRegistersFeedback(null);

    if (!hasAdminCountedCash || adminCountedCash < 0) {
      setAdminClosingError(
        'Ingresa el efectivo físico contado en el cajón para ejecutar el arqueo administrativo.'
      );
      return;
    }

    const cleanObs = truncateStr(adminObservations.trim(), FIELD_LIMITS.OBSERVATIONS_MAX);
    if (!cleanObs) {
      setAdminClosingError(
        'Las observaciones del cierre administrativo son obligatorias (indica el motivo del cierre).'
      );
      return;
    }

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
          branchName:
            adminClosingShift.branchName || getBranchName(adminClosingShift.branchId),
          summary: adminClosingSummary,
          countedCash: adminCountedCash,
          difference: adminDifference,
          observations: cleanObs,
          closureMode: 'admin',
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
      setAdminDenomCounts(createEmptyDenominationCounts());
      setAdminCountedCashInput('');
      setAdminObservations('');
      setAdminClosingError(null);
      setPrintingClosureShift(completedReport);
      setOpenRegistersFeedback({
        type: 'success',
        text: `Cierre administrativo ${closedFolio} (turno de ${closedOwner}) guardado (${diffLabel}).`,
      });
    } catch (err) {
      setAdminClosingError(
        err instanceof Error ? err.message : 'No se pudo completar el cierre administrativo.'
      );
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

  const laggingOpenCount = activeOpenShifts.filter((s) =>
    isLaggingCashShift(s.openedAt, nowMs)
  ).length;

  return (
    <div className="space-y-8">
      <div
        className={
          showTestTicket || showTestLabel || printingClosureShift
            ? 'space-y-8 no-print'
            : 'space-y-8'
        }
      >
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-stone-900 dark:text-zinc-100 tracking-tight">
              {isAdmin ? 'Configuración y Bitácora' : 'Cuenta y Preferencias'}
            </h1>
            <p className="text-sm text-stone-600 dark:text-zinc-400 mt-1">
              {isAdmin
                ? 'Preferencias del sistema, identidad de la boutique, monitoreo de cajas abiertas y bitácora de auditoría.'
                : 'Preferencias de tu perfil, tema visual y hardware de caja local.'}
            </p>
          </div>

          {isAdmin && (
            <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-stone-100 dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800 self-start lg:self-auto">
              <button
                type="button"
                onClick={() => setActiveSettingsTab('general')}
                className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeSettingsTab === 'general'
                    ? 'bg-white dark:bg-zinc-800 text-stone-900 dark:text-zinc-100 shadow-xs'
                    : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200'
                }`}
              >
                Configuración y Bitácora
              </button>
              <button
                type="button"
                onClick={() => setActiveSettingsTab('open_registers')}
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeSettingsTab === 'open_registers'
                    ? 'bg-white dark:bg-zinc-800 text-stone-900 dark:text-zinc-100 shadow-xs'
                    : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200'
                }`}
              >
                <span>Cajas Abiertas</span>
                <span
                  className={`font-mono-tabular px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                    laggingOpenCount > 0
                      ? 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                      : activeOpenShifts.length > 0
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : 'bg-stone-200 text-stone-700 dark:bg-zinc-800 dark:text-zinc-300'
                  }`}
                >
                  {activeOpenShifts.length}
                </span>
              </button>
            </div>
          )}
        </div>

      {(!isAdmin || activeSettingsTab === 'general') && (
        <>

      {/* User Preferences & Account Section */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-5">
            <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
              Cuenta Activa
            </h2>

            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-full bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-sm font-semibold text-stone-700 dark:text-zinc-200 shrink-0">
                {getInitials(profile.nombreCompleto)}
              </div>

              <div className="min-w-0">
                <p className="text-base font-semibold text-stone-900 dark:text-zinc-100 truncate">
                  {profile.nombreCompleto}
                </p>
                <p className="text-xs text-stone-500 dark:text-zinc-400 font-mono-tabular truncate">
                  @{profile.usuario}
                </p>
                <p className="text-xs text-stone-600 dark:text-zinc-300 mt-1">
                  Rol: <span className="font-medium">{USER_ROLE_LABELS[profile.rol]}</span>
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  Sucursal asignada:{' '}
                  <span className="font-medium">{getBranchName(profile.sucursalAsignada)}</span>
                </p>
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-stone-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-stone-500 dark:text-zinc-400">
              Sesión interna persistida en este equipo.
            </span>
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-800 dark:text-zinc-100 hover:bg-red-50 hover:text-red-700 hover:border-red-200 dark:hover:bg-red-950/40 dark:hover:text-red-300 dark:hover:border-red-900/50 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Cerrar sesión / Cambiar de usuario</span>
            </button>
          </div>
        </div>

        <div className="lg:col-span-5 rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 flex flex-col justify-between space-y-5">
          <div>
            <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
              Apariencia Personal
            </h2>
            <p className="text-xs text-stone-500 dark:text-zinc-400 mt-1 leading-relaxed">
              Esta preferencia se guarda de forma individual en tu cuenta para conservar tu tema en cualquier equipo.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={isDark}
            onClick={toggleTheme}
            className="flex items-center justify-between gap-4 rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-950 p-4 hover:border-stone-300 dark:hover:border-zinc-700 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3 text-left">
              {isDark ? (
                <Moon className="w-5 h-5 text-amber-400 shrink-0" />
              ) : (
                <Sun className="w-5 h-5 text-amber-700 shrink-0" />
              )}
              <div>
                <p className="text-sm font-medium text-stone-900 dark:text-zinc-100">
                  {isDark ? 'Modo Oscuro activo' : 'Modo Claro activo'}
                </p>
                <p className="text-xs text-stone-500 dark:text-zinc-400">
                  Haz clic para cambiar a {isDark ? 'Modo Claro' : 'Modo Oscuro'}
                </p>
              </div>
            </div>

            <span
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                isDark ? 'bg-amber-600' : 'bg-stone-300'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  isDark ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </span>
          </button>
        </div>
      </section>

      {/* Local Terminal Cash Register Hardware Configuration */}
      <section className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Monitor className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                Configuración de Hardware de Caja (Local)
              </h2>
              <p className="text-xs text-stone-500 dark:text-zinc-400">
                Preferencias guardadas en este equipo para impresoras térmicas de tickets, rollos de etiquetas adhesivas y lector de código de barras.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={resetHardware}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-50 dark:hover:bg-zinc-800 transition-colors self-start sm:self-auto cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Restaurar valores</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Ticket Printer Width */}
          <div>
            <label
              htmlFor="hw-ticket-width"
              className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5"
            >
              Ancho de impresora de tickets
            </label>
            <select
              id="hw-ticket-width"
              value={hardware.ticketWidth}
              onChange={(e) =>
                updateHardware({ ticketWidth: e.target.value as TicketWidthOption })
              }
              className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2.5 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
            >
              {(Object.keys(TICKET_WIDTH_LABELS) as TicketWidthOption[]).map((opt) => (
                <option key={opt} value={opt}>
                  {TICKET_WIDTH_LABELS[opt]}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-stone-500 dark:text-zinc-400 mt-1.5">
              Aplica a tickets de venta, recibos de apartado/abono y reportes de corte de caja.
            </p>
          </div>

          {/* Adhesive Sticker Size */}
          <div>
            <label
              htmlFor="hw-sticker-size"
              className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5"
            >
              Tamaño de etiqueta adhesiva (Stickers)
            </label>
            <select
              id="hw-sticker-size"
              value={hardware.stickerSize}
              onChange={(e) =>
                updateHardware({ stickerSize: e.target.value as StickerSizeOption })
              }
              className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2.5 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
            >
              {(Object.keys(STICKER_SIZE_DIMENSIONS) as StickerSizeOption[]).map((opt) => (
                <option key={opt} value={opt}>
                  {STICKER_SIZE_DIMENSIONS[opt].label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-stone-500 dark:text-zinc-400 mt-1.5">
              Ajusta las dimensiones exactas @page del rollo térmico al imprimir etiquetas CODE128.
            </p>
          </div>

          {/* Global Barcode Scanner Mode */}
          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-4 flex items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <ScanBarcode className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-medium text-stone-900 dark:text-zinc-100">
                  Captura Global de Lector de Códigos
                </p>
                <p className="text-xs text-stone-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                  Detecta escaneos rápidos USB/Bluetooth en Caja, Inventario y Apartados aunque el cursor no esté dentro del buscador.
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={hardware.globalScannerEnabled}
              onClick={() =>
                updateHardware({ globalScannerEnabled: !hardware.globalScannerEnabled })
              }
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                hardware.globalScannerEnabled ? 'bg-amber-600' : 'bg-stone-300 dark:bg-zinc-700'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  hardware.globalScannerEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* POS Scan Action */}
          <div>
            <label
              htmlFor="hw-pos-scan-action"
              className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5"
            >
              Acción al escanear en Punto de Venta (POS)
            </label>
            <select
              id="hw-pos-scan-action"
              value={hardware.posScanAction}
              onChange={(e) =>
                updateHardware({ posScanAction: e.target.value as PosScanActionOption })
              }
              className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2.5 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
            >
              <option value="add_to_cart">Agregar al carrito automáticamente</option>
              <option value="show_detail">Mostrar detalle</option>
            </select>
            <p className="text-[11px] text-stone-500 dark:text-zinc-400 mt-1.5">
              Define si el lector suma la prenda directo al cobro o abre primero su ficha de verificación.
            </p>
          </div>
        </div>

        {/* Printer Calibration Test Buttons */}
        <div className="pt-4 border-t border-stone-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-stone-500 dark:text-zinc-400">
            Calibra las impresoras de esta sucursal antes de iniciar turno:
          </p>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowTestTicket(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-800 dark:text-zinc-100 hover:bg-stone-50 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Imprimir Ticket de Prueba</span>
            </button>
            <button
              type="button"
              onClick={() => setShowTestLabel(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-xs font-medium transition-colors cursor-pointer"
            >
              <Barcode className="w-3.5 h-3.5" />
              <span>Imprimir Etiqueta de Prueba</span>
            </button>
          </div>
        </div>
      </section>

      {/* Admin: Operating Scope Selector (Branch or General) */}
      {isAdmin && (
        <section className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Globe className="w-5 h-5 text-amber-700 dark:text-amber-400" />
              <div>
                <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                  Sucursal de Operación / Modo General
                </h2>
                <p className="text-xs text-stone-500 dark:text-zinc-400">
                  Elige una sucursal específica para operarla en caja, inventario y bitácora, o selecciona «General» para aplicar cambios globales al sistema entero.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {(
              [
                {
                  id: 'general' as OperatingScope,
                  title: 'General (Sistema entero)',
                  subtitle: 'Identidad global y todas las sucursales',
                },
                ...branchList.map((b) => ({
                  id: b.id as OperatingScope,
                  title: b.name,
                  subtitle: b.city || 'Operación de sucursal',
                })),
              ]
            ).map((opt) => {
              const selected = operatingScope === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={savingScope}
                  onClick={async () => {
                    setSavingScope(true);
                    try {
                      await setOperatingScope(opt.id);
                    } finally {
                      setSavingScope(false);
                    }
                  }}
                  className={`rounded-lg border p-3.5 text-left transition-colors cursor-pointer disabled:opacity-60 ${
                    selected
                      ? 'border-stone-900 bg-stone-900 text-white dark:border-amber-500 dark:bg-zinc-100 dark:text-zinc-900'
                      : 'border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-stone-900 dark:text-zinc-100 hover:border-stone-300 dark:hover:border-zinc-700'
                  }`}
                >
                  <p className="text-sm font-semibold truncate">{opt.title}</p>
                  <p
                    className={`text-xs mt-0.5 truncate ${
                      selected
                        ? 'text-stone-300 dark:text-zinc-600'
                        : 'text-stone-500 dark:text-zinc-400'
                    }`}
                  >
                    {opt.subtitle}
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Admin: Company Identity (Name & Logo) */}
      {isAdmin && !isGeneralScope && (
        <section className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-xs text-stone-600 dark:text-zinc-400">
            Estás operando en{' '}
            <span className="font-semibold text-stone-900 dark:text-zinc-100">
              {getBranchName(operatingScope)}
            </span>
            . Para editar el nombre comercial o logotipo de la empresa, cambia al modo General.
          </div>
          <button
            type="button"
            onClick={() => setOperatingScope('general')}
            className="px-3.5 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-800 dark:text-zinc-100 hover:bg-stone-50 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Cambiar a modo General
          </button>
        </section>
      )}

      {isAdmin && isGeneralScope && (
        <section className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <ImageIcon className="w-5 h-5 text-amber-700 dark:text-amber-400" />
            <div>
              <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                Identidad de la Empresa
              </h2>
              <p className="text-xs text-stone-500 dark:text-zinc-400">
                Personaliza el nombre comercial y el logotipo que aparecen en el inicio de sesión, barra lateral y tickets de venta.
              </p>
            </div>
          </div>

          {brandingToast && (
            <div
              className={`rounded-lg border px-4 py-2.5 text-sm ${
                brandingToast.type === 'success'
                  ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                  : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300'
              }`}
            >
              {brandingToast.text}
            </div>
          )}

          <form onSubmit={handleSaveBranding} className="space-y-5">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-5">
                <label className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5">
                  Nombre de la empresa / boutique *
                </label>
                <input
                  type="text"
                  required
                  maxLength={FIELD_LIMITS.COMPANY_NAME_MAX}
                  value={companyNameInput}
                  onChange={(e) => {
                    setCompanyNameInput(e.target.value);
                    setIsBrandingDirty(true);
                  }}
                  placeholder="Ej. Casa Gala XV"
                  className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                />
              </div>

              <div className="lg:col-span-7 space-y-2.5">
                <label className="block text-xs font-medium text-stone-700 dark:text-zinc-300">
                  Logo de la empresa (archivo o URL)
                </label>
                <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
                  <div className="w-14 h-14 rounded-lg border border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 flex items-center justify-center shrink-0 overflow-hidden">
                    {companyLogoInput ? (
                      <img
                        src={companyLogoInput}
                        alt="Vista previa del logotipo"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain p-1 bg-white"
                      />
                    ) : (
                      <ImageIcon className="w-5 h-5 text-stone-400 dark:text-zinc-600" />
                    )}
                  </div>

                  <div className="flex-1 flex flex-col sm:flex-row gap-2">
                    <input
                      ref={logoFileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={handleLogoFileSelect}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => logoFileInputRef.current?.click()}
                      className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-800 dark:text-zinc-100 hover:bg-stone-50 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Subir imagen</span>
                    </button>

                    <input
                      type="text"
                      value={companyLogoInput.startsWith('data:image/') ? '' : companyLogoInput}
                      onChange={(e) => {
                        setCompanyLogoInput(e.target.value);
                        setIsBrandingDirty(true);
                      }}
                      placeholder={
                        companyLogoInput.startsWith('data:image/')
                          ? 'Imagen cargada desde archivo'
                          : 'O pega la URL del logotipo (https://...)'
                      }
                      className="flex-1 rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                    />

                    {companyLogoInput && (
                      <button
                        type="button"
                        onClick={() => {
                          setCompanyLogoInput('');
                          setIsBrandingDirty(true);
                        }}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Quitar</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3">
              {isBrandingDirty && (
                <>
                  <span className="text-xs font-medium text-amber-700 dark:text-amber-400 mr-auto">
                    Tienes cambios sin guardar en la identidad.
                  </span>
                  <button
                    type="button"
                    disabled={savingBranding}
                    onClick={() => {
                      setCompanyNameInput(branding.companyName);
                      setCompanyLogoInput(branding.companyLogoUrl);
                      setIsBrandingDirty(false);
                    }}
                    className="px-4 py-2.5 rounded-lg border border-stone-300 dark:border-zinc-700 text-sm font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                  >
                    Descartar cambios
                  </button>
                </>
              )}
              <button
                type="submit"
                disabled={savingBranding}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-sm font-medium transition-colors disabled:opacity-50 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>{savingBranding ? 'Guardando...' : 'Guardar identidad'}</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Admin: Read-only Chronological Audit Logs */}
      {isAdmin && (
        <section className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
          <div className="p-6 border-b border-stone-200 dark:border-zinc-800 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <ClipboardList className="w-5 h-5 text-amber-700 dark:text-amber-400" />
                <div>
                  <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                    Bitácora de Auditoría (Solo lectura)
                  </h2>
                  <p className="text-xs text-stone-500 dark:text-zinc-400">
                    Registro inmutable de inicios/cierres de sesión, altas, ajustes de stock, permisos, folios y ventas.
                  </p>
                </div>
              </div>

              {(logSearch.trim() ||
                filterUser ||
                filterBranch !== 'all' ||
                filterAction !== 'all' ||
                filterDateFrom ||
                filterDateTo) && (
                <button
                  type="button"
                  onClick={clearLogFilters}
                  className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer self-start sm:self-auto"
                >
                  Limpiar filtros
                </button>
              )}
            </div>

            {/* Text Search */}
            <div className="relative">
              <Search className="w-4 h-4 text-stone-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={logSearch}
                onChange={(e) => {
                  setLogSearch(e.target.value);
                  setLogsPage(1);
                }}
                placeholder="Buscar en bitácora por descripción, usuario, acción o sucursal..."
                className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-9 pr-9 py-2 text-xs text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-600/30"
              />
              {logSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setLogSearch('');
                    setDebouncedLogSearch('');
                    setLogsPage(1);
                  }}
                  aria-label="Limpiar búsqueda"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Quick Date Presets */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-medium text-stone-500 dark:text-zinc-400 mr-1">
                Rango rápido:
              </span>
              {(() => {
                const today = getLocalIsoDate(0);
                const yesterday = getLocalIsoDate(-1);
                const last7 = getLocalIsoDate(-6);
                const monthStart = getMonthStartIsoDate();
                const presets = [
                  { label: 'Todas', from: '', to: '' },
                  { label: 'Hoy', from: today, to: today },
                  { label: 'Ayer', from: yesterday, to: yesterday },
                  { label: 'Últimos 7 días', from: last7, to: today },
                  { label: 'Este mes', from: monthStart, to: today },
                ];
                return presets.map((preset) => {
                  const isActive =
                    filterDateFrom === preset.from && filterDateTo === preset.to;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setFilterDateFrom(preset.from);
                        setFilterDateTo(preset.to);
                        setLogsPage(1);
                      }}
                      className={`px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer ${
                        isActive
                          ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                          : 'border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                });
              })()}
            </div>

            {/* Filters */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-stone-500 dark:text-zinc-400 mb-1">
                  Usuario
                </label>
                <select
                  value={filterUser}
                  onChange={(e) => {
                    setFilterUser(e.target.value);
                    setLogsPage(1);
                  }}
                  className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-stone-900 dark:text-zinc-100"
                >
                  <option value="">Todos los usuarios</option>
                  {uniqueUsersInLogs.map((u) => (
                    <option key={u.identifier} value={u.identifier}>
                      {u.name} (@{u.identifier})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-stone-500 dark:text-zinc-400 mb-1">
                  Sucursal
                </label>
                <select
                  value={filterBranch}
                  onChange={(e) => {
                    setFilterBranch(e.target.value);
                    setLogsPage(1);
                  }}
                  className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-stone-900 dark:text-zinc-100"
                >
                  <option value="all">Todas las sucursales</option>
                  {branchList.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-stone-500 dark:text-zinc-400 mb-1">
                  Tipo de acción
                </label>
                <select
                  value={filterAction}
                  onChange={(e) => {
                    setFilterAction(e.target.value);
                    setLogsPage(1);
                  }}
                  className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-stone-900 dark:text-zinc-100"
                >
                  <option value="all">Todas las acciones</option>
                  {(Object.keys(ACTION_TYPE_LABELS) as ActionType[]).map((key) => (
                    <option key={key} value={key}>
                      {ACTION_TYPE_LABELS[key]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="logs-date-from"
                  className="block text-[11px] font-medium text-stone-500 dark:text-zinc-400 mb-1"
                >
                  Fecha desde
                </label>
                <DatePickerInput
                  id="logs-date-from"
                  ariaLabel="Fecha desde"
                  placeholder="Desde..."
                  value={filterDateFrom}
                  onChange={(val) => {
                    setFilterDateFrom(val);
                    if (val && filterDateTo && val > filterDateTo) {
                      setFilterDateTo(val);
                    }
                    setLogsPage(1);
                  }}
                  size="sm"
                  align="left"
                />
              </div>

              <div>
                <label
                  htmlFor="logs-date-to"
                  className="block text-[11px] font-medium text-stone-500 dark:text-zinc-400 mb-1"
                >
                  Fecha hasta
                </label>
                <DatePickerInput
                  id="logs-date-to"
                  ariaLabel="Fecha hasta"
                  placeholder="Hasta..."
                  value={filterDateTo}
                  onChange={(val) => {
                    setFilterDateTo(val);
                    if (val && filterDateFrom && val < filterDateFrom) {
                      setFilterDateFrom(val);
                    }
                    setLogsPage(1);
                  }}
                  size="sm"
                  align="right"
                />
              </div>
            </div>
          </div>

          {loadingLogs ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-10 rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse" />
              ))}
            </div>
          ) : logs.length === 0 ? (
            <div className="px-6 py-12 text-center text-sm text-stone-500 dark:text-zinc-400">
              No hay registros de auditoría que coincidan con los filtros seleccionados.
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-medium text-stone-500 dark:text-zinc-400">
                      <th className="py-3 px-4 whitespace-nowrap">Fecha y hora</th>
                      <th className="py-3 px-4">Usuario</th>
                      <th className="py-3 px-4 whitespace-nowrap">Sucursal</th>
                      <th className="py-3 px-4 whitespace-nowrap">Acción</th>
                      <th className="py-3 px-4">Descripción detallada</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80 text-xs">
                    {logs.map((log) => (
                      <tr
                        key={log.id}
                        className="hover:bg-stone-50/80 dark:hover:bg-zinc-800/40 transition-colors"
                      >
                        <td className="py-3 px-4 font-mono-tabular text-stone-600 dark:text-zinc-400 whitespace-nowrap align-top">
                          {formatDateTime(log.createdAt)}
                        </td>
                        <td className="py-3 px-4 align-top">
                          <div className="font-medium text-stone-900 dark:text-zinc-100">
                            {log.userName}
                          </div>
                          <div className="font-mono-tabular text-stone-500 dark:text-zinc-400">
                            @{log.userUsuario || log.userEmail || 'usuario'}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-stone-700 dark:text-zinc-300 whitespace-nowrap align-top">
                          {log.branchId === 'all' ? 'Todas' : getBranchName(log.branchId)}
                        </td>
                        <td className="py-3 px-4 font-medium text-stone-900 dark:text-zinc-100 whitespace-nowrap align-top">
                          {ACTION_TYPE_LABELS[log.actionType] || log.actionType}
                        </td>
                        <td className="py-3 px-4 text-stone-600 dark:text-zinc-300 leading-relaxed min-w-64 align-top">
                          {log.description}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Pagination Footer */}
              {(() => {
                const safeTotalPages = Math.max(1, logsTotalPages);
                const safePage = Math.min(logsPage, safeTotalPages);
                const pageStart = totalLogs === 0 ? 0 : (safePage - 1) * LOGS_PAGE_SIZE + 1;
                const pageEnd =
                  totalLogs === 0
                    ? 0
                    : Math.min(totalLogs, (safePage - 1) * LOGS_PAGE_SIZE + logs.length);
                return (
                  <div className="px-4 py-3 border-t border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                    <p className="text-stone-600 dark:text-zinc-400 font-mono-tabular">
                      Mostrando{' '}
                      <span className="font-semibold text-stone-900 dark:text-zinc-100">
                        {pageStart}–{pageEnd}
                      </span>{' '}
                      de{' '}
                      <span className="font-semibold text-stone-900 dark:text-zinc-100">
                        {totalLogs.toLocaleString('es-MX')}
                      </span>{' '}
                      registros
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setLogsPage((p) => Math.max(1, p - 1))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                        <span>Anterior</span>
                      </button>
                      <span className="px-2 font-mono-tabular text-stone-700 dark:text-zinc-300">
                        Página {safePage} de {safeTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safePage >= safeTotalPages}
                        onClick={() => setLogsPage((p) => Math.min(safeTotalPages, p + 1))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
                      >
                        <span>Siguiente</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })()}
            </>
          )}
        </section>
      )}
        </>
      )}

      {/* Admin Exclusive Tab: Cajas Abiertas (Todas las Sucursales) */}
      {isAdmin && activeSettingsTab === 'open_registers' && (
        <section className="space-y-5">
          {openRegistersFeedback && (
            <div
              className={`rounded-lg border px-4 py-3 text-xs ${
                openRegistersFeedback.type === 'success'
                  ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                  : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300'
              }`}
            >
              {openRegistersFeedback.text}
            </div>
          )}

          <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
            <div className="px-6 py-4 border-b border-stone-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Users className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0" />
                <div>
                  <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                    Cajas Abiertas en Turno (Todas las Sucursales)
                  </h2>
                  <p className="text-xs text-stone-500 dark:text-zinc-400">
                    Supervisión global en tiempo real de todos los turnos activos. Los turnos con más de 12 horas o de un día anterior se marcan como rezagados.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {laggingOpenCount > 0 && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs font-semibold text-red-700 dark:text-red-300 font-mono-tabular">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>{laggingOpenCount} turno(s) rezagado(s)</span>
                  </span>
                )}
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-xs font-mono-tabular font-semibold text-emerald-800 dark:text-emerald-300">
                  {activeOpenShifts.length} caja(s) abierta(s)
                </span>
              </div>
            </div>

            {loadingAllShifts ? (
              <div className="p-6 space-y-3">
                {[1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-12 rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse"
                  />
                ))}
              </div>
            ) : activeOpenShifts.length === 0 ? (
              <div className="px-6 py-12 text-center text-sm text-stone-500 dark:text-zinc-400">
                No hay ninguna caja abierta en este momento en ninguna sucursal.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-medium text-stone-500 dark:text-zinc-400">
                      <th className="py-3 px-4 whitespace-nowrap">Usuario responsable</th>
                      <th className="py-3 px-4 whitespace-nowrap">Sucursal</th>
                      <th className="py-3 px-4 whitespace-nowrap">Fecha y hora de apertura</th>
                      <th className="py-3 px-4 whitespace-nowrap">Tiempo transcurrido</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Fondo inicial</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">
                        Total esperado acumulado
                      </th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                    {activeOpenShifts.map((shift) => {
                      const liveSum = computeIndividualShiftSummary(shift, {
                        sales: allSales,
                        layawayPayments: allLayawayPayments,
                        saleReturns: allSaleReturns,
                      });
                      const isOwnShift = shift.openedByUid === profile.id;
                      const isLagging = isLaggingCashShift(shift.openedAt, nowMs);
                      const elapsedLabel = formatElapsedDuration(shift.openedAt, nowMs);
                      const opsCount =
                        liveSum.directSalesCount +
                        liveSum.layawayPaymentsCount +
                        liveSum.returnsCount;

                      return (
                        <tr
                          key={shift.id}
                          className={`transition-colors ${
                            isLagging
                              ? 'bg-red-50/30 hover:bg-red-50/60 dark:bg-red-950/10 dark:hover:bg-red-950/20'
                              : 'hover:bg-stone-50/80 dark:hover:bg-zinc-800/40'
                          }`}
                        >
                          <td className="py-3.5 px-4">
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
                          <td className="py-3.5 px-4 text-stone-700 dark:text-zinc-300 whitespace-nowrap">
                            {shift.branchName || getBranchName(shift.branchId)}
                          </td>
                          <td className="py-3.5 px-4 font-mono-tabular text-xs text-stone-600 dark:text-zinc-400 whitespace-nowrap">
                            {shift.openedAt ? formatDateTime(shift.openedAt) : 'Sincronizando...'}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`inline-flex items-center gap-1 font-mono-tabular text-xs font-medium ${
                                  isLagging
                                    ? 'text-red-700 dark:text-red-400'
                                    : 'text-stone-700 dark:text-zinc-300'
                                }`}
                              >
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>{elapsedLabel}</span>
                              </span>
                              {isLagging && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/50 text-[11px] font-semibold text-red-700 dark:text-red-300">
                                  Turno rezagado
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono-tabular text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                            {formatCurrency(shift.openingFund)}
                          </td>
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            <div className="font-mono-tabular font-semibold text-emerald-700 dark:text-emerald-400">
                              {formatCurrency(liveSum.expectedCashTotal)}
                            </div>
                            <div className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                              Ingresos: {formatCurrency(liveSum.grandTotalIncome)} · {opsCount} op(s)
                            </div>
                          </td>
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleOpenAdminCloseModal(shift)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-950/70 text-xs font-medium text-amber-900 dark:text-amber-300 transition-colors cursor-pointer"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              <span>Cerrar Caja (Arqueo Administrativo)</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}
      </div>

      {/* Administrative Cash Closure Modal (Admin Only) */}
      {isAdmin && adminClosingShift && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 no-print"
          role="dialog"
          aria-modal="true"
          aria-label={`Arqueo administrativo ${adminClosingShift.folio}`}
        >
          <div className="w-full max-w-2xl rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl max-h-[92vh] flex flex-col overflow-hidden">
            <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-stone-200 dark:border-zinc-800">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                    Cerrar Caja (Arqueo Administrativo) ·{' '}
                    <span className="font-mono-tabular">{adminClosingShift.folio}</span>
                  </h3>
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900/60 text-amber-800 dark:text-amber-300">
                    {adminClosingShift.branchName || getBranchName(adminClosingShift.branchId)}
                  </span>
                  {isLaggingCashShift(adminClosingShift.openedAt, nowMs) && (
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300">
                      Turno rezagado
                    </span>
                  )}
                </div>
                <p className="text-xs text-stone-500 dark:text-zinc-400 mt-1">
                  Cajero:{' '}
                  <strong className="text-stone-800 dark:text-zinc-200">
                    {adminClosingShift.openedByName}
                  </strong>{' '}
                  (@{adminClosingShift.openedByUsuario}) · Apertura:{' '}
                  {adminClosingShift.openedAt ? formatDateTime(adminClosingShift.openedAt) : '—'} (
                  {formatElapsedDuration(adminClosingShift.openedAt, nowMs)})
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

            <form
              onSubmit={handleConfirmAdminCloseShift}
              className="p-6 space-y-4 overflow-y-auto"
            >
              {adminClosingError && (
                <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                  {adminClosingError}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
                  <span className="block text-[11px] text-stone-500 dark:text-zinc-400">
                    Fondo inicial
                  </span>
                  <span className="mt-1 block font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100">
                    {formatCurrency(adminClosingShift.openingFund)}
                  </span>
                </div>
                <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 p-3">
                  <span className="block text-[11px] text-emerald-800 dark:text-emerald-300 font-medium">
                    Efectivo esperado
                  </span>
                  <span className="mt-1 block font-mono-tabular font-bold text-stone-900 dark:text-zinc-100">
                    {formatCurrency(adminClosingSummary.expectedCashTotal)}
                  </span>
                </div>
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
                  <span className="block text-[11px] text-stone-500 dark:text-zinc-400">
                    Tarjeta / Transf.
                  </span>
                  <span className="mt-1 block font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100">
                    {formatCurrency(
                      roundCurrency(
                        adminClosingSummary.totalCard + adminClosingSummary.totalTransfer
                      )
                    )}
                  </span>
                </div>
                <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/20 p-3">
                  <span className="block text-[11px] text-amber-800 dark:text-amber-300">
                    Ingresos del turno
                  </span>
                  <span className="mt-1 block font-mono-tabular font-bold text-stone-900 dark:text-zinc-100">
                    {formatCurrency(adminClosingSummary.grandTotalIncome)}
                  </span>
                </div>
              </div>

              <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/50 dark:bg-zinc-950/40 px-3.5 py-2.5 text-xs text-stone-600 dark:text-zinc-400 flex flex-wrap gap-x-4 gap-y-1 font-mono-tabular">
                <span>
                  Ventas: {adminClosingSummary.directSalesCount} (
                  {formatCurrency(adminClosingSummary.directSalesTotal)})
                </span>
                <span>
                  Abonos: {adminClosingSummary.layawayPaymentsCount} (
                  {formatCurrency(adminClosingSummary.layawayTotal)})
                </span>
                <span>
                  Dev.: {adminClosingSummary.returnsCount} (
                  {formatCurrency(adminClosingSummary.returnsTotal)})
                </span>
              </div>

              <MxnDenominationCounter
                counts={adminDenomCounts}
                hasCountedInput={Boolean(adminCountedCashInput)}
                compact
                onChange={(nextCounts, nextTotal) => {
                  setAdminDenomCounts(nextCounts);
                  setAdminCountedCashInput(nextTotal.toFixed(2));
                  setAdminClosingError(null);
                }}
                onClear={() => setAdminCountedCashInput('')}
              />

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
                  onChange={(e) => {
                    setAdminCountedCashInput(e.target.value);
                    setAdminClosingError(null);
                  }}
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
                    Comparativo vs. efectivo esperado ({formatCurrency(adminClosingSummary.expectedCashTotal)})
                  </span>
                  <span className="font-mono-tabular">{renderDiffStatus(adminDifference)}</span>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="admin-closure-observations"
                    className="block text-xs font-medium text-stone-700 dark:text-zinc-300"
                  >
                    Observaciones del cierre administrativo *
                  </label>
                  {adminDenomTotals.totalUnits > 0 && (
                    <button
                      type="button"
                      onClick={handleAppendAdminDenomSummary}
                      className="text-[11px] font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer whitespace-nowrap"
                    >
                      Añadir desglose a observaciones
                    </button>
                  )}
                </div>
                <textarea
                  id="admin-closure-observations"
                  rows={2}
                  required
                  maxLength={FIELD_LIMITS.OBSERVATIONS_MAX}
                  value={adminObservations}
                  onChange={(e) => {
                    setAdminObservations(e.target.value);
                    setAdminClosingError(null);
                  }}
                  placeholder="Obligatorio: indica el motivo del cierre administrativo (ej. Cajero olvidó cerrar turno anterior, conteo validado en gaveta...)"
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
                  disabled={
                    adminClosingSubmitting ||
                    !hasAdminCountedCash ||
                    !adminObservations.trim()
                  }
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

      {showTestTicket && (
        <ThermalTicketModal
          document={{
            type: 'test_ticket',
            branchId: activeTestBranchId,
            branchName: getBranchName(activeTestBranchId),
            operatorName: profile.nombreCompleto,
          }}
          onClose={() => setShowTestTicket(false)}
        />
      )}

      {showTestLabel && (
        <BarcodeModal
          product={testCalibrationProduct}
          initialCopies={1}
          isTestLabel
          onClose={() => setShowTestLabel(false)}
        />
      )}

      {printingClosureShift && (
        <ThermalTicketModal
          document={{ type: 'cash_closure', shift: printingClosureShift }}
          onClose={() => setPrintingClosureShift(null)}
        />
      )}
    </div>
  );
}

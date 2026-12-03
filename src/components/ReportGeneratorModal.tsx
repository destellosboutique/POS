import { useMemo, useState } from 'react';
import {
  BarChart3,
  BookmarkCheck,
  CheckCircle2,
  FileSpreadsheet,
  Package,
  Printer,
  ShoppingBag,
  X,
} from 'lucide-react';
import {
  buildReportData,
  EFFECTIVE_LAYAWAY_STATUS_LABELS,
  exportReportToExcel,
  extractUniqueBrands,
  extractUniqueCategories,
  extractUniqueColors,
  NO_BRAND_TOKEN,
  NO_CATEGORY_TOKEN,
  NO_COLOR_TOKEN,
  type LayawayReportStatusFilter,
  type ReportType,
} from '../lib/reportGenerator';
import { formatCurrency } from '../lib/utils';
import {
  DatePickerInput,
  getLocalIsoDate,
  getMonthStartIsoDate,
} from './DatePickerInput';
import type {
  BranchId,
  BranchInfo,
  BrandingConfig,
  Customer,
  Layaway,
  OperatingScope,
  Product,
  Sale,
} from '../types/boutique';

interface ReportGeneratorModalProps {
  products: Product[];
  sales: Sale[];
  layaways: Layaway[];
  customers: Customer[];
  branches: BranchInfo[];
  branding: BrandingConfig;
  operatingScope: OperatingScope;
  onClose: () => void;
}

const REPORT_TYPE_OPTIONS: {
  id: ReportType;
  label: string;
  description: string;
  icon: typeof BarChart3;
}[] = [
  {
    id: 'general',
    label: 'Reporte General',
    description: 'KPIs globales, métodos de pago y detalle por rubro',
    icon: BarChart3,
  },
  {
    id: 'inventory',
    label: 'Productos en tienda',
    description: 'Inventario detallado, valoración y resumen por marca',
    icon: Package,
  },
  {
    id: 'sales',
    label: 'Ventas hechas',
    description: 'Folios, artículos, cajero, método de pago y totales',
    icon: ShoppingBag,
  },
  {
    id: 'layaways',
    label: 'Apartados hechos',
    description: 'Reservas, abonos, saldos pendientes y vencimientos',
    icon: BookmarkCheck,
  },
];

const PREVIEW_ROW_LIMIT = 80;
const GENERAL_SECTION_PREVIEW_LIMIT = 15;

export function ReportGeneratorModal({
  products,
  sales,
  layaways,
  customers,
  branches,
  branding,
  operatingScope,
  onClose,
}: ReportGeneratorModalProps) {
  const companyName = branding.companyName?.trim() || 'Atelier Aurelia';
  const todayIso = getLocalIsoDate(0);
  const monthStartIso = getMonthStartIsoDate();

  const [reportType, setReportType] = useState<ReportType>('general');
  const [branchFilter, setBranchFilter] = useState<'ALL' | BranchId>(
    operatingScope !== 'general' ? operatingScope : 'ALL'
  );
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | string>('ALL');
  const [brandFilter, setBrandFilter] = useState<'ALL' | string>('ALL');
  const [colorFilter, setColorFilter] = useState<'ALL' | string>('ALL');
  const [layawayStatusFilter, setLayawayStatusFilter] =
    useState<LayawayReportStatusFilter>('ALL');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [hasUserChangedDates, setHasUserChangedDates] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  const { brands, hasUnbranded } = useMemo(
    () => extractUniqueBrands(products),
    [products]
  );
  const { categories, hasUncategorized } = useMemo(
    () => extractUniqueCategories(products),
    [products]
  );
  const { colors, hasUncolored } = useMemo(
    () => extractUniqueColors(products),
    [products]
  );

  const handleSelectReportType = (nextType: ReportType) => {
    setReportType(nextType);
    setExportMessage(null);
    if (!hasUserChangedDates) {
      if (nextType === 'general') {
        setStartDate('');
        setEndDate('');
      } else if (nextType === 'sales' || nextType === 'layaways') {
        setStartDate(monthStartIso);
        setEndDate(todayIso);
      }
    }
  };

  const applyDatePreset = (preset: 'today' | '7d' | 'month' | 'all') => {
    setHasUserChangedDates(true);
    setExportMessage(null);
    if (preset === 'today') {
      setStartDate(todayIso);
      setEndDate(todayIso);
    } else if (preset === '7d') {
      setStartDate(getLocalIsoDate(-6));
      setEndDate(todayIso);
    } else if (preset === 'month') {
      setStartDate(monthStartIso);
      setEndDate(todayIso);
    } else {
      setStartDate('');
      setEndDate('');
    }
  };

  const reportData = useMemo(
    () =>
      buildReportData({
        products,
        sales,
        layaways,
        customers,
        branches,
        filters: {
          reportType,
          branchId: branchFilter,
          category: categoryFilter,
          brand: brandFilter,
          color: colorFilter,
          layawayStatus: layawayStatusFilter,
          startDate,
          endDate,
        },
      }),
    [
      products,
      sales,
      layaways,
      customers,
      branches,
      reportType,
      branchFilter,
      categoryFilter,
      brandFilter,
      colorFilter,
      layawayStatusFilter,
      startDate,
      endDate,
    ]
  );

  const handleDownloadExcel = () => {
    const fileName = exportReportToExcel({
      reportType,
      data: reportData,
      branches,
      branchFilter,
      companyName,
    });
    setExportMessage(`Excel generado: ${fileName}`);
  };

  const handlePrintPdf = () => {
    setExportMessage(null);
    window.print();
  };

  const { summary } = reportData;
  const showDateFilter =
    reportType === 'general' || reportType === 'sales' || reportType === 'layaways';
  const showAllBranchesColumns = branchFilter === 'ALL';

  const activeRecordCountLabel =
    reportType === 'inventory'
      ? `${reportData.inventoryRows.length} producto(s) · ${summary.inventoryTotalUnits.toLocaleString('es-MX')} u.`
      : reportType === 'sales'
        ? `${reportData.salesRows.length} venta(s) encontrada(s)`
        : reportType === 'layaways'
          ? `${reportData.layawayRows.length} apartado(s) encontrado(s)`
          : `${reportData.inventoryRows.length} SKUs · ${reportData.salesRows.length} ventas · ${reportData.layawayRows.length} apartados`;

  const reportHeadingMap: Record<ReportType, string> = {
    general: 'Reporte General Ejecutivo',
    inventory: 'Productos en Tienda (Inventario)',
    sales: 'Reporte de Ventas Hechas',
    layaways: 'Reporte de Apartados Hechos',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-2 sm:p-4 report-print-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Generación de Reportes"
    >
      <div className="w-full max-w-6xl rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl overflow-hidden max-h-[94vh] flex flex-col report-print-shell">
        {/* Modal Header (Hidden on Print) */}
        <div className="px-6 py-4 border-b border-stone-200 dark:border-zinc-800 flex items-center justify-between gap-4 no-print">
          <div>
            <h2 className="text-lg font-semibold text-stone-900 dark:text-zinc-100">
              Generar Reporte
            </h2>
            <p className="text-xs text-stone-500 dark:text-zinc-400 mt-0.5">
              Configura el tipo de reporte y filtros, revisa la vista previa y exporta a Excel o PDF.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
            aria-label="Cerrar modal de reportes"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Filter & Type Configuration Bar (Hidden on Print) */}
        <div className="px-6 py-4 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 space-y-4 no-print">
          {/* 4 Report Types */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {REPORT_TYPE_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const isActive = reportType === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleSelectReportType(opt.id)}
                  className={`text-left rounded-lg border px-3.5 py-2.5 transition-colors cursor-pointer flex items-start gap-2.5 ${
                    isActive
                      ? 'border-stone-900 bg-stone-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                      : 'border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-stone-800 dark:text-zinc-200 hover:border-stone-300 dark:hover:border-zinc-700'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 mt-0.5 shrink-0 ${
                      isActive
                        ? 'text-amber-400 dark:text-amber-700'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{opt.label}</div>
                    <div
                      className={`text-[11px] mt-0.5 line-clamp-1 ${
                        isActive
                          ? 'text-stone-300 dark:text-zinc-600'
                          : 'text-stone-500 dark:text-zinc-400'
                      }`}
                    >
                      {opt.description}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Dynamic Filters */}
          <div className="flex flex-wrap items-end gap-3">
            {/* Branch Filter */}
            <div className="min-w-[190px] flex-1 sm:flex-initial">
              <label
                htmlFor="report-branch-filter"
                className="block text-[11px] font-medium text-stone-600 dark:text-zinc-400 mb-1"
              >
                Sucursal
              </label>
              <select
                id="report-branch-filter"
                value={branchFilter}
                onChange={(e) => {
                  setBranchFilter(e.target.value as 'ALL' | BranchId);
                  setExportMessage(null);
                }}
                className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs text-stone-900 dark:text-zinc-100"
              >
                <option value="ALL">Todas las sucursales</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Category, Brand & Color Combinable Filters (Inventory) */}
            {reportType === 'inventory' && (
              <>
                <div className="min-w-[180px] flex-1 sm:flex-initial">
                  <label
                    htmlFor="report-category-filter"
                    className="block text-[11px] font-medium text-stone-600 dark:text-zinc-400 mb-1"
                  >
                    Categoría
                  </label>
                  <select
                    id="report-category-filter"
                    value={categoryFilter}
                    onChange={(e) => {
                      setCategoryFilter(e.target.value);
                      setExportMessage(null);
                    }}
                    className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs text-stone-900 dark:text-zinc-100"
                  >
                    <option value="ALL">Todas las categorías</option>
                    {categories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                    {hasUncategorized && <option value={NO_CATEGORY_TOKEN}>Sin categoría</option>}
                  </select>
                </div>

                <div className="min-w-[180px] flex-1 sm:flex-initial">
                  <label
                    htmlFor="report-brand-filter"
                    className="block text-[11px] font-medium text-stone-600 dark:text-zinc-400 mb-1"
                  >
                    Marca
                  </label>
                  <select
                    id="report-brand-filter"
                    value={brandFilter}
                    onChange={(e) => {
                      setBrandFilter(e.target.value);
                      setExportMessage(null);
                    }}
                    className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs text-stone-900 dark:text-zinc-100"
                  >
                    <option value="ALL">Todas las marcas</option>
                    {brands.map((brand) => (
                      <option key={brand} value={brand}>
                        {brand}
                      </option>
                    ))}
                    {hasUnbranded && <option value={NO_BRAND_TOKEN}>Sin marca</option>}
                  </select>
                </div>

                <div className="min-w-[180px] flex-1 sm:flex-initial">
                  <label
                    htmlFor="report-color-filter"
                    className="block text-[11px] font-medium text-stone-600 dark:text-zinc-400 mb-1"
                  >
                    Color
                  </label>
                  <select
                    id="report-color-filter"
                    value={colorFilter}
                    onChange={(e) => {
                      setColorFilter(e.target.value);
                      setExportMessage(null);
                    }}
                    className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs text-stone-900 dark:text-zinc-100"
                  >
                    <option value="ALL">Todos los colores</option>
                    {colors.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                    {hasUncolored && <option value={NO_COLOR_TOKEN}>Sin color</option>}
                  </select>
                </div>

                {(categoryFilter !== 'ALL' || brandFilter !== 'ALL' || colorFilter !== 'ALL') && (
                  <button
                    type="button"
                    onClick={() => {
                      setCategoryFilter('ALL');
                      setBrandFilter('ALL');
                      setColorFilter('ALL');
                      setExportMessage(null);
                    }}
                    className="px-2.5 py-2 rounded-lg border border-stone-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Limpiar filtros
                  </button>
                )}
              </>
            )}

            {/* Layaway Status Filter */}
            {reportType === 'layaways' && (
              <div className="min-w-[190px] flex-1 sm:flex-initial">
                <label
                  htmlFor="report-layaway-status"
                  className="block text-[11px] font-medium text-stone-600 dark:text-zinc-400 mb-1"
                >
                  Estatus de apartado
                </label>
                <select
                  id="report-layaway-status"
                  value={layawayStatusFilter}
                  onChange={(e) => {
                    setLayawayStatusFilter(e.target.value as LayawayReportStatusFilter);
                    setExportMessage(null);
                  }}
                  className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs text-stone-900 dark:text-zinc-100"
                >
                  <option value="ALL">Todos los estatus</option>
                  <option value="activo">{EFFECTIVE_LAYAWAY_STATUS_LABELS.activo}</option>
                  <option value="liquidado">{EFFECTIVE_LAYAWAY_STATUS_LABELS.liquidado}</option>
                  <option value="entregado">{EFFECTIVE_LAYAWAY_STATUS_LABELS.entregado}</option>
                  <option value="vencido">{EFFECTIVE_LAYAWAY_STATUS_LABELS.vencido}</option>
                  <option value="cancelado">{EFFECTIVE_LAYAWAY_STATUS_LABELS.cancelado}</option>
                </select>
              </div>
            )}

            {/* Date Range Filter (General, Sales, Layaways) */}
            {showDateFilter && (
              <>
                <div className="w-40">
                  <label
                    htmlFor="report-start-date"
                    className="block text-[11px] font-medium text-stone-600 dark:text-zinc-400 mb-1"
                  >
                    Fecha inicio
                  </label>
                  <DatePickerInput
                    id="report-start-date"
                    value={startDate}
                    onChange={(val) => {
                      setHasUserChangedDates(true);
                      setStartDate(val);
                      setExportMessage(null);
                    }}
                    placeholder="Desde"
                    size="sm"
                  />
                </div>

                <div className="w-40">
                  <label
                    htmlFor="report-end-date"
                    className="block text-[11px] font-medium text-stone-600 dark:text-zinc-400 mb-1"
                  >
                    Fecha fin
                  </label>
                  <DatePickerInput
                    id="report-end-date"
                    value={endDate}
                    onChange={(val) => {
                      setHasUserChangedDates(true);
                      setEndDate(val);
                      setExportMessage(null);
                    }}
                    placeholder="Hasta"
                    size="sm"
                    align="right"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
                  <button
                    type="button"
                    onClick={() => applyDatePreset('today')}
                    className="px-2.5 py-1.5 rounded-md border border-stone-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 whitespace-nowrap cursor-pointer"
                  >
                    Hoy
                  </button>
                  <button
                    type="button"
                    onClick={() => applyDatePreset('7d')}
                    className="px-2.5 py-1.5 rounded-md border border-stone-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 whitespace-nowrap cursor-pointer"
                  >
                    7 días
                  </button>
                  <button
                    type="button"
                    onClick={() => applyDatePreset('month')}
                    className="px-2.5 py-1.5 rounded-md border border-stone-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 whitespace-nowrap cursor-pointer"
                  >
                    Este mes
                  </button>
                  <button
                    type="button"
                    onClick={() => applyDatePreset('all')}
                    className="px-2.5 py-1.5 rounded-md border border-stone-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 whitespace-nowrap cursor-pointer"
                  >
                    Todo el historial
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Report Preview & Printable Sheet */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-stone-50/40 dark:bg-zinc-950/30 report-print-scroll">
          <div className="report-print-sheet space-y-6 bg-white dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800 rounded-xl p-5 sm:p-6 print:border-0 print:rounded-none print:p-0">
            {/* Printable Report Header */}
            <div className="border-b border-stone-200 dark:border-zinc-800 pb-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div className="flex items-center gap-3">
                {branding.companyLogoUrl && (
                  <img
                    src={branding.companyLogoUrl}
                    alt={companyName}
                    referrerPolicy="no-referrer"
                    className="h-10 w-10 rounded-lg object-contain bg-white border border-stone-200 p-0.5 shrink-0"
                  />
                )}
                <div>
                  <p className="text-xs font-medium uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                    {companyName}
                  </p>
                  <h3 className="text-lg font-semibold text-stone-900 dark:text-zinc-100">
                    {reportHeadingMap[reportType]}
                  </h3>
                </div>
              </div>

              <div className="text-xs text-stone-600 dark:text-zinc-400 sm:text-right space-y-0.5 font-mono-tabular">
                <div>
                  Sucursal:{' '}
                  <span className="font-semibold text-stone-900 dark:text-zinc-100">
                    {reportData.branchScopeLabel}
                  </span>
                  {reportType === 'inventory' && (
                    <>
                      {' '}
                      · Categoría:{' '}
                      <span className="font-semibold text-stone-900 dark:text-zinc-100">
                        {reportData.categoryScopeLabel}
                      </span>{' '}
                      · Marca:{' '}
                      <span className="font-semibold text-stone-900 dark:text-zinc-100">
                        {reportData.brandScopeLabel}
                      </span>{' '}
                      · Color:{' '}
                      <span className="font-semibold text-stone-900 dark:text-zinc-100">
                        {reportData.colorScopeLabel}
                      </span>
                    </>
                  )}
                  {reportType === 'layaways' && (
                    <>
                      {' '}
                      · Estatus:{' '}
                      <span className="font-semibold text-stone-900 dark:text-zinc-100">
                        {reportData.layawayStatusScopeLabel}
                      </span>
                    </>
                  )}
                </div>
                {showDateFilter && (
                  <div>
                    Periodo:{' '}
                    <span className="font-semibold text-stone-900 dark:text-zinc-100">
                      {reportData.dateRangeLabel}
                    </span>
                  </div>
                )}
                <div>Generado: {reportData.generatedAtLabel}</div>
              </div>
            </div>

            {/* ==============================================================
                REPORT 1: GENERAL
               ============================================================== */}
            {reportType === 'general' && (
              <div className="space-y-6">
                {/* Global Executive KPIs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 report-print-avoid-break">
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3.5">
                    <p className="text-[11px] font-medium text-stone-500 dark:text-zinc-400">
                      Ingresos Netos (Ventas)
                    </p>
                    <p className="text-xl font-bold font-mono-tabular text-stone-900 dark:text-zinc-100 mt-1">
                      {formatCurrency(summary.completedSalesRevenue)}
                    </p>
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400 mt-1 font-mono-tabular">
                      {summary.completedSalesCount} completadas · {summary.cancelledSalesCount} canceladas
                    </p>
                  </div>

                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3.5">
                    <p className="text-[11px] font-medium text-stone-500 dark:text-zinc-400">
                      Ticket Promedio / Unidades
                    </p>
                    <p className="text-xl font-bold font-mono-tabular text-stone-900 dark:text-zinc-100 mt-1">
                      {formatCurrency(summary.averageTicket)}
                    </p>
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400 mt-1 font-mono-tabular">
                      {summary.completedSalesUnits.toLocaleString('es-MX')} prendas vendidas
                    </p>
                  </div>

                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3.5">
                    <p className="text-[11px] font-medium text-stone-500 dark:text-zinc-400">
                      Saldo Pendiente (Apartados)
                    </p>
                    <p className="text-xl font-bold font-mono-tabular text-amber-700 dark:text-amber-400 mt-1">
                      {formatCurrency(summary.layawaysPendingBalance)}
                    </p>
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400 mt-1 font-mono-tabular">
                      {summary.activeLayawaysCount + summary.overdueLayawaysCount} activos ·{' '}
                      {summary.liquidatedLayawaysCount} liquidados · {formatCurrency(summary.layawaysTotalPaid)} abonado
                    </p>
                  </div>

                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3.5">
                    <p className="text-[11px] font-medium text-stone-500 dark:text-zinc-400">
                      Valoración Total Inventario
                    </p>
                    <p className="text-xl font-bold font-mono-tabular text-emerald-700 dark:text-emerald-400 mt-1">
                      {formatCurrency(summary.inventoryTotalValuation)}
                    </p>
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400 mt-1 font-mono-tabular">
                      {summary.inventoryTotalUnits.toLocaleString('es-MX')} unidades · {summary.inventorySkuCount} SKUs
                    </p>
                  </div>
                </div>

                {/* Payment Method Breakdown + Layaway Status Summary */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 report-print-avoid-break">
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-semibold text-stone-900 dark:text-zinc-100">
                      Desglose de ventas por método de pago
                    </div>
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-stone-200 dark:border-zinc-800 text-stone-500 dark:text-zinc-400">
                          <th className="py-2 px-3">Método</th>
                          <th className="py-2 px-3 text-right">Ventas</th>
                          <th className="py-2 px-3 text-right">Monto</th>
                          <th className="py-2 px-3 text-right">%</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                        {summary.paymentBreakdown.map((pm) => (
                          <tr key={pm.method}>
                            <td className="py-2 px-3 font-medium text-stone-900 dark:text-zinc-100">
                              {pm.method}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular text-stone-700 dark:text-zinc-300">
                              {pm.count}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100">
                              {formatCurrency(pm.total)}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular text-stone-500 dark:text-zinc-400">
                              {pm.percentage.toFixed(1)}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-semibold text-stone-900 dark:text-zinc-100">
                      Resumen de cartera de apartados
                    </div>
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-stone-200 dark:border-zinc-800 text-stone-500 dark:text-zinc-400">
                          <th className="py-2 px-3">Estatus</th>
                          <th className="py-2 px-3 text-right">Cantidad</th>
                          <th className="py-2 px-3 text-right">Observación</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                        <tr>
                          <td className="py-2 px-3 font-medium text-amber-700 dark:text-amber-400">
                            Activos al corriente
                          </td>
                          <td className="py-2 px-3 text-right font-mono-tabular">
                            {summary.activeLayawaysCount}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-tabular text-stone-500 dark:text-zinc-400">
                            Con saldo pendiente
                          </td>
                        </tr>
                        <tr>
                          <td className="py-2 px-3 font-medium text-red-600 dark:text-red-400">
                            Vencidos (evento pasado)
                          </td>
                          <td className="py-2 px-3 text-right font-mono-tabular">
                            {summary.overdueLayawaysCount}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-tabular text-stone-500 dark:text-zinc-400">
                            Requieren seguimiento
                          </td>
                        </tr>
                        <tr>
                          <td className="py-2 px-3 font-medium text-emerald-700 dark:text-emerald-400">
                            Liquidados / Entregados
                          </td>
                          <td className="py-2 px-3 text-right font-mono-tabular">
                            {summary.liquidatedLayawaysCount + summary.deliveredLayawaysCount}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-tabular text-stone-500 dark:text-zinc-400">
                            {summary.liquidatedLayawaysCount} listos · {summary.deliveredLayawaysCount} entregados
                          </td>
                        </tr>
                        <tr>
                          <td className="py-2 px-3 font-medium text-stone-500 dark:text-zinc-400">
                            Cancelados
                          </td>
                          <td className="py-2 px-3 text-right font-mono-tabular">
                            {summary.cancelledLayawaysCount}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-tabular text-stone-500 dark:text-zinc-400">
                            Stock reintegrado
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Branch Comparison */}
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 overflow-hidden report-print-avoid-break">
                  <div className="px-4 py-2.5 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-semibold text-stone-900 dark:text-zinc-100">
                    Comparativo por sucursal
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-stone-200 dark:border-zinc-800 text-stone-500 dark:text-zinc-400">
                          <th className="py-2 px-3">Sucursal</th>
                          <th className="py-2 px-3 text-right">Stock (u.)</th>
                          <th className="py-2 px-3 text-right">Valoración Stock</th>
                          <th className="py-2 px-3 text-right">Ventas</th>
                          <th className="py-2 px-3 text-right">Ingresos Ventas</th>
                          <th className="py-2 px-3 text-right">Apartados Activos</th>
                          <th className="py-2 px-3 text-right">Saldo Pendiente</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                        {summary.branchSummary.map((b) => (
                          <tr key={b.branchId}>
                            <td className="py-2 px-3 font-medium text-stone-900 dark:text-zinc-100">
                              {b.branchName}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular">
                              {b.stockUnits.toLocaleString('es-MX')}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular">
                              {formatCurrency(b.stockValuation)}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular">
                              {b.completedSalesCount}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular font-semibold text-emerald-700 dark:text-emerald-400">
                              {formatCurrency(b.salesRevenue)}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular">
                              {b.activeLayawaysCount}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular text-amber-700 dark:text-amber-400">
                              {formatCurrency(b.layawayPendingBalance)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* General Section Detail: Sales Preview / Print */}
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 flex items-center justify-between text-xs">
                    <span className="font-semibold text-stone-900 dark:text-zinc-100">
                      Detalle de ventas del periodo ({reportData.salesRows.length})
                    </span>
                    {reportData.salesRows.length > GENERAL_SECTION_PREVIEW_LIMIT && (
                      <span className="text-[11px] text-stone-500 dark:text-zinc-400 no-print">
                        Mostrando {GENERAL_SECTION_PREVIEW_LIMIT} en vista previa (exporta/imprime para ver todas)
                      </span>
                    )}
                  </div>
                  {reportData.salesRows.length === 0 ? (
                    <p className="p-4 text-xs text-stone-500 dark:text-zinc-400 text-center">
                      Sin ventas en el filtro seleccionado.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-stone-200 dark:border-zinc-800 text-stone-500 dark:text-zinc-400">
                            <th className="py-2 px-3">Folio</th>
                            <th className="py-2 px-3">Fecha</th>
                            <th className="py-2 px-3">Sucursal</th>
                            <th className="py-2 px-3">Cliente</th>
                            <th className="py-2 px-3">Método</th>
                            <th className="py-2 px-3">Estatus</th>
                            <th className="py-2 px-3 text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                          {reportData.salesRows.map((row, idx) => (
                            <tr
                              key={row.id}
                              className={
                                idx >= GENERAL_SECTION_PREVIEW_LIMIT ? 'hidden print:table-row' : ''
                              }
                            >
                              <td className="py-2 px-3 font-mono-tabular font-semibold whitespace-nowrap">
                                {row.folio}
                              </td>
                              <td className="py-2 px-3 font-mono-tabular whitespace-nowrap">
                                {row.dateTimeLabel}
                              </td>
                              <td className="py-2 px-3">{row.branchName}</td>
                              <td className="py-2 px-3">{row.customerName}</td>
                              <td className="py-2 px-3">
                                {row.paymentMethod === 'Mixto' ? (
                                  <div>
                                    <span>Pago Mixto</span>
                                    <div className="text-[10px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                                      {[
                                        row.cashAmount > 0 ? `Ef ${formatCurrency(row.cashAmount)}` : '',
                                        row.cardAmount > 0 ? `Tj ${formatCurrency(row.cardAmount)}` : '',
                                        row.transferAmount > 0 ? `Tr ${formatCurrency(row.transferAmount)}` : '',
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </div>
                                  </div>
                                ) : (
                                  row.paymentMethod
                                )}
                              </td>
                              <td
                                className={`py-2 px-3 font-medium whitespace-nowrap ${
                                  row.status === 'cancelada'
                                    ? 'text-red-600 dark:text-red-400'
                                    : row.status === 'devuelta_parcial'
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : row.status === 'devuelta'
                                        ? 'text-stone-500 dark:text-zinc-400'
                                        : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                {row.statusLabel}
                              </td>
                              <td className="py-2 px-3 text-right font-mono-tabular font-semibold whitespace-nowrap">
                                {formatCurrency(row.total)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* General Section Detail: Layaways Preview / Print */}
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 flex items-center justify-between text-xs">
                    <span className="font-semibold text-stone-900 dark:text-zinc-100">
                      Detalle de apartados del periodo ({reportData.layawayRows.length})
                    </span>
                    {reportData.layawayRows.length > GENERAL_SECTION_PREVIEW_LIMIT && (
                      <span className="text-[11px] text-stone-500 dark:text-zinc-400 no-print">
                        Mostrando {GENERAL_SECTION_PREVIEW_LIMIT} en vista previa (exporta/imprime para ver todos)
                      </span>
                    )}
                  </div>
                  {reportData.layawayRows.length === 0 ? (
                    <p className="p-4 text-xs text-stone-500 dark:text-zinc-400 text-center">
                      Sin apartados en el filtro seleccionado.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-stone-200 dark:border-zinc-800 text-stone-500 dark:text-zinc-400">
                            <th className="py-2 px-3">Folio</th>
                            <th className="py-2 px-3">Cliente</th>
                            <th className="py-2 px-3">Sucursal</th>
                            <th className="py-2 px-3 text-right">Total</th>
                            <th className="py-2 px-3 text-right">Abonado</th>
                            <th className="py-2 px-3 text-right">Saldo</th>
                            <th className="py-2 px-3">Estatus</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                          {reportData.layawayRows.map((row, idx) => (
                            <tr
                              key={row.id}
                              className={
                                idx >= GENERAL_SECTION_PREVIEW_LIMIT ? 'hidden print:table-row' : ''
                              }
                            >
                              <td className="py-2 px-3 font-mono-tabular font-semibold whitespace-nowrap">
                                {row.folio}
                              </td>
                              <td className="py-2 px-3">{row.customerName}</td>
                              <td className="py-2 px-3">{row.branchName}</td>
                              <td className="py-2 px-3 text-right font-mono-tabular">
                                {formatCurrency(row.total)}
                              </td>
                              <td className="py-2 px-3 text-right font-mono-tabular text-emerald-700 dark:text-emerald-400">
                                {formatCurrency(row.totalPaid)}
                              </td>
                              <td className="py-2 px-3 text-right font-mono-tabular font-semibold text-amber-700 dark:text-amber-400">
                                {formatCurrency(row.remainingBalance)}
                              </td>
                              <td className="py-2 px-3 font-medium">{row.statusLabel}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* General Section Detail: Brand Stock Summary */}
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 overflow-hidden report-print-avoid-break">
                  <div className="px-4 py-2.5 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 flex items-center justify-between text-xs">
                    <span className="font-semibold text-stone-900 dark:text-zinc-100">
                      Resumen de inventario por marca ({reportData.brandSummaryRows.length})
                    </span>
                    <span className="text-[11px] text-stone-500 dark:text-zinc-400 no-print">
                      El libro Excel incluye hoja completa de Inventario
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-stone-200 dark:border-zinc-800 text-stone-500 dark:text-zinc-400">
                          <th className="py-2 px-3">Marca</th>
                          <th className="py-2 px-3 text-right">SKUs</th>
                          <th className="py-2 px-3 text-right">Unidades en stock</th>
                          <th className="py-2 px-3 text-right">Valoración</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                        {reportData.brandSummaryRows.map((b) => (
                          <tr key={b.marca}>
                            <td className="py-2 px-3 font-medium text-stone-900 dark:text-zinc-100">
                              {b.marca}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular">{b.skuCount}</td>
                            <td className="py-2 px-3 text-right font-mono-tabular">
                              {b.totalUnits.toLocaleString('es-MX')}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular font-semibold">
                              {formatCurrency(b.valuation)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* ==============================================================
                REPORT 2: PRODUCTOS EN TIENDA (INVENTARIO)
               ============================================================== */}
            {reportType === 'inventory' && (
              <div className="space-y-5">
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 report-print-avoid-break">
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400">SKUs listados</p>
                    <p className="text-lg font-bold font-mono-tabular mt-0.5">
                      {summary.inventorySkuCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400">Con existencia</p>
                    <p className="text-lg font-bold font-mono-tabular mt-0.5">
                      {summary.inventoryWithStockCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400">Total unidades</p>
                    <p className="text-lg font-bold font-mono-tabular mt-0.5">
                      {summary.inventoryTotalUnits.toLocaleString('es-MX')}
                    </p>
                  </div>
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400">Valoración total</p>
                    <p className="text-lg font-bold font-mono-tabular text-emerald-700 dark:text-emerald-400 mt-0.5">
                      {formatCurrency(summary.inventoryTotalValuation)}
                    </p>
                  </div>
                </div>

                {/* Brand Grouping Summary */}
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 overflow-hidden report-print-avoid-break">
                  <div className="px-4 py-2.5 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-xs font-semibold text-stone-900 dark:text-zinc-100">
                    Existencias agrupadas por marca ({reportData.brandSummaryRows.length})
                  </div>
                  {reportData.brandSummaryRows.length === 0 ? (
                    <p className="p-4 text-xs text-stone-500 dark:text-zinc-400 text-center">
                      No hay marcas coincidentes con el filtro.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-stone-200 dark:border-zinc-800 text-stone-500 dark:text-zinc-400">
                            <th className="py-2 px-3">Marca</th>
                            <th className="py-2 px-3 text-right">SKUs</th>
                            <th className="py-2 px-3 text-right">Unidades en stock</th>
                            <th className="py-2 px-3 text-right">Valoración</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                          {reportData.brandSummaryRows.map((b) => (
                            <tr key={b.marca}>
                              <td className="py-2 px-3 font-medium text-stone-900 dark:text-zinc-100">
                                {b.marca}
                              </td>
                              <td className="py-2 px-3 text-right font-mono-tabular">{b.skuCount}</td>
                              <td className="py-2 px-3 text-right font-mono-tabular font-semibold">
                                {b.totalUnits.toLocaleString('es-MX')}
                              </td>
                              <td className="py-2 px-3 text-right font-mono-tabular font-semibold">
                                {formatCurrency(b.valuation)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Detailed Inventory Table */}
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 flex items-center justify-between text-xs">
                    <span className="font-semibold text-stone-900 dark:text-zinc-100">
                      Listado detallado de productos ({reportData.inventoryRows.length})
                    </span>
                    {reportData.inventoryRows.length > PREVIEW_ROW_LIMIT && (
                      <span className="text-[11px] text-stone-500 dark:text-zinc-400 no-print">
                        Vista previa: primeros {PREVIEW_ROW_LIMIT} de {reportData.inventoryRows.length} (Excel/PDF incluye todos)
                      </span>
                    )}
                  </div>
                  {reportData.inventoryRows.length === 0 ? (
                    <p className="p-6 text-xs text-stone-500 dark:text-zinc-400 text-center">
                      No se encontraron productos con los filtros seleccionados.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-stone-200 dark:border-zinc-800 text-stone-500 dark:text-zinc-400">
                            <th className="py-2 px-3 whitespace-nowrap">SKU</th>
                            <th className="py-2 px-3">Nombre</th>
                            <th className="py-2 px-3">Categoría</th>
                            <th className="py-2 px-3">Marca</th>
                            <th className="py-2 px-3">Talla</th>
                            <th className="py-2 px-3">Color</th>
                            <th className="py-2 px-3 text-right whitespace-nowrap">Precio</th>
                            {showAllBranchesColumns ? (
                              <>
                                {branches.map((b) => (
                                  <th key={b.id} className="py-2 px-2.5 text-right whitespace-nowrap">
                                    {b.name}
                                  </th>
                                ))}
                                <th className="py-2 px-3 text-right whitespace-nowrap">Total</th>
                              </>
                            ) : (
                              <th className="py-2 px-3 text-right whitespace-nowrap">Stock</th>
                            )}
                            <th className="py-2 px-3 text-right whitespace-nowrap">Valoración</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                          {reportData.inventoryRows.map((row, idx) => (
                            <tr
                              key={row.id}
                              className={idx >= PREVIEW_ROW_LIMIT ? 'hidden print:table-row' : ''}
                            >
                              <td className="py-2 px-3 font-mono-tabular font-semibold whitespace-nowrap">
                                {row.sku}
                              </td>
                              <td className="py-2 px-3 font-medium text-stone-900 dark:text-zinc-100">
                                {row.name}
                              </td>
                              <td className="py-2 px-3 text-stone-600 dark:text-zinc-400">
                                {row.category}
                              </td>
                              <td className="py-2 px-3 text-stone-700 dark:text-zinc-300">
                                {row.marca}
                              </td>
                              <td className="py-2 px-3 font-mono-tabular">{row.size}</td>
                              <td className="py-2 px-3">{row.color}</td>
                              <td className="py-2 px-3 text-right font-mono-tabular whitespace-nowrap">
                                {formatCurrency(row.price)}
                              </td>
                              {showAllBranchesColumns ? (
                                <>
                                  {branches.map((b) => (
                                    <td key={b.id} className="py-2 px-2.5 text-right font-mono-tabular">
                                      {row.branchStocks[b.id] || 0}
                                    </td>
                                  ))}
                                  <td className="py-2 px-3 text-right font-mono-tabular font-semibold">
                                    {row.totalStock}
                                  </td>
                                </>
                              ) : (
                                <td className="py-2 px-3 text-right font-mono-tabular font-semibold">
                                  {row.totalStock}
                                </td>
                              )}
                              <td className="py-2 px-3 text-right font-mono-tabular font-semibold whitespace-nowrap">
                                {formatCurrency(row.valuation)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ==============================================================
                REPORT 3: VENTAS HECHAS
               ============================================================== */}
            {reportType === 'sales' && (
              <div className="space-y-5">
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 report-print-avoid-break">
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400">Ventas completadas</p>
                    <p className="text-lg font-bold font-mono-tabular mt-0.5">
                      {summary.completedSalesCount}
                    </p>
                    <p className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                      {summary.completedSalesUnits} prendas vendidas
                    </p>
                  </div>
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400">Ingresos netos</p>
                    <p className="text-lg font-bold font-mono-tabular text-emerald-700 dark:text-emerald-400 mt-0.5">
                      {formatCurrency(summary.completedSalesRevenue)}
                    </p>
                    <p className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                      Ticket prom: {formatCurrency(summary.averageTicket)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400">Por método de pago</p>
                    <div className="mt-1 space-y-0.5 text-[11px] font-mono-tabular">
                      {summary.paymentBreakdown.map((pm) => (
                        <div key={pm.method} className="flex justify-between gap-2">
                          <span className="text-stone-600 dark:text-zinc-400">{pm.method}:</span>
                          <span className="font-semibold text-stone-900 dark:text-zinc-100">
                            {formatCurrency(pm.total)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400">Canceladas</p>
                    <p className="text-lg font-bold font-mono-tabular text-red-600 dark:text-red-400 mt-0.5">
                      {summary.cancelledSalesCount}
                    </p>
                    <p className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                      {formatCurrency(summary.cancelledSalesAmount)}
                    </p>
                  </div>
                </div>

                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 flex items-center justify-between text-xs">
                    <span className="font-semibold text-stone-900 dark:text-zinc-100">
                      Detalle de ventas ({reportData.salesRows.length})
                    </span>
                    {reportData.salesRows.length > PREVIEW_ROW_LIMIT && (
                      <span className="text-[11px] text-stone-500 dark:text-zinc-400 no-print">
                        Vista previa: primeras {PREVIEW_ROW_LIMIT} de {reportData.salesRows.length} (Excel/PDF incluye todas)
                      </span>
                    )}
                  </div>
                  {reportData.salesRows.length === 0 ? (
                    <p className="p-6 text-xs text-stone-500 dark:text-zinc-400 text-center">
                      No hay ventas registradas para este rango de fechas y sucursal.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-stone-200 dark:border-zinc-800 text-stone-500 dark:text-zinc-400">
                            <th className="py-2 px-3 whitespace-nowrap">Folio</th>
                            <th className="py-2 px-3 whitespace-nowrap">Fecha / Hora</th>
                            <th className="py-2 px-3">Sucursal</th>
                            <th className="py-2 px-3">Cajero</th>
                            <th className="py-2 px-3">Cliente</th>
                            <th className="py-2 px-3">Artículos</th>
                            <th className="py-2 px-3">Método</th>
                            <th className="py-2 px-3 text-right whitespace-nowrap">Descuento</th>
                            <th className="py-2 px-3">Estatus</th>
                            <th className="py-2 px-3 text-right whitespace-nowrap">Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                          {reportData.salesRows.map((row, idx) => (
                            <tr
                              key={row.id}
                              className={idx >= PREVIEW_ROW_LIMIT ? 'hidden print:table-row' : ''}
                            >
                              <td className="py-2 px-3 font-mono-tabular font-semibold whitespace-nowrap">
                                {row.folio}
                              </td>
                              <td className="py-2 px-3 font-mono-tabular whitespace-nowrap">
                                {row.dateTimeLabel}
                              </td>
                              <td className="py-2 px-3">{row.branchName}</td>
                              <td className="py-2 px-3">{row.sellerName}</td>
                              <td className="py-2 px-3">{row.customerName}</td>
                              <td className="py-2 px-3 max-w-xs">{row.itemsSummary}</td>
                              <td className="py-2 px-3">
                                {row.paymentMethod === 'Mixto' ? (
                                  <div>
                                    <span>Pago Mixto</span>
                                    <div className="text-[10px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                                      {[
                                        row.cashAmount > 0 ? `Ef ${formatCurrency(row.cashAmount)}` : '',
                                        row.cardAmount > 0 ? `Tj ${formatCurrency(row.cardAmount)}` : '',
                                        row.transferAmount > 0 ? `Tr ${formatCurrency(row.transferAmount)}` : '',
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </div>
                                  </div>
                                ) : (
                                  row.paymentMethod
                                )}
                              </td>
                              <td className="py-2 px-3 text-right font-mono-tabular whitespace-nowrap">
                                {row.discountAmount > 0 ? formatCurrency(row.discountAmount) : '—'}
                              </td>
                              <td
                                className={`py-2 px-3 font-medium whitespace-nowrap ${
                                  row.status === 'cancelada'
                                    ? 'text-red-600 dark:text-red-400'
                                    : row.status === 'devuelta_parcial'
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : row.status === 'devuelta'
                                        ? 'text-stone-500 dark:text-zinc-400'
                                        : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                {row.statusLabel}
                              </td>
                              <td className="py-2 px-3 text-right font-mono-tabular font-semibold whitespace-nowrap">
                                {formatCurrency(row.total)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ==============================================================
                REPORT 4: APARTADOS HECHOS
               ============================================================== */}
            {reportType === 'layaways' && (
              <div className="space-y-5">
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 report-print-avoid-break">
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400">Apartados filtrados</p>
                    <p className="text-lg font-bold font-mono-tabular mt-0.5">
                      {summary.layawaysTotalCount}
                    </p>
                    <p className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                      {summary.activeLayawaysCount} activos · {summary.overdueLayawaysCount} vencidos
                    </p>
                  </div>
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400">Liquidados / Entregados</p>
                    <p className="text-lg font-bold font-mono-tabular text-emerald-700 dark:text-emerald-400 mt-0.5">
                      {summary.liquidatedLayawaysCount + summary.deliveredLayawaysCount}
                    </p>
                    <p className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                      {summary.liquidatedLayawaysCount} liquidados · {summary.cancelledLayawaysCount} cancelados
                    </p>
                  </div>
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400">Total abonado</p>
                    <p className="text-lg font-bold font-mono-tabular text-emerald-700 dark:text-emerald-400 mt-0.5">
                      {formatCurrency(summary.layawaysTotalPaid)}
                    </p>
                    <p className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                      De {formatCurrency(summary.layawaysTotalAmount)} apartados
                    </p>
                  </div>
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                    <p className="text-[11px] text-stone-500 dark:text-zinc-400">Saldo pendiente</p>
                    <p className="text-lg font-bold font-mono-tabular text-amber-700 dark:text-amber-400 mt-0.5">
                      {formatCurrency(summary.layawaysPendingBalance)}
                    </p>
                    <p className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                      Por liquidar
                    </p>
                  </div>
                </div>

                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 flex items-center justify-between text-xs">
                    <span className="font-semibold text-stone-900 dark:text-zinc-100">
                      Detalle de apartados ({reportData.layawayRows.length})
                    </span>
                    {reportData.layawayRows.length > PREVIEW_ROW_LIMIT && (
                      <span className="text-[11px] text-stone-500 dark:text-zinc-400 no-print">
                        Vista previa: primeros {PREVIEW_ROW_LIMIT} de {reportData.layawayRows.length} (Excel/PDF incluye todos)
                      </span>
                    )}
                  </div>
                  {reportData.layawayRows.length === 0 ? (
                    <p className="p-6 text-xs text-stone-500 dark:text-zinc-400 text-center">
                      No hay apartados coincidentes con los filtros seleccionados.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-stone-200 dark:border-zinc-800 text-stone-500 dark:text-zinc-400">
                            <th className="py-2 px-3 whitespace-nowrap">Folio</th>
                            <th className="py-2 px-3 whitespace-nowrap">Fecha</th>
                            <th className="py-2 px-3">Sucursal</th>
                            <th className="py-2 px-3">Cliente</th>
                            <th className="py-2 px-3">Artículos</th>
                            <th className="py-2 px-3 text-right whitespace-nowrap">Total</th>
                            <th className="py-2 px-3 text-right whitespace-nowrap">Abonado</th>
                            <th className="py-2 px-3 text-right whitespace-nowrap">Saldo</th>
                            <th className="py-2 px-3 whitespace-nowrap">Fecha límite</th>
                            <th className="py-2 px-3 whitespace-nowrap">Estatus</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                          {reportData.layawayRows.map((row, idx) => (
                            <tr
                              key={row.id}
                              className={idx >= PREVIEW_ROW_LIMIT ? 'hidden print:table-row' : ''}
                            >
                              <td className="py-2 px-3 font-mono-tabular font-semibold whitespace-nowrap">
                                {row.folio}
                              </td>
                              <td className="py-2 px-3 font-mono-tabular whitespace-nowrap">
                                {row.dateTimeLabel}
                              </td>
                              <td className="py-2 px-3">{row.branchName}</td>
                              <td className="py-2 px-3">
                                <div className="font-medium text-stone-900 dark:text-zinc-100">
                                  {row.customerName}
                                </div>
                                <div className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
                                  {row.customerPhone}
                                </div>
                              </td>
                              <td className="py-2 px-3 max-w-xs">{row.itemsSummary}</td>
                              <td className="py-2 px-3 text-right font-mono-tabular whitespace-nowrap">
                                {formatCurrency(row.total)}
                              </td>
                              <td className="py-2 px-3 text-right font-mono-tabular text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                                {formatCurrency(row.totalPaid)}
                              </td>
                              <td className="py-2 px-3 text-right font-mono-tabular font-semibold text-amber-700 dark:text-amber-400 whitespace-nowrap">
                                {formatCurrency(row.remainingBalance)}
                              </td>
                              <td className="py-2 px-3 font-mono-tabular whitespace-nowrap">
                                {row.dueDateLabel}
                              </td>
                              <td
                                className={`py-2 px-3 font-medium whitespace-nowrap ${
                                  row.effectiveStatus === 'vencido' ||
                                  row.effectiveStatus === 'cancelado'
                                    ? 'text-red-600 dark:text-red-400'
                                    : row.effectiveStatus === 'liquidado'
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : row.effectiveStatus === 'activo'
                                        ? 'text-amber-700 dark:text-amber-400'
                                        : 'text-stone-600 dark:text-zinc-300'
                                }`}
                              >
                                {row.statusLabel}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer Action Bar (Hidden on Print) */}
        <div className="px-6 py-4 border-t border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 no-print">
          <div className="flex items-center gap-2 text-xs text-stone-600 dark:text-zinc-400 min-w-0">
            {exportMessage ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium truncate">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span className="truncate">{exportMessage}</span>
              </span>
            ) : (
              <span className="font-mono-tabular">{activeRecordCountLabel}</span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Cerrar
            </button>

            <button
              type="button"
              onClick={handlePrintPdf}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-800 dark:text-zinc-100 hover:bg-stone-50 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>Imprimir / Guardar PDF</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadExcel}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>Descargar Excel (.xlsx)</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

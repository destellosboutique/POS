import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Download,
  Eye,
  FileSpreadsheet,
  History,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { inventoryService } from '../services/dataProvider';
import { useAuth } from '../context/AuthContext';
import { useHardware } from '../context/HardwareContext';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { playScanErrorBeep, playScanSuccessBeep } from '../lib/sound';
import { formatDateTime, toMillis, truncateStr } from '../lib/utils';
import type {
  BranchId,
  InventoryAudit,
  InventoryAuditItem,
  Product,
} from '../types/boutique';

const AUDIT_PAGE_SIZE = 50;

interface AuditsViewProps {
  products: Product[];
  loadingProducts: boolean;
}

function exportAuditToExcel(audit: InventoryAudit) {
  const wb = XLSX.utils.book_new();
  const diffNet = audit.totalCountedUnits - audit.totalSystemUnits;

  const summaryRows = [
    ['ACTA DE AUDITORÍA FÍSICA DE INVENTARIO'],
    ['Folio', audit.folio],
    ['Fecha y Hora', formatDateTime(audit.createdAt)],
    ['Sucursal', audit.branchName],
    ['Filtro de Categoría', audit.categoryFilter || 'Todas'],
    ['Filtro de Marca', audit.brandFilter || 'Todas'],
    ['Responsable', audit.auditedByName],
    ['Usuario', audit.auditedByUsuario || '—'],
    [
      'Modalidad',
      audit.appliedAdjustment
        ? 'Auditoría con ajuste aplicado al inventario'
        : 'Auditoría de solo registro (sin modificar stock)',
    ],
    ['Observaciones', audit.notes || 'Sin observaciones'],
    [],
    ['RESUMEN DE CONTEO'],
    ['Total SKUs auditados', audit.totalProducts],
    ['Unidades en sistema', audit.totalSystemUnits],
    ['Unidades contadas físicamente', audit.totalCountedUnits],
    ['Diferencia neta (Físico - Sistema)', diffNet],
    ['SKUs con discrepancia', audit.discrepancyCount],
  ];

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 36 }, { wch: 48 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Resumen Acta');

  const detailHeader = [
    'SKU',
    'Producto',
    'Categoría',
    'Marca',
    'Talla',
    'Color',
    'Stock Sistema',
    'Conteo Físico',
    'Diferencia',
    'Resultado',
  ];

  const detailRows = (audit.items || []).map((item) => [
    item.sku,
    item.name,
    item.category || '—',
    item.brand || '—',
    item.size || '—',
    item.color || '—',
    item.systemQty,
    item.countedQty,
    item.difference,
    item.difference === 0 ? 'Exacto' : item.difference < 0 ? 'Faltante' : 'Sobrante',
  ]);

  const wsDetail = XLSX.utils.aoa_to_sheet([detailHeader, ...detailRows]);
  wsDetail['!cols'] = [
    { wch: 18 },
    { wch: 36 },
    { wch: 18 },
    { wch: 18 },
    { wch: 10 },
    { wch: 16 },
    { wch: 14 },
    { wch: 14 },
    { wch: 12 },
    { wch: 12 },
  ];
  XLSX.utils.book_append_sheet(wb, wsDetail, 'Detalle Conteo');

  const safeFolio = audit.folio.replace(/[^a-zA-Z0-9_-]+/g, '_');
  XLSX.writeFile(wb, `Auditoria_${safeFolio}.xlsx`);
}

export function AuditsView({ products, loadingProducts }: AuditsViewProps) {
  const {
    profile,
    branches,
    branchIds,
    categories,
    operatingScope,
    hasPermission,
    getBranchName,
  } = useAuth();
  const { hardware } = useHardware();

  const isAdmin = profile?.rol === 'admin';
  const fallbackBranch = branchIds[0] || 'branch_1';
  const defaultBranchId =
    operatingScope !== 'general' && branchIds.includes(operatingScope)
      ? operatingScope
      : profile?.sucursalAsignada || fallbackBranch;

  const [selectedBranchId, setSelectedBranchId] = useState<BranchId>(defaultBranchId);
  const [categoryFilter, setCategoryFilter] = useState<string>('Todas');
  const [brandFilter, setBrandFilter] = useState<string>('Todas');
  const [search, setSearch] = useState('');
  const [onlyDiscrepancies, setOnlyDiscrepancies] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [scanInput, setScanInput] = useState('');
  const [notes, setNotes] = useState('');

  const [countsByProductId, setCountsByProductId] = useState<Record<string, number>>({});
  const [highlightedProductId, setHighlightedProductId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const [saving, setSaving] = useState(false);
  const [confirmAdjustOpen, setConfirmAdjustOpen] = useState(false);
  const [lastSavedAudit, setLastSavedAudit] = useState<InventoryAudit | null>(null);

  const [audits, setAudits] = useState<InventoryAudit[]>([]);
  const [loadingAudits, setLoadingAudits] = useState(true);
  const [detailAudit, setDetailAudit] = useState<InventoryAudit | null>(null);
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);

  const scanInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isAdmin && operatingScope !== 'general' && branchIds.includes(operatingScope)) {
      setSelectedBranchId(operatingScope);
    }
  }, [isAdmin, operatingScope, branchIds]);

  const activeBranch: BranchId = isAdmin
    ? branchIds.includes(selectedBranchId)
      ? selectedBranchId
      : fallbackBranch
    : profile?.sucursalAsignada || fallbackBranch;

  const canApplyAdjustment =
    isAdmin || (hasPermission('restockInventory') && hasPermission('discardStock'));

  const activeProducts = useMemo(
    () => products.filter((p) => p.active !== false),
    [products]
  );

  const availableBrands = useMemo(() => {
    const brandSet = new Set<string>();
    for (const p of activeProducts) {
      const b = (p.marca || '').trim();
      if (b) brandSet.add(b);
    }
    return Array.from(brandSet).sort((a, b) =>
      a.localeCompare(b, 'es', { sensitivity: 'base' })
    );
  }, [activeProducts]);

  useEffect(() => {
    if (categoryFilter !== 'Todas' && !categories.includes(categoryFilter)) {
      setCategoryFilter('Todas');
    }
  }, [categories, categoryFilter]);

  useEffect(() => {
    if (brandFilter !== 'Todas' && !availableBrands.includes(brandFilter)) {
      setBrandFilter('Todas');
    }
  }, [availableBrands, brandFilter]);

  useEffect(() => {
    if (!profile || !isAdmin) {
      setAudits([]);
      setLoadingAudits(false);
      return;
    }
    setLoadingAudits(true);
    const unsub = inventoryService.subscribeInventoryAudits(
      isAdmin ? { limitCount: 100 } : { branchId: profile.sucursalAsignada, limitCount: 100 },
      (list) => {
        const sorted = [...list].sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
        setAudits(sorted);
        setLoadingAudits(false);
      },
      (err) => {
        console.error(err);
        setLoadingAudits(false);
      }
    );
    return () => unsub();
  }, [profile?.id, profile?.sucursalAsignada, isAdmin]);

  const auditScopeProducts = useMemo(() => {
    return activeProducts
      .filter((p) => {
        const matchesCat = categoryFilter === 'Todas' || p.category === categoryFilter;
        if (!matchesCat) return false;
        const matchesBrand = brandFilter === 'Todas' || (p.marca || '').trim() === brandFilter;
        if (!matchesBrand) return false;
        return true;
      })
      .sort((a, b) => a.sku.localeCompare(b.sku, 'es', { sensitivity: 'base' }));
  }, [activeProducts, categoryFilter, brandFilter]);

  const auditScopeRows = useMemo(() => {
    return auditScopeProducts.map((p) => {
      const systemQty = Math.max(0, Math.floor(Number(p.stock?.[activeBranch]) || 0));
      const countedQty = Math.max(0, Math.floor(Number(countsByProductId[p.id]) || 0));
      const difference = countedQty - systemQty;
      return {
        product: p,
        systemQty,
        countedQty,
        difference,
      };
    });
  }, [auditScopeProducts, activeBranch, countsByProductId]);

  const auditKpis = useMemo(() => {
    let totalSystemUnits = 0;
    let totalCountedUnits = 0;
    let discrepancyCount = 0;
    let missingCount = 0;
    let surplusCount = 0;
    let exactCount = 0;

    for (const row of auditScopeRows) {
      totalSystemUnits += row.systemQty;
      totalCountedUnits += row.countedQty;
      if (row.difference === 0) {
        exactCount += 1;
      } else {
        discrepancyCount += 1;
        if (row.difference < 0) missingCount += 1;
        else surplusCount += 1;
      }
    }

    return {
      totalProducts: auditScopeRows.length,
      totalSystemUnits,
      totalCountedUnits,
      netDifference: totalCountedUnits - totalSystemUnits,
      discrepancyCount,
      missingCount,
      surplusCount,
      exactCount,
    };
  }, [auditScopeRows]);

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return auditScopeRows.filter(({ product: p, difference }) => {
      if (onlyDiscrepancies && difference === 0) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.barcodeSKU || '').toLowerCase().includes(q) ||
        (p.codigoActual || '').toLowerCase().includes(q) ||
        (p.marca || '').toLowerCase().includes(q) ||
        p.color.toLowerCase().includes(q) ||
        p.size.toLowerCase().includes(q)
      );
    });
  }, [auditScopeRows, search, onlyDiscrepancies]);

  useEffect(() => {
    setCurrentPage(1);
  }, [search, categoryFilter, brandFilter, onlyDiscrepancies, activeBranch]);

  const totalPages = Math.max(1, Math.ceil(visibleRows.length / AUDIT_PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const pageStartIdx = (safePage - 1) * AUDIT_PAGE_SIZE;
  const pageEndIdx = Math.min(visibleRows.length, pageStartIdx + AUDIT_PAGE_SIZE);
  const paginatedVisibleRows = useMemo(
    () => visibleRows.slice(pageStartIdx, pageEndIdx),
    [visibleRows, pageStartIdx, pageEndIdx]
  );

  const scopedHistoryAudits = useMemo(() => {
    return audits.filter((a) => {
      if (isAdmin && operatingScope !== 'general' && a.branchId !== operatingScope) {
        return false;
      }
      if (!isAdmin && a.branchId !== activeBranch) return false;
      return true;
    });
  }, [audits, isAdmin, operatingScope, activeBranch]);

  const showToast = (type: 'success' | 'error', text: string) => {
    setFeedback({ type, text });
    setTimeout(() => {
      setFeedback((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const setProductCount = (productId: string, nextVal: number) => {
    const clean = Math.max(0, Math.floor(Number.isFinite(nextVal) ? nextVal : 0));
    setCountsByProductId((prev) => ({
      ...prev,
      [productId]: clean,
    }));
  };

  const handleBarcodeMatch = (rawCode: string) => {
    const code = rawCode.trim();
    if (!code) return;
    const normalized = code.replace(/\s+/g, '').toLowerCase();
    const match = products.find(
      (p) =>
        (p.barcodeSKU || '').trim().replace(/\s+/g, '').toLowerCase() === normalized ||
        p.sku.trim().replace(/\s+/g, '').toLowerCase() === normalized ||
        (p.codigoActual || '').trim().replace(/\s+/g, '').toLowerCase() === normalized
    );

    if (!match) {
      playScanErrorBeep();
      showToast('error', `Código "${code}" no encontrado en el catálogo.`);
      return;
    }

    if (match.active === false) {
      playScanErrorBeep();
      showToast(
        'error',
        `"${match.name}" (${match.sku}) está archivado / descontinuado y no participa en auditorías activas.`
      );
      return;
    }

    const inScope = auditScopeProducts.some((p) => p.id === match.id);
    if (!inScope) {
      playScanErrorBeep();
      showToast(
        'error',
        `"${match.name}" (${match.sku}) está fuera de los filtros actuales (${categoryFilter} / ${brandFilter}).`
      );
      return;
    }

    const nextCount = Math.floor(Number(countsByProductId[match.id]) || 0) + 1;
    const sysQty = Math.max(0, Math.floor(Number(match.stock?.[activeBranch]) || 0));

    setCountsByProductId((prev) => ({
      ...prev,
      [match.id]: nextCount,
    }));

    const q = search.trim().toLowerCase();
    const nextVisibleRows = auditScopeRows.filter(({ product: p, systemQty, countedQty }) => {
      const effectiveCount = p.id === match.id ? nextCount : countedQty;
      if (onlyDiscrepancies && effectiveCount - systemQty === 0) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.barcodeSKU || '').toLowerCase().includes(q) ||
        (p.codigoActual || '').toLowerCase().includes(q) ||
        (p.marca || '').toLowerCase().includes(q) ||
        p.color.toLowerCase().includes(q) ||
        p.size.toLowerCase().includes(q)
      );
    });
    const matchedIdx = nextVisibleRows.findIndex((r) => r.product.id === match.id);
    if (matchedIdx >= 0) {
      setCurrentPage(Math.floor(matchedIdx / AUDIT_PAGE_SIZE) + 1);
    }

    playScanSuccessBeep();
    setHighlightedProductId(match.id);
    setTimeout(() => {
      setHighlightedProductId((prev) => (prev === match.id ? null : prev));
    }, 3000);

    showToast(
      'success',
      `+1 contado: ${match.name} (${match.sku}) · Físico: ${nextCount} / Sistema: ${sysQty}`
    );
  };

  useBarcodeScanner({
    enabled:
      hardware.globalScannerEnabled &&
      !detailAudit &&
      !confirmAdjustOpen &&
      !saving &&
      !loadingDetailId,
    onScan: handleBarcodeMatch,
  });

  const handleManualScanKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = scanInput.trim();
    if (!code) return;
    handleBarcodeMatch(code);
    setScanInput('');
    scanInputRef.current?.focus();
  };

  const handleMatchSystemCounts = () => {
    const next: Record<string, number> = { ...countsByProductId };
    for (const row of auditScopeRows) {
      next[row.product.id] = row.systemQty;
    }
    setCountsByProductId(next);
    showToast(
      'success',
      `Conteo físico igualado al stock del sistema para ${auditScopeRows.length} SKU(s). Ajusta manualmente solo las diferencias.`
    );
  };

  const handleResetCounts = () => {
    setCountsByProductId((prev) => {
      const next = { ...prev };
      for (const row of auditScopeRows) {
        delete next[row.product.id];
      }
      return next;
    });
    showToast('success', 'Conteos físicos reiniciados a 0.');
  };

  const executeSaveAudit = async (appliedAdjustment: boolean) => {
    if (!profile) return;
    if (auditScopeRows.length === 0) {
      showToast('error', 'No hay productos dentro de los filtros seleccionados para auditar.');
      return;
    }
    if (auditScopeRows.length > 2500) {
      showToast(
        'error',
        'El alcance actual supera 2,500 SKUs. Filtra por categoría o marca para auditar por bloques.'
      );
      return;
    }
    if (appliedAdjustment && !canApplyAdjustment) {
      showToast(
        'error',
        'Tu cuenta no tiene permisos de entrada y descarte para modificar el stock del inventario.'
      );
      return;
    }

    setSaving(true);
    setConfirmAdjustOpen(false);
    try {
      const auditItems: InventoryAuditItem[] = auditScopeRows.map((row) => ({
        productId: row.product.id,
        sku: row.product.sku,
        name: row.product.name,
        category: row.product.category,
        brand: row.product.marca || '',
        size: row.product.size,
        color: row.product.color,
        systemQty: row.systemQty,
        countedQty: row.countedQty,
        difference: row.difference,
      }));

      const created = await inventoryService.createInventoryAudit(
        {
          branchId: activeBranch,
          branchName: getBranchName(activeBranch),
          categoryFilter,
          brandFilter,
          appliedAdjustment,
          notes: truncateStr(notes.trim(), 500),
          items: auditItems,
        },
        {
          id: profile.id,
          nombreCompleto: profile.nombreCompleto,
          usuario: profile.usuario,
          sucursalAsignada: profile.sucursalAsignada,
        }
      );

      setLastSavedAudit(created);
      setNotes('');
      setCountsByProductId({});
      showToast(
        'success',
        appliedAdjustment
          ? `Auditoría ${created.folio} guardada y stock ajustado en ${created.branchName}.`
          : `Auditoría ${created.folio} guardada como registro sin modificar existencias.`
      );
    } catch (err) {
      showToast(
        'error',
        err instanceof Error ? err.message : 'No se pudo guardar la auditoría de inventario.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleOpenDetail = async (audit: InventoryAudit) => {
    if (audit.items && audit.items.length > 0) {
      setDetailAudit(audit);
      return;
    }
    setLoadingDetailId(audit.id);
    try {
      const full = await inventoryService.getInventoryAuditById(audit.id);
      if (!full) {
        showToast('error', 'No se encontró el detalle del acta seleccionada.');
        return;
      }
      setDetailAudit(full);
    } catch (err) {
      showToast(
        'error',
        err instanceof Error ? err.message : 'No se pudo cargar el detalle de la auditoría.'
      );
    } finally {
      setLoadingDetailId(null);
    }
  };

  const handleExportAudit = async (audit: InventoryAudit) => {
    if (audit.items && audit.items.length > 0) {
      exportAuditToExcel(audit);
      return;
    }
    setExportingId(audit.id);
    try {
      const full = await inventoryService.getInventoryAuditById(audit.id);
      if (!full) {
        showToast('error', 'No se pudo recuperar el detalle para exportar a Excel.');
        return;
      }
      exportAuditToExcel(full);
    } catch (err) {
      showToast(
        'error',
        err instanceof Error ? err.message : 'No se pudo exportar el acta a Excel.'
      );
    } finally {
      setExportingId(null);
    }
  };

  if (!profile) return null;

  if (!isAdmin) {
    return (
      <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-white dark:bg-zinc-900 p-8 text-center max-w-lg mx-auto my-8 space-y-3">
        <div className="mx-auto w-12 h-12 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/60 flex items-center justify-center text-red-600 dark:text-red-400">
          <ShieldAlert className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-semibold text-stone-900 dark:text-zinc-100">
          Acceso denegado
        </h2>
        <p className="text-sm text-stone-600 dark:text-zinc-400">
          El módulo de Auditorías de Inventario es exclusivo para administradores.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold text-stone-900 dark:text-zinc-50">
            Auditorías de Inventario Físico
          </h1>
          <p className="mt-1 text-sm text-stone-500 dark:text-zinc-400">
            Conteo físico por código de barras, conciliación de diferencias, actas históricas y ajuste opcional por sucursal.
          </p>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
              : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          {lastSavedAudit && feedback.type === 'success' && (
            <button
              type="button"
              onClick={() => void handleExportAudit(lastSavedAudit)}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-emerald-700 text-white hover:bg-emerald-800 text-xs font-medium shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Descargar Acta (.xlsx)</span>
            </button>
          )}
        </div>
      )}

      {/* Audit Configuration & Barcode Scanner Controls */}
      <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100 flex items-center gap-2">
              <ClipboardCheck className="w-4 h-4 text-amber-700 dark:text-amber-400" />
              <span>Conteo Físico en Curso</span>
            </h2>
            <p className="text-xs text-stone-500 dark:text-zinc-400 mt-0.5">
              Escanea prendas con el lector de código de barras para sumar +1 o edita las cantidades contadas directamente.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleMatchSystemCounts}
              disabled={auditScopeRows.length === 0 || saving}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Igualar al sistema</span>
            </button>
            <button
              type="button"
              onClick={handleResetCounts}
              disabled={auditScopeRows.length === 0 || saving}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reiniciar a 0</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label
              htmlFor="audit-branch-select"
              className="block text-xs font-medium text-stone-600 dark:text-zinc-400 mb-1"
            >
              Sucursal auditada
            </label>
            <select
              id="audit-branch-select"
              value={activeBranch}
              disabled={!isAdmin || saving}
              onChange={(e) => {
                setSelectedBranchId(e.target.value as BranchId);
                setCountsByProductId({});
              }}
              className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-stone-900 dark:text-zinc-100 disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
            >
              {branchIds.map((bId) => (
                <option key={bId} value={bId}>
                  {branches[bId]?.name || bId}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="audit-category-filter"
              className="block text-xs font-medium text-stone-600 dark:text-zinc-400 mb-1"
            >
              Categoría (alcance)
            </label>
            <select
              id="audit-category-filter"
              value={categoryFilter}
              disabled={saving}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
            >
              <option value="Todas">Todas las categorías</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="audit-brand-filter"
              className="block text-xs font-medium text-stone-600 dark:text-zinc-400 mb-1"
            >
              Marca (alcance)
            </label>
            <select
              id="audit-brand-filter"
              value={brandFilter}
              disabled={saving}
              onChange={(e) => setBrandFilter(e.target.value)}
              className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
            >
              <option value="Todas">Todas las marcas</option>
              {availableBrands.map((brand) => (
                <option key={brand} value={brand}>
                  {brand}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="audit-barcode-scan"
              className="block text-xs font-medium text-amber-800 dark:text-amber-400 mb-1"
            >
              Escáner rápido (+1 físico)
            </label>
            <div className="relative">
              <Barcode className="w-4 h-4 text-amber-700 dark:text-amber-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={scanInputRef}
                id="audit-barcode-scan"
                type="text"
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                onKeyDown={handleManualScanKeyDown}
                placeholder="Escanea SKU y Enter..."
                className="w-full rounded-lg border border-amber-300 dark:border-amber-800/80 bg-amber-50/40 dark:bg-zinc-950 pl-9 pr-3 py-2 text-sm font-mono-tabular text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
              />
            </div>
          </div>
        </div>

        {/* Live Audit KPIs */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2">
          <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
            <p className="text-[11px] text-stone-500 dark:text-zinc-400">SKUs en auditoría</p>
            <p className="text-lg font-bold font-mono-tabular text-stone-900 dark:text-zinc-100 mt-0.5">
              {auditKpis.totalProducts.toLocaleString('es-MX')}
            </p>
            <p className="text-[11px] text-stone-500 dark:text-zinc-400">
              {auditKpis.exactCount} sin diferencia
            </p>
          </div>

          <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
            <p className="text-[11px] text-stone-500 dark:text-zinc-400">Unidades en sistema</p>
            <p className="text-lg font-bold font-mono-tabular text-stone-900 dark:text-zinc-100 mt-0.5">
              {auditKpis.totalSystemUnits.toLocaleString('es-MX')}
            </p>
            <p className="text-[11px] text-stone-500 dark:text-zinc-400">
              {getBranchName(activeBranch)}
            </p>
          </div>

          <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
            <p className="text-[11px] text-stone-500 dark:text-zinc-400">Conteo físico total</p>
            <p className="text-lg font-bold font-mono-tabular text-amber-700 dark:text-amber-400 mt-0.5">
              {auditKpis.totalCountedUnits.toLocaleString('es-MX')}
            </p>
            <p className="text-[11px] font-mono-tabular text-stone-500 dark:text-zinc-400">
              Dif. neta: {auditKpis.netDifference > 0 ? `+${auditKpis.netDifference}` : auditKpis.netDifference} u.
            </p>
          </div>

          <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3">
            <p className="text-[11px] text-stone-500 dark:text-zinc-400">Discrepancias detectadas</p>
            <p
              className={`text-lg font-bold font-mono-tabular mt-0.5 ${
                auditKpis.discrepancyCount === 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-600 dark:text-red-400'
              }`}
            >
              {auditKpis.discrepancyCount.toLocaleString('es-MX')}
            </p>
            <p className="text-[11px] text-stone-500 dark:text-zinc-400">
              {auditKpis.missingCount} faltante(s) · {auditKpis.surplusCount} sobrante(s)
            </p>
          </div>
        </div>
      </div>

      {/* Table Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-stone-400 dark:text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrar vista por SKU, nombre, talla o color..."
            className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 pl-10 pr-4 py-2 text-sm text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
          />
        </div>

        <label className="inline-flex items-center gap-2 text-xs font-medium text-stone-700 dark:text-zinc-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={onlyDiscrepancies}
            onChange={(e) => setOnlyDiscrepancies(e.target.checked)}
            className="rounded border-stone-300 dark:border-zinc-700 text-amber-700 focus:ring-amber-600/40"
          />
          <span>Mostrar solo artículos con diferencia ({auditKpis.discrepancyCount})</span>
        </label>
      </div>

      {/* Comparison Table */}
      {loadingProducts ? (
        <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 space-y-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-10 rounded-md bg-stone-100 dark:bg-zinc-800 animate-pulse" />
          ))}
        </div>
      ) : visibleRows.length === 0 ? (
        <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-6 py-12 text-center">
          <p className="text-sm font-medium text-stone-900 dark:text-zinc-100">
            No hay artículos para mostrar en esta vista
          </p>
          <p className="mt-1 text-xs text-stone-500 dark:text-zinc-400">
            Ajusta el buscador o los filtros de categoría y marca.
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
          <div className="overflow-x-auto max-h-[520px]">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 z-10 bg-stone-50 dark:bg-zinc-950 border-b border-stone-200 dark:border-zinc-800 text-xs font-medium text-stone-500 dark:text-zinc-400">
                <tr>
                  <th className="py-3 px-4 whitespace-nowrap">SKU</th>
                  <th className="py-3 px-4">Producto / Detalles</th>
                  <th className="py-3 px-4 whitespace-nowrap">Marca</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Stock Sistema</th>
                  <th className="py-3 px-4 text-center whitespace-nowrap">Conteo Físico</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Diferencia</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80 text-sm">
                {paginatedVisibleRows.map(({ product, systemQty, countedQty, difference }) => {
                  const isHighlighted = highlightedProductId === product.id;
                  const diffClass =
                    difference === 0
                      ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/60'
                      : difference < 0
                        ? 'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/60'
                        : 'text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/60';
                  const diffLabel =
                    difference === 0
                      ? '0 (Exacto)'
                      : difference < 0
                        ? `${difference} (Faltante)`
                        : `+${difference} (Sobrante)`;

                  return (
                    <tr
                      key={product.id}
                      className={`transition-colors ${
                        isHighlighted
                          ? 'bg-amber-100/80 dark:bg-amber-950/50 ring-1 ring-inset ring-amber-500'
                          : difference < 0
                            ? 'bg-red-50/20 dark:bg-red-950/10 hover:bg-red-50/40 dark:hover:bg-red-950/20'
                            : difference > 0
                              ? 'bg-amber-50/20 dark:bg-amber-950/10 hover:bg-amber-50/40 dark:hover:bg-amber-950/20'
                              : 'hover:bg-stone-50/80 dark:hover:bg-zinc-800/40'
                      }`}
                    >
                      <td className="py-2.5 px-4 font-mono-tabular text-xs text-stone-700 dark:text-zinc-300 whitespace-nowrap">
                        {product.sku}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-stone-900 dark:text-zinc-100">
                          {product.name}
                        </div>
                        <div className="text-xs text-stone-500 dark:text-zinc-400">
                          {product.category} · Talla {product.size} · {product.color}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-xs text-stone-600 dark:text-zinc-400 whitespace-nowrap">
                        {product.marca || '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                        {systemQty}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            disabled={countedQty <= 0 || saving}
                            onClick={() => setProductCount(product.id, countedQty - 1)}
                            className="w-7 h-7 rounded-md border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                            aria-label={`Restar conteo de ${product.name}`}
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="number"
                            min={0}
                            max={100000}
                            step={1}
                            value={countedQty}
                            disabled={saving}
                            onChange={(e) => setProductCount(product.id, Number(e.target.value))}
                            aria-label={`Conteo físico de ${product.name}`}
                            className="w-16 text-center rounded-md border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 py-1 font-mono-tabular text-sm font-semibold text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                          />
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => setProductCount(product.id, countedQty + 1)}
                            className="w-7 h-7 rounded-md border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                            aria-label={`Sumar conteo de ${product.name}`}
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md border text-xs font-mono-tabular font-semibold ${diffClass}`}
                        >
                          {diffLabel}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Visual Pagination Bar */}
          <div className="px-4 py-3 border-t border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <p className="text-stone-600 dark:text-zinc-400 font-mono-tabular">
              Mostrando{' '}
              <span className="font-semibold text-stone-900 dark:text-zinc-100">
                {pageStartIdx + 1}–{pageEndIdx}
              </span>{' '}
              de{' '}
              <span className="font-semibold text-stone-900 dark:text-zinc-100">
                {visibleRows.length.toLocaleString('es-MX')}
              </span>{' '}
              productos
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Anterior</span>
              </button>
              <span className="px-2 font-mono-tabular text-stone-700 dark:text-zinc-300">
                Página {safePage} de {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                <span>Siguiente</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Audit Notes & Save Controls */}
          <div className="border-t border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-5 space-y-4">
            <div>
              <label
                htmlFor="audit-notes"
                className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5"
              >
                Observaciones del acta (opcional)
              </label>
              <textarea
                id="audit-notes"
                rows={2}
                maxLength={500}
                value={notes}
                disabled={saving}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Ej. Conteo mensual de piso y bodega · Revisión realizada por turno matutino..."
                className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-sm text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
              />
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs text-stone-500 dark:text-zinc-400">
                El acta registrará los{' '}
                <strong className="text-stone-900 dark:text-zinc-200">
                  {auditKpis.totalProducts}
                </strong>{' '}
                SKU(s) del alcance en{' '}
                <strong className="text-stone-900 dark:text-zinc-200">
                  {getBranchName(activeBranch)}
                </strong>
                .
              </p>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={saving || auditScopeRows.length === 0}
                  onClick={() => void executeSaveAudit(false)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-stone-800 dark:text-zinc-100 hover:bg-stone-100 dark:hover:bg-zinc-800 text-sm font-medium transition-colors disabled:opacity-40 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>{saving ? 'Guardando...' : 'Guardar Auditoría (Solo registro)'}</span>
                </button>

                {canApplyAdjustment && (
                  <button
                    type="button"
                    disabled={saving || auditScopeRows.length === 0}
                    onClick={() => setConfirmAdjustOpen(true)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-amber-700 hover:bg-amber-800 dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-sm font-medium transition-colors disabled:opacity-40 cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Guardar y Ajustar Inventario</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Historical Audits List */}
      <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-200 dark:border-zinc-800 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100 flex items-center gap-2">
              <History className="w-4 h-4 text-amber-700 dark:text-amber-400" />
              <span>Historial de Auditorías Físicas</span>
            </h2>
            <p className="text-xs text-stone-500 dark:text-zinc-400 mt-0.5">
              Actas registradas con trazabilidad de conteos, diferencias y ajustes de inventario.
            </p>
          </div>
          <span className="text-xs font-mono-tabular text-stone-500 dark:text-zinc-400">
            {scopedHistoryAudits.length} acta(s)
          </span>
        </div>

        {loadingAudits ? (
          <div className="p-5 space-y-2.5">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-12 rounded-lg bg-stone-100 dark:bg-zinc-800 animate-pulse"
              />
            ))}
          </div>
        ) : scopedHistoryAudits.length === 0 ? (
          <div className="p-10 text-center text-xs text-stone-500 dark:text-zinc-400">
            Aún no hay auditorías físicas registradas para esta vista.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-stone-500 dark:text-zinc-400">
                  <th className="py-3 px-4 whitespace-nowrap">Folio</th>
                  <th className="py-3 px-4 whitespace-nowrap">Fecha / Hora</th>
                  <th className="py-3 px-4">Sucursal</th>
                  <th className="py-3 px-4">Alcance</th>
                  <th className="py-3 px-4">Auditor</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">SKUs</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Sist. / Físico</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Discrepancias</th>
                  <th className="py-3 px-4 whitespace-nowrap">Modalidad</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                {scopedHistoryAudits.map((audit) => (
                  <tr
                    key={audit.id}
                    className="hover:bg-stone-50/80 dark:hover:bg-zinc-800/40 transition-colors"
                  >
                    <td className="py-3 px-4 font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                      {audit.folio}
                    </td>
                    <td className="py-3 px-4 font-mono-tabular text-stone-600 dark:text-zinc-400 whitespace-nowrap">
                      {formatDateTime(audit.createdAt)}
                    </td>
                    <td className="py-3 px-4 text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                      {audit.branchName}
                    </td>
                    <td className="py-3 px-4 text-stone-600 dark:text-zinc-400 whitespace-nowrap">
                      {audit.categoryFilter || 'Todas'} · {audit.brandFilter || 'Todas'}
                    </td>
                    <td className="py-3 px-4 text-stone-700 dark:text-zinc-300 whitespace-nowrap">
                      {audit.auditedByName}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular">
                      {audit.totalProducts}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular whitespace-nowrap">
                      {audit.totalSystemUnits} /{' '}
                      <strong className="text-stone-900 dark:text-zinc-100">
                        {audit.totalCountedUnits}
                      </strong>
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular">
                      <span
                        className={
                          audit.discrepancyCount === 0
                            ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                            : 'text-red-600 dark:text-red-400 font-semibold'
                        }
                      >
                        {audit.discrepancyCount}
                      </span>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-medium ${
                          audit.appliedAdjustment
                            ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                            : 'border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 text-stone-700 dark:text-zinc-300'
                        }`}
                      >
                        {audit.appliedAdjustment ? 'Ajuste aplicado' : 'Solo registro'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={loadingDetailId === audit.id}
                          onClick={() => void handleOpenDetail(audit)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-stone-200 dark:border-zinc-700 text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>{loadingDetailId === audit.id ? 'Cargando...' : 'Detalle'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={exportingId === audit.id}
                          onClick={() => void handleExportAudit(audit)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-200 dark:border-emerald-900/60 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                        >
                          <FileSpreadsheet className="w-3.5 h-3.5" />
                          <span>{exportingId === audit.id ? '...' : '.xlsx'}</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Confirmation Modal for Applying Stock Adjustments */}
      {confirmAdjustOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 no-print"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                  Confirmar ajuste de inventario
                </h3>
                <p className="text-xs text-stone-500 dark:text-zinc-400 mt-1">
                  Se actualizarán las existencias reales en{' '}
                  <strong className="text-stone-900 dark:text-zinc-200">
                    {getBranchName(activeBranch)}
                  </strong>{' '}
                  con base en tu conteo físico.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfirmAdjustOpen(false)}
                className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 text-xs space-y-1">
              <p className="text-amber-900 dark:text-amber-200 font-medium">
                Resumen del ajuste a aplicar:
              </p>
              <p className="text-amber-800 dark:text-amber-300 font-mono-tabular">
                · {auditKpis.totalProducts} SKU(s) auditados · {auditKpis.discrepancyCount}{' '}
                SKU(s) con diferencia
              </p>
              <p className="text-amber-800 dark:text-amber-300 font-mono-tabular">
                · Unidades sistema: {auditKpis.totalSystemUnits} u. → Nuevo stock físico:{' '}
                {auditKpis.totalCountedUnits} u.
              </p>
            </div>

            <div className="flex justify-end gap-3 pt-2 border-t border-stone-200 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setConfirmAdjustOpen(false)}
                className="px-4 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-sm font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void executeSaveAudit(true)}
                className="px-4 py-2 rounded-lg bg-amber-700 hover:bg-amber-800 dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-sm font-medium cursor-pointer"
              >
                {saving ? 'Aplicando...' : 'Sí, guardar y ajustar stock'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Historical Audit Detail Modal */}
      {detailAudit && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 no-print"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-stone-200 dark:border-zinc-800">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-semibold font-mono-tabular text-stone-900 dark:text-zinc-100">
                    Acta {detailAudit.folio}
                  </h3>
                  <span
                    className={`px-2 py-0.5 rounded border text-[11px] font-medium ${
                      detailAudit.appliedAdjustment
                        ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                        : 'border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 text-stone-700 dark:text-zinc-300'
                    }`}
                  >
                    {detailAudit.appliedAdjustment ? 'Ajuste aplicado' : 'Solo registro'}
                  </span>
                </div>
                <p className="text-xs text-stone-500 dark:text-zinc-400 mt-0.5">
                  {detailAudit.branchName} · {formatDateTime(detailAudit.createdAt)} · Auditor:{' '}
                  {detailAudit.auditedByName}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => exportAuditToExcel(detailAudit)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Exportar Acta (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailAudit(null)}
                  className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                  aria-label="Cerrar detalle"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                  <span className="text-stone-500 dark:text-zinc-400">SKUs auditados</span>
                  <p className="font-mono-tabular font-bold text-base mt-0.5">
                    {detailAudit.totalProducts}
                  </p>
                </div>
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                  <span className="text-stone-500 dark:text-zinc-400">Sistema</span>
                  <p className="font-mono-tabular font-bold text-base mt-0.5">
                    {detailAudit.totalSystemUnits} u.
                  </p>
                </div>
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                  <span className="text-stone-500 dark:text-zinc-400">Conteo físico</span>
                  <p className="font-mono-tabular font-bold text-base text-amber-700 dark:text-amber-400 mt-0.5">
                    {detailAudit.totalCountedUnits} u.
                  </p>
                </div>
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3">
                  <span className="text-stone-500 dark:text-zinc-400">Discrepancias</span>
                  <p className="font-mono-tabular font-bold text-base text-red-600 dark:text-red-400 mt-0.5">
                    {detailAudit.discrepancyCount} SKU(s)
                  </p>
                </div>
              </div>

              {detailAudit.notes && (
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-950 px-4 py-2.5 text-xs text-stone-700 dark:text-zinc-300">
                  <span className="font-semibold">Observaciones: </span>
                  {detailAudit.notes}
                </div>
              )}

              <div className="rounded-lg border border-stone-200 dark:border-zinc-800 overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 text-stone-500 dark:text-zinc-400">
                      <th className="py-2.5 px-3 whitespace-nowrap">SKU</th>
                      <th className="py-2.5 px-3">Producto</th>
                      <th className="py-2.5 px-3">Marca</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Sistema</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Físico</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Diferencia</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 dark:divide-zinc-800/80">
                    {(detailAudit.items || []).map((item, idx) => (
                      <tr key={`${item.productId}_${idx}`}>
                        <td className="py-2 px-3 font-mono-tabular whitespace-nowrap">
                          {item.sku}
                        </td>
                        <td className="py-2 px-3">
                          <div className="font-medium text-stone-900 dark:text-zinc-100">
                            {item.name}
                          </div>
                          <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                            {item.category || '—'} · Talla {item.size || '—'} · {item.color || '—'}
                          </div>
                        </td>
                        <td className="py-2 px-3 text-stone-600 dark:text-zinc-400 whitespace-nowrap">
                          {item.brand || '—'}
                        </td>
                        <td className="py-2 px-3 text-right font-mono-tabular">
                          {item.systemQty}
                        </td>
                        <td className="py-2 px-3 text-right font-mono-tabular font-semibold">
                          {item.countedQty}
                        </td>
                        <td className="py-2 px-3 text-right font-mono-tabular font-semibold whitespace-nowrap">
                          <span
                            className={
                              item.difference === 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : item.difference < 0
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-amber-700 dark:text-amber-400'
                            }
                          >
                            {item.difference > 0 ? `+${item.difference}` : item.difference}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

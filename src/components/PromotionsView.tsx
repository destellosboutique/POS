import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  Edit3,
  Gift,
  Globe,
  Layers,
  Package,
  Plus,
  Search,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { DatePickerInput } from './DatePickerInput';
import { promotionService, type PromotionUpsertInput } from '../services/dataProvider';
import { useAuth } from '../context/AuthContext';
import { formatCurrency, truncateStr } from '../lib/utils';
import { getLocalTodayYmd, getPromotionValidityStatus } from '../lib/promotions';
import {
  FIELD_LIMITS,
  type Product,
  type Promotion,
  type PromotionItem,
} from '../types/boutique';

export { getLocalTodayYmd, getPromotionValidityStatus };

interface PromotionsViewProps {
  promotions: Promotion[];
  loading: boolean;
  products: Product[];
}

export function PromotionsView({ promotions, loading, products }: PromotionsViewProps) {
  const { profile, hasPermission, getBranchName } = useAuth();
  const canManage = profile?.rol === 'admin' || hasPermission('addProduct');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'vigente' | 'inactiva'>('all');
  const [showModal, setShowModal] = useState(false);
  const [editingPromo, setEditingPromo] = useState<Promotion | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Promotion | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const todayYmd = getLocalTodayYmd();

  const showToast = (type: 'success' | 'error', text: string) => {
    setFeedback({ type, text });
    setTimeout(() => {
      setFeedback((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const productById = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const filteredPromotions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return promotions.filter((promo) => {
      const status = getPromotionValidityStatus(promo, todayYmd);
      if (statusFilter === 'vigente' && !status.isCurrentlyValid) return false;
      if (statusFilter === 'inactiva' && status.isCurrentlyValid) return false;
      if (!q) return true;

      const branchLabel = promo.branchId
        ? `${getBranchName(promo.branchId)} ${promo.branchName || ''}`.toLowerCase()
        : 'general todas las sucursales';

      if (
        promo.name.toLowerCase().includes(q) ||
        promo.description.toLowerCase().includes(q) ||
        branchLabel.includes(q)
      ) {
        return true;
      }

      return promo.items.some(
        (it) =>
          (it.productName || '').toLowerCase().includes(q) ||
          (it.sku || '').toLowerCase().includes(q) ||
          (it.category || '').toLowerCase().includes(q)
      );
    });
  }, [promotions, search, statusFilter, todayYmd, getBranchName]);

  const handleToggleActive = async (promo: Promotion) => {
    if (!profile || !canManage) return;
    setTogglingId(promo.id);
    try {
      const next = !promo.active;
      await promotionService.togglePromotion(promo, next, {
        id: profile.id,
        nombreCompleto: profile.nombreCompleto,
        usuario: profile.usuario,
        sucursalAsignada: profile.sucursalAsignada,
      });
      showToast(
        'success',
        `Promoción "${promo.name}" ${next ? 'activada' : 'desactivada'}.`
      );
    } catch (err) {
      showToast(
        'error',
        err instanceof Error ? err.message : 'No se pudo cambiar el estatus de la promoción.'
      );
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!profile || !deleteTarget || !canManage) return;
    setDeleting(true);
    try {
      await promotionService.deletePromotion(deleteTarget, {
        id: profile.id,
        nombreCompleto: profile.nombreCompleto,
        usuario: profile.usuario,
        sucursalAsignada: profile.sucursalAsignada,
      });
      showToast('success', `Promoción "${deleteTarget.name}" eliminada.`);
      setDeleteTarget(null);
    } catch (err) {
      showToast(
        'error',
        err instanceof Error ? err.message : 'No se pudo eliminar la promoción.'
      );
    } finally {
      setDeleting(false);
    }
  };

  if (!profile) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold text-stone-900 dark:text-zinc-50">
            Promociones y Paquetes
          </h1>
          <p className="mt-1 text-sm text-stone-500 dark:text-zinc-400">
            Configura promociones con artículos de regalo incluidos ($0.00). Al escanear o agregar un producto principal en caja, los regalos se añadirán automáticamente al carrito.
          </p>
        </div>

        {canManage && (
          <button
            type="button"
            onClick={() => {
              setEditingPromo(null);
              setShowModal(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Nueva Promoción</span>
          </button>
        )}
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
              : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300'
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Search & Status Filter */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-stone-400 dark:text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar paquete, SKU, prenda o categoría..."
            className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 pl-10 pr-4 py-2 text-sm text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
          />
        </div>

        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-stone-100 dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800">
          {(
            [
              { id: 'all', label: `Todas (${promotions.length})` },
              { id: 'vigente', label: 'Vigentes' },
              { id: 'inactiva', label: 'Inactivas / Expiradas' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setStatusFilter(opt.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                statusFilter === opt.id
                  ? 'bg-white dark:bg-zinc-800 text-stone-900 dark:text-zinc-100 shadow-xs'
                  : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Promotions Grid */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-44 rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 animate-pulse"
            />
          ))}
        </div>
      ) : filteredPromotions.length === 0 ? (
        <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-6 py-12 text-center">
          <Gift className="w-8 h-8 text-stone-300 dark:text-zinc-600 mx-auto mb-3" />
          <p className="text-sm font-medium text-stone-900 dark:text-zinc-100">
            No hay promociones registradas en esta vista
          </p>
          <p className="mt-1 text-xs text-stone-500 dark:text-zinc-400">
            Crea un paquete promocional (por ejemplo, Vestido XV + Tiara + Ramo de regalo) para aplicarlo rápido al cobrar o apartar.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredPromotions.map((promo) => {
            const status = getPromotionValidityStatus(promo, todayYmd);
            const statusBadgeClass =
              status.code === 'vigente'
                ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                : status.code === 'programada'
                  ? 'border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                  : status.code === 'expirada'
                    ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                    : 'border-stone-200 dark:border-zinc-700 bg-stone-100 dark:bg-zinc-800 text-stone-600 dark:text-zinc-400';

            return (
              <div
                key={promo.id}
                className={`rounded-xl border bg-white dark:bg-zinc-900 p-5 flex flex-col justify-between gap-4 transition-colors ${
                  status.isCurrentlyValid
                    ? 'border-stone-200 dark:border-zinc-800'
                    : 'border-stone-200/80 dark:border-zinc-800/70 opacity-85'
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-stone-900 dark:text-zinc-100 truncate">
                          {promo.name}
                        </h3>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-medium ${statusBadgeClass}`}
                        >
                          {status.label}
                        </span>
                      </div>
                      {promo.description && (
                        <p className="mt-1 text-xs text-stone-600 dark:text-zinc-400">
                          {promo.description}
                        </p>
                      )}
                    </div>

                    {canManage && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={promo.active}
                          disabled={togglingId === promo.id}
                          onClick={() => void handleToggleActive(promo)}
                          title={promo.active ? 'Desactivar promoción' : 'Activar promoción'}
                          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                            promo.active
                              ? 'bg-emerald-600 dark:bg-emerald-500'
                              : 'bg-stone-300 dark:bg-zinc-700'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                              promo.active ? 'translate-x-6' : 'translate-x-1'
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPromo(promo);
                            setShowModal(true);
                          }}
                          className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                          title="Editar promoción"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(promo)}
                          className="p-1.5 rounded-lg text-stone-400 hover:text-red-600 hover:bg-red-50 dark:text-zinc-500 dark:hover:text-red-400 dark:hover:bg-red-950/40 cursor-pointer"
                          title="Eliminar promoción"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Benefit, Branch Scope & Date Row */}
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {promo.branchId ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 font-medium">
                        <Building2 className="w-3.5 h-3.5" />
                        <span>{getBranchName(promo.branchId) || promo.branchName || promo.branchId}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-stone-200 dark:border-zinc-700 bg-stone-100 dark:bg-zinc-800 text-stone-700 dark:text-zinc-200 font-medium">
                        <Globe className="w-3.5 h-3.5" />
                        <span>General (Todas)</span>
                      </span>
                    )}

                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 font-medium">
                      <Gift className="w-3.5 h-3.5" />
                      <span>Artículos de regalo incluidos ($0.00)</span>
                    </span>

                    {(promo.startDate || promo.endDate) && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 text-stone-600 dark:text-zinc-400 font-mono-tabular">
                        <Calendar className="w-3.5 h-3.5" />
                        <span>
                          {promo.startDate || 'Inicio libre'} → {promo.endDate || 'Sin fin'}
                        </span>
                      </span>
                    )}
                  </div>

                  {/* Package Items: Triggers & Gifts */}
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 p-3 space-y-2.5">
                    {(() => {
                      const triggerList = promo.items.filter((it) => !it.isGift);
                      const giftList = promo.items.filter((it) => it.isGift);
                      const renderRuleRow = (item: PromotionItem, key: string) => {
                        const matchedProd = item.productId
                          ? productById.get(item.productId)
                          : undefined;
                        return (
                          <li
                            key={key}
                            className="flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono-tabular font-semibold text-stone-900 dark:text-zinc-100 shrink-0">
                                {item.quantity}x
                              </span>
                              {item.matchType === 'product' ? (
                                <span className="inline-flex items-center gap-1.5 text-stone-800 dark:text-zinc-200 truncate">
                                  <Package className="w-3.5 h-3.5 text-stone-400 shrink-0" />
                                  <span className="truncate">
                                    {matchedProd?.name || item.productName || 'Producto'}
                                  </span>
                                  {(matchedProd?.sku || item.sku) && (
                                    <span className="font-mono-tabular text-[11px] text-stone-500 dark:text-zinc-400 shrink-0">
                                      ({matchedProd?.sku || item.sku})
                                    </span>
                                  )}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 text-stone-800 dark:text-zinc-200 truncate">
                                  <Layers className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                  <span>
                                    Categoría: <strong>{item.category}</strong>
                                  </span>
                                </span>
                              )}
                            </div>

                            {item.isGift ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-semibold shrink-0">
                                <Gift className="w-3 h-3" />
                                <span>Regalo $0.00</span>
                              </span>
                            ) : (
                              <span className="text-[11px] text-stone-500 dark:text-zinc-400 shrink-0">
                                {matchedProd ? formatCurrency(matchedProd.price) : 'Disparador'}
                              </span>
                            )}
                          </li>
                        );
                      };

                      return (
                        <>
                          {triggerList.length > 0 && (
                            <div className="space-y-1">
                              <p className="text-[11px] font-semibold text-stone-600 dark:text-zinc-300">
                                Producto(s) principal(es):
                              </p>
                              <ul className="space-y-1">
                                {triggerList.map((it, idx) =>
                                  renderRuleRow(it, `${promo.id}_trg_${idx}`)
                                )}
                              </ul>
                            </div>
                          )}
                          {giftList.length > 0 && (
                            <div className="space-y-1 pt-1.5 border-t border-stone-200/80 dark:border-zinc-800">
                              <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                                Artículos de regalo incluidos ($0.00):
                              </p>
                              <ul className="space-y-1">
                                {giftList.map((it, idx) =>
                                  renderRuleRow(it, `${promo.id}_gft_${idx}`)
                                )}
                              </ul>
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Promotion Modal */}
      {showModal && (
        <PromotionFormModal
          editingPromo={editingPromo}
          products={products}
          onClose={() => {
            setShowModal(false);
            setEditingPromo(null);
          }}
          onSaved={(msg) => {
            setShowModal(false);
            setEditingPromo(null);
            showToast('success', msg);
          }}
        />
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 no-print"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl space-y-4">
            <h3 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
              Eliminar promoción
            </h3>
            <p className="text-sm text-stone-600 dark:text-zinc-400">
              ¿Deseas eliminar el paquete promocional{' '}
              <strong className="text-stone-900 dark:text-zinc-100">
                {deleteTarget.name}
              </strong>
              ? Los tickets y apartados ya emitidos conservarán su historial intacto.
            </p>
            <div className="flex justify-end gap-3 pt-2 border-t border-stone-200 dark:border-zinc-800">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-sm font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="px-4 py-2 rounded-lg bg-red-600 text-white hover:bg-red-700 text-sm font-medium cursor-pointer disabled:opacity-50"
              >
                {deleting ? 'Eliminando...' : 'Sí, eliminar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface PromotionFormModalProps {
  editingPromo: Promotion | null;
  products: Product[];
  onClose: () => void;
  onSaved: (message: string) => void;
}

function PromotionFormModal({
  editingPromo,
  products,
  onClose,
  onSaved,
}: PromotionFormModalProps) {
  const { profile, categories, branchList } = useAuth();
  const isEdit = Boolean(editingPromo);

  const sortedProducts = useMemo(() => {
    return products
      .filter((p) => p.active !== false)
      .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
  }, [products]);

  const [name, setName] = useState(editingPromo?.name || '');
  const [description, setDescription] = useState(editingPromo?.description || '');
  const [branchId, setBranchId] = useState<string>(editingPromo?.branchId || '');
  const [startDate, setStartDate] = useState(editingPromo?.startDate || '');
  const [endDate, setEndDate] = useState(editingPromo?.endDate || '');
  const [active, setActive] = useState(editingPromo ? editingPromo.active : true);

  const [triggerItems, setTriggerItems] = useState<PromotionItem[]>(() => {
    const existingTriggers = editingPromo?.items.filter((it) => !it.isGift) || [];
    if (existingTriggers.length > 0) {
      return existingTriggers.map((it) => ({ ...it, isGift: false }));
    }
    return [
      {
        matchType: 'category',
        category: categories[0] || 'Vestidos XV años',
        quantity: 1,
        isGift: false,
      },
    ];
  });

  const [giftItems, setGiftItems] = useState<PromotionItem[]>(() => {
    const existingGifts = editingPromo?.items.filter((it) => it.isGift) || [];
    if (existingGifts.length > 0) {
      return existingGifts.map((it) => ({ ...it, isGift: true }));
    }
    const defaultGiftProd = sortedProducts[0];
    if (defaultGiftProd) {
      return [
        {
          matchType: 'product',
          productId: defaultGiftProd.id,
          sku: defaultGiftProd.sku,
          productName: defaultGiftProd.name,
          category: defaultGiftProd.category,
          quantity: 1,
          isGift: true,
        },
      ];
    }
    return [
      {
        matchType: 'category',
        category: categories.find((c) => /tiara|accesorio/i.test(c)) || categories[0] || 'Accesorios',
        quantity: 1,
        isGift: true,
      },
    ];
  });

  const [triggerQueries, setTriggerQueries] = useState<Record<number, string>>({});
  const [giftQueries, setGiftQueries] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasInvalidDateRange = Boolean(startDate && endDate && endDate < startDate);

  const updateTriggerItem = (idx: number, patch: Partial<PromotionItem>) => {
    setTriggerItems((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, ...patch, isGift: false } : it))
    );
  };

  const updateGiftItem = (idx: number, patch: Partial<PromotionItem>) => {
    setGiftItems((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, ...patch, isGift: true } : it))
    );
  };

  const handleAddTrigger = () => {
    if (triggerItems.length + giftItems.length >= 30) return;
    setTriggerItems((prev) => [
      ...prev,
      {
        matchType: sortedProducts.length > 0 ? 'product' : 'category',
        ...(sortedProducts.length > 0
          ? {
              productId: sortedProducts[0].id,
              sku: sortedProducts[0].sku,
              productName: sortedProducts[0].name,
              category: sortedProducts[0].category,
            }
          : { category: categories[0] || 'General' }),
        quantity: 1,
        isGift: false,
      },
    ]);
  };

  const handleRemoveTrigger = (idx: number) => {
    if (triggerItems.length <= 1) return;
    setTriggerItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleAddGift = () => {
    if (triggerItems.length + giftItems.length >= 30) return;
    const defaultProd = sortedProducts[0];
    setGiftItems((prev) => [
      ...prev,
      defaultProd
        ? {
            matchType: 'product',
            productId: defaultProd.id,
            sku: defaultProd.sku,
            productName: defaultProd.name,
            category: defaultProd.category,
            quantity: 1,
            isGift: true,
          }
        : {
            matchType: 'category',
            category: categories[0] || 'Accesorios',
            quantity: 1,
            isGift: true,
          },
    ]);
  };

  const handleRemoveGift = (idx: number) => {
    if (giftItems.length <= 1) return;
    setGiftItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setError(null);

    const cleanName = truncateStr(name.trim(), FIELD_LIMITS.PROMO_NAME_MAX);
    if (!cleanName) {
      setError('El nombre de la promoción es obligatorio.');
      return;
    }

    if (startDate && endDate && endDate < startDate) {
      setError('La fecha de fin no puede ser anterior a la fecha de inicio.');
      return;
    }

    if (triggerItems.length === 0) {
      setError('Agrega al menos un producto principal (disparador) para activar la promoción.');
      return;
    }

    if (giftItems.length === 0) {
      setError('Agrega al menos un artículo de regalo incluido ($0.00).');
      return;
    }

    for (let i = 0; i < triggerItems.length; i++) {
      const it = triggerItems[i];
      if (it.matchType === 'product' && !it.productId) {
        setError(`Selecciona un producto específico en el producto principal #${i + 1}.`);
        return;
      }
      if (it.matchType === 'category' && !it.category) {
        setError(`Selecciona una categoría en el producto principal #${i + 1}.`);
        return;
      }
    }

    for (let i = 0; i < giftItems.length; i++) {
      const it = giftItems[i];
      if (it.matchType === 'product' && !it.productId) {
        setError(`Selecciona un producto específico en el artículo de regalo #${i + 1}.`);
        return;
      }
      if (it.matchType === 'category' && !it.category) {
        setError(`Selecciona una categoría en el artículo de regalo #${i + 1}.`);
        return;
      }
    }

    const combinedItems = [
      ...triggerItems.map((it) => ({ ...it, isGift: false })),
      ...giftItems.map((it) => ({ ...it, isGift: true })),
    ];

    const payload: PromotionUpsertInput = {
      name: cleanName,
      description: truncateStr(description.trim(), FIELD_LIMITS.PROMO_DESC_MAX),
      branchId: branchId ? branchId : null,
      benefitType: 'gift_items',
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
      active,
      items: combinedItems.map((it) => ({
        matchType: it.matchType,
        ...(it.matchType === 'product'
          ? {
              productId: it.productId,
              sku: it.sku,
              productName: it.productName,
              category: it.category,
            }
          : { category: it.category }),
        quantity: Math.min(100, Math.max(1, Math.floor(Number(it.quantity) || 1))),
        isGift: Boolean(it.isGift),
      })),
    };

    const actor = {
      id: profile.id,
      nombreCompleto: profile.nombreCompleto,
      usuario: profile.usuario,
      sucursalAsignada: profile.sucursalAsignada,
    };

    setSaving(true);
    try {
      if (isEdit && editingPromo) {
        await promotionService.updatePromotion(editingPromo, payload, actor);
        onSaved(`Promoción "${cleanName}" actualizada.`);
      } else {
        await promotionService.createPromotion(payload, actor);
        onSaved(`Promoción "${cleanName}" creada y lista para detección automática.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la promoción.');
    } finally {
      setSaving(false);
    }
  };

  const renderRuleRow = ({
    item,
    idx,
    query,
    onQueryChange,
    onUpdate,
    onRemove,
    canRemove,
    isGiftBlock,
  }: {
    item: PromotionItem;
    idx: number;
    query: string;
    onQueryChange: (q: string) => void;
    onUpdate: (patch: Partial<PromotionItem>) => void;
    onRemove: () => void;
    canRemove: boolean;
    isGiftBlock: boolean;
  }) => {
    const q = query.trim().toLowerCase();
    const matchingProducts = q
      ? sortedProducts
          .filter(
            (p) =>
              p.name.toLowerCase().includes(q) ||
              p.sku.toLowerCase().includes(q) ||
              p.category.toLowerCase().includes(q)
          )
          .slice(0, 60)
      : sortedProducts.slice(0, 60);

    return (
      <div
        key={`${isGiftBlock ? 'gift' : 'trigger'}_${idx}`}
        className={`rounded-lg border p-3 space-y-2 ${
          isGiftBlock
            ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/25'
            : 'border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60'
        }`}
      >
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-start">
          <div className="sm:col-span-3">
            <label className="block text-[11px] text-stone-500 dark:text-zinc-400 mb-1">
              Aplicar por
            </label>
            <select
              value={item.matchType}
              onChange={(e) => {
                const nextType = e.target.value as 'product' | 'category';
                if (nextType === 'category') {
                  onUpdate({
                    matchType: 'category',
                    productId: undefined,
                    sku: undefined,
                    productName: undefined,
                    category: item.category || categories[0] || 'General',
                  });
                } else {
                  const firstProd = sortedProducts[0];
                  onUpdate({
                    matchType: 'product',
                    productId: firstProd?.id,
                    sku: firstProd?.sku,
                    productName: firstProd?.name,
                    category: firstProd?.category,
                  });
                }
              }}
              className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs text-stone-900 dark:text-zinc-100"
            >
              <option value="product">Producto específico</option>
              <option value="category">Por categoría</option>
            </select>
          </div>

          <div className="sm:col-span-7">
            {item.matchType === 'category' ? (
              <div>
                <label className="block text-[11px] text-stone-500 dark:text-zinc-400 mb-1">
                  Categoría
                </label>
                <select
                  value={item.category || ''}
                  onChange={(e) => onUpdate({ category: e.target.value })}
                  className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs text-stone-900 dark:text-zinc-100"
                >
                  <option value="">Selecciona categoría...</option>
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="space-y-1">
                <label className="block text-[11px] text-stone-500 dark:text-zinc-400">
                  Producto específico
                </label>
                <input
                  type="text"
                  value={query}
                  onChange={(e) => onQueryChange(e.target.value)}
                  placeholder="Filtrar por SKU o nombre..."
                  className="w-full rounded-md border border-stone-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1 text-[11px] text-stone-900 dark:text-zinc-100"
                />
                <select
                  value={item.productId || ''}
                  onChange={(e) => {
                    const prod = products.find((p) => p.id === e.target.value);
                    onUpdate({
                      productId: prod?.id,
                      sku: prod?.sku,
                      productName: prod?.name,
                      category: prod?.category,
                    });
                  }}
                  className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs text-stone-900 dark:text-zinc-100"
                >
                  <option value="">Selecciona producto...</option>
                  {matchingProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      [{p.sku}] {p.name} ({formatCurrency(p.price)})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="sm:col-span-2">
            <label className="block text-[11px] text-stone-500 dark:text-zinc-400 mb-1">
              Cant.
            </label>
            <input
              type="number"
              min={1}
              max={100}
              value={item.quantity}
              onChange={(e) =>
                onUpdate({
                  quantity: Math.max(1, Math.floor(Number(e.target.value) || 1)),
                })
              }
              className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-mono-tabular text-stone-900 dark:text-zinc-100"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          {isGiftBlock ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-300">
              <Gift className="w-3.5 h-3.5" />
              <span>Se agrega automáticamente a $0.00 (descuenta stock de sucursal)</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-stone-600 dark:text-zinc-400">
              <Tag className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
              <span>Producto disparador (cobra precio normal de catálogo)</span>
            </span>
          )}

          {canRemove && (
            <button
              type="button"
              onClick={onRemove}
              className="text-xs text-red-600 hover:text-red-700 dark:text-red-400 cursor-pointer shrink-0"
            >
              Quitar fila
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 no-print"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-2xl rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl max-h-[92vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-stone-200 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-amber-700 dark:text-amber-400" />
            <div>
              <h2 className="text-base font-semibold text-stone-900 dark:text-zinc-100">
                {isEdit ? 'Editar Promoción Automática' : 'Nueva Promoción Automática'}
              </h2>
              <p className="text-[11px] text-stone-500 dark:text-zinc-400">
                Modalidad: Artículos de regalo incluidos ($0.00) al detectar un producto principal en caja.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 overflow-y-auto">
          {error && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5">
                Nombre de la promoción *
              </label>
              <input
                type="text"
                required
                maxLength={FIELD_LIMITS.PROMO_NAME_MAX}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ej. Paquete XV Completo: Vestido + Tiara + Ramo de regalo"
                className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5">
                Descripción / condiciones (opcional)
              </label>
              <textarea
                rows={2}
                maxLength={FIELD_LIMITS.PROMO_DESC_MAX}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Ej. Al agregar cualquier vestido XV participante, se incluyen tiara y ramo sin costo..."
                className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="promo-branch-scope"
                className="block text-xs font-medium text-stone-700 dark:text-zinc-300 mb-1.5"
              >
                Sucursal aplicable
              </label>
              <select
                id="promo-branch-scope"
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
                className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
              >
                <option value="">General (Todas las sucursales)</option>
                {branchList.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                    {b.city ? ` — ${b.city}` : ''}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-stone-500 dark:text-zinc-400">
                {branchId
                  ? 'Esta promoción se aplicará únicamente en la sucursal seleccionada.'
                  : 'Esta promoción estará disponible en todas las sucursales donde haya stock de regalo.'}
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor="promo-start-date"
                  className="block text-xs font-medium text-stone-700 dark:text-zinc-300"
                >
                  Fecha inicio vigencia (opcional)
                </label>
                {startDate && (
                  <button
                    type="button"
                    onClick={() => {
                      setStartDate('');
                      setError(null);
                    }}
                    className="text-[11px] font-medium text-stone-500 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-zinc-100 cursor-pointer"
                  >
                    Quitar fecha
                  </button>
                )}
              </div>
              <DatePickerInput
                id="promo-start-date"
                ariaLabel="Fecha inicio vigencia"
                value={startDate}
                onChange={(val) => {
                  setStartDate(val);
                  setError(null);
                }}
                placeholder="Sin fecha de inicio"
                allowClear
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor="promo-end-date"
                  className="block text-xs font-medium text-stone-700 dark:text-zinc-300"
                >
                  Fecha fin vigencia (opcional)
                </label>
                {endDate && (
                  <button
                    type="button"
                    onClick={() => {
                      setEndDate('');
                      setError(null);
                    }}
                    className="text-[11px] font-medium text-stone-500 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-zinc-100 cursor-pointer"
                  >
                    Quitar fecha
                  </button>
                )}
              </div>
              <DatePickerInput
                id="promo-end-date"
                ariaLabel="Fecha fin vigencia"
                value={endDate}
                onChange={(val) => {
                  setEndDate(val);
                  setError(null);
                }}
                placeholder="Sin fecha de vencimiento"
                allowClear
                align="right"
                invalid={hasInvalidDateRange}
              />
            </div>

            {hasInvalidDateRange ? (
              <div className="sm:col-span-2 flex items-center gap-2 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>La fecha de fin no puede ser anterior a la fecha de inicio.</span>
              </div>
            ) : (
              <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-stone-500 dark:text-zinc-400">
                <span>
                  {startDate || endDate
                    ? 'La promoción aplicará únicamente dentro del rango seleccionado.'
                    : 'Promoción permanente (sin fecha de inicio ni vencimiento).'}
                </span>
                {(startDate || endDate) && (
                  <button
                    type="button"
                    onClick={() => {
                      setStartDate('');
                      setEndDate('');
                      setError(null);
                    }}
                    className="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                    <span>Hacer permanente (limpiar fechas)</span>
                  </button>
                )}
              </div>
            )}

            <div className="sm:col-span-2">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-stone-700 dark:text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={active}
                  onChange={(e) => setActive(e.target.checked)}
                  className="rounded border-stone-300 dark:border-zinc-700 text-amber-700 focus:ring-amber-600/40"
                />
                <span>Promoción activa (detección automática habilitada en POS y Apartados)</span>
              </label>
            </div>
          </div>

          {/* Block 1: Principal / Trigger Products (isGift = false) */}
          <div className="space-y-3 pt-3 border-t border-stone-200 dark:border-zinc-800">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-700 dark:text-zinc-200">
                  Bloque 1: Producto(s) Principal(es) (Disparadores)
                </h3>
                <p className="text-[11px] text-stone-500 dark:text-zinc-400">
                  Al escanear o agregar cualquiera de estos productos o categorías, se activará esta promoción.
                </p>
              </div>
              <button
                type="button"
                onClick={handleAddTrigger}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Agregar otro producto principal</span>
              </button>
            </div>

            <div className="space-y-2.5">
              {triggerItems.map((item, idx) =>
                renderRuleRow({
                  item,
                  idx,
                  query: triggerQueries[idx] || '',
                  onQueryChange: (q) => setTriggerQueries((prev) => ({ ...prev, [idx]: q })),
                  onUpdate: (patch) => updateTriggerItem(idx, patch),
                  onRemove: () => handleRemoveTrigger(idx),
                  canRemove: triggerItems.length > 1,
                  isGiftBlock: false,
                })
              )}
            </div>
          </div>

          {/* Block 2: Included Gift Items ($0.00) (isGift = true) */}
          <div className="space-y-3 pt-3 border-t border-stone-200 dark:border-zinc-800">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                  <Gift className="w-3.5 h-3.5" />
                  <span>Bloque 2: Artículos de Regalo Incluidos ($0.00)</span>
                </h3>
                <p className="text-[11px] text-stone-500 dark:text-zinc-400">
                  Se agregarán automáticamente al carrito a $0.00 al llevar cualquiera de los productos principales.
                </p>
              </div>
              <button
                type="button"
                onClick={handleAddGift}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs font-medium text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/50 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Agregar artículo de regalo</span>
              </button>
            </div>

            <div className="space-y-2.5">
              {giftItems.map((item, idx) =>
                renderRuleRow({
                  item,
                  idx,
                  query: giftQueries[idx] || '',
                  onQueryChange: (q) => setGiftQueries((prev) => ({ ...prev, [idx]: q })),
                  onUpdate: (patch) => updateGiftItem(idx, patch),
                  onRemove: () => handleRemoveGift(idx),
                  canRemove: giftItems.length > 1,
                  isGiftBlock: true,
                })
              )}
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t border-stone-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-sm font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:bg-zinc-800 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving || hasInvalidDateRange}
              className="px-5 py-2 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 text-sm font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? 'Guardando...' : isEdit ? 'Guardar cambios' : 'Crear Promoción'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

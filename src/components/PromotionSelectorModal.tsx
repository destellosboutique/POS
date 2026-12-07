import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, Gift, Package, Search, Tag, X } from 'lucide-react';
import { formatCurrency } from '../lib/utils';
import { getPromotionValidityStatus } from './PromotionsView';
import type { BranchId, Product, Promotion } from '../types/boutique';

export interface ResolvedPromotionItem {
  product: Product;
  quantity: number;
  isGift: boolean;
}

interface PromotionSelectorModalProps {
  promotions: Promotion[];
  products: Product[];
  activeBranch: BranchId;
  branchName: string;
  existingQtyByProductId: Map<string, number>;
  onApply: (result: {
    promotion: Promotion;
    resolvedItems: ResolvedPromotionItem[];
  }) => void;
  onClose: () => void;
}

export function PromotionSelectorModal({
  promotions,
  products,
  activeBranch,
  branchName,
  existingQtyByProductId,
  onApply,
  onClose,
}: PromotionSelectorModalProps) {
  const validPromotions = useMemo(
    () => promotions.filter((promo) => getPromotionValidityStatus(promo).isCurrentlyValid),
    [promotions]
  );

  const [search, setSearch] = useState('');
  const [selectedPromoId, setSelectedPromoId] = useState<string>(validPromotions[0]?.id || '');
  const [categorySelections, setCategorySelections] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);

  const filteredPromotions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return validPromotions;
    return validPromotions.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.items.some(
          (it) =>
            (it.productName || '').toLowerCase().includes(q) ||
            (it.category || '').toLowerCase().includes(q) ||
            (it.sku || '').toLowerCase().includes(q)
        )
    );
  }, [validPromotions, search]);

  const selectedPromo = useMemo(
    () =>
      filteredPromotions.find((p) => p.id === selectedPromoId) ||
      validPromotions.find((p) => p.id === selectedPromoId) ||
      filteredPromotions[0] ||
      null,
    [filteredPromotions, validPromotions, selectedPromoId]
  );

  const handleSelectPromo = (promoId: string) => {
    setSelectedPromoId(promoId);
    setCategorySelections({});
    setError(null);
  };

  // Resolve each rule in selectedPromo
  const resolvedSlots = useMemo(() => {
    if (!selectedPromo) return [];

    return selectedPromo.items.map((rule, idx) => {
      if (rule.matchType === 'product') {
        const product = products.find((p) => p.id === rule.productId) || null;
        return {
          index: idx,
          rule,
          candidates: product ? [product] : ([] as Product[]),
          selectedProduct: product,
        };
      }

      const candidates = products
        .filter((p) => p.category === rule.category)
        .sort((a, b) => {
          const sa = a.stock?.[activeBranch] ?? 0;
          const sb = b.stock?.[activeBranch] ?? 0;
          if ((sb > 0 ? 1 : 0) !== (sa > 0 ? 1 : 0)) {
            return sb > 0 ? 1 : -1;
          }
          return a.name.localeCompare(b.name, 'es');
        });

      const explicitId = categorySelections[idx];
      let selectedProduct: Product | null = null;
      if (explicitId) {
        selectedProduct = candidates.find((p) => p.id === explicitId) || null;
      } else {
        const inStockCandidates = candidates.filter((p) => (p.stock?.[activeBranch] ?? 0) >= rule.quantity);
        if (inStockCandidates.length === 1) {
          selectedProduct = inStockCandidates[0];
        }
      }

      return {
        index: idx,
        rule,
        candidates,
        selectedProduct,
      };
    });
  }, [selectedPromo, products, activeBranch, categorySelections]);

  // Compute aggregated requested quantity per product across already-in-cart + promo slots
  const stockCheck = useMemo(() => {
    const promoNeededByProduct = new Map<string, number>();
    const unresolvedSlots: number[] = [];

    for (const slot of resolvedSlots) {
      if (!slot.selectedProduct) {
        unresolvedSlots.push(slot.index);
        continue;
      }
      const prev = promoNeededByProduct.get(slot.selectedProduct.id) || 0;
      promoNeededByProduct.set(slot.selectedProduct.id, prev + slot.rule.quantity);
    }

    const insufficientProducts: { product: Product; needed: number; available: number }[] = [];
    for (const [productId, addQty] of promoNeededByProduct.entries()) {
      const product = products.find((p) => p.id === productId);
      if (!product) continue;
      const alreadyInCart = existingQtyByProductId.get(productId) || 0;
      const available = product.stock?.[activeBranch] ?? 0;
      const totalNeeded = alreadyInCart + addQty;
      if (totalNeeded > available) {
        insufficientProducts.push({ product, needed: totalNeeded, available });
      }
    }

    return {
      unresolvedSlots,
      insufficientProducts,
      canApply:
        Boolean(selectedPromo) &&
        resolvedSlots.length > 0 &&
        unresolvedSlots.length === 0 &&
        insufficientProducts.length === 0,
    };
  }, [resolvedSlots, products, existingQtyByProductId, activeBranch, selectedPromo]);

  const pricePreview = useMemo(() => {
    if (!selectedPromo) {
      return { regularTotal: 0, giftValue: 0, promoTotal: 0, packageSavings: 0 };
    }
    let regularTotal = 0;
    let giftValue = 0;
    let paidRegularSum = 0;

    for (const slot of resolvedSlots) {
      if (!slot.selectedProduct) continue;
      const lineRegular = Number((slot.selectedProduct.price * slot.rule.quantity).toFixed(2));
      regularTotal += lineRegular;
      if (slot.rule.isGift) {
        giftValue += lineRegular;
      } else {
        paidRegularSum += lineRegular;
      }
    }

    regularTotal = Number(regularTotal.toFixed(2));
    giftValue = Number(giftValue.toFixed(2));
    paidRegularSum = Number(paidRegularSum.toFixed(2));

    let promoTotal = paidRegularSum;
    let packageSavings = 0;
    if (
      selectedPromo.benefitType === 'package_price' &&
      selectedPromo.packagePrice !== undefined
    ) {
      const target = Math.max(0, Number(selectedPromo.packagePrice.toFixed(2)));
      if (paidRegularSum > target) {
        promoTotal = target;
        packageSavings = Number((paidRegularSum - target).toFixed(2));
      } else {
        promoTotal = paidRegularSum;
      }
    }

    return { regularTotal, giftValue, promoTotal, packageSavings };
  }, [selectedPromo, resolvedSlots]);

  const handleConfirm = () => {
    setError(null);
    if (!selectedPromo) return;
    if (stockCheck.unresolvedSlots.length > 0) {
      setError('Selecciona una prenda específica para cada categoría incluida en el paquete.');
      return;
    }
    if (stockCheck.insufficientProducts.length > 0) {
      const first = stockCheck.insufficientProducts[0];
      setError(
        `Stock insuficiente para "${first.product.name}" en ${branchName} (disponible: ${first.available}, requerido total: ${first.needed}).`
      );
      return;
    }

    const resolvedItems: ResolvedPromotionItem[] = resolvedSlots
      .filter((s): s is typeof s & { selectedProduct: Product } => Boolean(s.selectedProduct))
      .map((s) => ({
        product: s.selectedProduct,
        quantity: s.rule.quantity,
        isGift: s.rule.isGift,
      }));

    onApply({
      promotion: selectedPromo,
      resolvedItems,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 no-print"
      role="dialog"
      aria-modal="true"
      aria-labelledby="promo-selector-title"
    >
      <div className="w-full max-w-4xl rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-stone-200 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900/60 flex items-center justify-center text-emerald-700 dark:text-emerald-400">
              <Gift className="w-4 h-4" />
            </div>
            <div>
              <h2
                id="promo-selector-title"
                className="text-base font-semibold text-stone-900 dark:text-zinc-100"
              >
                Aplicar Promoción / Paquete
              </h2>
              <p className="text-xs text-stone-500 dark:text-zinc-400">
                Sucursal activa: {branchName} · El stock de prendas y regalos se descuenta automáticamente.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-zinc-100 cursor-pointer"
            aria-label="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {validPromotions.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <div className="mx-auto w-11 h-11 rounded-xl bg-stone-100 dark:bg-zinc-800 flex items-center justify-center text-stone-500 dark:text-zinc-400">
              <Tag className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
              No hay promociones vigentes disponibles
            </h3>
            <p className="text-xs text-stone-500 dark:text-zinc-400 max-w-md mx-auto">
              Activa o crea un paquete promocional vigente en el módulo de Promociones para aplicarlo desde aquí.
            </p>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-stone-200 dark:divide-zinc-800">
            {/* Left: Promotion list */}
            <div className="lg:col-span-5 p-4 space-y-3 bg-stone-50/50 dark:bg-zinc-950/30">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar paquete o prenda..."
                  className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-9 pr-3 py-2 text-xs text-stone-900 dark:text-zinc-100"
                />
              </div>

              <div className="space-y-2 max-h-[380px] overflow-y-auto pr-0.5">
                {filteredPromotions.length === 0 ? (
                  <p className="py-6 text-center text-xs text-stone-500 dark:text-zinc-400">
                    Sin coincidencias para &ldquo;{search}&rdquo;.
                  </p>
                ) : (
                  filteredPromotions.map((promo) => {
                    const isSelected = selectedPromo?.id === promo.id;
                    const giftCount = promo.items.filter((i) => i.isGift).length;
                    return (
                      <button
                        key={promo.id}
                        type="button"
                        onClick={() => handleSelectPromo(promo.id)}
                        className={`w-full text-left rounded-lg border p-3 transition-colors cursor-pointer space-y-1.5 ${
                          isSelected
                            ? 'border-emerald-600 bg-emerald-50/70 dark:border-emerald-500 dark:bg-emerald-950/30'
                            : 'border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-stone-50 dark:hover:bg-zinc-800/60'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-semibold text-stone-900 dark:text-zinc-100">
                            {promo.name}
                          </span>
                          {promo.benefitType === 'package_price' && promo.packagePrice !== undefined ? (
                            <span className="shrink-0 font-mono-tabular text-[11px] font-bold text-amber-700 dark:text-amber-400">
                              {formatCurrency(promo.packagePrice)}
                            </span>
                          ) : (
                            <span className="shrink-0 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                              {giftCount} regalo(s)
                            </span>
                          )}
                        </div>
                        {promo.description && (
                          <p className="text-[11px] text-stone-500 dark:text-zinc-400 line-clamp-2">
                            {promo.description}
                          </p>
                        )}
                        <div className="flex items-center gap-2 text-[10.5px] text-stone-500 dark:text-zinc-400">
                          <span className="inline-flex items-center gap-1">
                            {promo.benefitType === 'package_price' ? (
                              <Package className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                            ) : (
                              <Gift className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                            )}
                            {promo.benefitType === 'package_price'
                              ? 'Precio fijo de paquete'
                              : 'Artículos de regalo ($0.00)'}
                          </span>
                          <span>·</span>
                          <span>{promo.items.length} componente(s)</span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right: Selected Promo Slots & Stock Verification */}
            <div className="lg:col-span-7 p-5 space-y-4">
              {selectedPromo && (
                <>
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                        {selectedPromo.name}
                      </h3>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium ${
                          selectedPromo.benefitType === 'package_price'
                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                            : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                        }`}
                      >
                        {selectedPromo.benefitType === 'package_price' &&
                        selectedPromo.packagePrice !== undefined
                          ? `Paquete fijo ${formatCurrency(selectedPromo.packagePrice)}`
                          : 'Incluye regalos a $0.00'}
                      </span>
                    </div>
                    {selectedPromo.description && (
                      <p className="text-xs text-stone-500 dark:text-zinc-400 mt-1">
                        {selectedPromo.description}
                      </p>
                    )}
                  </div>

                  {error && (
                    <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{error}</span>
                    </div>
                  )}

                  <div className="space-y-2.5">
                    <p className="text-xs font-medium text-stone-700 dark:text-zinc-300">
                      Prendas y accesorios del paquete ({branchName}):
                    </p>

                    {resolvedSlots.map((slot) => {
                      const prod = slot.selectedProduct;
                      const avail = prod ? prod.stock?.[activeBranch] ?? 0 : 0;
                      const alreadyInCart = prod ? existingQtyByProductId.get(prod.id) || 0 : 0;
                      const isInsufficient = prod ? alreadyInCart + slot.rule.quantity > avail : false;

                      return (
                        <div
                          key={slot.index}
                          className={`rounded-lg border p-3 text-xs space-y-2 ${
                            slot.rule.isGift
                              ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20'
                              : 'border-stone-200 dark:border-zinc-800 bg-stone-50/60 dark:bg-zinc-950/40'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="font-mono-tabular font-bold text-stone-900 dark:text-zinc-100">
                                {slot.rule.quantity}×
                              </span>
                              <span className="font-medium text-stone-800 dark:text-zinc-200">
                                {slot.rule.matchType === 'category'
                                  ? `Categoría: ${slot.rule.category}`
                                  : slot.rule.productName || prod?.name || slot.rule.sku || 'Producto'}
                              </span>
                            </div>
                            {slot.rule.isGift ? (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-700 dark:bg-emerald-600 text-white text-[10px] font-semibold">
                                <Gift className="w-3 h-3" />
                                REGALO $0.00
                              </span>
                            ) : (
                              <span className="text-[11px] font-medium text-stone-500 dark:text-zinc-400">
                                Incluido en paquete
                              </span>
                            )}
                          </div>

                          {slot.rule.matchType === 'category' ? (
                            <div>
                              <select
                                value={categorySelections[slot.index] || prod?.id || ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setCategorySelections((prev) => ({ ...prev, [slot.index]: val }));
                                  setError(null);
                                }}
                                className="w-full rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs text-stone-900 dark:text-zinc-100"
                              >
                                <option value="">
                                  -- Seleccionar prenda de {slot.rule.category} ({slot.candidates.length} disp.) --
                                </option>
                                {slot.candidates.map((cand) => {
                                  const candAvail = cand.stock?.[activeBranch] ?? 0;
                                  return (
                                    <option key={cand.id} value={cand.id} disabled={candAvail <= 0}>
                                      {cand.name} · {cand.sku} · Talla {cand.size} · {formatCurrency(cand.price)} (Stock: {candAvail})
                                    </option>
                                  );
                                })}
                              </select>
                            </div>
                          ) : null}

                          {prod ? (
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                              <span className="font-mono-tabular text-stone-600 dark:text-zinc-400">
                                {prod.sku} · Talla {prod.size} · {prod.color} · Catálogo:{' '}
                                {formatCurrency(prod.price)}
                              </span>
                              <span
                                className={`font-mono-tabular font-semibold ${
                                  isInsufficient
                                    ? 'text-red-600 dark:text-red-400'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                Stock {branchName}: {avail}
                                {alreadyInCart > 0 ? ` (${alreadyInCart} ya selec.)` : ''}
                              </span>
                            </div>
                          ) : slot.rule.matchType === 'product' ? (
                            <p className="text-[11px] text-red-600 dark:text-red-400">
                              El producto configurado ya no existe en el catálogo.
                            </p>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>

                  {/* Summary Preview */}
                  <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-950/60 p-3.5 space-y-1.5 text-xs">
                    <div className="flex justify-between text-stone-600 dark:text-zinc-400">
                      <span>Valor catálogo del paquete</span>
                      <span className="font-mono-tabular">{formatCurrency(pricePreview.regularTotal)}</span>
                    </div>
                    {pricePreview.giftValue > 0 && (
                      <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                        <span>Artículos de regalo ($0.00)</span>
                        <span className="font-mono-tabular">-{formatCurrency(pricePreview.giftValue)}</span>
                      </div>
                    )}
                    {pricePreview.packageSavings > 0 && (
                      <div className="flex justify-between text-amber-700 dark:text-amber-400">
                        <span>Ajuste por precio fijo de paquete</span>
                        <span className="font-mono-tabular">
                          -{formatCurrency(pricePreview.packageSavings)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between font-bold text-sm text-stone-900 dark:text-zinc-100 pt-1.5 border-t border-stone-200 dark:border-zinc-800">
                      <span>Total del paquete a agregar</span>
                      <span className="font-mono-tabular">{formatCurrency(pricePreview.promoTotal)}</span>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        <div className="px-6 py-4 border-t border-stone-200 dark:border-zinc-800 flex items-center justify-end gap-3 bg-stone-50/70 dark:bg-zinc-950/40">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 text-xs sm:text-sm font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            Cancelar
          </button>
          {validPromotions.length > 0 && (
            <button
              type="button"
              disabled={!stockCheck.canApply}
              onClick={handleConfirm}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-medium disabled:opacity-40 cursor-pointer"
            >
              <Check className="w-4 h-4" />
              <span>Aplicar paquete</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

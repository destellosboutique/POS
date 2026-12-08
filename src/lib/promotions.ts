import type { BranchId, Product, Promotion } from '../types/boutique';

export function getLocalTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getPromotionValidityStatus(
  promo: Promotion,
  todayYmd = getLocalTodayYmd()
): {
  code: 'vigente' | 'programada' | 'expirada' | 'inactiva';
  label: string;
  isCurrentlyValid: boolean;
} {
  if (!promo.active) {
    return { code: 'inactiva', label: 'Inactiva', isCurrentlyValid: false };
  }
  if (promo.startDate && todayYmd < promo.startDate) {
    return { code: 'programada', label: 'Programada', isCurrentlyValid: false };
  }
  if (promo.endDate && todayYmd > promo.endDate) {
    return { code: 'expirada', label: 'Expirada', isCurrentlyValid: false };
  }
  return { code: 'vigente', label: 'Vigente', isCurrentlyValid: true };
}

export function isPromotionApplicableToBranch(promo: Promotion, branchId: BranchId): boolean {
  const promoBranchId = promo.branchId ?? null;
  return !promoBranchId || promoBranchId === branchId;
}

export interface AutoPromoGiftMatch {
  promotion: Promotion;
  addedGifts: { product: Product; quantity: number }[];
  stockWarnings: string[];
}

export function resolveAutoPromotionsForProduct({
  triggerProduct,
  promotions,
  products,
  activeBranch,
  branchName,
  currentQtyByProductId,
  alreadyAppliedPromoIds,
}: {
  triggerProduct: Product;
  promotions: Promotion[];
  products: Product[];
  activeBranch: BranchId;
  branchName: string;
  currentQtyByProductId: Map<string, number>;
  alreadyAppliedPromoIds: Set<string>;
}): AutoPromoGiftMatch[] {
  const todayYmd = getLocalTodayYmd();
  const matches: AutoPromoGiftMatch[] = [];
  const qtyMap = new Map(currentQtyByProductId);

  for (const promo of promotions) {
    if (alreadyAppliedPromoIds.has(promo.id)) continue;
    if (!isPromotionApplicableToBranch(promo, activeBranch)) continue;
    if (!getPromotionValidityStatus(promo, todayYmd).isCurrentlyValid) continue;

    const triggerRules = promo.items.filter((it) => !it.isGift);
    const giftRules = promo.items.filter((it) => it.isGift);
    if (triggerRules.length === 0 || giftRules.length === 0) continue;

    const matchesTrigger = triggerRules.some((rule) => {
      if (rule.matchType === 'product') {
        return rule.productId === triggerProduct.id;
      }
      return Boolean(rule.category) && rule.category === triggerProduct.category;
    });
    if (!matchesTrigger) continue;

    const addedGifts: { product: Product; quantity: number }[] = [];
    const stockWarnings: string[] = [];

    for (const rule of giftRules) {
      const requestedQty = Math.max(1, Math.floor(Number(rule.quantity) || 1));
      let giftProduct: Product | null = null;

      if (rule.matchType === 'product') {
        giftProduct =
          products.find((p) => p.id === rule.productId && p.active !== false) || null;
      } else if (rule.category) {
        const categoryCandidates = products.filter(
          (p) => p.active !== false && p.category === rule.category
        );
        giftProduct =
          categoryCandidates.find(
            (p) => (p.stock?.[activeBranch] ?? 0) - (qtyMap.get(p.id) || 0) >= requestedQty
          ) ||
          categoryCandidates.find(
            (p) => (p.stock?.[activeBranch] ?? 0) - (qtyMap.get(p.id) || 0) > 0
          ) ||
          categoryCandidates[0] ||
          null;
      }

      if (!giftProduct) {
        stockWarnings.push(
          `${rule.productName || rule.category || 'Regalo'} (no encontrado en catálogo)`
        );
        continue;
      }

      const avail = giftProduct.stock?.[activeBranch] ?? 0;
      const used = qtyMap.get(giftProduct.id) || 0;
      const remaining = Math.max(0, avail - used);

      if (remaining <= 0) {
        stockWarnings.push(`${giftProduct.name} (sin stock en ${branchName})`);
        continue;
      }

      const qtyToAdd = Math.min(requestedQty, remaining);
      addedGifts.push({ product: giftProduct, quantity: qtyToAdd });
      qtyMap.set(giftProduct.id, used + qtyToAdd);

      if (qtyToAdd < requestedQty) {
        stockWarnings.push(
          `${giftProduct.name} (solo ${qtyToAdd} de ${requestedQty} disp. en ${branchName})`
        );
      }
    }

    matches.push({
      promotion: promo,
      addedGifts,
      stockWarnings,
    });
  }

  return matches;
}

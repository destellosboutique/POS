import React, { useMemo, useState } from 'react';
import { Banknote, ChevronDown, ChevronUp, Coins, Minus, Plus, RotateCcw } from 'lucide-react';
import {
  BILL_DENOMINATIONS,
  COIN_DENOMINATIONS,
  MXN_DENOMINATIONS,
  computeDenominationTotals,
  createEmptyDenominationCounts,
  roundCurrency,
} from '../lib/cashRegister';
import { formatCurrency } from '../lib/utils';

interface MxnDenominationCounterProps {
  counts: Record<string, number>;
  onChange: (nextCounts: Record<string, number>, nextTotal: number) => void;
  onClear?: () => void;
  hasCountedInput?: boolean;
  defaultOpen?: boolean;
  collapsible?: boolean;
  subtitle?: string;
  compact?: boolean;
}

export function MxnDenominationCounter({
  counts,
  onChange,
  onClear,
  hasCountedInput = false,
  defaultOpen = true,
  collapsible = true,
  subtitle = 'Arqueo rápido MXN (actualiza el efectivo contado)',
  compact = false,
}: MxnDenominationCounterProps) {
  const [expanded, setExpanded] = useState(defaultOpen);

  const totals = useMemo(() => computeDenominationTotals(counts), [counts]);

  const updateCount = (key: string, nextRaw: number) => {
    const cleanQty = Math.max(0, Math.floor(Number.isFinite(nextRaw) ? nextRaw : 0));
    const next = { ...counts, [key]: cleanQty };
    const nextTotal = roundCurrency(
      MXN_DENOMINATIONS.reduce((sum, d) => sum + (next[d.key] || 0) * d.value, 0)
    );
    onChange(next, nextTotal);
  };

  const handleClear = () => {
    const empty = createEmptyDenominationCounts();
    onChange(empty, 0);
    onClear?.();
  };

  const isVisible = collapsible ? expanded : true;

  return (
    <div className="rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/60 overflow-hidden">
      {collapsible ? (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-stone-100/80 dark:hover:bg-zinc-900/60 transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2 text-xs font-semibold text-stone-800 dark:text-zinc-200">
            <Coins className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
            <span>Usar contador de billetes y monedas (MXN)</span>
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="font-mono-tabular text-xs font-semibold text-stone-700 dark:text-zinc-300">
              {formatCurrency(totals.grandTotal)}
            </span>
            {expanded ? (
              <ChevronUp className="w-4 h-4 text-stone-400" />
            ) : (
              <ChevronDown className="w-4 h-4 text-stone-400" />
            )}
          </span>
        </button>
      ) : (
        <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 border-b border-stone-200 dark:border-zinc-800">
          <span className="inline-flex items-center gap-2 text-xs font-semibold text-stone-800 dark:text-zinc-200">
            <Coins className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
            <span>Contador de billetes y monedas (MXN)</span>
          </span>
          <span className="font-mono-tabular text-xs font-semibold text-stone-700 dark:text-zinc-300">
            {formatCurrency(totals.grandTotal)}
          </span>
        </div>
      )}

      {isVisible && (
        <div
          className={`px-3.5 pb-3.5 pt-2.5 space-y-3 ${
            collapsible ? 'border-t border-stone-200 dark:border-zinc-800' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-stone-500 dark:text-zinc-400">{subtitle}</span>
            <button
              type="button"
              onClick={handleClear}
              disabled={totals.totalUnits === 0 && !hasCountedInput}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-600 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-zinc-100 disabled:opacity-40 cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Limpiar conteo</span>
            </button>
          </div>

          <div className={compact ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : 'space-y-3'}>
            {/* Billetes */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-stone-600 dark:text-zinc-400">
                <span className="inline-flex items-center gap-1.5">
                  <Banknote className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                  <span>Billetes</span>
                </span>
                <span className="font-mono-tabular text-stone-700 dark:text-zinc-300">
                  {formatCurrency(totals.billsTotal)}
                </span>
              </div>
              <div className="divide-y divide-stone-200/70 dark:divide-zinc-800/80 rounded-lg border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
                {BILL_DENOMINATIONS.map((denom) => {
                  const qty = counts[denom.key] || 0;
                  const rowSubtotal = roundCurrency(qty * denom.value);
                  return (
                    <div
                      key={denom.key}
                      className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-medium text-stone-800 dark:text-zinc-200 min-w-[90px]">
                        {denom.label}
                      </span>
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => updateCount(denom.key, qty - 1)}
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
                            updateCount(denom.key, digits ? Number(digits) : 0);
                          }}
                          className="w-12 rounded border border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 px-1.5 py-0.5 text-center font-mono-tabular text-xs text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-amber-600/50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <button
                          type="button"
                          onClick={() => updateCount(denom.key, qty + 1)}
                          aria-label={`Sumar ${denom.label}`}
                          className="w-6 h-6 rounded border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-stone-600 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                      <span
                        className={`font-mono-tabular text-right min-w-[74px] ${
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
                  {formatCurrency(totals.coinsTotal)}
                </span>
              </div>
              <div className="divide-y divide-stone-200/70 dark:divide-zinc-800/80 rounded-lg border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
                {COIN_DENOMINATIONS.map((denom) => {
                  const qty = counts[denom.key] || 0;
                  const rowSubtotal = roundCurrency(qty * denom.value);
                  return (
                    <div
                      key={denom.key}
                      className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-medium text-stone-800 dark:text-zinc-200 min-w-[90px]">
                        {denom.label}
                      </span>
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => updateCount(denom.key, qty - 1)}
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
                            updateCount(denom.key, digits ? Number(digits) : 0);
                          }}
                          className="w-12 rounded border border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 px-1.5 py-0.5 text-center font-mono-tabular text-xs text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-amber-600/50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <button
                          type="button"
                          onClick={() => updateCount(denom.key, qty + 1)}
                          aria-label={`Sumar ${denom.label}`}
                          className="w-6 h-6 rounded border border-stone-200 dark:border-zinc-700 flex items-center justify-center text-stone-600 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                      <span
                        className={`font-mono-tabular text-right min-w-[74px] ${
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
        </div>
      )}
    </div>
  );
}

export function formatDenominationBreakdownText(counts: Record<string, number>): string {
  const totals = computeDenominationTotals(counts);
  const parts = MXN_DENOMINATIONS.filter((d) => (counts[d.key] || 0) > 0).map(
    (d) => `${counts[d.key]}x${d.shortLabel}`
  );
  if (parts.length === 0) return '';
  return `Arqueo: ${parts.join(', ')} = ${formatCurrency(totals.grandTotal)}`;
}

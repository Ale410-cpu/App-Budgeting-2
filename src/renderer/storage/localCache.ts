import { initialAssets, initialBudgetCategories, initialTransactions } from '../appDefaults';
import { type Asset, type BudgetCategory, type BudgetSubcategory, type Transaction } from '../types';

export const STORAGE_KEY = 'budget-ledger-transactions-v1';
export const ORDER_STORAGE_KEY = 'budget-ledger-transactions-order-v1';
export const BUDGET_STORAGE_KEY = 'budget-ledger-budget-categories-v1';
export const ASSET_STORAGE_KEY = 'budget-ledger-assets-v1';
export const ASSET_TX_STORAGE_KEY = 'budget-ledger-asset-transactions-v1';
export const OPENING_CASH_STORAGE_KEY = 'budget-ledger-opening-cash-v1';
export const OPENING_NET_WORTH_STORAGE_KEY = 'budget-ledger-opening-net-worth-v1';
export const OPENING_DATE_STORAGE_KEY = 'budget-ledger-opening-date-v1';
export const RECURRING_TX_STORAGE_KEY = 'budget-ledger-recurring-transactions-v1';
export const PAC_STORAGE_KEY = 'budget-ledger-pac-v1';
export const MORTGAGE_STORAGE_KEY = 'budget-ledger-mortgages-v1';
export const SUBSCRIPTION_STORAGE_KEY = 'budget-ledger-subscriptions-v1';
export const ACCOUNT_INITIAL_CAPITALS_STORAGE_KEY = 'budget-ledger-account-initial-capitals-v1';
export const ACCOUNTS_STORAGE_KEY = 'budget-ledger-accounts-v1';
export const DATA_HEALTH_IGNORED_KEY = 'budget-data-health-ignored-v1';
export const DATA_HEALTH_NOTIFIED_KEY = 'budget-data-health-notified-v1';
export const DATA_HEALTH_NOTIFY_KEY = 'budget-data-health-notify-v1';
export const DATA_HEALTH_LAST_RUN_KEY = 'budget-data-health-last-run-v1';
export const HIDE_NUMBERS_STORAGE_KEY = 'budget-ledger-hide-numbers-v1';
export const CASHBACK_RULES_STORAGE_KEY = 'budget-ledger-cashback-rules-v1';

// === Aggiornamenti da GitHub ===
// L'app non usa alcun token GitHub: gli aggiornamenti vengono cercati solo
// su release **pubbliche** di una repository pubblica, senza autenticazione.
export const LEGACY_GITHUB_TOKEN_STORAGE_KEY = 'budget_github_token';

/**
 * Rimuove il token GitHub dalle vecchie installazioni.
 *
 * Nelle versioni precedenti il token poteva restare in chiaro in
 * `localStorage` (o dentro `user-data.json`): ora non serve più alcuna
 * credenziale, quindi viene semplicemente cancellato.
 */
export function purgeLegacyGithubToken(): void {
  try {
    window.localStorage.removeItem(LEGACY_GITHUB_TOKEN_STORAGE_KEY);
  } catch {}
}

/**
 * Copia locale dei dati in `localStorage`, divisa per entità.
 *
 * Non è la fonte dei dati: serve solo a mostrare subito l'ultimo stato
 * all'avvio, prima che il file principale sia letto. Si scrive in un unico
 * punto (il salvataggio automatico) dallo stesso payload che finisce nel
 * file, così copia locale e file non possono divergere.
 *
 * Restituisce `false` se lo spazio di `localStorage` è esaurito.
 */
/** Chiavi della copia locale per entità (stesso ordine di `writeLocalDataCache`). */
const LOCAL_DATA_CACHE_KEYS = [
  STORAGE_KEY,
  ORDER_STORAGE_KEY,
  BUDGET_STORAGE_KEY,
  ASSET_STORAGE_KEY,
  OPENING_CASH_STORAGE_KEY,
  OPENING_NET_WORTH_STORAGE_KEY,
  OPENING_DATE_STORAGE_KEY,
  ASSET_TX_STORAGE_KEY,
  RECURRING_TX_STORAGE_KEY,
  PAC_STORAGE_KEY,
  MORTGAGE_STORAGE_KEY,
  CASHBACK_RULES_STORAGE_KEY,
  SUBSCRIPTION_STORAGE_KEY,
  ACCOUNTS_STORAGE_KEY,
  ACCOUNT_INITIAL_CAPITALS_STORAGE_KEY,
];

/** Cancella la copia locale in chiaro (usata quando si attiva la cifratura). */
export function clearLocalDataCache(): void {
  for (const key of LOCAL_DATA_CACHE_KEYS) {
    try {
      window.localStorage.removeItem(key);
    } catch {}
  }
}

export function writeLocalDataCache(payload: Record<string, unknown>): boolean {
  const entries: Array<[string, unknown]> = [
    [STORAGE_KEY, payload.transactions],
    [ORDER_STORAGE_KEY, payload.transactionOrder],
    [BUDGET_STORAGE_KEY, payload.budgetCategories],
    [ASSET_STORAGE_KEY, payload.assets],
    [OPENING_CASH_STORAGE_KEY, payload.openingCash],
    [OPENING_NET_WORTH_STORAGE_KEY, payload.openingNetWorth],
    [OPENING_DATE_STORAGE_KEY, payload.openingDate],
    [ASSET_TX_STORAGE_KEY, payload.assetTransactions],
    [RECURRING_TX_STORAGE_KEY, payload.recurringTransactions],
    [PAC_STORAGE_KEY, payload.pianiAccumulo],
    [MORTGAGE_STORAGE_KEY, payload.mortgages],
    [CASHBACK_RULES_STORAGE_KEY, payload.cashbackRules],
    [SUBSCRIPTION_STORAGE_KEY, payload.subscriptions],
    [ACCOUNTS_STORAGE_KEY, payload.accounts],
    [ACCOUNT_INITIAL_CAPITALS_STORAGE_KEY, payload.accountInitialCapitals],
    [HIDE_NUMBERS_STORAGE_KEY, payload.hideNumbers],
  ];
  let ok = true;
  for (const [key, value] of entries) {
    if (value === undefined) continue;
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      ok = false;
    }
  }
  return ok;
}

export function safeJsonParse<T>(raw: string, fallbackValue: T): T {
  try {
    return JSON.parse(raw, (key, value) => {
      // Prototype pollution mitigation
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        return undefined;
      }
      return value;
    }) as T;
  } catch {
    return fallbackValue;
  }
}

export function loadStoredValue<T>(storageKey: string, fallbackValue: T): T {
  if (typeof window === 'undefined') {
    return fallbackValue;
  }

  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      return fallbackValue;
    }
    return safeJsonParse<T>(raw, fallbackValue);
  } catch {
    return fallbackValue;
  }
}

export function normalizeBudgetSubcategory(input: Partial<BudgetSubcategory>, fallbackIndex: number): BudgetSubcategory {
  return {
    id: typeof input.id === 'string' && input.id.trim() ? input.id : `subcat-${fallbackIndex}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    name: typeof input.name === 'string' ? input.name : '',
    limit: typeof input.limit === 'number' && Number.isFinite(input.limit) ? input.limit : 0,
    note: typeof input.note === 'string' ? input.note : '',
  };
}

export function normalizeBudgetCategory(input: Partial<BudgetCategory>, fallbackIndex: number): BudgetCategory {
  return {
    id: typeof input.id === 'string' && input.id.trim() ? input.id : `budget-${fallbackIndex}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    name: typeof input.name === 'string' ? input.name : '',
    limit: typeof input.limit === 'number' && Number.isFinite(input.limit) ? input.limit : 0,
    color: typeof input.color === 'string' ? input.color : '#38bdf8',
    note: typeof input.note === 'string' ? input.note : '',
    subcategories: Array.isArray(input.subcategories)
      ? input.subcategories.map((subcategory, index) => normalizeBudgetSubcategory(subcategory, index))
      : [],
  };
}

export function loadStoredTransactions(): Transaction[] {
  if (typeof window === 'undefined') {
    return initialTransactions;
  }

  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return initialTransactions;
  }
  if (!raw) {
    return initialTransactions;
  }

  const parsed = safeJsonParse<Transaction[]>(raw, initialTransactions);

  if (!Array.isArray(parsed)) {
    return initialTransactions;
  }

  return parsed
    .map((transaction) => ({
      ...transaction,
      subcategory: typeof transaction.subcategory === 'string' ? transaction.subcategory : '',
      createdAt: typeof transaction.createdAt === 'number' ? transaction.createdAt : Date.now(),
      needsReimbursement: Boolean(transaction.needsReimbursement),
      reimbursesTransactionId: typeof transaction.reimbursesTransactionId === 'string' ? transaction.reimbursesTransactionId : undefined,
    }))
    .sort((left, right) => right.createdAt - left.createdAt);
}

export function loadStoredTransactionOrder() {
  try {
    const raw = window.localStorage.getItem(ORDER_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = safeJsonParse<unknown>(raw, []);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
  } catch {
    return [];
  }
}

export function mergeDuplicateCategories(categories: BudgetCategory[]): BudgetCategory[] {
  if (!Array.isArray(categories)) return [];
  const merged: BudgetCategory[] = [];

  for (const cat of categories) {
    if (!cat || typeof cat.name !== 'string') continue;
    const trimmedName = cat.name.trim();
    if (!trimmedName) continue;

    const existing = merged.find(c => c.name.toLowerCase().trim() === trimmedName.toLowerCase());

    if (existing) {
      // Fusion of Category limits
      const existingLimitType = existing.limitType || 'fixed';
      const catLimitType = cat.limitType || 'fixed';

      if (existingLimitType === 'percentage' || catLimitType === 'percentage') {
        existing.limitType = 'percentage';
        const p1 = existingLimitType === 'percentage' ? (existing.limitPercent ?? 0) : 0;
        const p2 = catLimitType === 'percentage' ? (cat.limitPercent ?? 0) : 0;
        existing.limitPercent = Math.min(100, p1 + p2);
        existing.limit = 0;
      } else {
        existing.limitType = 'fixed';
        existing.limit = (existing.limit || 0) + (cat.limit || 0);
        existing.limitPercent = undefined;
      }

      // Fusion of Notes
      if (cat.note && cat.note.trim()) {
        const catNoteTrimmed = cat.note.trim();
        if (!existing.note) {
          existing.note = catNoteTrimmed;
        } else if (!existing.note.includes(catNoteTrimmed)) {
          existing.note = `${existing.note}; ${catNoteTrimmed}`;
        }
      }

      // Fusion of Subcategories
      const mergedSubs: BudgetSubcategory[] = [...existing.subcategories];
      if (Array.isArray(cat.subcategories)) {
        for (const sub of cat.subcategories) {
          if (!sub || typeof sub.name !== 'string') continue;
          const trimmedSubName = sub.name.trim();
          if (!trimmedSubName) continue;

          const existingSub = mergedSubs.find(s => s.name.toLowerCase().trim() === trimmedSubName.toLowerCase());
          if (existingSub) {
            const subLimitType = sub.limitType || 'fixed';
            const existingSubLimitType = existingSub.limitType || 'fixed';

            if (existingSubLimitType === 'percentage' || subLimitType === 'percentage') {
              existingSub.limitType = 'percentage';
              const sp1 = existingSubLimitType === 'percentage' ? (existingSub.limitPercent ?? 0) : 0;
              const sp2 = subLimitType === 'percentage' ? (sub.limitPercent ?? 0) : 0;
              existingSub.limitPercent = Math.min(100, sp1 + sp2);
              existingSub.limit = 0;
            } else {
              existingSub.limitType = 'fixed';
              existingSub.limit = (existingSub.limit || 0) + (sub.limit || 0);
              existingSub.limitPercent = undefined;
            }

            if (sub.note && sub.note.trim()) {
              const subNoteTrimmed = sub.note.trim();
              if (!existingSub.note) {
                existingSub.note = subNoteTrimmed;
              } else if (!existingSub.note.includes(subNoteTrimmed)) {
                existingSub.note = `${existingSub.note}; ${subNoteTrimmed}`;
              }
            }
          } else {
            mergedSubs.push({
              ...sub,
              name: trimmedSubName,
            });
          }
        }
      }
      existing.subcategories = mergedSubs;
    } else {
      merged.push({
        ...cat,
        name: trimmedName,
        subcategories: Array.isArray(cat.subcategories)
          ? cat.subcategories
              .filter(sub => sub && typeof sub.name === 'string')
              .map(sub => ({
                ...sub,
                name: sub.name.trim(),
              }))
          : [],
      });
    }
  }

  // Sort categories alphabetically by name (locale-aware, case-insensitive)
  const sorted = [...merged].sort((a, b) => a.name.localeCompare(b.name, 'it', { sensitivity: 'base' }));

  // Also sort subcategories for each category alphabetically by name
  sorted.forEach((cat) => {
    if (cat.subcategories && Array.isArray(cat.subcategories)) {
      cat.subcategories.sort((a, b) => a.name.localeCompare(b.name, 'it', { sensitivity: 'base' }));
    }
  });

  return sorted;
}

export function loadStoredBudgetCategories(): BudgetCategory[] {
  const loadedCategories = loadStoredValue<BudgetCategory[]>(BUDGET_STORAGE_KEY, initialBudgetCategories);

  const normalized = Array.isArray(loadedCategories) && loadedCategories.length > 0
    ? loadedCategories.map((category, index) => normalizeBudgetCategory(category, index))
    : initialBudgetCategories;

  return mergeDuplicateCategories(normalized);
}

export function loadStoredAssets(): Asset[] {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(ASSET_STORAGE_KEY) : null;
    if (raw !== null) {
      const parsed = safeJsonParse<Asset[]>(raw, initialAssets);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return initialAssets;
}

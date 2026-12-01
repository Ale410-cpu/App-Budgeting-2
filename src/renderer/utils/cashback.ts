/**
 * Calcoli delle regole Cashback / Saveback, separati dalla UI per poterli testare.
 */

/** Vero se la transazione è un giroconto/trasferimento (esclusa da spese e cashback). */
export function isTransferCategory(category?: string, subcategory?: string): boolean {
  if (!category && !subcategory) return false;
  const cat = (category || '').trim().toLowerCase();
  const sub = (subcategory || '').trim().toLowerCase();
  const keywords = ['trasferimento', 'trasferimenti', 'giroconto', 'giroconti', 'transfer', 'transfers'];
  return keywords.some((kw) => cat.includes(kw) || sub.includes(kw));
}

export type CashbackRuleInput = {
  account: string;
  percentage: number;
  /** Tetto mensile; undefined o 0 = nessun tetto. */
  monthlyCap?: number;
};

export type CashbackTransactionInput = {
  date: string;
  account?: string;
  amount: number;
  kind: 'expense' | 'income';
  category?: string;
  subcategory?: string;
};

export type CashbackAccrual = {
  /** Somma delle spese che danno diritto al cashback nel mese. */
  qualifyingSpent: number;
  /** Cashback maturato, già limitato dal tetto mensile. */
  accrued: number;
  capReached: boolean;
  matchingCount: number;
};

/**
 * Cashback maturato nel mese `monthStr` (YYYY-MM): percentuale delle spese del
 * conto della regola, esclusi giroconti ed entrate, limitata dal tetto mensile.
 */
export function computeCashbackAccrual(
  rule: CashbackRuleInput,
  transactions: CashbackTransactionInput[],
  monthStr: string
): CashbackAccrual {
  const ruleAccount = rule.account.trim().toLowerCase();
  const matching = transactions.filter(
    (tx) =>
      tx.kind === 'expense' &&
      tx.date.startsWith(monthStr) &&
      !isTransferCategory(tx.category, tx.subcategory) &&
      tx.account?.trim().toLowerCase() === ruleAccount
  );
  const qualifyingSpent = matching.reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
  let accrued = (qualifyingSpent * rule.percentage) / 100;
  let capReached = false;
  if (rule.monthlyCap && rule.monthlyCap > 0 && accrued >= rule.monthlyCap) {
    accrued = rule.monthlyCap;
    capReached = true;
  }
  return { qualifyingSpent, accrued, capReached, matchingCount: matching.length };
}

/** Data (YYYY-MM-DD) del giorno `day` nel mese indicato, ridotto all'ultimo giorno se il mese è più corto. */
function clampedDate(year: number, monthIndex: number, day: number): Date {
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  return new Date(year, monthIndex, Math.min(Math.max(1, day), daysInMonth));
}

function toIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Prossima data di accredito/investimento di una regola: il giorno scelto di
 * questo mese, oppure del mese successivo se è già passato o se la regola è
 * già stata eseguita questo mese. Nei mesi più corti si usa l'ultimo giorno.
 */
export function nextCashbackDate(
  dayOfMonth: number,
  today: Date,
  alreadyExecutedThisMonth: boolean
): { iso: string; daysRemaining: number } {
  const y = today.getFullYear();
  const m = today.getMonth();
  let sched = clampedDate(y, m, dayOfMonth);
  if (today.getDate() > sched.getDate() || alreadyExecutedThisMonth) {
    sched = clampedDate(y, m + 1, dayOfMonth);
  }
  const startOfToday = new Date(y, m, today.getDate()).getTime();
  const daysRemaining = Math.max(0, Math.round((sched.getTime() - startOfToday) / 86400000));
  return { iso: toIso(sched), daysRemaining };
}

/** Mese YYYY-MM spostato di `delta` mesi. */
export function shiftMonth(monthStr: string, delta: number): string {
  const [y, m] = monthStr.split('-').map((v) => parseInt(v, 10));
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function monthOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export type CashbackSettlementRule = CashbackRuleInput & {
  investmentDayOfMonth: number;
  lastInvestedDate?: string;
  isActive?: boolean;
};

export type CashbackSettlement = {
  /** Mese delle spese che maturano l'accredito (il mese precedente). */
  accrualMonth: string;
  accrual: CashbackAccrual;
  /** Già registrato in questo mese: non va ripetuto. */
  alreadyExecuted: boolean;
  /** Il giorno di accredito di questo mese è arrivato e non è ancora stato registrato. */
  isDue: boolean;
  /** Data di accredito di questo mese (YYYY-MM-DD). */
  dueDate: string;
};

/**
 * Accredito del mese corrente: il cashback si calcola sulle spese del mese
 * precedente e si registra una sola volta al mese, dal giorno scelto in poi.
 */
export function cashbackSettlement(
  rule: CashbackSettlementRule,
  transactions: CashbackTransactionInput[],
  today: Date
): CashbackSettlement {
  const currentMonth = monthOf(today);
  const accrualMonth = shiftMonth(currentMonth, -1);
  const accrual = computeCashbackAccrual(rule, transactions, accrualMonth);
  const alreadyExecuted = Boolean(rule.lastInvestedDate && rule.lastInvestedDate.startsWith(currentMonth));
  const due = clampedDate(today.getFullYear(), today.getMonth(), rule.investmentDayOfMonth || 1);
  const isDue = rule.isActive !== false && !alreadyExecuted && today.getDate() >= due.getDate();
  return { accrualMonth, accrual, alreadyExecuted, isDue, dueDate: toIso(due) };
}

/**
 * Stima dell'accredito che avverrà nel mese `creditMonth`: per i mesi già
 * iniziati usa le spese reali del mese precedente (anche parziali), per i mesi
 * futuri la media degli ultimi 3 mesi completi. Senza storico la stima è 0.
 */
export function estimateCashbackCredit(
  rule: CashbackRuleInput,
  transactions: CashbackTransactionInput[],
  creditMonth: string,
  today: Date
): number {
  const currentMonth = monthOf(today);
  const accrualMonth = shiftMonth(creditMonth, -1);
  if (accrualMonth <= currentMonth) {
    return computeCashbackAccrual(rule, transactions, accrualMonth).accrued;
  }
  const history = [1, 2, 3].map((back) => computeCashbackAccrual(rule, transactions, shiftMonth(currentMonth, -back)));
  const withSpending = history.filter((h) => h.qualifyingSpent > 0);
  if (withSpending.length === 0) return 0;
  return withSpending.reduce((sum, h) => sum + h.accrued, 0) / withSpending.length;
}

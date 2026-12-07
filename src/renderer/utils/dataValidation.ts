/**
 * Validazione dei dati letti da un file (avvio, iCloud Drive, backup, import).
 *
 * Viene applicata *dopo* `migrateUserData`: le migrazioni portano il file allo
 * schema corrente, qui ci si assicura che ogni campo abbia il tipo che il
 * resto dell'app si aspetta. Un importo salvato come testo, una data mancante
 * o un `kind` sconosciuto altrimenti arriverebbero fino ai calcoli (NaN nei
 * saldi, crash nei grafici).
 *
 * Regole:
 * - non si eliminano mai record dell'utente: si scartano solo le voci che non
 *   sono oggetti (per esempio `null`);
 * - i campi sconosciuti restano dove sono (potrebbero venire da una versione
 *   più recente dell'app);
 * - ogni correzione viene contata, così l'app può dire cosa ha sistemato.
 */

import type { CashbackRule } from '../components/CashbackManager';
import type {
  Asset,
  AssetTransaction,
  BudgetCategory,
  BudgetSubcategory,
  Mortgage,
  MortgageRenegotiation,
  PAC,
  RecurringTransaction,
  Subscription,
  Transaction,
} from '../types';
import { roundMoney } from './money';
import { getTodayIso } from './recurringSchedule';

type AnyRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is AnyRecord =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ITALIAN_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

/** Data locale `YYYY-MM-DD` di un timestamp. */
function isoFromTimestamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Registro delle correzioni fatte su una lista. */
class RepairLog {
  private counts = new Map<string, number>();

  add(label: string) {
    this.counts.set(label, (this.counts.get(label) ?? 0) + 1);
  }

  describe(): string[] {
    return Array.from(this.counts.entries()).map(([label, count]) => `${label}: ${count}`);
  }
}

/**
 * Lettore di un singolo record: ogni metodo restituisce il valore del campo
 * con il tipo giusto e annota se ha dovuto correggerlo.
 */
class FieldReader {
  constructor(
    private readonly item: AnyRecord,
    readonly log: RepairLog,
    private readonly label: string,
  ) {}

  private repaired(field: string) {
    this.log.add(`${this.label}, campo "${field}" corretto`);
  }

  string(field: string, fallback = ''): string {
    const value = this.item[field];
    if (typeof value === 'string') return value;
    if (value === undefined || value === null) {
      if (fallback !== '') this.repaired(field);
      return fallback;
    }
    this.repaired(field);
    return typeof value === 'number' || typeof value === 'boolean' ? String(value) : fallback;
  }

  optionalString(field: string): string | undefined {
    const value = this.item[field];
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string') return value;
    this.repaired(field);
    return typeof value === 'number' ? String(value) : undefined;
  }

  number(field: string, fallback = 0, { money = false } = {}): number {
    const value = this.item[field];
    let parsed: number | null = null;
    if (typeof value === 'number' && Number.isFinite(value)) parsed = value;
    else if (typeof value === 'string' && value.trim()) {
      const n = Number(value.trim().replace(',', '.'));
      if (Number.isFinite(n)) parsed = n;
    }
    if (parsed === null) {
      if (value !== undefined) this.repaired(field);
      return fallback;
    }
    if (typeof value !== 'number') this.repaired(field);
    return money ? roundMoney(parsed) : parsed;
  }

  optionalNumber(field: string): number | undefined {
    const value = this.item[field];
    if (value === undefined || value === null || value === '') return undefined;
    return this.number(field, 0);
  }

  boolean(field: string, fallback: boolean): boolean {
    const value = this.item[field];
    if (typeof value === 'boolean') return value;
    if (value === undefined) return fallback;
    this.repaired(field);
    if (value === 'true' || value === 1) return true;
    if (value === 'false' || value === 0) return false;
    return fallback;
  }

  optionalBoolean(field: string): boolean | undefined {
    const value = this.item[field];
    if (value === undefined || value === null) return undefined;
    return this.boolean(field, false);
  }

  oneOf<T extends string>(field: string, allowed: readonly T[], fallback: T): T {
    const value = this.item[field];
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
    this.repaired(field);
    return fallback;
  }

  /**
   * Data `YYYY-MM-DD`. Accetta anche un timestamp ISO completo (ne tiene il
   * giorno) e il formato italiano `gg/mm/aaaa`. Una data presente ma non
   * riconosciuta resta com'è: sostituirla sposterebbe il movimento in un
   * altro mese, cambiando budget e saldi. Solo se manca si usa `fallback`.
   */
  date(field: string, fallback: () => string): string {
    const value = this.item[field];
    if (typeof value === 'string') {
      const text = value.trim();
      if (ISO_DATE.test(text)) {
        if (text !== value) this.repaired(field);
        return text;
      }
      if (ISO_DATE.test(text.slice(0, 10))) {
        this.repaired(field);
        return text.slice(0, 10);
      }
      const it = ITALIAN_DATE.exec(text);
      if (it) {
        this.repaired(field);
        return `${it[3]}-${it[2].padStart(2, '0')}-${it[1].padStart(2, '0')}`;
      }
      if (text) {
        this.log.add(`${this.label}, campo "${field}" con data non riconosciuta (lasciata invariata)`);
        return value;
      }
    }
    this.repaired(field);
    return fallback();
  }

  optionalDate(field: string): string | undefined {
    const value = this.item[field];
    if (value === undefined || value === null || value === '') return undefined;
    return this.date(field, () => '');
  }

  /** Giorno di `createdAt` se c'è, altrimenti oggi (data locale). */
  creationDay(): string {
    const createdAt = this.item.createdAt;
    return typeof createdAt === 'number' && Number.isFinite(createdAt) && createdAt > 0
      ? isoFromTimestamp(createdAt)
      : getTodayIso();
  }

  id(prefix: string, seen: Set<string>): string {
    const value = this.item.id;
    if (typeof value === 'string' && value.trim() && !seen.has(value)) {
      seen.add(value);
      return value;
    }
    if (typeof value === 'number' && !seen.has(String(value))) {
      this.repaired('id');
      seen.add(String(value));
      return String(value);
    }
    this.repaired('id');
    const generated = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    seen.add(generated);
    return generated;
  }
}

/** Applica `repair` a ogni oggetto di una lista; scarta (e conta) le voci non oggetto. */
function repairList<T>(
  list: unknown,
  label: string,
  log: RepairLog,
  repair: (reader: FieldReader, item: AnyRecord, seen: Set<string>) => T,
): T[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const seen = new Set<string>();
  const out: T[] = [];
  for (const raw of list) {
    if (!isRecord(raw)) {
      log.add(`${label}, voci non valide scartate`);
      continue;
    }
    out.push(repair(new FieldReader(raw, log, label), raw, seen));
  }
  return out;
}

const now = () => Date.now();

function repairTransaction(r: FieldReader, item: AnyRecord, seen: Set<string>): Transaction {
  const kind = r.oneOf('kind', ['expense', 'income'] as const, 'expense');
  return {
    ...item,
    id: r.id('tx', seen),
    createdAt: r.number('createdAt', now()),
    date: r.date('date', () => r.creationDay()),
    merchant: r.string('merchant'),
    category: r.string('category'),
    subcategory: r.string('subcategory'),
    account: r.string('account'),
    amount: r.number('amount', 0, { money: true }),
    kind,
    note: r.string('note'),
    needsReimbursement: r.optionalBoolean('needsReimbursement'),
    reimbursementDueDate: r.optionalDate('reimbursementDueDate'),
    reimbursesTransactionId: r.optionalString('reimbursesTransactionId'),
    transferId: r.optionalString('transferId'),
  } as Transaction;
}

function repairBudgetSubcategory(r: FieldReader, item: AnyRecord, seen: Set<string>): BudgetSubcategory {
  return {
    ...item,
    id: r.id('budget-sub', seen),
    name: r.string('name'),
    limit: r.number('limit', 0, { money: true }),
    limitType: item.limitType === undefined ? undefined : r.oneOf('limitType', ['fixed', 'percentage'] as const, 'fixed'),
    limitPercent: r.optionalNumber('limitPercent'),
    note: r.string('note'),
  } as BudgetSubcategory;
}

function repairBudgetCategory(log: RepairLog) {
  return (r: FieldReader, item: AnyRecord, seen: Set<string>): BudgetCategory => ({
    ...item,
    id: r.id('budget', seen),
    name: r.string('name'),
    limit: r.number('limit', 0, { money: true }),
    limitType: item.limitType === undefined ? undefined : r.oneOf('limitType', ['fixed', 'percentage'] as const, 'fixed'),
    limitPercent: r.optionalNumber('limitPercent'),
    color: r.string('color'),
    note: r.string('note'),
    subcategories:
      repairList(item.subcategories, 'Sottocategorie di budget', log, repairBudgetSubcategory) ?? [],
  }) as BudgetCategory;
}

function repairAsset(r: FieldReader, item: AnyRecord, seen: Set<string>): Asset {
  return {
    ...item,
    id: r.id('asset', seen),
    name: r.string('name'),
    kind: r.string('kind', 'Altro'),
    institution: r.string('institution'),
    quantity: r.number('quantity', 0),
    unitValue: r.number('unitValue', 0),
    note: r.string('note'),
    createdAt: r.number('createdAt', now()),
    ticker: r.optionalString('ticker'),
  } as Asset;
}

function repairAssetTransaction(r: FieldReader, item: AnyRecord, seen: Set<string>): AssetTransaction {
  return {
    ...item,
    id: r.id('asset-tx', seen),
    assetId: r.string('assetId'),
    date: r.date('date', () => r.creationDay()),
    kind: r.oneOf('kind', ['buy', 'sell'] as const, 'buy'),
    quantity: r.number('quantity', 0),
    unitValue: r.number('unitValue', 0),
    note: r.string('note'),
    createdAt: r.number('createdAt', now()),
  } as AssetTransaction;
}

function repairRecurring(r: FieldReader, item: AnyRecord, seen: Set<string>): RecurringTransaction {
  return {
    ...item,
    id: r.id('recurring', seen),
    merchant: r.string('merchant'),
    amount: r.number('amount', 0, { money: true }),
    kind: r.oneOf('kind', ['expense', 'income'] as const, 'expense'),
    category: r.string('category'),
    subcategory: r.string('subcategory'),
    account: r.string('account'),
    frequency: r.oneOf('frequency', ['weekly', 'monthly', 'custom_days'] as const, 'monthly'),
    dayOfMonth: r.optionalNumber('dayOfMonth'),
    dayOfWeek: r.optionalNumber('dayOfWeek'),
    intervalDays: r.optionalNumber('intervalDays'),
    startDate: r.date('startDate', () => r.creationDay()),
    note: r.string('note'),
    isActive: r.boolean('isActive', true),
    createdAt: r.number('createdAt', now()),
    autoPost: r.optionalBoolean('autoPost'),
    lastPostedDate: r.optionalDate('lastPostedDate'),
  } as RecurringTransaction;
}

function repairPac(r: FieldReader, item: AnyRecord, seen: Set<string>): PAC {
  return {
    ...item,
    id: r.id('pac', seen),
    name: r.string('name'),
    assetId: r.string('assetId'),
    amount: r.number('amount', 0, { money: true }),
    dayOfMonth: r.number('dayOfMonth', 1),
    startDate: r.date('startDate', () => r.creationDay()),
    isActive: r.boolean('isActive', true),
    createdAt: r.number('createdAt', now()),
    autoPost: r.optionalBoolean('autoPost'),
    lastPostedDate: r.optionalDate('lastPostedDate'),
  } as PAC;
}

function repairRenegotiation(r: FieldReader, item: AnyRecord, seen: Set<string>): MortgageRenegotiation {
  return {
    ...item,
    id: r.id('reneg', seen),
    date: r.date('date', () => r.creationDay()),
    newAnnualRatePercent: r.number('newAnnualRatePercent', 0),
    newRemainingYears: r.number('newRemainingYears', 0),
    costs: r.number('costs', 0, { money: true }),
    notes: r.string('notes'),
    createdAt: r.number('createdAt', now()),
  } as MortgageRenegotiation;
}

function repairMortgage(log: RepairLog) {
  return (r: FieldReader, item: AnyRecord, seen: Set<string>): Mortgage => ({
    ...item,
    id: r.id('mortgage', seen),
    name: r.string('name'),
    bank: r.string('bank'),
    principal: r.number('principal', 0, { money: true }),
    startDate: r.date('startDate', () => r.creationDay()),
    years: r.number('years', 0),
    annualRatePercent: r.number('annualRatePercent', 0),
    type: r.oneOf('type', ['french', 'italian'] as const, 'french'),
    installmentDay: r.number('installmentDay', 1),
    account: r.string('account'),
    category: r.string('category'),
    subcategory: r.string('subcategory'),
    extraMonthlyPayment: r.number('extraMonthlyPayment', 0, { money: true }),
    initialCosts: r.number('initialCosts', 0, { money: true }),
    isActive: r.boolean('isActive', true),
    autoPost: r.boolean('autoPost', false),
    notes: r.string('notes'),
    createdAt: r.number('createdAt', now()),
    lastPostedDate: r.optionalDate('lastPostedDate'),
    renegotiations: repairList(item.renegotiations, 'Rinegoziazioni', log, repairRenegotiation) ?? [],
  }) as Mortgage;
}

function repairSubscription(r: FieldReader, item: AnyRecord, seen: Set<string>): Subscription {
  return {
    ...item,
    id: r.id('sub', seen),
    name: r.string('name'),
    amount: r.number('amount', 0, { money: true }),
    frequency: r.oneOf('frequency', ['monthly', 'yearly', 'quarterly', 'semiannual'] as const, 'monthly'),
    category: r.string('category'),
    account: r.string('account'),
    nextRenewalDate: r.date('nextRenewalDate', () => r.creationDay()),
    status: r.oneOf('status', ['active', 'paused', 'cancelled'] as const, 'active'),
    createdAt: r.number('createdAt', now()),
  } as Subscription;
}

function repairCashbackRule(r: FieldReader, item: AnyRecord, seen: Set<string>): CashbackRule {
  return {
    ...item,
    id: r.id('cashback', seen),
    name: r.string('name'),
    account: r.string('account'),
    percentage: r.number('percentage', 0),
    investmentDayOfMonth: r.number('investmentDayOfMonth', 1),
    monthlyCap: r.optionalNumber('monthlyCap'),
    isActive: r.boolean('isActive', true),
    lastInvestedDate: r.optionalDate('lastInvestedDate'),
    createdAt: r.number('createdAt', now()),
  } as CashbackRule;
}

/** Dati utente con i tipi garantiti. Le liste assenti nel file restano `undefined`. */
export type ValidatedUserData = {
  transactions?: Transaction[];
  transactionOrder?: string[];
  budgetCategories?: BudgetCategory[];
  assets?: Asset[];
  assetTransactions?: AssetTransaction[];
  recurringTransactions?: RecurringTransaction[];
  pianiAccumulo?: PAC[];
  mortgages?: Mortgage[];
  subscriptions?: Subscription[];
  cashbackRules?: CashbackRule[];
  openingCash?: number;
  openingNetWorth?: number;
  openingDate?: string;
  /** Tutti gli altri campi del file, così come sono (impostazioni, metadati, …). */
  rest: AnyRecord;
};

export type ValidationResult = {
  data: ValidatedUserData;
  /** Correzioni applicate, in forma leggibile ("Movimenti, campo \"amount\" corretto: 3"). */
  repairs: string[];
};

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

export function validateUserData(input: unknown): ValidationResult {
  const source: AnyRecord = isRecord(input) ? input : {};
  const log = new RepairLog();

  const transactionOrder = Array.isArray(source.transactionOrder)
    ? source.transactionOrder.filter((id): id is string => typeof id === 'string')
    : undefined;
  if (transactionOrder && Array.isArray(source.transactionOrder) && transactionOrder.length !== source.transactionOrder.length) {
    log.add('Ordine dei movimenti, voci non valide scartate');
  }

  const data: ValidatedUserData = {
    transactions: repairList(source.transactions, 'Movimenti', log, repairTransaction),
    transactionOrder,
    budgetCategories: repairList(source.budgetCategories, 'Categorie di budget', log, repairBudgetCategory(log)),
    assets: repairList(source.assets, 'Asset', log, repairAsset),
    assetTransactions: repairList(source.assetTransactions, 'Operazioni sugli asset', log, repairAssetTransaction),
    recurringTransactions: repairList(source.recurringTransactions, 'Ricorrenti', log, repairRecurring),
    pianiAccumulo: repairList(source.pianiAccumulo, 'PAC', log, repairPac),
    mortgages: repairList(source.mortgages, 'Mutui', log, repairMortgage(log)),
    subscriptions: repairList(source.subscriptions, 'Abbonamenti', log, repairSubscription),
    cashbackRules: repairList(source.cashbackRules, 'Regole cashback', log, repairCashbackRule),
    openingCash: finiteNumber(source.openingCash),
    openingNetWorth: finiteNumber(source.openingNetWorth),
    openingDate: typeof source.openingDate === 'string' ? source.openingDate : undefined,
    rest: source,
  };

  return { data, repairs: log.describe() };
}

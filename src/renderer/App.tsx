import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import * as XLSX from 'xlsx';
import { Eye, EyeOff, Bell, BellRing, Smartphone, Laptop, X, Download, Upload, Save, ScanLine, LayoutDashboard, ArrowLeftRight, PieChart, BarChart3, MoreHorizontal, Plus, Wallet, Repeat, Calculator, Settings } from 'lucide-react';
import { useIsMobile } from './utils/useMediaQuery';
import { SankeyChart } from './components/SankeyChart';
import { NetWorthHistoryChart } from './components/NetWorthHistoryChart';
import { AssetAllocationPanel, isAssetBondEtf, isAssetEquityEtf } from './components/AssetAllocationPanel';
import { SimulationsPage } from './components/SimulationsPage';
import { ReimbursementSchedulePanel } from './components/ReimbursementSchedulePanel';
import { CategoryTrendReport, MonthlyTrendChart, useMonthlyTrend } from './components/CategoryTrendReport';
import { CashbackManager, type CashbackRule, type NewAssetPayload } from './components/CashbackManager';
import { cashbackSettlement, estimateCashbackCredit, isTransferCategory } from './utils/cashback';
import { computeAccountBalances, liquidityAt, reconciliationAdjustment } from './utils/accountBalances';
import { buildTransferPair, createTransferId, expandWithTransferLegs, findTransferLegs, transferDescription, TRANSFER_CATEGORY, TRANSFER_SUBCATEGORY } from './utils/transfers';
import { unmatchedDueDates } from './utils/pendingMovements';
import { runDataHealthChecks, issuesToNotify, type HealthIssue } from './utils/dataHealth';
import { UpdateModal } from './components/UpdateModal';
import { ImportDataModal } from './components/ImportDataModal';
import { ReceiptScanModal, type ReceiptDraft } from './components/ReceiptScanModal';
import { AutocompleteInput } from './components/AutocompleteInput';
import { NotificationModal } from './components/NotificationModal';
import { AmountInput } from './components/AmountInput';
import { DateInput } from './components/DateInput';
import { parseAmountInput, parseAmountInputStrict, formatAmountInput } from './utils/amountInput';
import { APP_VERSION } from '../version';
import {
  checkAndTriggerFinancialAlerts,
  checkTransactionReminder,
  checkAndTriggerReimbursementAlerts,
  sendReimbursementReceivedNotification,
  sendAppNotification,
  type AppNotification,
  type ReimbursementAlertItem,
} from './utils/notificationService';
import { computeAssetPerformance } from './utils/assetFinancials';
import { simulateMortgageTimeline, type AmortizationType } from './utils/financeSim';
import { saveGeneratedFile } from './utils/fileSave';
import type { ParsedTransaction } from './utils/smartFileParser';
import type { BackupFileInfo, DataFileInfo, UpdateCheckResult, UpdateProgress } from './global';
import { formatNumber } from './utils/italianNumber';
import { roundMoney } from './utils/money';
import { CURRENT_SCHEMA_VERSION, migrateUserData, payloadHasUserData } from './utils/dataSchema';
import {
  type Account,
  accountKey,
  createAccountId,
  applyLegacyInitialCapitals,
  canonicalNameMap,
  normalizeAccountField,
  registerMissingAccounts,
  replaceAccountField,
  sanitizeAccounts,
} from './utils/accounts';
import { SaveProblemBanner, SaveStatusIndicator } from './components/SaveStatusIndicator';
import { AccountsManager, type AccountUsage, describeAccountUsage, emptyAccountUsage, totalAccountUsage } from './components/AccountsManager';

const LINKED_FILE_INFO_STORAGE_KEY = 'budget_linked_datafile_info_v1';
const FULL_DATA_SNAPSHOT_STORAGE_KEY = 'budget_full_user_data_snapshot_v1';
const PERSISTENT_IDB_NAME = 'BudgetAppPersistentDB';
const PERSISTENT_IDB_STORE = 'app_state';

/** Salva un valore in IndexedDB. Risolve `true` solo se la scrittura è andata a buon fine. */
function saveToPersistentIdb(key: string, value: any): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      if (typeof window === 'undefined' || !window.indexedDB) {
        resolve(false);
        return;
      }
      const req = window.indexedDB.open(PERSISTENT_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PERSISTENT_IDB_STORE)) {
          db.createObjectStore(PERSISTENT_IDB_STORE);
        }
      };
      req.onsuccess = () => {
        try {
          const db = req.result;
          const tx = db.transaction(PERSISTENT_IDB_STORE, 'readwrite');
          tx.objectStore(PERSISTENT_IDB_STORE).put(value, key);
          tx.oncomplete = () => {
            db.close();
            resolve(true);
          };
          tx.onerror = () => {
            db.close();
            resolve(false);
          };
          tx.onabort = () => {
            db.close();
            resolve(false);
          };
        } catch {
          resolve(false);
        }
      };
      req.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function loadFromPersistentIdb<T>(key: string): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      if (typeof window === 'undefined' || !window.indexedDB) {
        resolve(null);
        return;
      }
      const req = window.indexedDB.open(PERSISTENT_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PERSISTENT_IDB_STORE)) {
          db.createObjectStore(PERSISTENT_IDB_STORE);
        }
      };
      req.onsuccess = () => {
        try {
          const db = req.result;
          const tx = db.transaction(PERSISTENT_IDB_STORE, 'readonly');
          const getReq = tx.objectStore(PERSISTENT_IDB_STORE).get(key);
          getReq.onsuccess = () => {
            const res = getReq.result !== undefined ? (getReq.result as T) : null;
            db.close();
            resolve(res);
          };
          getReq.onerror = () => {
            db.close();
            resolve(null);
          };
        } catch {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

type TransactionKind = 'expense' | 'income';

type Transaction = {
  id: string;
  createdAt: number;
  date: string;
  merchant: string;
  category: string;
  subcategory: string;
  account: string;
  amount: number;
  kind: TransactionKind;
  note: string;
  needsReimbursement?: boolean;
  reimbursementDueDate?: string;
  reimbursesTransactionId?: string;
  /** Giroconto: le due righe (uscita e entrata) condividono questo id. */
  transferId?: string;
};

type TransactionDraft = {
  date: string;
  merchant: string;
  category: string;
  subcategory: string;
  account: string;
  amount: string;
  kind: TransactionKind;
  note: string;
  needsReimbursement: boolean;
  reimbursementDueDate: string;
  isReimbursement: boolean;
  reimbursesTransactionId: string;
  /** Giroconto: `account` è il conto di partenza, `transferToAccount` quello di arrivo. */
  isTransfer: boolean;
  transferToAccount: string;
};

type ReimbursementStatus = 'pending' | 'partial' | 'reimbursed';

type ReimbursementInfo = {
  totalReimbursed: number;
  remainingAmount: number;
  status: ReimbursementStatus;
  refunds: Transaction[];
};

type TransactionBulkDraft = {
  date: string;
  category: string;
  subcategory: string;
  account: string;
  kind: TransactionKind | '';
  note: string;
};

type BudgetSubcategory = {
  id: string;
  name: string;
  limit: number;
  limitType?: 'fixed' | 'percentage';
  limitPercent?: number;
  note: string;
};

type BudgetCategory = {
  id: string;
  name: string;
  limit: number;
  limitType?: 'fixed' | 'percentage';
  limitPercent?: number;
  color: string;
  note: string;
  subcategories: BudgetSubcategory[];
};

type BudgetSubcategoryDraft = {
  id: string;
  name: string;
  limit: string;
  limitType: 'fixed' | 'percentage';
  limitPercent: string;
  note: string;
};

type BudgetCategoryDraft = {
  name: string;
  limit: string;
  limitType: 'fixed' | 'percentage';
  limitPercent: string;
  color: string;
  note: string;
  subcategories: BudgetSubcategoryDraft[];
};

type AssetKind = string;

type Asset = {
  id: string;
  name: string;
  kind: AssetKind;
  institution: string;
  quantity: number;
  unitValue: number;
  note: string;
  createdAt: number;
  ticker?: string;
  etfSubtype?: 'azionario' | 'obbligazionario';
};

type AssetDraft = {
  name: string;
  kind: AssetKind;
  institution: string;
  quantity: string;
  unitValue: string;
  note: string;
  ticker: string;
  etfSubtype: 'azionario' | 'obbligazionario' | '';
};

type AssetTransactionKind = 'buy' | 'sell';

type AssetTransaction = {
  id: string;
  assetId: string;
  date: string; // YYYY-MM-DD
  kind: AssetTransactionKind;
  quantity: number;
  unitValue: number;
  note: string;
  createdAt: number;
};

type AssetTransactionDraft = {
  date: string;
  kind: AssetTransactionKind;
  quantity: string;
  unitValue: string;
  note: string;
};

export type SubscriptionFrequency = 'monthly' | 'yearly' | 'quarterly' | 'semiannual';

export type Subscription = {
  id: string;
  name: string;
  amount: number;
  frequency: SubscriptionFrequency;
  category: string;
  account: string;
  nextRenewalDate: string;
  status: 'active' | 'paused' | 'cancelled';
  notes?: string;
  createdAt: number;
};

type PortfolioPoint = {
  label: string;
  value: number;
};

type RecurringFrequency = 'weekly' | 'monthly' | 'custom_days';

type RecurringTransaction = {
  id: string;
  merchant: string;
  amount: number;
  kind: TransactionKind;
  category: string;
  subcategory: string;
  account: string;
  frequency: RecurringFrequency;
  dayOfMonth?: number; // 1-31
  dayOfWeek?: number; // 0-6
  intervalDays?: number;
  startDate: string; // YYYY-MM-DD
  note: string;
  isActive: boolean;
  createdAt: number;
  autoPost?: boolean;
  lastPostedDate?: string; // YYYY-MM-DD of last auto post
};

type PAC = {
  id: string;
  name: string;
  assetId: string;
  amount: number;
  dayOfMonth: number;
  startDate: string; // YYYY-MM-DD
  isActive: boolean;
  createdAt: number;
  autoPost?: boolean;
  account?: string;
  category?: string;
  subcategory?: string;
  lastPostedDate?: string;
  createAssetTransaction?: boolean;
};

type MortgageRenegotiation = {
  id: string;
  date: string; // YYYY-MM-DD data di applicazione della rinegoziazione
  newAnnualRatePercent: number;
  newRemainingYears: number;
  costs: number; // spese sostenute per la rinegoziazione
  notes: string;
  createdAt: number;
};

type Mortgage = {
  id: string;
  name: string;
  bank: string;
  principal: number; // capitale inizialmente erogato
  startDate: string; // YYYY-MM-DD data di erogazione / inizio piano
  years: number; // durata originaria in anni
  annualRatePercent: number; // TAN annuo originario
  type: AmortizationType; // 'french' (rata costante) | 'italian' (capitale costante)
  installmentDay: number; // 1-31, giorno del mese della rata
  account: string;
  category: string;
  subcategory: string;
  extraMonthlyPayment: number; // versamento extra mensile (accelerazione estinzione)
  initialCosts: number; // spese iniziali (notarile, imposte, perizia...)
  isActive: boolean;
  autoPost: boolean; // inserimento automatico delle rate
  notes: string;
  createdAt: number;
  lastPostedDate?: string; // YYYY-MM-DD ultima rata registrata automaticamente
  renegotiations: MortgageRenegotiation[];
};

type SectionId = 'dashboard' | 'transazioni' | 'budget' | 'report' | 'patrimonio' | 'attivita' | 'ricorrenti' | 'simulazioni' | 'impostazioni';

type SectionConfig = {
  id: SectionId;
  label: string;
  title: string;
  description: string;
};

const STORAGE_KEY = 'budget-ledger-transactions-v1';
const ORDER_STORAGE_KEY = 'budget-ledger-transactions-order-v1';
const BUDGET_STORAGE_KEY = 'budget-ledger-budget-categories-v1';
const ASSET_STORAGE_KEY = 'budget-ledger-assets-v1';
const ASSET_TX_STORAGE_KEY = 'budget-ledger-asset-transactions-v1';
const OPENING_CASH_STORAGE_KEY = 'budget-ledger-opening-cash-v1';
const OPENING_NET_WORTH_STORAGE_KEY = 'budget-ledger-opening-net-worth-v1';
const OPENING_DATE_STORAGE_KEY = 'budget-ledger-opening-date-v1';
const RECURRING_TX_STORAGE_KEY = 'budget-ledger-recurring-transactions-v1';
const PAC_STORAGE_KEY = 'budget-ledger-pac-v1';
const MORTGAGE_STORAGE_KEY = 'budget-ledger-mortgages-v1';
const SUBSCRIPTION_STORAGE_KEY = 'budget-ledger-subscriptions-v1';
const ACCOUNT_INITIAL_CAPITALS_STORAGE_KEY = 'budget-ledger-account-initial-capitals-v1';
const ACCOUNTS_STORAGE_KEY = 'budget-ledger-accounts-v1';
const DATA_HEALTH_IGNORED_KEY = 'budget-data-health-ignored-v1';
const DATA_HEALTH_NOTIFIED_KEY = 'budget-data-health-notified-v1';
const DATA_HEALTH_NOTIFY_KEY = 'budget-data-health-notify-v1';
const DATA_HEALTH_LAST_RUN_KEY = 'budget-data-health-last-run-v1';
const HIDE_NUMBERS_STORAGE_KEY = 'budget-ledger-hide-numbers-v1';
const CASHBACK_RULES_STORAGE_KEY = 'budget-ledger-cashback-rules-v1';

// === Aggiornamenti da GitHub ===
// L'app non usa alcun token GitHub: gli aggiornamenti vengono cercati solo
// su release **pubbliche** di una repository pubblica, senza autenticazione.
const LEGACY_GITHUB_TOKEN_STORAGE_KEY = 'budget_github_token';

/**
 * Rimuove il token GitHub dalle vecchie installazioni.
 *
 * Nelle versioni precedenti il token poteva restare in chiaro in
 * `localStorage` (o dentro `user-data.json`): ora non serve più alcuna
 * credenziale, quindi viene semplicemente cancellato.
 */
function purgeLegacyGithubToken(): void {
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
function writeLocalDataCache(payload: Record<string, unknown>): boolean {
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

/** Messaggio leggibile da un errore qualsiasi. */
function describeError(err: unknown, fallback = 'errore sconosciuto'): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error' | 'blocked';

/** Perché il salvataggio automatico è sospeso. */
type SaveBlock = {
  /** `newer-schema`: file scritto da una versione più recente; `load-error`: file non leggibile. */
  kind: 'newer-schema' | 'load-error';
  message: string;
};

const defaultCashbackRules: CashbackRule[] = [
  {
    id: 'cb-default-trade-republic',
    name: 'Trade Republic Saveback',
    account: 'Trade Republic',
    percentage: 1.0,
    destination: 'asset',
    investmentDayOfMonth: 2,
    monthlyCap: 15,
    isActive: true,
    notes: '1% Saveback investito il 2 del mese su ETF o azioni (massimale 15€/mese)',
    createdAt: Date.now() - 30 * 86400000,
  }
];

const defaultSubscriptions: Subscription[] = [
  {
    id: 'sub-netflix',
    name: 'Netflix',
    amount: 17.99,
    frequency: 'monthly',
    category: 'Abbonamenti',
    account: 'Conto principale',
    nextRenewalDate: getTodayIso(),
    status: 'active',
    notes: 'Piano Premium 4K',
    createdAt: Date.now() - 30 * 86400000,
  },
  {
    id: 'sub-spotify',
    name: 'Spotify Family',
    amount: 17.99,
    frequency: 'monthly',
    category: 'Abbonamenti',
    account: 'Conto principale',
    nextRenewalDate: getTodayIso(),
    status: 'active',
    notes: 'Streaming musicale illimitato',
    createdAt: Date.now() - 25 * 86400000,
  },
  {
    id: 'sub-prime',
    name: 'Amazon Prime',
    amount: 49.90,
    frequency: 'yearly',
    category: 'Abbonamenti',
    account: 'Conto principale',
    nextRenewalDate: '2026-11-15',
    status: 'active',
    notes: 'Spedizioni e Prime Video',
    createdAt: Date.now() - 100 * 86400000,
  },
  {
    id: 'sub-icloud',
    name: 'iCloud 200GB',
    amount: 2.99,
    frequency: 'monthly',
    category: 'Abbonamenti',
    account: 'Conto principale',
    nextRenewalDate: getTodayIso(),
    status: 'active',
    notes: 'Backup foto e documenti',
    createdAt: Date.now() - 40 * 86400000,
  },
];

const sections: SectionConfig[] = [
  {
    id: 'dashboard',
    label: 'Panoramica',
    title: 'Panoramica',
    description: '',
  },
  {
    id: 'transazioni',
    label: 'Transazioni',
    title: 'Transazioni',
    description: '',
  },
  {
    id: 'budget',
    label: 'Budget',
    title: 'Budget per categoria',
    description: '',
  },
  {
    id: 'attivita',
    label: 'Asset',
    title: 'Asset e strumenti finanziari',
    description: '',
  },
  {
    id: 'ricorrenti',
    label: 'Ricorrenti, PAC, Mutui & Cashback',
    title: 'Transazioni Ricorrenti, PAC, Mutui & Cashback',
    description: 'Pianifica entrate/uscite periodiche, Piani di Accumulo Capitale (PAC), mutui con rinegoziazioni e regole di Cashback & Saveback automatico.',
  },
  {
    id: 'report',
    label: 'Report & Patrimonio',
    title: 'Report, Patrimonio & Analisi',
    description: 'Quadro patrimoniale, bilancio dei flussi e asset allocation.',
  },
  {
    id: 'simulazioni',
    label: 'Simulazioni',
    title: 'Simulazioni',
    description: 'Proietta la crescita del capitale (interesse composto), il percorso verso l’indipendenza finanziaria (FIRE) e i costi di un mutuo.',
  },
  {
    id: 'impostazioni',
    label: 'Impostazioni',
    title: 'Impostazioni dell’app',
    description: 'Controlla i parametri di archiviazione, formato Excel e comportamento generale.',
  },
];

const MOBILE_PRIMARY_SECTIONS: SectionId[] = ['dashboard', 'transazioni', 'budget', 'report'];

const SECTION_ICONS: Record<SectionId, typeof LayoutDashboard> = {
  dashboard: LayoutDashboard,
  transazioni: ArrowLeftRight,
  budget: PieChart,
  attivita: Wallet,
  ricorrenti: Repeat,
  report: BarChart3,
  patrimonio: BarChart3,
  simulazioni: Calculator,
  impostazioni: Settings,
};

const initialBudgetCategories: BudgetCategory[] = [];

const initialAssets: Asset[] = [];

const initialAssetTransactions: AssetTransaction[] = [];

const initialTransactions: Transaction[] = [];

function createTransactionId() {
  return `tx-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function getTodayIso() {
  // Data locale (non UTC): evita il classico off-by-one di notte.
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function getDueDatesForRecurring(tx: RecurringTransaction, todayStr: string): string[] {
  const dueDates: string[] = [];
  const startRef = tx.lastPostedDate || tx.startDate;
  
  if (startRef > todayStr) return [];

  // Helper to parse date
  const parseDate = (dStr: string) => {
    const parts = dStr.split('-');
    return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  };

  const formatDate = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const startRefDate = parseDate(startRef);
  const todayDate = parseDate(todayStr);

  if (tx.frequency === 'monthly') {
    // Generate potential monthly dates from startRef's month/year to today's month/year
    const startYear = startRefDate.getFullYear();
    const startMonth = startRefDate.getMonth();
    const endYear = todayDate.getFullYear();
    const endMonth = todayDate.getMonth();

    const dom = tx.dayOfMonth || 1;

    let currentYear = startYear;
    let currentMonth = startMonth;

    while (currentYear < endYear || (currentYear === endYear && currentMonth <= endMonth)) {
      // Find date for dom in currentYear & currentMonth
      const daysInM = new Date(currentYear, currentMonth + 1, 0).getDate();
      const actualDom = Math.min(dom, daysInM);
      const occurrenceDate = new Date(currentYear, currentMonth, actualDom);
      const occurrenceStr = formatDate(occurrenceDate);

      // Verify bounds
      if (occurrenceStr >= tx.startDate && occurrenceStr <= todayStr) {
        if (!tx.lastPostedDate || occurrenceStr > tx.lastPostedDate) {
          dueDates.push(occurrenceStr);
        }
      }

      currentMonth++;
      if (currentMonth > 11) {
        currentMonth = 0;
        currentYear++;
      }
    }
  } else if (tx.frequency === 'weekly') {
    const targetDow = tx.dayOfWeek !== undefined ? tx.dayOfWeek : 1; // 0 Sunday, 1 Monday...
    // Step from startRefDate to todayDate
    const current = new Date(startRefDate);
    const limitDays = 365;
    let count = 0;
    while (current <= todayDate && count < limitDays) {
      const occurrenceStr = formatDate(current);
      if (current.getDay() === targetDow) {
        if (occurrenceStr >= tx.startDate && occurrenceStr <= todayStr) {
          if (!tx.lastPostedDate || occurrenceStr > tx.lastPostedDate) {
            dueDates.push(occurrenceStr);
          }
        }
      }
      current.setDate(current.getDate() + 1);
      count++;
    }
  } else if (tx.frequency === 'custom_days') {
    const interval = tx.intervalDays || 15;
    const current = parseDate(tx.startDate);
    
    let count = 0;
    while (count < 100) {
      current.setDate(current.getDate() + interval);
      const occurrenceStr = formatDate(current);
      if (occurrenceStr > todayStr) break;

      if (occurrenceStr >= tx.startDate && occurrenceStr <= todayStr) {
        if (!tx.lastPostedDate || occurrenceStr > tx.lastPostedDate) {
          dueDates.push(occurrenceStr);
        }
      }
      count++;
    }
  }

  const uniqueSorted = Array.from(new Set(dueDates)).sort();
  return uniqueSorted.slice(0, 10);
}

function getDueDatesForPAC(pac: PAC, todayStr: string): string[] {
  const dueDates: string[] = [];
  const startRef = pac.lastPostedDate || pac.startDate;
  
  if (startRef > todayStr) return [];

  const parseDate = (dStr: string) => {
    const parts = dStr.split('-');
    return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  };

  const formatDate = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const startRefDate = parseDate(startRef);
  const todayDate = parseDate(todayStr);

  const startYear = startRefDate.getFullYear();
  const startMonth = startRefDate.getMonth();
  const endYear = todayDate.getFullYear();
  const endMonth = todayDate.getMonth();

  const dom = pac.dayOfMonth || 1;

  let currentYear = startYear;
  let currentMonth = startMonth;

  while (currentYear < endYear || (currentYear === endYear && currentMonth <= endMonth)) {
    const daysInM = new Date(currentYear, currentMonth + 1, 0).getDate();
    const actualDom = Math.min(dom, daysInM);
    const occurrenceDate = new Date(currentYear, currentMonth, actualDom);
    const occurrenceStr = formatDate(occurrenceDate);

    if (occurrenceStr >= pac.startDate && occurrenceStr <= todayStr) {
      if (!pac.lastPostedDate || occurrenceStr > pac.lastPostedDate) {
        dueDates.push(occurrenceStr);
      }
    }

    currentMonth++;
    if (currentMonth > 11) {
      currentMonth = 0;
      currentYear++;
    }
  }

  const uniqueSorted = Array.from(new Set(dueDates)).sort();
  return uniqueSorted.slice(0, 12);
}

/** Trasforma un mutuo salvato nell'input della simulazione della timeline (mutuo + rinegoziazioni come fasi). */
function mortgageToTimelineInput(m: Mortgage) {
  return {
    principal: m.principal,
    years: m.years,
    annualRatePercent: m.annualRatePercent,
    type: m.type,
    startDate: m.startDate,
    installmentDay: m.installmentDay,
    extraMonthlyPayment: m.extraMonthlyPayment,
    renegotiations: (m.renegotiations || [])
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt)
      .map((r) => ({
        date: r.date,
        annualRatePercent: r.newAnnualRatePercent,
        remainingYears: r.newRemainingYears,
      })),
  };
}

/** Date delle rate di un mutuo ancora da registrare (dall'ultimo posting fino a oggi). */
function getDueDatesForMortgage(m: Mortgage, todayStr: string): string[] {
  if (!m.isActive) return [];
  const sim = simulateMortgageTimeline(mortgageToTimelineInput(m));
  const startRef = m.lastPostedDate || m.startDate;
  return sim.rows
    .filter((r) => r.date > startRef && r.date <= todayStr)
    .map((r) => r.date)
    .slice(0, 12);
}

/** Movimento scaduto da registrare a mano: date da inserire e data fino a cui considerarlo gestito. */
type ManualPostEntry = { dates: string[]; advanceTo: string };

type PendingMovement = {
  key: string;
  source: 'recurring' | 'pac' | 'mortgage' | 'cashback';
  sourceId: string;
  name: string;
  account: string;
  kind: 'expense' | 'income';
  dates: string[];
  total: number;
  advanceTo: string;
};

function createEmptyMortgageDraft() {
  return {
    name: '',
    bank: '',
    principal: '',
    startDate: getTodayIso(),
    years: '25',
    annualRatePercent: '3,50',
    type: 'french' as AmortizationType,
    installmentDay: '1',
    account: '',
    category: 'Casa',
    subcategory: 'Rata mutuo',
    extraMonthlyPayment: '',
    initialCosts: '',
    notes: '',
    autoPost: true,
  };
}

function createEmptyRenegotiationDraft() {
  return {
    date: getTodayIso(),
    newAnnualRatePercent: '',
    newRemainingYears: '',
    costs: '',
    recordCosts: true,
    notes: '',
  };
}

function getMonthStartIso() {
  const today = new Date();
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  return monthStart.toISOString().slice(0, 10);
}

function getPresetDateRange(preset: string): { start: string; end: string } {
  const today = new Date();
  const format = (d: Date) => {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  };

  switch (preset) {
    case 'today': {
      const t = format(today);
      return { start: t, end: t };
    }
    case 'last7': {
      const past = new Date(today);
      past.setDate(past.getDate() - 6);
      return { start: format(past), end: format(today) };
    }
    case 'last30': {
      const past = new Date(today);
      past.setDate(past.getDate() - 29);
      return { start: format(past), end: format(today) };
    }
    case 'thisMonth': {
      const first = new Date(today.getFullYear(), today.getMonth(), 1);
      const last = new Date(today.getFullYear(), today.getMonth() + 1, 0);
      return { start: format(first), end: format(last) };
    }
    case 'lastMonth': {
      const first = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const last = new Date(today.getFullYear(), today.getMonth(), 0);
      return { start: format(first), end: format(last) };
    }
    case 'thisYear': {
      const first = new Date(today.getFullYear(), 0, 1);
      const last = new Date(today.getFullYear(), 11, 31);
      return { start: format(first), end: format(last) };
    }
    case 'lastYear': {
      const first = new Date(today.getFullYear() - 1, 0, 1);
      const last = new Date(today.getFullYear() - 1, 11, 31);
      return { start: format(first), end: format(last) };
    }
    case 'all':
    default:
      return { start: '', end: '' };
  }
}


// Cached instances of Intl formatters for extreme speed and memory efficiency
const euroFormatter = new Intl.NumberFormat('it-IT', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const compactFormatter = new Intl.NumberFormat('it-IT', {
  maximumFractionDigits: 1,
});

// Formato gg/mm/aaaa (stile italiano) per tutte le date mostrate.
const displayDateFormat = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

const longDateFormat = new Intl.DateTimeFormat('it-IT', {
  weekday: 'long',
  day: '2-digit',
  month: 'long',
  year: 'numeric',
});

const portfolioDateFormat = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit',
  month: 'short',
});

let globalHideNumbers = loadStoredValue<boolean>(HIDE_NUMBERS_STORAGE_KEY, false);

function setGlobalHideNumbers(val: boolean) {
  globalHideNumbers = val;
}

function formatEuro(amount: number) {
  if (globalHideNumbers) return '€ •••••';
  const absolute = euroFormatter.format(Math.abs(amount));
  return `${amount < 0 ? '-' : ''}€${absolute}`;
}

function formatEuroCompact(amount: number) {
  if (globalHideNumbers) return '€ •••••';
  const isNegative = amount < 0;
  const absVal = Math.abs(amount);
  if (absVal === 0) return '€0';
  if (absVal >= 1000000) {
    return `${isNegative ? '-' : ''}€${compactFormatter.format(absVal / 1000000)}M`;
  }
  if (absVal >= 1000) {
    return `${isNegative ? '-' : ''}€${compactFormatter.format(absVal / 1000)}k`;
  }
  return `${isNegative ? '-' : ''}€${Math.round(absVal)}`;
}

function adjustColorBrightness(hex: string, percent: number) {
  let cleanHex = hex.replace('#', '');
  if (cleanHex.length === 3) {
    cleanHex = cleanHex.split('').map((char) => char + char).join('');
  }
  const num = parseInt(cleanHex, 16);
  if (Number.isNaN(num)) return hex;
  
  let r = (num >> 16) + percent;
  let g = ((num >> 8) & 0x00ff) + percent;
  let b = (num & 0x0000ff) + percent;
  
  r = Math.min(255, Math.max(0, r));
  g = Math.min(255, Math.max(0, g));
  b = Math.min(255, Math.max(0, b));
  
  const hexStr = ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
  return `#${hexStr}`;
}

function formatTickerCurrency(amount: number, currencyCode?: string) {
  if (globalHideNumbers) return '•••••';
  const code = currencyCode ? currencyCode.trim().toUpperCase() : 'EUR';
  const absolute = euroFormatter.format(Math.abs(amount));
  const sign = amount < 0 ? '-' : '';

  if (code === 'EUR') {
    return `${sign}€${absolute}`;
  } else if (code === 'USD') {
    return `${sign}${absolute} USD`;
  } else {
    return `${sign}${absolute} ${code}`;
  }
}

function formatSignedEuro(amount: number) {
  if (globalHideNumbers) return `${amount >= 0 ? '+' : '-'}€ •••••`;
  return `${amount >= 0 ? '+' : '-'}€${euroFormatter.format(Math.abs(amount))}`;
}

function getDonutSlicePath(
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startAngle: number,
  endAngle: number
): string {
  let diff = endAngle - startAngle;
  if (diff >= 360) {
    endAngle = startAngle + 359.99;
    diff = 359.99;
  }
  if (diff <= 0) return '';

  const startRad = ((startAngle - 90) * Math.PI) / 180;
  const endRad = ((endAngle - 90) * Math.PI) / 180;

  const x1_out = cx + outerRadius * Math.cos(startRad);
  const y1_out = cy + outerRadius * Math.sin(startRad);
  const x2_out = cx + outerRadius * Math.cos(endRad);
  const y2_out = cy + outerRadius * Math.sin(endRad);

  const x1_in = cx + innerRadius * Math.cos(startRad);
  const y1_in = cy + innerRadius * Math.sin(startRad);
  const x2_in = cx + innerRadius * Math.cos(endRad);
  const y2_in = cy + innerRadius * Math.sin(endRad);

  const largeArcFlag = diff > 180 ? 1 : 0;

  return [
    `M ${x1_out} ${y1_out}`,
    `A ${outerRadius} ${outerRadius} 0 ${largeArcFlag} 1 ${x2_out} ${y2_out}`,
    `L ${x2_in} ${y2_in}`,
    `A ${innerRadius} ${innerRadius} 0 ${largeArcFlag} 0 ${x1_in} ${y1_in}`,
    'Z',
  ].join(' ');
}

/** "backup-2026-12-01-153000-prima-del-ripristino.json" -> "01/12/2026 15:30 · prima del ripristino" */
function describeBackupName(name: string) {
  const match = name.match(/^backup-(\d{4})-(\d{2})-(\d{2})(?:-(\d{2})(\d{2})\d{2})?(?:-([a-z0-9-]+))?\.json$/);
  if (!match) return name;
  const [, y, m, d, hh, mm, reason] = match;
  let label = `${d}/${m}/${y}`;
  if (hh && mm) label += ` ${hh}:${mm}`;
  if (reason) label += ` · ${reason.replace(/-/g, ' ')}`;
  else label += ' · automatico';
  return label;
}

function formatDisplayDate(dateValue: string) {
  const date = new Date(`${dateValue}T12:00:00`);

  if (Number.isNaN(date.getTime())) {
    return dateValue;
  }

  const today = new Date();
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const differenceInDays = Math.round((startOfToday - startOfTarget) / 86400000);

  if (differenceInDays === 0) {
    return 'Oggi';
  }

  if (differenceInDays === 1) {
    return 'Ieri';
  }

  return displayDateFormat.format(date);
}

function formatLongDate(dateValue: string) {
  const date = new Date(`${dateValue}T12:00:00`);

  if (Number.isNaN(date.getTime())) {
    return dateValue;
  }

  return longDateFormat.format(date);
}

export { isTransferCategory };

function formatKindLabel(kind: TransactionKind, category?: string, subcategory?: string) {
  if (isTransferCategory(category, subcategory)) {
    return 'Trasferimento';
  }
  return kind === 'income' ? 'Entrata' : 'Uscita';
}

function formatCategoryPath(category: string, subcategory: string) {
  return subcategory.trim() ? `${category} · ${subcategory}` : category;
}

function formatAssetKindLabel(kind: AssetKind, etfSubtype?: string) {
  if (kind === 'etf_azionario' || etfSubtype === 'azionario') return 'ETF Azionario';
  if (kind === 'etf_obbligazionario' || etfSubtype === 'obbligazionario') return 'ETF Obbligazionario';
  const labels: Record<string, string> = {
    azioni: 'Azioni',
    obbligazioni: 'Obbligazioni',
    etf: 'ETF',
    etf_azionario: 'ETF Azionario',
    etf_obbligazionario: 'ETF Obbligazionario',
    liquidita: 'Liquidità',
    fondo: 'Fondo',
    proprieta_mobili: 'Proprietà Mobili',
    proprieta_immobili: 'Proprietà Immobili',
    cripto: 'Criptovalute',
    altro: 'Altro',
  };

  return labels[kind] || kind;
}

function formatPortfolioLabel(timestamp: number) {
  const date = new Date(timestamp);

  if (Number.isNaN(date.getTime())) {
    return 'Avvio';
  }

  return portfolioDateFormat.format(date);
}

function defaultDraft(): TransactionDraft {
  return {
    date: getTodayIso(),
    merchant: '',
    category: '',
    subcategory: '',
    account: 'Conto principale',
    amount: '',
    kind: 'expense',
    note: '',
    needsReimbursement: false,
    reimbursementDueDate: '',
    isReimbursement: false,
    reimbursesTransactionId: '',
    isTransfer: false,
    transferToAccount: '',
  };
}

function defaultBudgetDraft(): BudgetCategoryDraft {
  return {
    name: '',
    limit: '',
    limitType: 'fixed',
    limitPercent: '',
    color: '#38bdf8',
    note: '',
    subcategories: [],
  };
}

function createBudgetSubcategoryDraft(): BudgetSubcategoryDraft {
  return {
    id: `subcat-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    name: '',
    limit: '',
    limitType: 'fixed',
    limitPercent: '',
    note: '',
  };
}

function defaultAssetDraft(): AssetDraft {
  return {
    name: '',
    kind: 'etf_azionario',
    institution: '',
    quantity: '',
    unitValue: '',
    note: '',
    ticker: '',
    etfSubtype: 'azionario',
  };
}

function safeJsonParse<T>(raw: string, fallbackValue: T): T {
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

// === Hardening: validazione URL per il flusso di auto-aggiornamento ===
// I metadati di aggiornamento arrivano dal JSON delle release GitHub e la
// repository è configurabile dall'utente: i link di download sono dati
// remoti e non vanno mai fidati ciecamente.
const ALLOWED_UPDATE_HOSTS = ['github.com', 'api.github.com', 'codeload.github.com'];

/** True solo per URL HTTPS verso host GitHub (download aggiornamenti). */
function isAllowedUpdateUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return (
      ALLOWED_UPDATE_HOSTS.includes(host) ||
      host.endsWith('.github.com') ||
      host.endsWith('.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

/** True solo per URL http(s) (link generici aperti nel browser). */
function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const ACCENT_COLOR_REGEX = /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/;
const DATA_IMAGE_PREFIX_REGEX = /^data:image\/(png|jpe?g|gif|webp|svg\+xml|bmp);base64,/i;
const MAX_CUSTOM_LOGO_LENGTH = 2 * 1024 * 1024;

/**
 * Pulisce le stringhe dei metadati (_fileMeta) provenienti da file
 * user-data.json importati o sincronizzati: rimuove caratteri di controllo
 * e limita la lunghezza prima di salvare/visualizzare.
 */
function sanitizeMetaString(value: unknown, fallback: string, maxLength = 300): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, maxLength);
  return cleaned || fallback;
}

function loadStoredValue<T>(storageKey: string, fallbackValue: T): T {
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

function normalizeBudgetSubcategory(input: Partial<BudgetSubcategory>, fallbackIndex: number): BudgetSubcategory {
  return {
    id: typeof input.id === 'string' && input.id.trim() ? input.id : `subcat-${fallbackIndex}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    name: typeof input.name === 'string' ? input.name : '',
    limit: typeof input.limit === 'number' && Number.isFinite(input.limit) ? input.limit : 0,
    note: typeof input.note === 'string' ? input.note : '',
  };
}

function normalizeBudgetCategory(input: Partial<BudgetCategory>, fallbackIndex: number): BudgetCategory {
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

function loadStoredTransactions(): Transaction[] {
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

function loadStoredTransactionOrder() {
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

function mergeDuplicateCategories(categories: BudgetCategory[]): BudgetCategory[] {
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

function loadStoredBudgetCategories(): BudgetCategory[] {
  const loadedCategories = loadStoredValue<BudgetCategory[]>(BUDGET_STORAGE_KEY, initialBudgetCategories);

  const normalized = Array.isArray(loadedCategories) && loadedCategories.length > 0
    ? loadedCategories.map((category, index) => normalizeBudgetCategory(category, index))
    : initialBudgetCategories;

  return mergeDuplicateCategories(normalized);
}

function loadStoredAssets(): Asset[] {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(ASSET_STORAGE_KEY) : null;
    if (raw !== null) {
      const parsed = safeJsonParse<Asset[]>(raw, initialAssets);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return initialAssets;
}

function formatDateToItalian(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    const year = parts[0]; // full year, e.g. "2026"
    const month = parts[1];
    const day = parts[2];
    return `${day}/${month}/${year}`;
  }
  return dateStr;
}

function sanitizeFormulaInjection(value: string | number | undefined): string | number {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^[=+\-@\t\r]/.test(trimmed)) {
      return `'${value}`;
    }
    return value;
  }
  return value ?? '';
}

function buildTransactionsWorkbook(transactions: Transaction[]) {
  const rows = transactions.map((transaction) => {
    const isIncome = transaction.kind === 'income';
    const amountVal = Math.abs(transaction.amount);
    return {
      'Data': formatDateToItalian(transaction.date),
      'Tipo': isIncome ? 'Deposito' : 'Prelievo',
      'Conto': sanitizeFormulaInjection(transaction.account),
      'Beneficiario': sanitizeFormulaInjection(transaction.merchant),
      'Valuta': 'EUR',
      'Categoria': sanitizeFormulaInjection(transaction.category),
      'Sotto-Categoria': sanitizeFormulaInjection(transaction.subcategory),
      'Note': sanitizeFormulaInjection(transaction.note),
      'Prelievo': !isIncome ? amountVal : '',
      'Deposito': isIncome ? amountVal : '',
    };
  });

  const worksheet = XLSX.utils.json_to_sheet(rows, {
    header: [
      'Data',
      'Tipo',
      'Conto',
      'Beneficiario',
      'Valuta',
      'Categoria',
      'Sotto-Categoria',
      'Note',
      'Prelievo',
      'Deposito'
    ],
  });
  const workbook = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(workbook, worksheet, 'Transazioni');

  return workbook;
}

function buildImportTemplateWorkbook() {
  const templateRows = [
    {
      'Data': '16/06/2021',
      'Tipo': 'Prelievo',
      'Conto': 'Raiffeisen',
      'Beneficiario': 'POS SKORPION EXPRESS GMBH 16.06.21 21:07:00 EUR',
      'Valuta': 'EUR',
      'Categoria': 'Alimentazione',
      'Sotto-Categoria': 'Ristorante',
      'Note': '',
      'Prelievo': '37,00 €',
      'Deposito': '',
    },
    {
      'Data': '17/06/2021',
      'Tipo': 'Deposito',
      'Conto': 'Conto principale',
      'Beneficiario': 'Stipendio',
      'Valuta': 'EUR',
      'Categoria': 'Entrate',
      'Sotto-Categoria': 'Lavoro',
      'Note': '',
      'Prelievo': '',
      'Deposito': '1500,00 €',
    }
  ];

  const templateSheet = XLSX.utils.json_to_sheet(templateRows, {
    header: [
      'Data',
      'Tipo',
      'Conto',
      'Beneficiario',
      'Valuta',
      'Categoria',
      'Sotto-Categoria',
      'Note',
      'Prelievo',
      'Deposito'
    ],
  });

  const assetTemplateRows = [
    {
      'Nome': 'SWDA.MI',
      'Tipo': 'ETF',
      'Istituto': 'Directa',
      'Quantità': '10',
      'Valore Unitario': '82,50',
      'Ticker': 'SWDA.MI',
      'Note': 'Msci World ETF'
    },
    {
      'Nome': 'Bitcoin',
      'Tipo': 'Altro',
      'Istituto': 'Coinbase',
      'Quantità': '0,05',
      'Valore Unitario': '58000,00',
      'Ticker': 'BTC-USD',
      'Note': 'Crypto'
    }
  ];

  const assetTemplateSheet = XLSX.utils.json_to_sheet(assetTemplateRows, {
    header: [
      'Nome',
      'Tipo',
      'Istituto',
      'Quantità',
      'Valore Unitario',
      'Ticker',
      'Note'
    ]
  });

  const swdaTransactionsRows = [
    {
      'Data': '10/03/25',
      'Azioni': '0,0139',
      'Prezzo': '35,96 €',
      'Commissioni': '1,00 €',
      'Valore': '0,50 €'
    },
    {
      'Data': '12/03/25',
      'Azioni': '10,0000',
      'Prezzo': '82,50 €',
      'Commissioni': '1,50 €',
      'Valore': '826,50 €'
    }
  ];

  const swdaSheet = XLSX.utils.json_to_sheet(swdaTransactionsRows, {
    header: [
      'Data',
      'Azioni',
      'Prezzo',
      'Commissioni',
      'Valore'
    ]
  });

  const instructionsSheet = XLSX.utils.aoa_to_sheet([
    ['Importazione guidata in Excel'],
    ['1. FOGLIO TRANSAZIONI (Transazioni generali):'],
    ['Compila il foglio "Transazioni" con le tue spese ed entrate giornaliere.'],
    ['Colonne: Data, Tipo, Conto, Beneficiario, Valuta, Categoria, Sotto-Categoria, Note, Prelievo, Deposito.'],
    ['Usa date nel formato italiano (es. DD/MM/YYYY o DD/MM/YY).'],
    [''],
    ['2. FOGLIO ASSET (Importazione Asset patrimoniali):'],
    ['Compila il foglio "Asset" con gli investimenti o beni patrimoniali che possiedi.'],
    ['Colonne: Nome, Tipo, Istituto, Quantità, Valore Unitario, Ticker, Note.'],
    ['Tipo consigliati: "ETF", "Azioni", "Obbligazioni", "Liquidità", "Fondo", "Altro".'],
    [''],
    ['3. FOGLI DI DETTAGLIO ASSET (Transazioni relative a ciascun Asset):'],
    ['Puoi creare un foglio Excel separato denominato ESATTAMENTE come il "Nome" dell\'asset (es. "SWDA.MI" o "Bitcoin").'],
    ['In quel foglio, compila le transazioni di acquisto o vendita di quell\'asset con queste esatte colonne:'],
    ['Data, Azioni, Prezzo, Commissioni, Valore.'],
    ['La colonna "Azioni" rappresenta la quantità di quote acquistate (numero positivo) o vendute (numero negativo).'],
    ['La colonna "Prezzo" è il prezzo di carico unitario, "Commissioni" sono i costi e "Valore" è il totale dell\'operazione.'],
  ]);

  const workbook = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(workbook, templateSheet, 'Transazioni');
  XLSX.utils.book_append_sheet(workbook, assetTemplateSheet, 'Asset');
  XLSX.utils.book_append_sheet(workbook, swdaSheet, 'SWDA.MI');
  XLSX.utils.book_append_sheet(workbook, instructionsSheet, 'Istruzioni');

  return workbook;
}

function MetricCard({ label, value, delta, subValue }: { label: string; value: string; delta: string; subValue?: React.ReactNode }) {
  return (
    <article className="metric-card">
      <span className="metric-label">{label}</span>
      <strong className="metric-value">{value}</strong>
      {subValue && (
        <span style={{ fontSize: '0.75rem', color: 'var(--muted)', marginTop: '2px', display: 'block', fontWeight: 500 }}>
          {subValue}
        </span>
      )}
      <span className="metric-delta">{delta}</span>
    </article>
  );
}

function TransactionEditor({
  mode,
  draft,
  editingTransaction,
  categoryOptions,
  subcategoryOptions,
  accountOptions,
  candidateExpenses,
  allTransactions,
  budgetCategories,
  onChange,
  onSubmit,
  onReset,
  onDelete,
}: {
  mode: 'create' | 'edit';
  draft: TransactionDraft;
  editingTransaction: Transaction | null;
  categoryOptions: string[];
  subcategoryOptions: string[];
  accountOptions: string[];
  candidateExpenses: Transaction[];
  allTransactions: Transaction[];
  budgetCategories: BudgetCategory[];
  onChange: <K extends keyof TransactionDraft>(field: K, value: TransactionDraft[K]) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onReset: () => void;
  onDelete: () => void;
}) {
  const [isCustomAccount, setIsCustomAccount] = useState<boolean>(false);
  const [newAccountName, setNewAccountName] = useState<string>('');

  useEffect(() => {
    if (isCustomAccount && accountOptions.includes(draft.account)) {
      setIsCustomAccount(false);
      setNewAccountName('');
    }
  }, [draft.account, accountOptions, isCustomAccount]);

  // Sottocategorie suggerite nel modulo: solo quelle legate alla categoria
  // inserita (definite nel budget o già usate in passato con la stessa
  // categoria). Il campo resta a testo libero: inserirne una nuova è
  // sempre possibile digitandola direttamente.
  const normalizedCategory = draft.category.trim().toLowerCase();
  const matchedBudgetCategory = normalizedCategory
    ? (budgetCategories.find((category) => category.name.trim().toLowerCase() === normalizedCategory) ?? null)
    : null;

  const subcategorySuggestions = useMemo(() => {
    if (!normalizedCategory) return subcategoryOptions;

    const tied = new Set<string>();
    matchedBudgetCategory?.subcategories.forEach((subcategory) => {
      const name = subcategory.name.trim();
      if (name) tied.add(name);
    });
    allTransactions.forEach((transaction) => {
      if (transaction.category.trim().toLowerCase() !== normalizedCategory) return;
      const name = transaction.subcategory.trim();
      if (name) tied.add(name);
    });

    // Categoria non presente nel budget e mai usata: comportamento precedente.
    if (!matchedBudgetCategory && tied.size === 0) return subcategoryOptions;

    return Array.from(tied).sort((a, b) => a.localeCompare(b, 'it', { sensitivity: 'base' }));
  }, [normalizedCategory, matchedBudgetCategory, subcategoryOptions, allTransactions]);

  const showSubcategoryHint = Boolean(normalizedCategory && matchedBudgetCategory && subcategorySuggestions.length === 0);

  const handleConfirmNewAccount = (nameToConfirm: string) => {
    const trimmed = nameToConfirm.trim();
    if (!trimmed) {
      handleCancelNewAccount();
      return;
    }

    const existing = accountOptions.find((acc) => acc.toLowerCase() === trimmed.toLowerCase());
    if (existing) {
      onChange('account', existing);
      setIsCustomAccount(false);
      setNewAccountName('');
      return;
    }

    onChange('account', trimmed);
    setIsCustomAccount(false);
    setNewAccountName('');
  };

  const handleCancelNewAccount = () => {
    setNewAccountName('');
    setIsCustomAccount(false);
    const fallback = accountOptions.includes(draft.account) ? draft.account : (accountOptions[0] || 'Conto principale');
    onChange('account', fallback);
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isCustomAccount) {
      const trimmed = newAccountName.trim();
      if (!trimmed) {
        handleCancelNewAccount();
        return;
      }
      const existing = accountOptions.find((acc) => acc.toLowerCase() === trimmed.toLowerCase());
      if (existing) {
        onChange('account', existing);
        setIsCustomAccount(false);
      } else {
        onChange('account', trimmed);
        setIsCustomAccount(false);
        setNewAccountName('');
      }
    }
    onSubmit(event);
  };

  return (
    <article className="panel editor-panel">
      <div className="panel-header">
        <div>
          <p className="panel-title">{mode === 'edit' ? 'Modifica transazione' : 'Nuova transazione'}</p>
          <h4>{mode === 'edit' ? 'Aggiorna il movimento selezionato' : 'Crea un nuovo movimento nel registro'}</h4>
        </div>
      </div>

      <form className="transaction-form" onSubmit={handleFormSubmit}>
        <div className="form-grid">
          <label className="form-field">
            <span>Data</span>
            <DateInput value={draft.date} onChange={(event) => onChange('date', event.target.value)} required />
          </label>
          <label className="form-field">
            <span>{draft.isTransfer ? 'Descrizione' : 'Esercente'}</span>
            <input
              value={draft.merchant}
              onChange={(event) => onChange('merchant', event.target.value)}
              placeholder={draft.isTransfer ? 'Facoltativa (es. Fondo emergenza)' : 'Nome esercente'}
              required={!draft.isTransfer}
            />
          </label>
          {!draft.isTransfer && (<>
          <label className="form-field">
            <span>Categoria</span>
            <AutocompleteInput
              value={draft.category}
              onChange={(value) => onChange('category', value)}
              options={categoryOptions}
              placeholder="Categoria budget"
              required
              ariaLabel="Categoria"
            />
          </label>
          <label className="form-field">
            <span>Sottocategoria</span>
            <AutocompleteInput
              value={draft.subcategory}
              onChange={(value) => onChange('subcategory', value)}
              options={subcategorySuggestions}
              placeholder="Sottocategoria facoltativa"
              ariaLabel="Sottocategoria"
            />
            {showSubcategoryHint ? (
              <span style={{ fontSize: '0.72rem', color: 'var(--muted)', marginTop: '4px', display: 'block' }}>
                Nessuna sottocategoria associata a «{draft.category.trim()}»: digita direttamente nel campo per inserirne una nuova.
              </span>
            ) : null}
          </label>
          </>)}
          <label className="form-field">
            <span>{draft.isTransfer ? 'Da conto' : 'Conto'}</span>
            {!isCustomAccount ? (
              <select
                value={accountOptions.includes(draft.account) ? draft.account : (draft.account ? '__CUSTOM__' : '')}
                onChange={(event) => {
                  const val = event.target.value;
                  if (val === '__NEW__') {
                    setIsCustomAccount(true);
                    setNewAccountName('');
                  } else if (val === '__CUSTOM__') {
                    setIsCustomAccount(true);
                    setNewAccountName(draft.account);
                  } else {
                    setIsCustomAccount(false);
                    onChange('account', val);
                  }
                }}
                required
              >
                <option value="" disabled>-- Seleziona un conto --</option>
                {accountOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
                {!accountOptions.includes(draft.account) && draft.account ? (
                  <option value="__CUSTOM__">{draft.account} (Nuovo)</option>
                ) : null}
                <option value="__NEW__" style={{ fontWeight: 600, color: 'var(--accent)' }}>
                  + Inserisci nuovo conto...
                </option>
              </select>
            ) : (
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center', width: '100%' }}>
                <input
                  type="text"
                  value={newAccountName}
                  onChange={(event) => setNewAccountName(event.target.value)}
                  placeholder="Nome del nuovo conto"
                  autoFocus
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      handleConfirmNewAccount(newAccountName);
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      handleCancelNewAccount();
                    }
                  }}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="pill pill-primary"
                  style={{ padding: '6px 10px', fontSize: '0.78rem', whiteSpace: 'nowrap', cursor: 'pointer' }}
                  onClick={() => handleConfirmNewAccount(newAccountName)}
                >
                  OK
                </button>
                <button
                  type="button"
                  className="pill"
                  style={{ padding: '6px 10px', fontSize: '0.78rem', whiteSpace: 'nowrap', cursor: 'pointer' }}
                  onClick={handleCancelNewAccount}
                >
                  Annulla
                </button>
              </div>
            )}
          </label>
          {draft.isTransfer && (
            <label className="form-field">
              <span>A conto</span>
              <select value={draft.transferToAccount} onChange={(event) => onChange('transferToAccount', event.target.value)} required>
                <option value="" disabled>-- Conto di arrivo --</option>
                {accountOptions
                  .filter((option) => option.trim().toLowerCase() !== draft.account.trim().toLowerCase())
                  .map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                {draft.transferToAccount && !accountOptions.includes(draft.transferToAccount) ? (
                  <option value={draft.transferToAccount}>{draft.transferToAccount}</option>
                ) : null}
              </select>
            </label>
          )}
          <label className="form-field">
            <span>Importo</span>
            <AmountInput inputMode="decimal" step="0.01" value={draft.amount} onChange={(event) => onChange('amount', event.target.value)} placeholder="0,00" required />
          </label>
          <label className="form-field">
            <span>Tipo</span>
            <select
              value={draft.isTransfer ? 'transfer' : draft.kind}
              onChange={(event) => {
                if (event.target.value === 'transfer') {
                  onChange('isTransfer', true);
                  onChange('kind', 'expense');
                  onChange('needsReimbursement', false);
                  onChange('isReimbursement', false);
                  onChange('reimbursesTransactionId', '');
                  onChange('category', 'Trasferimenti');
                  onChange('subcategory', 'Giroconto');
                  return;
                }
                if (draft.isTransfer) {
                  onChange('isTransfer', false);
                  onChange('transferToAccount', '');
                  onChange('category', '');
                  onChange('subcategory', '');
                }
                const nextKind = event.target.value as TransactionKind;
                onChange('kind', nextKind);
                if (nextKind === 'income') {
                  onChange('needsReimbursement', false);
                } else {
                  onChange('isReimbursement', false);
                  onChange('reimbursesTransactionId', '');
                }
              }}
            >
              <option value="expense">Uscita</option>
              <option value="income">Entrata</option>
              <option value="transfer">Giroconto tra conti</option>
            </select>
          </label>
        </div>

        {draft.isTransfer && (
          <div
            style={{
              padding: '10px 14px',
              borderRadius: '12px',
              background: 'var(--info-soft)',
              border: '1px solid var(--info-border)',
              marginBottom: '14px',
              fontSize: '0.78rem',
              color: 'var(--muted)',
              lineHeight: 1.4,
            }}
          >
            <strong style={{ display: 'block', color: 'var(--text)', fontSize: '0.84rem' }}>🔄 Giroconto</strong>
            Registra un'uscita su <strong>{draft.account || 'conto di partenza'}</strong> e un'entrata su{' '}
            <strong>{draft.transferToAccount || 'conto di arrivo'}</strong>, collegate tra loro: se ne modifichi o elimini una, cambia anche l'altra.
            Non conta come spesa né come entrata nei report e nel cashback.
          </div>
        )}

        {/* Banner Informativo Trasferimento Patrimoniale */}
        {!draft.isTransfer && isTransferCategory(draft.category, draft.subcategory) && (
          <div
            style={{
              padding: '10px 14px',
              borderRadius: '12px',
              background: 'var(--info-soft)',
              border: '1px solid var(--info-border)',
              marginBottom: '14px',
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              fontSize: '0.82rem',
              color: 'var(--info)',
            }}
          >
            <span style={{ fontSize: '1.25rem' }}>🔄</span>
            <div>
              <strong style={{ display: 'block', color: 'var(--text)', fontSize: '0.84rem' }}>
                Trasferimento Patrimoniale Interno
              </strong>
              <span style={{ color: 'var(--muted)', fontSize: '0.76rem', lineHeight: '1.3' }}>
                Questo movimento viene considerato uno spostamento interno tra conti o verso asset/investimenti. Non compare come spesa/uscita nei grafici e preserva l'integrità del patrimonio complessivo.
              </span>
            </div>
          </div>
        )}

        {/* Sezione Gestione Rimborsi */}
        {draft.kind === 'expense' && !draft.isTransfer && (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: '12px',
              background: draft.needsReimbursement ? 'var(--warning-soft)' : 'var(--overlay-subtle)',
              border: draft.needsReimbursement ? '1px solid var(--warning-border)' : '1px solid var(--border)',
              transition: 'all 0.2s ease',
              marginBottom: '14px',
            }}
          >
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={draft.needsReimbursement}
                onChange={(e) => onChange('needsReimbursement', e.target.checked)}
                style={{ accentColor: 'var(--warning)', width: '18px', height: '18px', cursor: 'pointer', marginTop: '2px' }}
              />
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 650, fontSize: '0.84rem', color: draft.needsReimbursement ? 'var(--warning)' : 'var(--text)' }}>
                    ⏳ Questa spesa deve essere rimborsata
                  </span>
                  {draft.needsReimbursement && (
                    <span
                      style={{
                        fontSize: '0.68rem',
                        padding: '1px 7px',
                        borderRadius: '6px',
                        background: 'var(--warning-soft)',
                        color: 'var(--warning)',
                        fontWeight: 650,
                      }}
                    >
                      In attesa di rimborso
                    </span>
                  )}
                </div>
                <p style={{ margin: '3px 0 0 0', fontSize: '0.73rem', color: 'var(--muted)', lineHeight: 1.4 }}>
                  Spunta questa casella se stai anticipando denaro (es. conto pagato per amici, viaggi, spese lavorative o di salute) e prevedi di ricevere un rimborso.
                </p>
                {draft.needsReimbursement && (
                  <div style={{ marginTop: '10px', paddingTop: '8px', borderTop: '1px solid var(--warning-border)', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.74rem', color: 'var(--muted)', fontWeight: 600 }}>Scadenza concordata (opzionale):</span>
                    <DateInput
                      value={draft.reimbursementDueDate || ''}
                      onChange={(e) => onChange('reimbursementDueDate', e.target.value)}
                      style={{
                        padding: '3px 8px',
                        borderRadius: '6px',
                        border: '1px solid var(--border)',
                        background: 'var(--input-bg)',
                        color: 'var(--text)',
                        fontSize: '0.76rem',
                      }}
                    />
                  </div>
                )}
              </div>
            </label>
          </div>
        )}

        {draft.kind === 'income' && (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: '12px',
              background: draft.isReimbursement ? 'var(--success-soft)' : 'var(--overlay-subtle)',
              border: draft.isReimbursement ? '1px solid var(--success-border)' : '1px solid var(--border)',
              transition: 'all 0.2s ease',
              marginBottom: '14px',
            }}
          >
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={draft.isReimbursement}
                onChange={(e) => {
                  const checked = e.target.checked;
                  onChange('isReimbursement', checked);
                  if (!checked) {
                    onChange('reimbursesTransactionId', '');
                  } else if (!draft.reimbursesTransactionId && candidateExpenses.length > 0) {
                    const firstTarget = candidateExpenses.find((t) => t.needsReimbursement) || candidateExpenses[0];
                    if (firstTarget) {
                      onChange('reimbursesTransactionId', firstTarget.id);
                      const alreadyReimbursed = allTransactions
                        .filter((t) => t.kind === 'income' && t.reimbursesTransactionId === firstTarget.id && (!editingTransaction || t.id !== editingTransaction.id))
                        .reduce((s, t) => s + Math.abs(t.amount), 0);
                      const rem = Math.max(0, Math.abs(firstTarget.amount) - alreadyReimbursed);
                      if (!draft.amount || parseAmountInput(draft.amount) === 0) {
                        onChange('amount', rem > 0 ? formatNumber(rem, 2) : formatNumber(Math.abs(firstTarget.amount), 2));
                      }
                      if (!draft.merchant || draft.merchant === 'Rimborso' || draft.merchant.startsWith('Rimborso da ')) {
                        onChange('merchant', `Rimborso da ${firstTarget.merchant}`);
                      }
                    }
                  }
                }}
                style={{ accentColor: 'var(--success)', width: '18px', height: '18px', cursor: 'pointer', marginTop: '2px' }}
              />
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 650, fontSize: '0.84rem', color: draft.isReimbursement ? 'var(--success)' : 'var(--text)' }}>
                    🔄 Questa entrata è un rimborso di una spesa precedente
                  </span>
                  {draft.isReimbursement && (
                    <span
                      style={{
                        fontSize: '0.68rem',
                        padding: '1px 7px',
                        borderRadius: '6px',
                        background: 'var(--success-soft)',
                        color: 'var(--success)',
                        fontWeight: 650,
                      }}
                    >
                      Rimborso collegato
                    </span>
                  )}
                </div>
                <p style={{ margin: '3px 0 0 0', fontSize: '0.73rem', color: 'var(--muted)', lineHeight: 1.4 }}>
                  Collega questo accredito a una spesa sostenuta in precedenza per saldare o coprire il rimborso dovuto.
                </p>
              </div>
            </label>

            {draft.isReimbursement && (
              <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px', borderTop: '1px solid var(--border)', paddingTop: '10px' }}>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                  Seleziona la spesa da rimborsare:
                </label>
                {candidateExpenses.length === 0 ? (
                  <div style={{ fontSize: '0.76rem', color: 'var(--muted)', fontStyle: 'italic', padding: '4px 0' }}>
                    Nessuna spesa trovata nel registro da collegare.
                  </div>
                ) : (
                  <>
                    <select
                      value={draft.reimbursesTransactionId}
                      onChange={(e) => {
                        const selectedId = e.target.value;
                        onChange('reimbursesTransactionId', selectedId);
                        const targetTx = candidateExpenses.find((t) => t.id === selectedId);
                        if (targetTx) {
                          const alreadyReimbursed = allTransactions
                            .filter((t) => t.kind === 'income' && t.reimbursesTransactionId === targetTx.id && (!editingTransaction || t.id !== editingTransaction.id))
                            .reduce((s, t) => s + Math.abs(t.amount), 0);
                          const rem = Math.max(0, Math.abs(targetTx.amount) - alreadyReimbursed);
                          if (!draft.amount || parseAmountInput(draft.amount) === 0 || draft.amount === '0,00') {
                            onChange('amount', rem > 0 ? formatNumber(rem, 2) : formatNumber(Math.abs(targetTx.amount), 2));
                          }
                          if (!draft.merchant || draft.merchant === 'Rimborso' || draft.merchant.startsWith('Rimborso da ')) {
                            onChange('merchant', `Rimborso da ${targetTx.merchant}`);
                          }
                        }
                      }}
                      required={draft.isReimbursement}
                      style={{
                        padding: '8px 10px',
                        borderRadius: '8px',
                        border: '1px solid var(--border)',
                        background: 'var(--input-bg)',
                        color: 'var(--text)',
                        fontSize: '0.82rem',
                        fontWeight: 500,
                        width: '100%',
                      }}
                    >
                      <option value="" disabled>-- Scegli la spesa precedente --</option>
                      {candidateExpenses.filter((t) => t.needsReimbursement).length > 0 && (
                        <optgroup label="⏳ Spese contrassegnate 'Da rimborsare'">
                          {candidateExpenses.filter((t) => t.needsReimbursement).map((tx) => {
                            const alreadyReimbursed = allTransactions
                              .filter((t) => t.kind === 'income' && t.reimbursesTransactionId === tx.id && (!editingTransaction || t.id !== editingTransaction.id))
                              .reduce((s, t) => s + Math.abs(t.amount), 0);
                            const rem = Math.max(0, Math.abs(tx.amount) - alreadyReimbursed);
                            const isDone = rem <= 0.009;
                            return (
                              <option key={tx.id} value={tx.id}>
                                {formatDisplayDate(tx.date)} - {tx.merchant} ({formatEuro(Math.abs(tx.amount))}) - {isDone ? 'Già saldata' : `Restano da rimborsare: ${formatEuro(rem)}`}
                              </option>
                            );
                          })}
                        </optgroup>
                      )}
                      {candidateExpenses.filter((t) => !t.needsReimbursement).length > 0 && (
                        <optgroup label="Altre uscite registrate nel budget">
                          {candidateExpenses.filter((t) => !t.needsReimbursement).map((tx) => (
                            <option key={tx.id} value={tx.id}>
                              {formatDisplayDate(tx.date)} - {tx.merchant} ({formatEuro(Math.abs(tx.amount))})
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>

                    {/* Dettaglio Spesa Selezionata */}
                    {(() => {
                      const selectedExpense = candidateExpenses.find((t) => t.id === draft.reimbursesTransactionId);
                      if (!selectedExpense) return null;
                      const alreadyReimbursed = allTransactions
                        .filter((t) => t.kind === 'income' && t.reimbursesTransactionId === selectedExpense.id && (!editingTransaction || t.id !== editingTransaction.id))
                        .reduce((s, t) => s + Math.abs(t.amount), 0);
                      const remaining = Math.max(0, Math.abs(selectedExpense.amount) - alreadyReimbursed);
                      return (
                        <div
                          style={{
                            padding: '9px 12px',
                            borderRadius: '8px',
                            backgroundColor: 'var(--info-soft)',
                            border: '1px solid var(--info-border)',
                            fontSize: '0.76rem',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            gap: '8px',
                          }}
                        >
                          <div>
                            <span style={{ color: 'var(--muted)' }}>Spesa collegata: </span>
                            <strong style={{ color: 'var(--text)' }}>{selectedExpense.merchant}</strong> ({formatDisplayDate(selectedExpense.date)})
                            <div style={{ color: 'var(--muted)', fontSize: '0.72rem', marginTop: '2px' }}>
                              {selectedExpense.category}{selectedExpense.subcategory ? ` · ${selectedExpense.subcategory}` : ''} ({selectedExpense.account})
                            </div>
                          </div>
                          <div style={{ textAlign: 'right' }}>
                            <div style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>Importo spesa: <strong>{formatEuro(Math.abs(selectedExpense.amount))}</strong></div>
                            <div style={{ fontSize: '0.76rem', color: remaining > 0 ? 'var(--warning)' : 'var(--success)', fontWeight: 650 }}>
                              {remaining > 0 ? `Restano da coprire: ${formatEuro(remaining)}` : 'Interamente rimborsata'}
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </>
                )}
              </div>
            )}
          </div>
        )}

        <label className="form-field form-field-wide">
          <span>Nota</span>
          <textarea
            rows={3}
            value={draft.note}
            onChange={(event) => onChange('note', event.target.value)}
            placeholder="Dettaglio opzionale della transazione"
          />
        </label>

        <div className="form-actions">
          <button className="pill pill-primary" type="submit">
            {mode === 'edit' ? 'Salva modifiche' : 'Aggiungi transazione'}
          </button>
          <button
            className="pill"
            type="button"
            onClick={() => {
              setIsCustomAccount(false);
              setNewAccountName('');
              onReset();
            }}
          >
            Svuota modulo
          </button>
          {mode === 'edit' ? (
            <button className="danger-button" type="button" onClick={onDelete}>
              Elimina transazione
            </button>
          ) : null}
        </div>

        {editingTransaction ? (
          <p className="import-hint">Stai modificando {editingTransaction.merchant} del {formatLongDate(editingTransaction.date)}.</p>
        ) : null}
      </form>

    </article>
  );
}

function BudgetCategoryEditor({
  mode,
  draft,
  editingCategory,
  onChange,
  onSubcategoryChange,
  onAddSubcategory,
  onRemoveSubcategory,
  onSubmit,
  onReset,
  onDelete,
  totalMonthIncome,
}: {
  mode: 'create' | 'edit';
  draft: BudgetCategoryDraft;
  editingCategory: BudgetCategory | null;
  onChange: (field: keyof Omit<BudgetCategoryDraft, 'subcategories'>, value: any) => void;
  onSubcategoryChange: (subcategoryId: string, field: keyof Omit<BudgetSubcategoryDraft, 'id'>, value: any) => void;
  onAddSubcategory: () => void;
  onRemoveSubcategory: (subcategoryId: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onReset: () => void;
  onDelete: () => void;
  totalMonthIncome: number;
}) {
  const limitType = draft.limitType || 'fixed';

  return (
    <div className="budget-editor">
      <div className="panel-header">
        <div>
          <p className="panel-title">{mode === 'edit' ? 'Modifica categoria' : 'Nuova categoria'}</p>
          <h4>{mode === 'edit' ? 'Aggiorna il budget e le sottocategorie' : 'Crea una categoria con budget dedicato'}</h4>
        </div>
      </div>

      <form className="transaction-form" onSubmit={onSubmit}>
        <div className="form-grid">
          <label className="form-field">
            <span>Nome categoria</span>
            <input value={draft.name} onChange={(event) => onChange('name', event.target.value)} placeholder="Nome categoria" required />
          </label>
          <label className="form-field">
            <span>Tipo di limite</span>
            <select
              value={limitType}
              onChange={(event) => onChange('limitType', event.target.value)}
            >
              <option value="fixed">Importo fisso (€)</option>
              <option value="percentage">Percentuale entrate (%)</option>
            </select>
          </label>
          {limitType === 'percentage' ? (
            <label className="form-field">
              <span>Quota percentuale (%)</span>
              <AmountInput
                inputMode="decimal"
                step="0.1"
                min={0.1}
                max={100}
                value={draft.limitPercent}
                onChange={(event) => onChange('limitPercent', event.target.value)}
                placeholder="%"
              />
              <span style={{ fontSize: '0.75rem', color: 'var(--muted)', marginTop: '4px', display: 'block' }}>
                Equivale a <strong>{formatEuro((totalMonthIncome * (parseAmountInput(draft.limitPercent) || 0)) / 100)}</strong> (su {formatEuro(totalMonthIncome)} entrate)
              </span>
            </label>
          ) : (
            <label className="form-field">
              <span>Budget (€)</span>
              <AmountInput inputMode="decimal" step="0.01" value={draft.limit} onChange={(event) => onChange('limit', event.target.value)} placeholder="0,00" />
            </label>
          )}
          <label className="form-field">
            <span>Colore</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', width: '100%' }}>
              <input
                type="color"
                value={draft.color}
                onChange={(event) => onChange('color', event.target.value)}
                style={{
                  width: '36px',
                  height: '36px',
                  padding: '2px',
                  borderRadius: '8px',
                  border: '1px solid var(--border)',
                  cursor: 'pointer',
                  background: 'var(--input-bg)',
                  flexShrink: 0,
                }}
              />
              <span style={{ fontSize: '0.8rem', fontFamily: 'var(--font-mono)', color: 'var(--text)', textTransform: 'uppercase' }}>
                {draft.color}
              </span>
            </div>
          </label>
          <label className="form-field form-field-note">
            <span>Nota</span>
            <input value={draft.note} onChange={(event) => onChange('note', event.target.value)} placeholder="Annotazione facoltativa" />
          </label>
        </div>

        <div className="subcategory-editor">
          <div className="subcategory-editor-header">
            <div>
              <p className="panel-title">Sottocategorie</p>
              <h4>Dettaglio per voci più specifiche</h4>
            </div>
            <button className="ghost-button" type="button" onClick={onAddSubcategory}>
              Aggiungi sottocategoria
            </button>
          </div>

          <div className="subcategory-list">
            {draft.subcategories.length ? (
              draft.subcategories.map((subcategory) => {
                const subLimitType = subcategory.limitType || 'fixed';
                return (
                  <div
                    className="subcategory-row"
                    key={subcategory.id}
                    style={{ borderLeft: `4px solid ${draft.color || 'var(--accent)'}` }}
                  >
                    <label className="form-field">
                      <span>Nome</span>
                      <input
                        value={subcategory.name}
                        onChange={(event) => onSubcategoryChange(subcategory.id, 'name', event.target.value)}
                        placeholder="Nome sottocategoria"
                        required
                      />
                    </label>
                    <label className="form-field">
                      <span>Tipo limite</span>
                      <select
                        value={subLimitType}
                        onChange={(event) => onSubcategoryChange(subcategory.id, 'limitType', event.target.value)}
                        style={{
                          width: '100%',
                          padding: '0.6rem',
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid var(--border)',
                          background: 'var(--panel-bg)',
                          color: 'var(--text)',
                        }}
                      >
                        <option value="fixed">Fisso (€)</option>
                        <option value="percentage">% Entrate</option>
                      </select>
                    </label>
                    {subLimitType === 'percentage' ? (
                      <label className="form-field">
                        <span>Quota (%)</span>
                        <AmountInput
                          inputMode="decimal"
                          step="0.1"
                          min={0.1}
                          max={100}
                          value={subcategory.limitPercent}
                          onChange={(event) => onSubcategoryChange(subcategory.id, 'limitPercent', event.target.value)}
                          placeholder="%"
                        />
                        <span style={{ fontSize: '0.68rem', color: 'var(--muted)', marginTop: '2px', display: 'block' }}>
                          ~{formatEuro((totalMonthIncome * (parseAmountInput(subcategory.limitPercent) || 0)) / 100)}
                        </span>
                      </label>
                    ) : (
                      <label className="form-field">
                        <span>Budget (€)</span>
                        <AmountInput
                          inputMode="decimal"
                          step="0.01"
                          value={subcategory.limit}
                          onChange={(event) => onSubcategoryChange(subcategory.id, 'limit', event.target.value)}
                          placeholder="0,00"
                        />
                      </label>
                    )}
                    <label className="form-field form-field-wide">
                      <span>Nota</span>
                      <input
                        value={subcategory.note}
                        onChange={(event) => onSubcategoryChange(subcategory.id, 'note', event.target.value)}
                        placeholder="Nota facoltativa"
                      />
                    </label>
                    <button className="danger-button" type="button" onClick={() => onRemoveSubcategory(subcategory.id)}>
                      Rimuovi
                    </button>
                  </div>
                );
              })
            ) : (
              <div className="empty-state">
                <strong>Nessuna sottocategoria ancora inserita.</strong>
                <p>Usa il pulsante sopra per aggiungere voci dedicate a questa categoria.</p>
              </div>
            )}
          </div>
        </div>

        <div className="form-actions">
          <button className="pill pill-primary" type="submit">
            {mode === 'edit' ? 'Salva categoria' : 'Aggiungi categoria'}
          </button>
          <button className="pill" type="button" onClick={onReset}>
            Svuota modulo
          </button>
          {mode === 'edit' ? (
            <button className="danger-button" type="button" onClick={onDelete}>
              Elimina categoria
            </button>
          ) : null}
        </div>

        {editingCategory ? (
          <p className="import-hint">Stai modificando {editingCategory.name} con budget {formatEuro(editingCategory.limitType === 'percentage' ? (totalMonthIncome * (editingCategory.limitPercent || 0)) / 100 : editingCategory.limit)}.</p>
        ) : null}
      </form>
    </div>
  );
}

function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = localStorage.getItem('app-theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {}
    return 'dark';
  });

  const [accentColor, setAccentColor] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('budget-ledger-accent-color-v1');
      return saved || '';
    } catch {
      return '';
    }
  });

  const [bgEffect, setBgEffect] = useState<'none' | 'stars' | 'grid' | 'waves' | 'dots'>(() => {
    try {
      const saved = localStorage.getItem('budget-ledger-bg-effect-v1');
      return (saved as any) || 'none';
    } catch {
      return 'none';
    }
  });

  // Floating in-app notification banner toast
  const [activeToast, setActiveToast] = useState<AppNotification | null>(null);

  useEffect(() => {
    const handleNotificationReceived = (e: Event) => {
      const customEvent = e as CustomEvent<AppNotification>;
      if (customEvent && customEvent.detail) {
        setActiveToast(customEvent.detail);
      }
    };
    window.addEventListener('app-notification-received', handleNotificationReceived);
    return () => window.removeEventListener('app-notification-received', handleNotificationReceived);
  }, []);

  // Auto-dismiss in-app notification toast after 6 seconds
  useEffect(() => {
    if (!activeToast) return;
    const timer = setTimeout(() => {
      setActiveToast(null);
    }, 6000);
    return () => clearTimeout(timer);
  }, [activeToast]);

  useEffect(() => {
    try {
      localStorage.setItem('app-theme', theme);
    } catch {}
    if (theme === 'light') {
      document.documentElement.classList.add('light-theme');
    } else {
      document.documentElement.classList.remove('light-theme');
    }
  }, [theme]);

  useEffect(() => {
    if (accentColor) {
      try {
        localStorage.setItem('budget-ledger-accent-color-v1', accentColor);
      } catch {}
      document.documentElement.style.setProperty('--accent', accentColor);
      const strongColor = adjustColorBrightness(accentColor, theme === 'light' ? 25 : -25);
      document.documentElement.style.setProperty('--accent-strong', strongColor);
    } else {
      try {
        localStorage.removeItem('budget-ledger-accent-color-v1');
      } catch {}
      document.documentElement.style.removeProperty('--accent');
      document.documentElement.style.removeProperty('--accent-strong');
    }
  }, [accentColor, theme]);

  useEffect(() => {
    try {
      localStorage.setItem('budget-ledger-bg-effect-v1', bgEffect);
    } catch {}
  }, [bgEffect]);

  const [platform, setPlatform] = useState<string>('macOS');
  // La stessa app gira su macOS (Electron) e su iOS (WebView nativa): le
  // etichette dell'interfaccia devono seguire la piattaforma reale.
  const isIOSPlatform = platform === 'ios' || platform === 'iOS';
  const deviceLabel = isIOSPlatform ? 'iPhone / iPad' : 'Mac';
  const dataPanelTitle = isIOSPlatform
    ? 'Archiviazione & Sincronizzazione File Dati (iOS & iCloud Drive)'
    : 'Archiviazione & Sincronizzazione File Dati (macOS & iCloud Drive)';
  const dataPanelHint = isIOSPlatform
    ? 'I dati vengono salvati automaticamente dentro l\'app (file user-data.json). Puoi esportarli su iCloud Drive o nella cartella File e reimportarli su un altro dispositivo.'
    : 'Scegli dove salvare user-data.json su macOS (anche dentro iCloud Drive): la posizione scelta rimarrà bloccata come principale ad ogni avvio.';
  const [dataFileInfo, setDataFileInfo] = useState<DataFileInfo | null>(() => {
    try {
      const raw = localStorage.getItem(LINKED_FILE_INFO_STORAGE_KEY);
      if (raw) {
        const parsed = safeJsonParse<DataFileInfo | null>(raw, null);
        if (parsed && typeof parsed.filePath === 'string') {
          return parsed;
        }
      }
    } catch {}
    return null;
  });
  const [activeSection, setActiveSection] = useState<SectionId>('dashboard');
  const isMobile = useIsMobile();
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [statusMessage, setStatusMessage] = useState('Pronto. Seleziona una sezione o crea una nuova operazione.');
  const [customLogo, setCustomLogo] = useState<string | null>(() => {
    try {
      return localStorage.getItem('budget_custom_brand_logo');
    } catch {
      return null;
    }
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [showImportModal, setShowImportModal] = useState(false);
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [budgetSortCriteria, setBudgetSortCriteria] = useState<'name' | 'spent' | 'limit' | 'remaining'>('name');
  const [budgetSortOrder, setBudgetSortOrder] = useState<'asc' | 'desc'>('asc');
  const [transactions, setTransactions] = useState<Transaction[]>(() => loadStoredTransactions());
  const [budgetCategoriesRaw, setBudgetCategoriesRaw] = useState<BudgetCategory[]>(() => loadStoredBudgetCategories());
  const setBudgetCategories = useCallback((value: BudgetCategory[] | ((prev: BudgetCategory[]) => BudgetCategory[])) => {
    setBudgetCategoriesRaw((prev) => {
      const next = typeof value === 'function' ? value(prev) : value;
      return mergeDuplicateCategories(next);
    });
  }, []);
  const budgetCategories = budgetCategoriesRaw;
  const [assets, setAssets] = useState<Asset[]>(() => loadStoredAssets());
  const [tickerData, setTickerData] = useState<Record<string, {
    price: number;
    previousClose: number;
    currency: string;
    symbol: string;
    longName: string;
    history: { date: string; price: number }[];
  }>>({});
  const [isFetchingTickers, setIsFetchingTickers] = useState(false);

  // GitHub Auto-Update State
  const normalizeGithubRepo = useCallback((raw?: string | null): string => {
    const defaultRepo = 'Ale410-cpu/App-Budgeting-2';
    if (!raw || typeof raw !== 'string') return defaultRepo;
    const cleaned = raw
      .trim()
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace('App-Budegting-2', 'App-Budgeting-2');
    const match = cleaned.match(/^([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)/);
    if (!match || match[1].includes('sole31012002')) return defaultRepo;
    return match[1];
  }, []);

  const [githubRepo, setGithubRepo] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('budget_github_repo');
      if (saved && !saved.includes('sole31012002')) {
        return saved.replace('App-Budegting-2', 'App-Budgeting-2');
      }
      return 'Ale410-cpu/App-Budgeting-2';
    } catch {
      return 'Ale410-cpu/App-Budgeting-2';
    }
  });
  // Gli aggiornamenti vengono cercati solo su release pubbliche: nessun
  // token e nessun archivio sicuro sono più necessari.
  const [autoCheckUpdates, setAutoCheckUpdates] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('budget_auto_check_updates');
      return saved !== null ? saved === 'true' : true;
    } catch {
      return true;
    }
  });
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(() => {
    try {
      return localStorage.getItem('budget_dismissed_update_version');
    } catch {
      return null;
    }
  });
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [showUpdateModal, setShowUpdateModal] = useState<boolean>(false);
  const [showNotificationModal, setShowNotificationModal] = useState<boolean>(false);
  const [updateStatus, setUpdateStatus] = useState<'prompt' | 'downloading' | 'installing' | 'completed' | 'error'>('prompt');
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress>({ percent: 0, transferred: 0, total: 0 });
  const [updateErrorMessage, setUpdateErrorMessage] = useState<string | null>(null);
  const [updateSuccessMessage, setUpdateSuccessMessage] = useState<string | null>(null);
  const [isCheckingUpdateManual, setIsCheckingUpdateManual] = useState<boolean>(false);
  const [manualCheckFeedback, setManualCheckFeedback] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem('budget_github_repo', githubRepo);
    } catch {}
  }, [githubRepo]);

  /**
   * Ripulisce il token GitHub dalle vecchie installazioni.
   *
   * L'app non usa più credenziali: il controllo aggiornamenti interroga solo
   * release pubbliche, quindi il token non serve più e viene rimosso.
   */
  useEffect(() => {
    purgeLegacyGithubToken();
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('budget_auto_check_updates', String(autoCheckUpdates));
    } catch {}
  }, [autoCheckUpdates]);

  const performCheckForUpdates = useCallback(async (isManual: boolean = false, repoToUse?: string) => {
    const repo = normalizeGithubRepo(repoToUse || githubRepo);
    if (isManual) {
      setIsCheckingUpdateManual(true);
      setManualCheckFeedback(null);
    }

    try {
      let result: UpdateCheckResult;
      if (window.budgetApp && typeof window.budgetApp.checkForUpdates === 'function') {
        result = await window.budgetApp.checkForUpdates(repo);
      } else if (window.location.protocol !== 'file:') {
        const query = new URLSearchParams({ repo, _t: String(Date.now()) });
        const response = await fetch(`/api/check-update?${query.toString()}`, {
          cache: 'no-store',
        });
        if (!response.ok) {
          throw new Error(`Server ha risposto con codice ${response.status}`);
        }
        result = await response.json();
      } else {
        // Direct GitHub API check fallback (file://)
        // Nessuna autenticazione: solo release pubbliche.
        const headers: Record<string, string> = {
          Accept: 'application/vnd.github.v3+json',
        };
        const ghRes = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=20&_t=${Date.now()}`, {
          headers,
        });
        if (!ghRes.ok) {
          result = {
            updateAvailable: false,
            currentVersion: APP_VERSION,
            latestVersion: APP_VERSION,
            repo,
          };
        } else {
          const list = await ghRes.json();
          const published = Array.isArray(list) ? list.filter((r) => r && r.draft !== true) : [];
          const first = published.length > 0 ? published[0] : null;
          const latestVer = String(first?.tag_name || APP_VERSION).replace(/^v/i, '');
          result = {
            updateAvailable: false,
            currentVersion: APP_VERSION,
            latestVersion: latestVer || APP_VERSION,
            releaseName: first?.name,
            releaseNotes: first?.body,
            htmlUrl: first?.html_url || `https://github.com/${repo}/releases`,
            repo,
          };
        }
      }

      setUpdateInfo(result);

      if (result.updateAvailable) {
        const latestVer = (result.latestVersion || result.tagName || '').replace(/^v/i, '');
        const isSnoozed = dismissedVersion && dismissedVersion.replace(/^v/i, '') === latestVer;

        if (isManual || !isSnoozed) {
          setUpdateStatus('prompt');
          setUpdateErrorMessage(null);
          setUpdateSuccessMessage(null);
          setShowUpdateModal(true);
        }
        if (isManual) {
          setManualCheckFeedback(
            `Nuovo aggiornamento trovato: v${latestVer}${result.releaseName ? ` (${result.releaseName})` : ''}${result.asset?.name ? ` — File: ${result.asset.name}` : ''}!`
          );
        }
      } else {
        if (isManual) {
          setManualCheckFeedback(
            result.message ||
              result.error ||
              `Stai già usando l'ultima versione disponibile (${result.currentVersion ? 'v' + result.currentVersion.replace(/^v/i, '') : 'v' + APP_VERSION}).`
          );
        }
      }
    } catch (err: any) {
      console.error('Verifica aggiornamenti fallita:', err);
      if (isManual) {
        setManualCheckFeedback(`Impossibile verificare gli aggiornamenti: ${err?.message || 'errore di rete'}`);
      }
    } finally {
      if (isManual) {
        setIsCheckingUpdateManual(false);
      }
    }
  }, [githubRepo, dismissedVersion, normalizeGithubRepo]);

  // Controllo automatico aggiornamenti su GitHub ad ogni apertura dell'app.
  // Vengono considerate solo le release pubbliche del repository indicato.
  useEffect(() => {
    if (autoCheckUpdates) {
      const timer = setTimeout(() => {
        performCheckForUpdates(false);
      }, 1500);
      return () => clearTimeout(timer);
    }
  }, [autoCheckUpdates, performCheckForUpdates]);

  // Listener per l'avanzamento del download in Electron
  useEffect(() => {
    if (window.budgetApp && typeof window.budgetApp.onUpdateProgress === 'function') {
      const unsubscribe = window.budgetApp.onUpdateProgress((prog: UpdateProgress) => {
        setUpdateProgress(prog);
        if (prog.phase === 'installing') {
          setUpdateStatus('installing');
        }
      });
      return () => {
        if (typeof unsubscribe === 'function') unsubscribe();
      };
    }
  }, []);

  const openUrlSafely = useCallback((url: string) => {
    // Solo link http(s): un URL "javascript:" proveniente da metadati remoti
    // eseguirebbe codice nel contesto dell'app (build web/PWA).
    if (typeof url !== 'string' || !isHttpUrl(url)) return;
    if (window.budgetApp && typeof window.budgetApp.openExternal === 'function') {
      window.budgetApp.openExternal(url);
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  }, []);

  const handleConfirmInstallUpdate = async () => {
    if (!updateInfo) return;
    setUpdateStatus('downloading');
    setUpdateProgress({ percent: 0, transferred: 0, total: updateInfo.asset?.size || 0 });
    setUpdateErrorMessage(null);
    setUpdateSuccessMessage(null);

    try {
      const asset = updateInfo.asset;
      // I metadati di aggiornamento sono dati remoti (repository configurabile
      // dall'utente): si accettano solo URL HTTPS verso host GitHub, sia qui
      // sia nel processo principale che scarica/installa il pacchetto.
      const safeDownloadUrl =
        asset && typeof asset.downloadUrl === 'string' && isAllowedUpdateUrl(asset.downloadUrl)
          ? asset.downloadUrl
          : null;
      const safeApiUrl =
        asset && typeof asset.apiUrl === 'string' && isAllowedUpdateUrl(asset.apiUrl)
          ? asset.apiUrl
          : null;

      if (window.budgetApp && typeof window.budgetApp.downloadAndInstallUpdate === 'function' && safeDownloadUrl) {
        const res = await window.budgetApp.downloadAndInstallUpdate({
          downloadUrl: safeDownloadUrl,
          apiUrl: safeApiUrl || undefined,
          assetName: typeof asset?.name === 'string' ? asset.name : '',
        });

        if (res.success) {
          setUpdateStatus('completed');
          setUpdateSuccessMessage(res.message || 'Aggiornamento scaricato e preparato con successo.');
          setStatusMessage('Aggiornamento scaricato con successo.');
        } else {
          setUpdateStatus('error');
          setUpdateErrorMessage(res.error || 'Errore durante l\'aggiornamento.');
        }
      } else {
        if (safeDownloadUrl) {
          openUrlSafely(safeDownloadUrl);
        } else if (typeof updateInfo.htmlUrl === 'string' && isHttpUrl(updateInfo.htmlUrl)) {
          openUrlSafely(updateInfo.htmlUrl);
        }
        setUpdateStatus('completed');
        setUpdateSuccessMessage('Download avviato nel browser.');
      }
    } catch (err: any) {
      setUpdateStatus('error');
      setUpdateErrorMessage(err?.message || 'Errore imprevisto durante l\'installazione.');
    }
  };

  const handleRemindLater = () => {
    setShowUpdateModal(false);
  };

  const handleSkipVersion = () => {
    const ver = (updateInfo?.latestVersion || updateInfo?.tagName || '').replace(/^v/i, '');
    if (ver) {
      setDismissedVersion(ver);
      try {
        localStorage.setItem('budget_dismissed_update_version', ver);
      } catch {}
    }
    setShowUpdateModal(false);
    setStatusMessage(`Aggiornamento alla versione v${ver} posticipato.`);
  };

  const handleOpenReleaseUrl = () => {
    const repoClean = normalizeGithubRepo(githubRepo);
    const url = updateInfo?.htmlUrl || `https://github.com/${repoClean}/releases`;
    openUrlSafely(url);
  };

  const assetsRef = useRef(assets);
  assetsRef.current = assets;
  const tickerDataRef = useRef(tickerData);
  tickerDataRef.current = tickerData;

  const getHistoricalTickerPrice = useCallback((ticker: string, date: string, fallbackPrice: number): number => {
    const data = tickerDataRef.current[ticker.toUpperCase()];
    if (!data || !data.history || data.history.length === 0) {
      return fallbackPrice;
    }
    
    const sortedHistory = [...data.history].sort((a, b) => a.date.localeCompare(b.date));
    
    let lastPrice = sortedHistory[0].price;
    for (const item of sortedHistory) {
      if (item.date <= date) {
        lastPrice = item.price;
      } else {
        break;
      }
    }
    return lastPrice;
  }, []);

  const fetchAllTickers = useCallback(async (force = false) => {
    const currentAssets = assetsRef.current;
    const assetsWithTickers = currentAssets.filter((asset) => asset.ticker && asset.ticker.trim());
    if (assetsWithTickers.length === 0) return;

    setIsFetchingTickers(true);
    let updatedCount = 0;
    
    const nextTickerData = { ...tickerDataRef.current };
    const updatedAssetsMap = new Map<string, number>();

    for (const asset of assetsWithTickers) {
      const tickerClean = asset.ticker!.trim().toUpperCase();
      if (force || !nextTickerData[tickerClean]) {
        try {
          let data = null;
          if (window.budgetApp && typeof window.budgetApp.getTickerPrice === 'function') {
            data = await window.budgetApp.getTickerPrice(tickerClean);
          } else {
            const response = await fetch(`/api/ticker-price?ticker=${encodeURIComponent(tickerClean)}`);
            if (response.ok) {
              data = await response.json();
            } else {
              const errData = await response.json().catch(() => ({}));
              const errMsg = errData.error || `Status ${response.status}`;
              console.warn(`Could not fetch price for ${tickerClean}: ${errMsg}`);
            }
          }

          if (data) {
            nextTickerData[tickerClean] = data;
            
            if (data.price && data.price !== asset.unitValue) {
              updatedAssetsMap.set(asset.id, data.price);
              updatedCount++;
            }
          }
        } catch (err) {
          console.error(`Error fetching ticker ${tickerClean}:`, err);
        }
      }
    }

    if (updatedAssetsMap.size > 0) {
      setAssets((currentAssets) =>
        currentAssets.map((a) => {
          const newPrice = updatedAssetsMap.get(a.id);
          return newPrice !== undefined ? { ...a, unitValue: newPrice } : a;
        })
      );
    }

    setTickerData(nextTickerData);
    setIsFetchingTickers(false);
    if (updatedCount > 0) {
      setStatusMessage(`Aggiornati in tempo reale i prezzi di ${updatedCount} asset con ticker.`);
    }
  }, []);
  const [draft, setDraft] = useState<TransactionDraft>(defaultDraft());
  const [bulkDraft, setBulkDraft] = useState<TransactionBulkDraft>({
    date: '',
    category: '',
    subcategory: '',
    account: '',
    kind: '',
    note: '',
  });
  const [budgetDraft, setBudgetDraft] = useState<BudgetCategoryDraft>(defaultBudgetDraft());
  const [assetDraft, setAssetDraft] = useState<AssetDraft>(defaultAssetDraft());
  const [editorMode, setEditorMode] = useState<'create' | 'edit'>('create');
  const [editingTransactionId, setEditingTransactionId] = useState<string | null>(null);
  const [selectedTransactionIds, setSelectedTransactionIds] = useState<string[]>([]);
  const [transactionOrder, setTransactionOrder] = useState<string[]>(() => loadStoredTransactionOrder());
  const [filterStartDate, setFilterStartDate] = useState('');
  const [filterEndDate, setFilterEndDate] = useState('');
  const [activeDatePreset, setActiveDatePreset] = useState<string>('all');
  const [filterCategory, setFilterCategory] = useState('');
  const [filterSubcategory, setFilterSubcategory] = useState('');
  const [filterAccount, setFilterAccount] = useState('');
  // Filtro per id (usato dal Controllo dati per mostrare le transazioni coinvolte)
  const [filterTransactionIds, setFilterTransactionIds] = useState<string[] | null>(null);
  const [filterKind, setFilterKind] = useState('');
  const [filterMinAmount, setFilterMinAmount] = useState('');
  const [filterMaxAmount, setFilterMaxAmount] = useState('');
  const [filterAmountPreset, setFilterAmountPreset] = useState<string>('all');
  const [filterReimbursement, setFilterReimbursement] = useState<'' | 'pending' | 'reimbursed' | 'all_reimbursable' | 'refund_income'>('');
  const [sortBy, setSortBy] = useState<string>('date');

  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [editingBudgetId, setEditingBudgetId] = useState<string | null>(null);
  const [editingAssetId, setEditingAssetId] = useState<string | null>(null);
  const [reportRange, setReportRange] = useState(() => ({
    start: getMonthStartIso(),
    end: getTodayIso(),
  }));
  const [assetRange, setAssetRange] = useState(() => ({
    start: getMonthStartIso(),
    end: getTodayIso(),
  }));
  const [showNetWorthExplanation, setShowNetWorthExplanation] = useState<boolean>(false);

  // Global Confirmation Modal State for all deletions across the app
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    subtitle?: string;
    message: string;
    itemDetails?: { label: string; value: string }[];
    confirmLabel?: string;
    confirmVariant?: 'danger' | 'warning' | 'primary';
    onConfirm: () => void;
    onCancel?: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {},
  });

  const askConfirmation = useCallback((options: {
    title: string;
    subtitle?: string;
    message: string;
    itemDetails?: { label: string; value: string }[];
    confirmLabel?: string;
    confirmVariant?: 'danger' | 'warning' | 'primary';
    onConfirm: () => void;
    onCancel?: () => void;
  }) => {
    setConfirmModal({
      isOpen: true,
      title: options.title,
      subtitle: options.subtitle,
      message: options.message,
      itemDetails: options.itemDetails,
      confirmLabel: options.confirmLabel || 'Elimina definitivamente',
      confirmVariant: options.confirmVariant || 'danger',
      onConfirm: () => {
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        options.onConfirm();
      },
      onCancel: () => {
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        if (options.onCancel) options.onCancel();
      },
    });
  }, []);

  useEffect(() => {
    if (!confirmModal.isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (confirmModal.onCancel) confirmModal.onCancel();
        else setConfirmModal((prev) => ({ ...prev, isOpen: false }));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmModal]);
  const [assetFilterCategory, setAssetFilterCategory] = useState('');
  const [assetFilterInstitution, setAssetFilterInstitution] = useState('');
  const [assetSearch, setAssetSearch] = useState('');
  const [assetSortBy, setAssetSortBy] = useState<string>('value');
  const [assetSortOrder, setAssetSortOrder] = useState<'asc' | 'desc'>('desc');
  const [assetViewMode, setAssetViewMode] = useState<'table' | 'cards'>('table');
  const [hoveredSlice, setHoveredSlice] = useState<{ name: string; spent: number; percent: number; color: string; isSub: boolean } | null>(null);
  const [hideNumbers, setHideNumbers] = useState<boolean>(() => loadStoredValue<boolean>(HIDE_NUMBERS_STORAGE_KEY, false));

  // Update global privacy flag for instantaneous formatting during render
  setGlobalHideNumbers(hideNumbers);
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // States for dynamic initial capital and asset transactions ledger
  const [storedOpeningCash, setStoredOpeningCash] = useState<number>(() => loadStoredValue<number>(OPENING_CASH_STORAGE_KEY, 0));
  // Registro dei conti: unica fonte di verita' per nomi, tipo e capitale iniziale.
  // Alla prima apertura viene ricostruito dai capitali iniziali salvati in precedenza;
  // i conti citati da transazioni e regole vengono aggiunti in automatico.
  const [accounts, setAccounts] = useState<Account[]>(() => {
    const stored = loadStoredValue<unknown>(ACCOUNTS_STORAGE_KEY, null);
    if (Array.isArray(stored)) return sanitizeAccounts(stored);
    const legacyCapitals = loadStoredValue<Record<string, number>>(ACCOUNT_INITIAL_CAPITALS_STORAGE_KEY, {});
    return applyLegacyInitialCapitals([], legacyCapitals);
  });

  // Mappa "nome conto -> capitale iniziale" derivata dal registro (formato usato
  // dai calcoli e mantenuto nel file dati per compatibilita' con le versioni precedenti).
  const accountInitialCapitals = useMemo<Record<string, number>>(
    () => Object.fromEntries(accounts.map((account) => [account.name, account.initialCapital])),
    [accounts]
  );

  const openingCash = useMemo(() => {
    const keys = Object.keys(accountInitialCapitals);
    if (keys.length > 0) {
      return keys.reduce((sum, key) => sum + (accountInitialCapitals[key] || 0), 0);
    }
    return storedOpeningCash;
  }, [accountInitialCapitals, storedOpeningCash]);

  const [openingNetWorth, setOpeningNetWorth] = useState<number>(() => loadStoredValue<number>(OPENING_NET_WORTH_STORAGE_KEY, 0));
  const [openingDate, setOpeningDate] = useState<string>(() => loadStoredValue<string>(OPENING_DATE_STORAGE_KEY, '2026-01-01'));
  const [assetTransactions, setAssetTransactions] = useState<AssetTransaction[]>(() => loadStoredValue<AssetTransaction[]>(ASSET_TX_STORAGE_KEY, initialAssetTransactions));
  const [selectedAssetIdForDetails, setSelectedAssetIdForDetails] = useState<string | null>(null);
  const [editingAssetTxId, setEditingAssetTxId] = useState<string | null>(null);
  const [hoveredAllocationSlice, setHoveredAllocationSlice] = useState<{ name: string; value: number; percentage: number; color: string } | null>(null);
  const [assetTxDraft, setAssetTxDraft] = useState<AssetTransactionDraft>({
    date: getTodayIso(),
    kind: 'buy',
    quantity: '',
    unitValue: '',
    note: '',
  });
  const [assetChartMode, setAssetChartMode] = useState<'capital' | 'price' | 'return'>('capital');
  const [portfolioChartMode, setPortfolioChartMode] = useState<'total' | 'no-transactions'>('total');
  const [unifiedReportTab, setUnifiedReportTab] = useState<'patrimonio' | 'flussi' | 'allocation'>('patrimonio');
  const [recurringViewMode, setRecurringViewMode] = useState<'scadenziario' | 'recurring' | 'pac' | 'mortgages' | 'cashback'>('scadenziario');
  const [scadenziarioHorizon, setScadenziarioHorizon] = useState<'month' | '30d' | '60d' | '90d'>('month');
  const [scadenziarioTypeFilter, setScadenziarioTypeFilter] = useState<'all' | 'expense' | 'income' | 'pac' | 'mortgage'>('all');
  const [scadenziarioAccountFilter, setScadenziarioAccountFilter] = useState<string>('all');
  const [scadenziarioSearch, setScadenziarioSearch] = useState<string>('');
  const [showReimbursementSchedule, setShowReimbursementSchedule] = useState<boolean>(false);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>(() =>
    loadStoredValue<Subscription[]>(SUBSCRIPTION_STORAGE_KEY, defaultSubscriptions)
  );
  const [recurringTransactions, setRecurringTransactions] = useState<RecurringTransaction[]>(() =>
    loadStoredValue<RecurringTransaction[]>(RECURRING_TX_STORAGE_KEY, [])
  );
  const [pianiAccumulo, setPianiAccumulo] = useState<PAC[]>(() =>
    loadStoredValue<PAC[]>(PAC_STORAGE_KEY, [])
  );
  const [mortgages, setMortgages] = useState<Mortgage[]>(() =>
    loadStoredValue<Mortgage[]>(MORTGAGE_STORAGE_KEY, [])
  );
  const [cashbackRules, setCashbackRules] = useState<CashbackRule[]>(() =>
    loadStoredValue<CashbackRule[]>(CASHBACK_RULES_STORAGE_KEY, defaultCashbackRules)
  );

  const [recurringDraft, setRecurringDraft] = useState({
    merchant: '',
    amount: '',
    kind: 'expense' as TransactionKind,
    category: '',
    subcategory: '',
    account: '',
    frequency: 'monthly' as RecurringFrequency,
    dayOfMonth: '1',
    dayOfWeek: '1',
    intervalDays: '15',
    startDate: getTodayIso(),
    note: '',
    autoPost: false,
  });
  const [editingRecurringId, setEditingRecurringId] = useState<string | null>(null);
  const [pacDraft, setPacDraft] = useState({
    name: '',
    assetId: '',
    amount: '',
    dayOfMonth: '1',
    startDate: getTodayIso(),
    account: '',
    category: 'Investimenti',
    subcategory: 'PAC',
    autoPost: true,
    createAssetTransaction: true,
  });
  const [editingPacId, setEditingPacId] = useState<string | null>(null);
  const [mortgageDraft, setMortgageDraft] = useState(() => createEmptyMortgageDraft());
  const [editingMortgageId, setEditingMortgageId] = useState<string | null>(null);
  const [renegotiationForId, setRenegotiationForId] = useState<string | null>(null);
  const [renegotiationDraft, setRenegotiationDraft] = useState(() => createEmptyRenegotiationDraft());
  const [expandedMortgageId, setExpandedMortgageId] = useState<string | null>(null);
  const [selectedAssetIdsForChart, setSelectedAssetIdsForChart] = useState<string[]>([]);
  const [hoveredPointIndex, setHoveredPointIndex] = useState<number | null>(null);
  const [hoveredSpecificPointIndex, setHoveredSpecificPointIndex] = useState<number | null>(null);
  const [isStorageInitialized, setIsStorageInitialized] = useState(false);
  // Stato del salvataggio automatico, mostrato nella barra in alto: un errore
  // di scrittura non deve mai passare inosservato.
  const [saveState, setSaveState] = useState<{ status: SaveStatus; at?: number; message?: string }>({ status: 'idle' });
  const [saveBlock, setSaveBlock] = useState<SaveBlock | null>(null);
  const [saveRetryToken, setSaveRetryToken] = useState(0);
  const migrationBackupDoneRef = useRef(false);
  const autoPostCheckedRef = useRef(false);

  const ensureCategoriesAndSubcategories = useCallback((items: { category: string; subcategory?: string }[]) => {
    setBudgetCategories((currentCategories) => {
      // Helper function to find the exact case of an existing category
      const existingCatNameOf = (categories: BudgetCategory[], name: string): string => {
        const found = categories.find((c) => c.name.toLowerCase() === name.toLowerCase());
        return found ? found.name : name;
      };

      // 1. Create a fast lookup structure of existing categories and their subcategories
      const catMap = new Map<string, Set<string>>();
      for (const cat of currentCategories) {
        const catNameLower = cat.name.toLowerCase().trim();
        let subSet = catMap.get(catNameLower);
        if (!subSet) {
          subSet = new Set<string>();
          catMap.set(catNameLower, subSet);
        }
        for (const sub of cat.subcategories) {
          subSet.add(sub.name.toLowerCase().trim());
        }
      }

      // 2. Identify what actually needs to be added
      const newCatsToAdd = new Map<string, Set<string>>(); // categoryExactName -> Set of subcategoryNames

      for (const item of items) {
        const catName = item.category?.trim();
        if (!catName) continue;
        const catNameLower = catName.toLowerCase();
        const subName = item.subcategory?.trim() || '';
        const subNameLower = subName.toLowerCase();

        const hasCat = catMap.has(catNameLower);
        if (!hasCat) {
          // Category itself is missing
          let pendingSubs = newCatsToAdd.get(catName);
          if (!pendingSubs) {
            pendingSubs = new Set<string>();
            newCatsToAdd.set(catName, pendingSubs);
          }
          if (subName) {
            pendingSubs.add(subName);
          }
        } else {
          // Category exists, check subcategory
          if (subName) {
            const hasSub = catMap.get(catNameLower)!.has(subNameLower);
            if (!hasSub) {
              // Subcategory is missing from existing category
              const exactCatName = existingCatNameOf(currentCategories, catName);
              let pendingSubs = newCatsToAdd.get(exactCatName);
              if (!pendingSubs) {
                pendingSubs = new Set<string>();
                newCatsToAdd.set(exactCatName, pendingSubs);
              }
              pendingSubs.add(subName);
            }
          }
        }
      }

      if (newCatsToAdd.size === 0) {
        return currentCategories;
      }

      // 3. Construct the updated categories array
      const nextCategories = currentCategories.map((cat) => {
        const pendingSubs = newCatsToAdd.get(cat.name);
        if (pendingSubs && pendingSubs.size > 0) {
          const updatedSubs = [...cat.subcategories];
          for (const subName of pendingSubs) {
            const exists = updatedSubs.some((s) => s.name.toLowerCase() === subName.toLowerCase());
            if (!exists) {
              updatedSubs.push({
                id: `sub-${Date.now()}-${Math.random().toString(16).slice(2, 6)}-${Math.random().toString(16).slice(2, 4)}`,
                name: subName,
                limit: 0,
                note: '',
              });
            }
          }
          newCatsToAdd.delete(cat.name);
          return {
            ...cat,
            subcategories: updatedSubs,
          };
        }
        return cat;
      });

      // Any remaining entries in newCatsToAdd are brand new categories
      for (const [catName, subNames] of newCatsToAdd.entries()) {
        const newCat: BudgetCategory = {
          id: `budget-${Date.now()}-${Math.random().toString(16).slice(2, 6)}-${Math.random().toString(16).slice(2, 4)}`,
          name: catName,
          limit: 0,
          color: '#38bdf8',
          note: '',
          subcategories: [],
        };
        for (const subName of subNames) {
          newCat.subcategories.push({
            id: `sub-${Date.now()}-${Math.random().toString(16).slice(2, 6)}-${Math.random().toString(16).slice(2, 4)}`,
            name: subName,
            limit: 0,
            note: '',
          });
        }
        nextCategories.push(newCat);
      }

      return nextCategories;
    });
  }, []);

  useEffect(() => {
    if (!isStorageInitialized) return;
    if (transactions.length > 0) {
      ensureCategoriesAndSubcategories(transactions);
    }
  }, [isStorageInitialized, transactions, ensureCategoriesAndSubcategories]);

  // ---------------------------------------------------------------------------
  // Registro dei conti
  // ---------------------------------------------------------------------------

  // Tiene allineati registro e riferimenti: i conti citati e non ancora registrati
  // vengono aggiunti, e ogni riferimento viene riscritto con il nome canonico
  // (cosi' "trade republic " e "Trade Republic" sono lo stesso conto).
  useEffect(() => {
    if (!isStorageInitialized) return;
    // Gli abbonamenti non sono inclusi: non hanno piu' una schermata e quelli
    // presenti sono solo dati di esempio, che altrimenti terrebbero "in uso" un conto.
    const references = [
      ...transactions.map((tx) => tx.account),
      ...recurringTransactions.map((rec) => rec.account),
      ...pianiAccumulo.map((pac) => pac.account),
      ...mortgages.map((mortgage) => mortgage.account),
      ...cashbackRules.map((rule) => rule.account),
    ];
    // Se il registro e' vuoto, la vecchia "cassa iniziale" unica va al primo conto
    // (come faceva il calcolo dei saldi nelle versioni precedenti).
    const withMissing = registerMissingAccounts(accounts, references, accounts.length === 0 ? storedOpeningCash : 0);
    if (withMissing !== accounts) {
      setAccounts(withMissing);
      return; // la normalizzazione avviene al giro successivo, con il registro aggiornato
    }

    const canonical = canonicalNameMap(accounts);
    const nextTransactions = normalizeAccountField(transactions, (tx) => tx.account, (tx, account) => ({ ...tx, account }), canonical);
    if (nextTransactions !== transactions) setTransactions(nextTransactions);
    const nextRecurring = normalizeAccountField(recurringTransactions, (rec) => rec.account, (rec, account) => ({ ...rec, account }), canonical);
    if (nextRecurring !== recurringTransactions) setRecurringTransactions(nextRecurring);
    const nextPac = normalizeAccountField(pianiAccumulo, (pac) => pac.account, (pac, account) => ({ ...pac, account }), canonical);
    if (nextPac !== pianiAccumulo) setPianiAccumulo(nextPac);
    const nextMortgages = normalizeAccountField(mortgages, (mortgage) => mortgage.account, (mortgage, account) => ({ ...mortgage, account }), canonical);
    if (nextMortgages !== mortgages) setMortgages(nextMortgages);
    const nextRules = normalizeAccountField(cashbackRules, (rule) => rule.account, (rule, account) => ({ ...rule, account }), canonical);
    if (nextRules !== cashbackRules) setCashbackRules(nextRules);
    // Gli asset sono legati al conto tramite l'istituto: si riallinea solo se coincide con un conto.
    const nextAssets = normalizeAccountField(assets, (asset) => asset.institution, (asset, institution) => ({ ...asset, institution }), canonical);
    if (nextAssets !== assets) setAssets(nextAssets);
  }, [
    isStorageInitialized,
    accounts,
    storedOpeningCash,
    transactions,
    recurringTransactions,
    pianiAccumulo,
    mortgages,
    cashbackRules,
    assets,
  ]);

  // Cosa usa ciascun conto (chiave normalizzata), voce per voce.
  const accountUsage = useMemo(() => {
    const usage = new Map<string, AccountUsage>();
    const bump = (name: string | undefined, field: keyof AccountUsage) => {
      const key = accountKey(name);
      if (!key) return;
      const entry = usage.get(key) || emptyAccountUsage();
      entry[field] += 1;
      usage.set(key, entry);
    };
    transactions.forEach((tx) => bump(tx.account, 'transactions'));
    recurringTransactions.forEach((rec) => bump(rec.account, 'recurring'));
    pianiAccumulo.forEach((pac) => bump(pac.account, 'pac'));
    mortgages.forEach((mortgage) => bump(mortgage.account, 'mortgages'));
    cashbackRules.forEach((rule) => bump(rule.account, 'cashback'));
    assets.forEach((asset) => bump(asset.institution, 'assets'));
    return usage;
  }, [transactions, recurringTransactions, pianiAccumulo, mortgages, cashbackRules, assets]);

  /** Sposta tutti i riferimenti da un conto a un altro (rinomina e unione). */
  const moveAccountReferences = useCallback((fromName: string, toName: string) => {
    setTransactions((prev) => replaceAccountField(prev, (tx) => tx.account, (tx, account) => ({ ...tx, account }), fromName, toName));
    setRecurringTransactions((prev) => replaceAccountField(prev, (rec) => rec.account, (rec, account) => ({ ...rec, account }), fromName, toName));
    setPianiAccumulo((prev) => replaceAccountField(prev, (pac) => pac.account, (pac, account) => ({ ...pac, account }), fromName, toName));
    setMortgages((prev) => replaceAccountField(prev, (mortgage) => mortgage.account, (mortgage, account) => ({ ...mortgage, account }), fromName, toName));
    setCashbackRules((prev) => replaceAccountField(prev, (rule) => rule.account, (rule, account) => ({ ...rule, account }), fromName, toName));
    setAssets((prev) => replaceAccountField(prev, (asset) => asset.institution, (asset, institution) => ({ ...asset, institution }), fromName, toName));
    setFilterAccount((prev) => (prev && accountKey(prev) === accountKey(fromName) ? toName : prev));
  }, []);

  const handleAddAccount = useCallback(
    (rawName: string, type: Account['type'], initialCapital: number): string | null => {
      const name = rawName.trim().replace(/\s+/g, ' ');
      if (!name) return 'Inserisci il nome del conto.';
      if (accounts.some((account) => accountKey(account.name) === accountKey(name))) {
        return `Esiste già un conto "${name}".`;
      }
      const created: Account = { id: createAccountId(), name, type, initialCapital, archived: false, createdAt: Date.now() };
      setAccounts((prev) => [...prev, created]);
      setStatusMessage(`Conto "${name}" aggiunto.`);
      return null;
    },
    [accounts]
  );

  const handleUpdateAccount = useCallback(
    (id: string, patch: Partial<Pick<Account, 'type' | 'initialCapital' | 'archived'>>) => {
      setAccounts((prev) => prev.map((account) => (account.id === id ? { ...account, ...patch } : account)));
      if (patch.archived !== undefined) {
        const account = accounts.find((item) => item.id === id);
        if (account) {
          setStatusMessage(patch.archived ? `Conto "${account.name}" archiviato.` : `Conto "${account.name}" riattivato.`);
        }
      }
    },
    [accounts]
  );

  const handleRenameAccount = useCallback(
    (id: string, rawName: string): string | null => {
      const account = accounts.find((item) => item.id === id);
      if (!account) return 'Conto non trovato.';
      const name = rawName.trim().replace(/\s+/g, ' ');
      if (!name) return 'Il nome del conto non può essere vuoto.';
      if (name === account.name) return null;
      const clash = accounts.find((item) => item.id !== id && accountKey(item.name) === accountKey(name));
      if (clash) return `Esiste già un conto "${clash.name}": usa "Unisci in…" per accorparli.`;
      setAccounts((prev) => prev.map((item) => (item.id === id ? { ...item, name } : item)));
      moveAccountReferences(account.name, name);
      setStatusMessage(`Conto "${account.name}" rinominato in "${name}".`);
      return null;
    },
    [accounts, moveAccountReferences]
  );

  const handleMergeAccount = useCallback(
    (sourceId: string, targetId: string) => {
      const source = accounts.find((item) => item.id === sourceId);
      const target = accounts.find((item) => item.id === targetId);
      if (!source || !target || source.id === target.id) return;
      const usage = accountUsage.get(accountKey(source.name)) || emptyAccountUsage();
      askConfirmation({
        title: 'Unisci conti',
        subtitle: `"${source.name}" → "${target.name}"`,
        message: `Tutti i movimenti e i riferimenti di "${source.name}" passeranno a "${target.name}", il capitale iniziale verrà sommato e "${source.name}" verrà eliminato.`,
        itemDetails: [
          { label: 'Movimenti spostati', value: String(usage.transactions) },
          { label: 'Altri riferimenti spostati', value: describeAccountUsage(usage, false) || 'nessuno' },
          { label: 'Capitale iniziale risultante', value: formatEuro(source.initialCapital + target.initialCapital) },
        ],
        confirmLabel: 'Unisci',
        confirmVariant: 'warning',
        onConfirm: () => {
          setAccounts((prev) =>
            prev
              .filter((item) => item.id !== source.id)
              .map((item) => (item.id === target.id ? { ...item, initialCapital: item.initialCapital + source.initialCapital } : item))
          );
          moveAccountReferences(source.name, target.name);
          setStatusMessage(`Conto "${source.name}" unito in "${target.name}".`);
        },
      });
    },
    [accounts, accountUsage, askConfirmation, moveAccountReferences]
  );

  const handleDeleteAccount = useCallback(
    (id: string) => {
      const account = accounts.find((item) => item.id === id);
      if (!account) return;
      const usage = accountUsage.get(accountKey(account.name));
      if (usage && totalAccountUsage(usage) > 0) {
        setStatusMessage(`Il conto "${account.name}" è usato: uniscilo a un altro conto oppure archivialo.`);
        return;
      }
      askConfirmation({
        title: 'Elimina conto',
        message: `Il conto "${account.name}" non ha movimenti né riferimenti e verrà rimosso dal registro.`,
        onConfirm: () => {
          setAccounts((prev) => prev.filter((item) => item.id !== id));
          setStatusMessage(`Conto "${account.name}" eliminato.`);
        },
      });
    },
    [accounts, accountUsage, askConfirmation]
  );

  useEffect(() => {
    if (isStorageInitialized && assets.length > 0) {
      fetchAllTickers(false);
    }
  }, [isStorageInitialized, assets.length, fetchAllTickers]);

  const applyFullUserData = useCallback((rawData: any, sourceDesc = 'file') => {
    if (!rawData || typeof rawData !== 'object') return false;

    // Ogni file letto (avvio, iCloud Drive, backup, import) passa dalle
    // migrazioni: così i dati in memoria sono sempre allo schema corrente.
    const migration = migrateUserData(rawData);
    const fileData: any = migration.data;

    if (migration.newerThanApp) {
      setSaveBlock({
        kind: 'newer-schema',
        message: `Il file dati è stato salvato da una versione più recente dell'app (formato ${migration.fromVersion}, questa versione arriva al ${CURRENT_SCHEMA_VERSION}). Aggiorna l'app: finché non lo fai il salvataggio automatico resta sospeso, per non cancellare i dati che questa versione non conosce.`,
      });
    } else {
      // Dati letti correttamente e compatibili: il salvataggio può ripartire.
      setSaveBlock(null);
      if (
        migration.fromVersion < CURRENT_SCHEMA_VERSION &&
        !migrationBackupDoneRef.current &&
        payloadHasUserData(rawData) &&
        window.budgetApp?.createBackup
      ) {
        // Copia del file com'era prima della migrazione, per poter tornare indietro.
        migrationBackupDoneRef.current = true;
        window.budgetApp.createBackup(rawData, 'prima-della-migrazione').catch((err) => {
          console.error('Backup prima della migrazione non riuscito:', err);
        });
      }
    }

    let restoredCount = 0;

    if (Array.isArray(fileData.transactions)) {
      setTransactions(fileData.transactions);
      restoredCount += fileData.transactions.length;
    }
    if (Array.isArray(fileData.transactionOrder)) {
      setTransactionOrder(fileData.transactionOrder);
    }
    if (Array.isArray(fileData.budgetCategories)) {
      setBudgetCategories(fileData.budgetCategories);
    }
    if (Array.isArray(fileData.assets)) {
      setAssets(fileData.assets);
    }
    if (typeof fileData.openingCash === 'number') {
      setStoredOpeningCash(fileData.openingCash);
    }
    if (typeof fileData.openingNetWorth === 'number') {
      setOpeningNetWorth(fileData.openingNetWorth);
    }
    if (typeof fileData.openingDate === 'string') {
      setOpeningDate(fileData.openingDate);
    }
    if (Array.isArray(fileData.assetTransactions)) {
      setAssetTransactions(fileData.assetTransactions);
    }
    if (Array.isArray(fileData.recurringTransactions)) {
      setRecurringTransactions(fileData.recurringTransactions);
    }
    if (Array.isArray(fileData.pianiAccumulo)) {
      setPianiAccumulo(fileData.pianiAccumulo);
    }
    if (Array.isArray(fileData.mortgages)) {
      setMortgages(fileData.mortgages);
    }
    if (Array.isArray(fileData.cashbackRules)) {
      setCashbackRules(fileData.cashbackRules);
    }
    if (Array.isArray(fileData.subscriptions)) {
      setSubscriptions(fileData.subscriptions);
    }
    if (Array.isArray(fileData.accounts)) {
      const loadedAccounts = sanitizeAccounts(fileData.accounts);
      setAccounts(loadedAccounts);
    } else if (fileData.accountInitialCapitals && typeof fileData.accountInitialCapitals === 'object') {
      // File scritto da una versione precedente (senza registro conti): si aggiornano
      // solo i capitali iniziali, senza perdere tipo e stato dei conti gia' presenti.
      setAccounts((prev) => applyLegacyInitialCapitals(prev, fileData.accountInitialCapitals));
    }
    if (typeof fileData.hideNumbers === 'boolean') {
      setHideNumbers(fileData.hideNumbers);
    }
    if (fileData.theme === 'light' || fileData.theme === 'dark') {
      setTheme(fileData.theme);
      try { localStorage.setItem('app-theme', fileData.theme); } catch {}
    }
    // Solo colori esadecimali: un valore arbitario finirebbe in una
    // proprietà CSS custom (--accent) con possibile iniezione di stili.
    if (typeof fileData.accentColor === 'string' && ACCENT_COLOR_REGEX.test(fileData.accentColor.trim())) {
      const accent = fileData.accentColor.trim();
      setAccentColor(accent);
      try { localStorage.setItem('budget-ledger-accent-color-v1', accent); } catch {}
    }
    if (fileData.bgEffect && ['none', 'stars', 'grid', 'waves', 'dots'].includes(fileData.bgEffect)) {
      setBgEffect(fileData.bgEffect);
      try { localStorage.setItem('budget-ledger-bg-effect-v1', fileData.bgEffect); } catch {}
    }
    if (typeof fileData.customLogo === 'string') {
      // Solo immagini inline (data:): un URL remano sarebbe un beacon di
      // tracciamento attivato a ogni avvio dell'app (e i payload giganti
      // gonfierebbero localStorage).
      const logo = fileData.customLogo;
      if (DATA_IMAGE_PREFIX_REGEX.test(logo) && logo.length <= MAX_CUSTOM_LOGO_LENGTH) {
        setCustomLogo(logo);
        try { localStorage.setItem('budget_custom_brand_logo', logo); } catch {}
      }
    }
    if (typeof fileData.githubRepo === 'string' && fileData.githubRepo.trim()) {
      setGithubRepo(normalizeGithubRepo(fileData.githubRepo));
    }
    if (typeof fileData.githubToken === 'string' && fileData.githubToken.trim()) {
      // File esportato da una versione precedente: conteneva un token GitHub
      // in chiaro. L'app non usa più token (gli aggiornamenti si cercano solo
      // su release pubbliche), quindi viene ignorato e non reimportato.
      console.warn('Il file importato contiene un vecchio token GitHub: viene ignorato.');
    }
    if (typeof fileData.autoCheckUpdates === 'boolean') {
      setAutoCheckUpdates(fileData.autoCheckUpdates);
    }

    if (fileData._fileMeta && typeof fileData._fileMeta === 'object' && !window.budgetApp) {
      const meta = fileData._fileMeta;
      const fileName = sanitizeMetaString(meta.fileName, 'user-data.json');
      const fullPath = sanitizeMetaString(
        typeof meta.macFilePath === 'string' ? meta.macFilePath : typeof meta.filePath === 'string' ? meta.filePath : '',
        `iCloud Drive / ${fileName}`,
        500
      );
      const displayLocation = sanitizeMetaString(meta.displayLocation, `☁️ iCloud Drive / ${fileName}`, 500);
      const folderPath = sanitizeMetaString(meta.folderPath, 'iCloud Drive', 500);
      const isICloud = meta.isICloud !== undefined ? Boolean(meta.isICloud) : true;
      const updatedInfo: DataFileInfo = {
        filePath: fullPath,
        fileName,
        folderPath,
        displayLocation,
        isICloud,
        isCustomPrimary: true,
        iCloudAvailable: true,
        iCloudDefaultPath: fullPath,
        exists: true,
        size: JSON.stringify(fileData).length,
        lastModified: meta.updatedAt ? new Date(meta.updatedAt).getTime() || Date.now() : Date.now(),
        candidates: [fullPath],
      };
      setDataFileInfo(updatedInfo);
      try {
        localStorage.setItem(LINKED_FILE_INFO_STORAGE_KEY, JSON.stringify(updatedInfo));
      } catch {}
      saveToPersistentIdb(LINKED_FILE_INFO_STORAGE_KEY, updatedInfo);
    }

    const migrationNote = migration.changes.length > 0
      ? ` Dati aggiornati al formato ${CURRENT_SCHEMA_VERSION}: ${migration.changes.join('; ')}.`
      : '';
    setStatusMessage(`Dati e configurazione completa ripristinati con successo da ${sourceDesc} (${restoredCount} movimenti riconosciuti).${migrationNote}`);
    return true;
  }, [normalizeGithubRepo]);

  const buildCurrentFullDataPayload = useCallback(() => {
    const activeName = dataFileInfo?.fileName || 'user-data.json';
    const activePath =
      dataFileInfo?.filePath || '~/Documents/BudgetingMacApp/user-data.json';
    const activeDisplayLoc =
      dataFileInfo?.displayLocation || `📄 Documenti Mac / BudgetingMacApp / ${activeName}`;
    const activeFolder =
      dataFileInfo?.folderPath ||
      (activePath.includes('/') ? activePath.slice(0, activePath.lastIndexOf('/')) : 'iCloud Drive');

    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      transactions,
      transactionOrder,
      budgetCategories,
      assets,
      openingCash: storedOpeningCash,
      openingNetWorth,
      openingDate,
      assetTransactions,
      recurringTransactions,
      pianiAccumulo,
      mortgages,
      cashbackRules,
      accounts,
      accountInitialCapitals,
      subscriptions,
      theme,
      accentColor,
      bgEffect,
      hideNumbers,
      customLogo,
      githubRepo,
      // Il token GitHub non fa più parte dell'app: non viene salvato né
      // esportato (gli aggiornamenti si cercano solo su release pubbliche).
      autoCheckUpdates,
      exportedAt: new Date().toISOString(),
      _fileMeta: {
        fileName: activeName,
        macFilePath: activePath,
        folderPath: activeFolder,
        displayLocation: activeDisplayLoc,
        isICloud: dataFileInfo?.isICloud !== undefined ? dataFileInfo.isICloud : true,
        updatedAt: new Date().toISOString(),
      },
    };
  }, [
    dataFileInfo,
    platform,
    transactions,
    transactionOrder,
    budgetCategories,
    assets,
    storedOpeningCash,
    openingNetWorth,
    openingDate,
    assetTransactions,
    recurringTransactions,
    pianiAccumulo,
    mortgages,
    cashbackRules,
    accounts,
    accountInitialCapitals,
    subscriptions,
    theme,
    accentColor,
    bgEffect,
    hideNumbers,
    customLogo,
    githubRepo,
    autoCheckUpdates,
  ]);

  const refreshDataFileInfo = useCallback(async () => {
    if (window.budgetApp && typeof window.budgetApp.getDataFileInfo === 'function') {
      try {
        const info = await window.budgetApp.getDataFileInfo();
        setDataFileInfo(info);
        try {
          localStorage.setItem(LINKED_FILE_INFO_STORAGE_KEY, JSON.stringify(info));
        } catch {}
        saveToPersistentIdb(LINKED_FILE_INFO_STORAGE_KEY, info);
      } catch (err) {
        console.error('Errore durante il recupero informazioni file dati:', err);
      }
    }
  }, []);

  const handleSelectDataFile = useCallback(async () => {
    if (window.budgetApp && typeof window.budgetApp.selectDataFile === 'function') {
      try {
        const res = await window.budgetApp.selectDataFile();
        if (res.success && res.data) {
          applyFullUserData(res.data, res.displayLocation || res.filePath || 'file selezionato');
          await refreshDataFileInfo();
          setStatusMessage(
            `File principale collegato e bloccato: ${res.displayLocation || res.filePath}. Rimarrà questa la posizione principale.`
          );
        } else if (res.error) {
          setStatusMessage(`Errore: ${res.error}`);
        }
      } catch (err: any) {
        setStatusMessage(`Errore selezione file: ${err?.message || 'operazione annullata'}`);
      }
    } else if (userDataJsonInputRef.current) {
      userDataJsonInputRef.current.click();
    }
  }, [applyFullUserData, refreshDataFileInfo]);

  const handleChooseSaveDataLocation = useCallback(
    async (startInICloud = false) => {
      if (window.budgetApp && typeof window.budgetApp.chooseSaveDataLocation === 'function') {
        try {
          const payload = buildCurrentFullDataPayload();
          const res = await window.budgetApp.chooseSaveDataLocation(payload, startInICloud);
          if (res.success && res.filePath) {
            if (res.data) {
              applyFullUserData(res.data, res.displayLocation || res.filePath);
            }
            await refreshDataFileInfo();
            setStatusMessage(
              `Nuova posizione principale impostata e bloccata: ${res.displayLocation || res.filePath}`
            );
          } else if (res.error) {
            setStatusMessage(`Errore salvataggio posizione: ${res.error}`);
          }
        } catch (err: any) {
          setStatusMessage(`Errore scelta posizione: ${err?.message || 'operazione annullata'}`);
        }
      } else if (userDataJsonInputRef.current) {
        userDataJsonInputRef.current.click();
      }
    },
    [buildCurrentFullDataPayload, applyFullUserData, refreshDataFileInfo]
  );

  /**
   * Rilegge subito il file principale (iCloud Drive): serve per prendere
   * subito le modifiche fatte sull'altra piattaforma, senza aspettare il sync.
   */
  const handleReloadPrimaryFile = useCallback(async () => {
    const bridge = window.budgetApp as any;
    if (!bridge || typeof bridge.reloadPrimaryFile !== 'function') {
      setStatusMessage('Ricarica non disponibile su questa piattaforma.');
      return;
    }

    try {
      const res = await bridge.reloadPrimaryFile();
      if (!res?.success) {
        setStatusMessage(res?.error || 'Ricarica non riuscita.');
        return;
      }
      if (res.data) {
        applyFullUserData(res.data, 'file iCloud Drive');
      }
      await refreshDataFileInfo();
      setStatusMessage('Dati ricaricati dal file iCloud Drive.');
    } catch (err: any) {
      setStatusMessage(`Errore nella ricarica: ${err?.message || 'errore'}`);
    }
  }, [applyFullUserData, refreshDataFileInfo]);

  /**
   * Collega un file user-data.json ESISTENTE (es. su iCloud Drive) come
   * posizione principale, senza sovrascriverlo.
   *
   * È il flusso che permette a Mac e iPhone di usare lo stesso file: le
   * modifiche vengono sincronizzate da iCloud Drive.
   */
  const handleLinkPrimaryFile = useCallback(async () => {
    const bridge = window.budgetApp as any;
    if (!bridge || typeof bridge.linkPrimaryFile !== 'function') return;

    try {
      const res = await bridge.linkPrimaryFile();
      if (!res) return;
      if (res.canceled) return;
      if (!res.success) {
        setStatusMessage(res.error || 'Collegamento non riuscito.');
        return;
      }
      if (res.data) {
        applyFullUserData(res.data, res.displayLocation || res.filePath);
      }
      await refreshDataFileInfo();
      setStatusMessage(
        `Posizione principale collegata: ${res.displayLocation || res.filePath}. Ora i dati si aggiornano anche dall'altra piattaforma.`
      );
    } catch (err: any) {
      setStatusMessage(`Errore nel collegamento del file: ${err?.message || 'errore'}`);
    }
  }, [applyFullUserData, refreshDataFileInfo]);

  /** Scollega la cartella principale: i dati tornano sul file locale. */
  const handleUnlinkPrimaryFile = useCallback(async () => {
    const bridge = window.budgetApp as any;
    if (!bridge || typeof bridge.unlinkPrimaryFile !== 'function') return;

    try {
      const res = await bridge.unlinkPrimaryFile();
      if (res?.success) {
        await refreshDataFileInfo();
        setStatusMessage('Cartella scollegata: i dati vengono salvati solo sul dispositivo.');
      }
    } catch (err: any) {
      setStatusMessage(`Errore nello scollegare la cartella: ${err?.message || 'errore'}`);
    }
  }, [refreshDataFileInfo]);

  const handleUseICloudDataLocation = useCallback(async () => {
    if (window.budgetApp && typeof window.budgetApp.useICloudDataLocation === 'function') {
      try {
        const payload = buildCurrentFullDataPayload();
        const res = await window.budgetApp.useICloudDataLocation(payload);
        if (res.success && res.filePath) {
          if (res.data) {
            applyFullUserData(res.data, res.displayLocation || res.filePath);
          }
          await refreshDataFileInfo();
          setStatusMessage(
            `Posizione principale impostata su iCloud Drive: ${res.displayLocation || res.filePath}`
          );
        } else if (res.error) {
          setStatusMessage(`Attenzione: ${res.error}`);
        }
      } catch (err: any) {
        setStatusMessage(`Errore configurazione iCloud Drive: ${err?.message || 'errore'}`);
      }
    } else if (userDataJsonInputRef.current) {
      userDataJsonInputRef.current.click();
    }
  }, [buildCurrentFullDataPayload, applyFullUserData, refreshDataFileInfo]);

  const handleOpenDataFolder = useCallback(async () => {
    if (window.budgetApp && typeof window.budgetApp.openDataFolder === 'function') {
      await window.budgetApp.openDataFolder();
    }
  }, []);

  // Backup automatici: una copia datata al giorno, conservata dal lato nativo (Mac e iOS).
  const backupsSupported = Boolean(window.budgetApp && typeof window.budgetApp.listBackups === 'function');
  const [backupList, setBackupList] = useState<BackupFileInfo[]>([]);
  const [backupBusy, setBackupBusy] = useState(false);

  const refreshBackupList = useCallback(async () => {
    if (!window.budgetApp?.listBackups) return;
    try {
      const result = await window.budgetApp.listBackups();
      setBackupList(result?.success ? result.backups : []);
    } catch {
      setBackupList([]);
    }
  }, []);

  useEffect(() => {
    if (activeSection === 'impostazioni') {
      refreshBackupList();
    }
  }, [activeSection, refreshBackupList]);

  const handleCreateBackupNow = useCallback(async () => {
    if (!window.budgetApp?.createBackup) return;
    setBackupBusy(true);
    try {
      const result = await window.budgetApp.createBackup(buildCurrentFullDataPayload(), 'manuale');
      setStatusMessage(result?.success ? 'Backup creato.' : `Backup non riuscito: ${result?.error || 'errore sconosciuto'}.`);
      await refreshBackupList();
    } finally {
      setBackupBusy(false);
    }
  }, [buildCurrentFullDataPayload, refreshBackupList]);

  const handleRestoreBackup = useCallback(
    async (backup: BackupFileInfo) => {
      const bridge = window.budgetApp;
      if (!bridge?.readBackup || !bridge.createBackup) return;
      const label = describeBackupName(backup.name);
      const confirmed = window.confirm(
        `Ripristinare i dati del backup "${label}"?\n\nTutti i dati attuali verranno sostituiti. Prima del ripristino viene salvata automaticamente una copia dei dati attuali, così puoi tornare indietro.`
      );
      if (!confirmed) return;

      setBackupBusy(true);
      try {
        const read = await bridge.readBackup(backup.name);
        if (!read?.success || !read.data || typeof read.data !== 'object') {
          setStatusMessage(`Impossibile leggere il backup: ${read?.error || 'file non valido'}.`);
          return;
        }
        const safety = await bridge.createBackup(buildCurrentFullDataPayload(), 'prima-del-ripristino');
        if (!safety?.success) {
          setStatusMessage(`Ripristino annullato: non è stato possibile salvare prima i dati attuali (${safety?.error || 'errore sconosciuto'}).`);
          return;
        }
        applyFullUserData(read.data, `backup del ${label}`);
        await refreshBackupList();
      } finally {
        setBackupBusy(false);
      }
    },
    [applyFullUserData, buildCurrentFullDataPayload, refreshBackupList]
  );

  const handleOpenBackupFolder = useCallback(async () => {
    if (window.budgetApp?.openBackupFolder) {
      await window.budgetApp.openBackupFolder();
    }
  }, []);

  const userDataJsonInputRef = useRef<HTMLInputElement | null>(null);

  const handleImportUserDataJsonClick = useCallback(() => {
    if (userDataJsonInputRef.current) {
      userDataJsonInputRef.current.click();
    }
  }, []);

  const handleImportUserDataJsonFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = safeJsonParse<Record<string, any> | null>(text, null);
        if (!parsed || typeof parsed !== 'object') {
          throw new Error('Il file non contiene JSON valido.');
        }

        const meta = parsed?._fileMeta && typeof parsed._fileMeta === 'object' ? parsed._fileMeta : {};
        const chosenFileName = file.name || sanitizeMetaString(meta.fileName, 'user-data.json');
        const metaPath = sanitizeMetaString(
          typeof meta.macFilePath === 'string' ? meta.macFilePath : typeof meta.filePath === 'string' ? meta.filePath : '',
          '',
          500
        );
        const chosenFullPath =
          metaPath ||
          (file.webkitRelativePath
            ? `iCloud Drive / ${file.webkitRelativePath}`
            : `iCloud Drive / BudgetingMacApp / ${chosenFileName}`);
        const chosenFolderPath = sanitizeMetaString(
          typeof meta.folderPath === 'string' ? meta.folderPath : '',
          chosenFullPath.includes('/') ? chosenFullPath.slice(0, chosenFullPath.lastIndexOf('/')) : 'iCloud Drive',
          500
        );
        const chosenDisplayLocation = sanitizeMetaString(
          typeof meta.displayLocation === 'string' ? meta.displayLocation : '',
          `☁️ iCloud Drive / BudgetingMacApp / ${chosenFileName}`,
          500
        );
        const chosenIsICloud = meta.isICloud !== undefined ? Boolean(meta.isICloud) : true;

        const lockedInfo: DataFileInfo = {
          filePath: chosenFullPath,
          fileName: chosenFileName,
          folderPath: chosenFolderPath,
          displayLocation: chosenDisplayLocation,
          isICloud: chosenIsICloud,
          isCustomPrimary: true,
          iCloudAvailable: true,
          iCloudDefaultPath: chosenFullPath,
          exists: true,
          size: file.size || text.length,
          lastModified: file.lastModified || Date.now(),
          candidates: [chosenFullPath],
        };

        setDataFileInfo(lockedInfo);
        try {
          localStorage.setItem(LINKED_FILE_INFO_STORAGE_KEY, JSON.stringify(lockedInfo));
          localStorage.setItem(FULL_DATA_SNAPSHOT_STORAGE_KEY, JSON.stringify(parsed));
        } catch {}
        await saveToPersistentIdb(LINKED_FILE_INFO_STORAGE_KEY, lockedInfo);
        await saveToPersistentIdb(FULL_DATA_SNAPSHOT_STORAGE_KEY, parsed);

        applyFullUserData(parsed, `${chosenFileName} (${chosenDisplayLocation})`);
        if (window.budgetApp) {
          await refreshDataFileInfo();
        }
        setStatusMessage(
          `File principale "${chosenFileName}" collegato e fissato in posizione: ${chosenDisplayLocation}`
        );
      } catch (err: any) {
        setStatusMessage(`Impossibile leggere il file: ${err?.message || 'formato non valido'}`);
      } finally {
        if (e.target) e.target.value = '';
      }
    },
    [applyFullUserData, refreshDataFileInfo]
  );

  const handleExportUserDataJson = useCallback(async () => {
    const dataToExport = buildCurrentFullDataPayload();
    const targetFileName = dataFileInfo?.fileName || 'user-data.json';
    const serialized = JSON.stringify(dataToExport, null, 2);

    // Update persistent storage on Web as well
    if (!window.budgetApp) {
      const updatedInfo: DataFileInfo = {
        filePath: dataFileInfo?.filePath || `iCloud Drive / BudgetingMacApp / ${targetFileName}`,
        fileName: targetFileName,
        folderPath: dataFileInfo?.folderPath || 'iCloud Drive / BudgetingMacApp',
        displayLocation: dataFileInfo?.displayLocation || `☁️ iCloud Drive / BudgetingMacApp / ${targetFileName}`,
        isICloud: dataFileInfo?.isICloud !== undefined ? dataFileInfo.isICloud : true,
        isCustomPrimary: true,
        iCloudAvailable: true,
        exists: true,
        size: serialized.length,
        lastModified: Date.now(),
        candidates: dataFileInfo?.candidates || [`iCloud Drive / BudgetingMacApp / ${targetFileName}`],
      };
      setDataFileInfo(updatedInfo);
      try {
        localStorage.setItem(LINKED_FILE_INFO_STORAGE_KEY, JSON.stringify(updatedInfo));
        localStorage.setItem(FULL_DATA_SNAPSHOT_STORAGE_KEY, serialized);
      } catch {}
      await saveToPersistentIdb(LINKED_FILE_INFO_STORAGE_KEY, updatedInfo);
      await saveToPersistentIdb(FULL_DATA_SNAPSHOT_STORAGE_KEY, dataToExport);
    }

    const blob = new Blob([serialized], { type: 'application/json' });
    const saved = await saveGeneratedFile(targetFileName, blob);
    if (!saved.success) {
      setStatusMessage(saved.error || saved.message || `Salvataggio di "${targetFileName}" non riuscito.`);
      return;
    }
    setStatusMessage(`File "${targetFileName}" salvato con successo (${dataFileInfo?.displayLocation || targetFileName}).`);
  }, [buildCurrentFullDataPayload, dataFileInfo]);

  useEffect(() => {
    if (window.budgetApp && typeof window.budgetApp.ping === 'function') {
      window.budgetApp.ping().then((result) => {
        if (result?.platform) {
          setPlatform(result.platform);
        }
        refreshDataFileInfo();
      });
    }
  }, [refreshDataFileInfo]);

  useEffect(() => {
    const initDiskData = async () => {
      if (window.budgetApp && typeof window.budgetApp.loadData === 'function') {
        try {
          const fileData = await window.budgetApp.loadData();
          if (fileData) {
            applyFullUserData(fileData, 'file user-data.json principale');
          }
        } catch (err) {
          console.error('Errore durante il caricamento dei dati da disco:', err);
          // Il file esiste ma non si riesce a leggere: se l'autosave partisse,
          // lo sovrascriverebbe con la copia locale (forse più vecchia).
          setSaveBlock({
            kind: 'load-error',
            message: `Non è stato possibile leggere il file dati (${describeError(err)}). Stai vedendo la copia locale: il salvataggio automatico è sospeso per non sovrascrivere il file. Riprova a leggerlo, ripristina un backup oppure scegli di salvare comunque.`,
          });
        }
        await refreshDataFileInfo();
      } else {
        // Web / Local persistence: restore locked file info and full snapshot from IndexedDB / localStorage
        try {
          const idbInfo = await loadFromPersistentIdb<DataFileInfo>(LINKED_FILE_INFO_STORAGE_KEY);
          const idbSnapshot = await loadFromPersistentIdb<any>(FULL_DATA_SNAPSHOT_STORAGE_KEY);

          if (idbInfo && typeof idbInfo.filePath === 'string') {
            setDataFileInfo(idbInfo);
            try {
              localStorage.setItem(LINKED_FILE_INFO_STORAGE_KEY, JSON.stringify(idbInfo));
            } catch {}
          }

          if (idbSnapshot && typeof idbSnapshot === 'object') {
            applyFullUserData(
              idbSnapshot,
              idbInfo?.displayLocation || idbInfo?.fileName || 'file principale collegato'
            );
          } else {
            try {
              const rawSnap = localStorage.getItem(FULL_DATA_SNAPSHOT_STORAGE_KEY);
              if (rawSnap) {
                const parsedSnap = safeJsonParse<Record<string, any> | null>(rawSnap, null);
                if (parsedSnap) {
                  applyFullUserData(
                    parsedSnap,
                    idbInfo?.displayLocation || idbInfo?.fileName || 'file principale collegato'
                  );
                }
              }
            } catch {}
          }
        } catch (err) {
          console.error('Errore ripristino persistente locale:', err);
        }
      }
      setIsStorageInitialized(true);
    };
    initDiskData();
  }, [applyFullUserData, refreshDataFileInfo]);

  // Real-time synchronization when user-data.json changes on disk (external edit, another session, or other apps)
  useEffect(() => {
    if (!window.budgetApp || typeof window.budgetApp.onDataUpdatedOnDisk !== 'function') return;

    const unsubscribe = window.budgetApp.onDataUpdatedOnDisk((fileData: any) => {
      if (!fileData) return;
      console.log('Ricevuto aggiornamento dati dal file su disco:', fileData);
      applyFullUserData(fileData, 'file su disco (modificato esternamente)');
      refreshDataFileInfo();
    });

    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [applyFullUserData, refreshDataFileInfo]);

  // Support drag-and-drop of JSON data files directly onto the app window
  useEffect(() => {
    const handleGlobalDragOver = (e: DragEvent) => {
      e.preventDefault();
    };

    const handleGlobalDrop = async (e: DragEvent) => {
      e.preventDefault();
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      const file = files[0];
      if (file.name.toLowerCase().endsWith('.json')) {
        try {
          const text = await file.text();
          const parsed = safeJsonParse<Record<string, any> | null>(text, null);
          if (!parsed || typeof parsed !== 'object') {
            console.error('File JSON non valido trascinato sulla finestra.');
            return;
          }
          if (
            Array.isArray(parsed?.transactions) ||
            Array.isArray(parsed?.assets) ||
            Array.isArray(parsed?.budgetCategories) ||
            parsed?.openingNetWorth !== undefined
          ) {
            applyFullUserData(parsed, file.name);
            refreshDataFileInfo();
          }
        } catch (err: any) {
          console.error('Errore durante la lettura del file trascinato:', err);
        }
      }
    };

    window.addEventListener('dragover', handleGlobalDragOver);
    window.addEventListener('drop', handleGlobalDrop);
    return () => {
      window.removeEventListener('dragover', handleGlobalDragOver);
      window.removeEventListener('drop', handleGlobalDrop);
    };
  }, [applyFullUserData, refreshDataFileInfo]);

  /**
   * Firma dei dati reali (senza i campi volatili come `exportedAt`).
   *
   * Serve a far partire l'autosave **solo quando i dati cambiano davvero**:
   * il payload completo contiene dei timestamp che cambiano a ogni chiamata,
   * quindi usando il payload come dipendenza l'effetto si ri-triggerava da
   * solo (salvataggio → refresh info file → payload nuovo → salvataggio…),
   * tenendo il file su iCloud Drive sempre "sporco" e impedendo a iCloud di
   * consegnare le modifiche fatte sull'altra piattaforma.
   */
  const dataSignature = useMemo(() => {
    const payload = buildCurrentFullDataPayload();
    const { exportedAt: _exportedAt, _fileMeta: _fileMeta, ...stable } = payload;
    return JSON.stringify(stable);
  }, [buildCurrentFullDataPayload]);

  // Ultimo payload non ancora salvato: serve per non perderlo se la finestra
  // si chiude durante l'attesa del salvataggio automatico.
  const pendingSaveRef = useRef(false);
  const buildPayloadRef = useRef(buildCurrentFullDataPayload);
  buildPayloadRef.current = buildCurrentFullDataPayload;
  const saveBlockRef = useRef(saveBlock);
  saveBlockRef.current = saveBlock;

  useEffect(() => {
    if (!isStorageInitialized) return;

    if (saveBlock) {
      pendingSaveRef.current = false;
      setSaveState({ status: 'blocked', message: saveBlock.message });
      return;
    }

    pendingSaveRef.current = true;
    setSaveState((prev) => (prev.status === 'error' ? prev : { status: 'saving', at: prev.at }));
    let cancelled = false;

    const timer = setTimeout(async () => {
      const dataToSave = buildCurrentFullDataPayload();
      const bridge = window.budgetApp;
      const cacheOk = writeLocalDataCache(dataToSave);
      let error: string | null = null;

      if (bridge && typeof bridge.saveData === 'function') {
        try {
          const result = await bridge.saveData(dataToSave);
          // Electron risponde { success: false } invece di lanciare un errore.
          if (result && result.success === false) {
            error = result.error || 'il file dati non è stato scritto';
          }
        } catch (err) {
          error = describeError(err);
        }
        if (!error) refreshDataFileInfo();
      } else {
        // Web: lo snapshot completo in IndexedDB è la fonte dei dati, la copia
        // per entità in localStorage è solo una cache per l'avvio.
        const idbOk = await saveToPersistentIdb(FULL_DATA_SNAPSHOT_STORAGE_KEY, dataToSave);
        if (idbOk) {
          // Uno snapshot completo anche in localStorage resterebbe indietro
          // rispetto a IndexedDB: meglio non tenerne una terza copia.
          try { localStorage.removeItem(FULL_DATA_SNAPSHOT_STORAGE_KEY); } catch {}
        } else if (!cacheOk) {
          error = 'spazio di archiviazione del browser esaurito o non disponibile';
        }
        if (dataFileInfo) {
          const updatedInfo: DataFileInfo = {
            ...dataFileInfo,
            size: JSON.stringify(dataToSave).length,
            lastModified: Date.now(),
            exists: true,
          };
          try {
            localStorage.setItem(LINKED_FILE_INFO_STORAGE_KEY, JSON.stringify(updatedInfo));
          } catch {}
          saveToPersistentIdb(LINKED_FILE_INFO_STORAGE_KEY, updatedInfo);
        }
      }

      if (cancelled) return;
      pendingSaveRef.current = false;
      if (error) {
        console.error('Errore durante il salvataggio dei dati:', error);
        setSaveState({ status: 'error', at: Date.now(), message: error });
      } else {
        setSaveState({ status: 'saved', at: Date.now() });
      }
    }, 700);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isStorageInitialized, dataSignature, saveBlock, saveRetryToken]);

  // Un salvataggio fallito viene ritentato da solo; il primo errore viene
  // anche segnalato con un messaggio.
  const lastSaveErrorRef = useRef<string | null>(null);
  useEffect(() => {
    if (saveState.status !== 'error') {
      lastSaveErrorRef.current = null;
      return;
    }
    if (lastSaveErrorRef.current === null) {
      setStatusMessage(`Salvataggio non riuscito: ${saveState.message}. Le modifiche sono ancora qui: riprovo tra poco.`);
    }
    lastSaveErrorRef.current = saveState.message || '';
    const retry = setTimeout(() => setSaveRetryToken((token) => token + 1), 15000);
    return () => clearTimeout(retry);
  }, [saveState]);

  // Chiusura della finestra con un salvataggio ancora in attesa: lo si invia
  // subito (la richiesta parte anche se la pagina si sta chiudendo).
  useEffect(() => {
    const flushPendingSave = () => {
      if (!pendingSaveRef.current || saveBlockRef.current) return;
      const payload = buildPayloadRef.current();
      writeLocalDataCache(payload);
      const bridge = window.budgetApp;
      if (bridge && typeof bridge.saveData === 'function') {
        bridge.saveData(payload).catch(() => {});
      } else {
        saveToPersistentIdb(FULL_DATA_SNAPSHOT_STORAGE_KEY, payload);
      }
    };
    window.addEventListener('beforeunload', flushPendingSave);
    window.addEventListener('pagehide', flushPendingSave);
    return () => {
      window.removeEventListener('beforeunload', flushPendingSave);
      window.removeEventListener('pagehide', flushPendingSave);
    };
  }, []);

  const handleRetrySave = useCallback(() => {
    setSaveRetryToken((token) => token + 1);
  }, []);

  /** Rilegge il file dati dopo un errore di lettura. */
  const handleRetryLoadData = useCallback(async () => {
    const bridge = window.budgetApp;
    if (!bridge || typeof bridge.loadData !== 'function') return;
    try {
      const fileData = await bridge.loadData();
      if (fileData) {
        applyFullUserData(fileData, 'file user-data.json principale');
      } else {
        setSaveBlock(null);
        setStatusMessage('Nessun file dati trovato: verrà creato con i dati attuali.');
      }
      await refreshDataFileInfo();
    } catch (err) {
      setStatusMessage(`Il file dati non è ancora leggibile: ${describeError(err)}.`);
    }
  }, [applyFullUserData, refreshDataFileInfo]);

  /** L'utente sceglie di riprendere il salvataggio nonostante il blocco. */
  const handleForceResumeSave = useCallback(() => {
    if (!saveBlock) return;
    const warning = saveBlock.kind === 'newer-schema'
      ? 'Il file è stato scritto da una versione più recente dell\'app: salvando adesso, i dati che questa versione non conosce andranno persi.'
      : 'Il file dati verrà sovrascritto con i dati che vedi adesso. Il file illeggibile è stato messo da parte come copia, se è stato possibile.';
    if (!window.confirm(`${warning}\n\nRiprendere comunque il salvataggio automatico?`)) return;
    setSaveBlock(null);
    setStatusMessage('Salvataggio automatico ripreso.');
  }, [saveBlock]);

  // Automatic posting of recurring transactions and PACs on startup and sync
  // Con `manual` vengono registrati solo i movimenti indicati (chiave "tipo:id"),
  // anche se per quella voce l'inserimento automatico è spento.
  const executeAutoPostSync = useCallback((customToday?: string, manual?: Map<string, ManualPostEntry>): boolean => {
    const todayStr = customToday || getTodayIso();
    const newTransactionsToPost: Transaction[] = [];
    const newAssetTransactionsToPost: AssetTransaction[] = [];
    let recurringUpdated = false;
    let pacUpdated = false;
    let mortgageUpdated = false;
    let mortgageInstallmentsCount = 0;
    let mortgagesPaidOff = 0;

    // 1. Process Recurring Transactions
    const updatedRecurringTransactions = recurringTransactions.map((tx) => {
      const manualEntry = manual?.get(`recurring:${tx.id}`);
      if (manual ? !manualEntry : !tx.isActive || !tx.autoPost) return tx;

      const dueDates = manualEntry ? manualEntry.dates : getDueDatesForRecurring(tx, todayStr);
      if (dueDates.length === 0 && !manualEntry) return tx;

      dueDates.forEach((dueDate) => {
        const newTx: Transaction = {
          id: createTransactionId(),
          createdAt: Date.now(),
          date: dueDate,
          merchant: `${tx.merchant} (Ricorrente)`,
          category: tx.category,
          subcategory: tx.subcategory,
          account: tx.account,
          amount: tx.kind === 'expense' ? -Math.abs(tx.amount) : Math.abs(tx.amount),
          kind: tx.kind,
          note: tx.note ? `${tx.note} (Inserita automaticamente)` : 'Inserita automaticamente da ricorrenza',
        };
        newTransactionsToPost.push(newTx);
      });

      const latestDueDate = manualEntry ? manualEntry.advanceTo : dueDates[dueDates.length - 1];
      recurringUpdated = true;
      return {
        ...tx,
        lastPostedDate: latestDueDate,
      };
    });

    // 2. Process PACs (Piani di Accumulo)
    const updatedPianiAccumulo = pianiAccumulo.map((pac) => {
      const manualEntry = manual?.get(`pac:${pac.id}`);
      if (manual ? !manualEntry : !pac.isActive || pac.autoPost === false) return pac;

      const dueDates = manualEntry ? manualEntry.dates : getDueDatesForPAC(pac, todayStr);
      if (dueDates.length === 0 && !manualEntry) return pac;

      const targetAsset = assets.find((a) => a.id === pac.assetId);
      const defaultAccount = pac.account || (targetAsset ? targetAsset.institution : '') || 'Conto principale';

      dueDates.forEach((dueDate) => {
        // A) Cash transaction (Expense / Investment)
        const newTx: Transaction = {
          id: createTransactionId(),
          createdAt: Date.now(),
          date: dueDate,
          merchant: `PAC: ${pac.name}`,
          category: pac.category || 'Investimenti',
          subcategory: pac.subcategory || 'PAC',
          account: defaultAccount,
          amount: -Math.abs(pac.amount),
          kind: 'expense',
          note: `Versamento automatico PAC (${pac.name}) su ${targetAsset ? targetAsset.name : 'Asset'}`,
        };
        newTransactionsToPost.push(newTx);

        // B) Asset transaction (Buy)
        if (targetAsset && pac.createAssetTransaction !== false) {
          const unitPrice = targetAsset.unitValue > 0 ? targetAsset.unitValue : pac.amount;
          const qty = targetAsset.unitValue > 0 ? +(pac.amount / targetAsset.unitValue).toFixed(6) : 1;
          const newAssetTx: AssetTransaction = {
            id: createTransactionId(),
            assetId: targetAsset.id,
            date: dueDate,
            kind: 'buy',
            quantity: qty,
            unitValue: unitPrice,
            note: `Acquisto automatico PAC: ${pac.name}`,
            createdAt: Date.now(),
          };
          newAssetTransactionsToPost.push(newAssetTx);
        }
      });

      const latestDueDate = manualEntry ? manualEntry.advanceTo : dueDates[dueDates.length - 1];
      pacUpdated = true;
      return {
        ...pac,
        lastPostedDate: latestDueDate,
      };
    });

    // 3. Process Mortgages (rate mensili mutuo, con eventuali rinegoziazioni)
    const updatedMortgages = mortgages.map((m) => {
      const manualEntry = manual?.get(`mortgage:${m.id}`);
      if (!m.isActive || (manual && !manualEntry)) return m;

      const sim = simulateMortgageTimeline(mortgageToTimelineInput(m));
      const paidOff = sim.payoffDate !== null && sim.payoffDate <= todayStr;

      let dueRows: typeof sim.rows = [];
      if (manualEntry || m.autoPost !== false) {
        const startRef = m.lastPostedDate || m.startDate;
        dueRows = manualEntry
          ? sim.rows.filter((r) => manualEntry.dates.includes(r.date))
          : sim.rows.filter((r) => r.date > startRef && r.date <= todayStr).slice(0, 12);

        dueRows.forEach((row) => {
          const newTx: Transaction = {
            id: createTransactionId(),
            createdAt: Date.now(),
            date: row.date,
            merchant: `Rata Mutuo: ${m.name}`,
            category: m.category,
            subcategory: m.subcategory,
            account: m.account,
            amount: -roundMoney(Math.abs(row.payment)),
            kind: 'expense',
            note: `Rata mutuo ${m.name} del ${formatDisplayDate(row.date)} — quota capitale ${formatEuro(row.principal)}, interessi ${formatEuro(row.interest)}${m.bank ? ` (${m.bank})` : ''}`,
          };
          newTransactionsToPost.push(newTx);
        });
      }

      mortgageInstallmentsCount += dueRows.length;
      if (paidOff) mortgagesPaidOff += 1;
      if (!manualEntry && dueRows.length === 0 && !paidOff) return m;

      return {
        ...m,
        lastPostedDate: manualEntry
          ? manualEntry.advanceTo
          : dueRows.length > 0 ? dueRows[dueRows.length - 1].date : m.lastPostedDate,
        isActive: !paidOff,
      };
    });

    if (mortgageInstallmentsCount > 0 || mortgagesPaidOff > 0 || (manual && mortgages.some((m) => manual.has(`mortgage:${m.id}`)))) {
      mortgageUpdated = true;
    }

    if (newTransactionsToPost.length > 0 || newAssetTransactionsToPost.length > 0 || mortgageUpdated || recurringUpdated || pacUpdated) {
      if (newTransactionsToPost.length > 0) {
        setTransactions((prev) => [...newTransactionsToPost, ...prev]);
      }
      if (newAssetTransactionsToPost.length > 0) {
        setAssetTransactions((prev) => [...prev, ...newAssetTransactionsToPost]);
      }
      // Aggiornamenti per singola voce: due esecuzioni ravvicinate (automatica e
      // manuale) toccano voci diverse e non devono sovrascriversi a vicenda.
      const mergeChanged = <T extends { id: string }>(original: T[], updated: T[]) => {
        const changed = new Map(updated.filter((item, i) => item !== original[i]).map((item) => [item.id, item]));
        return (prev: T[]) => prev.map((item) => changed.get(item.id) ?? item);
      };
      if (recurringUpdated) {
        setRecurringTransactions(mergeChanged(recurringTransactions, updatedRecurringTransactions));
      }
      if (pacUpdated) {
        setPianiAccumulo(mergeChanged(pianiAccumulo, updatedPianiAccumulo));
      }
      if (mortgageUpdated) {
        setMortgages(mergeChanged(mortgages, updatedMortgages));
      }
      const recCount = newTransactionsToPost.filter((t) => !t.merchant.startsWith('PAC:') && !t.merchant.startsWith('Rata Mutuo:')).length;
      const pacCount = newTransactionsToPost.filter((t) => t.merchant.startsWith('PAC:')).length;
      const msgParts: string[] = [];
      if (recCount > 0) msgParts.push(`${recCount} transazioni ricorrenti`);
      if (pacCount > 0) msgParts.push(`${pacCount} rate PAC`);
      if (mortgageInstallmentsCount > 0) msgParts.push(`${mortgageInstallmentsCount} rate mutuo`);
      let syncMsg = manual ? 'Movimenti registrati' : 'Sincronizzazione completata';
      if (msgParts.length > 0) syncMsg += manual ? `: ${msgParts.join(' e ')}` : `: inserite automaticamente ${msgParts.join(' e ')}`;
      if (mortgagesPaidOff > 0) {
        syncMsg += `${msgParts.length > 0 ? '.' : ':'} ${mortgagesPaidOff} mutuo${mortgagesPaidOff > 1 ? 'i' : ''} estinto${mortgagesPaidOff > 1 ? 'i' : ''}`;
      }
      if (!manual || newTransactionsToPost.length > 0) setStatusMessage(`${syncMsg}.`);
      return true;
    }
    return false;
  }, [recurringTransactions, pianiAccumulo, mortgages, assets]);

  // Movimenti scaduti con inserimento automatico spento (e cashback da accreditare):
  // vengono proposti in dashboard per registrarli con un clic.
  const { pendingMovements, alreadyRecordedManual } = useMemo(() => {
    const todayStr = getTodayIso();
    const today = new Date();
    const pending: PendingMovement[] = [];
    const alreadyRecorded = new Map<string, ManualPostEntry>();

    const collect = (
      base: Omit<PendingMovement, 'dates' | 'total' | 'advanceTo'>,
      dueDates: string[],
      amountFor: (date: string) => number
    ) => {
      if (dueDates.length === 0) return;
      const advanceTo = dueDates[dueDates.length - 1];
      const dates = dueDates.filter(
        (date) => unmatchedDueDates([date], transactions, { account: base.account, amount: amountFor(date), kind: base.kind }).length > 0
      );
      if (dates.length === 0) {
        // Già inserite a mano: basta segnarle come gestite.
        alreadyRecorded.set(base.key, { dates: [], advanceTo });
        return;
      }
      pending.push({ ...base, dates, advanceTo, total: dates.reduce((sum, d) => sum + Math.abs(amountFor(d)), 0) });
    };

    recurringTransactions.forEach((tx) => {
      if (!tx.isActive || tx.autoPost) return;
      collect(
        { key: `recurring:${tx.id}`, source: 'recurring', sourceId: tx.id, name: tx.merchant, account: tx.account, kind: tx.kind },
        getDueDatesForRecurring(tx, todayStr),
        () => tx.amount
      );
    });

    pianiAccumulo.forEach((pac) => {
      if (!pac.isActive || pac.autoPost !== false) return;
      const targetAsset = assets.find((a) => a.id === pac.assetId);
      const account = pac.account || (targetAsset ? targetAsset.institution : '') || 'Conto principale';
      collect(
        { key: `pac:${pac.id}`, source: 'pac', sourceId: pac.id, name: `PAC: ${pac.name}`, account, kind: 'expense' },
        getDueDatesForPAC(pac, todayStr),
        () => pac.amount
      );
    });

    mortgages.forEach((m) => {
      if (!m.isActive || m.autoPost !== false) return;
      const rows = simulateMortgageTimeline(mortgageToTimelineInput(m)).rows;
      const paymentByDate = new Map(rows.map((r) => [r.date, r.payment]));
      collect(
        { key: `mortgage:${m.id}`, source: 'mortgage', sourceId: m.id, name: `Rata Mutuo: ${m.name}`, account: m.account, kind: 'expense' },
        getDueDatesForMortgage(m, todayStr),
        (date) => paymentByDate.get(date) || 0
      );
    });

    cashbackRules.forEach((rule) => {
      const settlement = cashbackSettlement(rule, transactions, today);
      if (!settlement.isDue || settlement.accrual.accrued <= 0) return;
      pending.push({
        key: `cashback:${rule.id}`,
        source: 'cashback',
        sourceId: rule.id,
        name: `${rule.destination === 'asset' ? 'Saveback' : 'Cashback'}: ${rule.name}`,
        account: rule.account,
        kind: 'income',
        dates: [settlement.dueDate],
        total: settlement.accrual.accrued,
        advanceTo: settlement.dueDate,
      });
    });

    pending.sort((a, b) => a.dates[0].localeCompare(b.dates[0]));
    return { pendingMovements: pending, alreadyRecordedManual: alreadyRecorded };
  }, [recurringTransactions, pianiAccumulo, mortgages, cashbackRules, assets, transactions]);

  // Le scadenze già inserite a mano vengono segnate come gestite, senza creare transazioni.
  useEffect(() => {
    if (!isStorageInitialized || alreadyRecordedManual.size === 0) return;
    executeAutoPostSync(undefined, alreadyRecordedManual);
  }, [isStorageInitialized, alreadyRecordedManual, executeAutoPostSync]);

  const handleRegisterPending = (items: PendingMovement[]) => {
    const manual = new Map<string, ManualPostEntry>();
    items.forEach((item) => {
      if (item.source === 'cashback') {
        const rule = cashbackRules.find((r) => r.id === item.sourceId);
        if (!rule) return;
        const settlement = cashbackSettlement(rule, transactions, new Date());
        handleExecuteCashback(rule, settlement.accrual.accrued, settlement.accrual.qualifyingSpent);
        return;
      }
      manual.set(item.key, { dates: item.dates, advanceTo: item.advanceTo });
    });
    if (manual.size > 0) executeAutoPostSync(undefined, manual);
    if (items.length > 1) {
      setStatusMessage(`Registrati ${items.reduce((n, i) => n + i.dates.length, 0)} movimenti scaduti.`);
    }
  };

  const handleSkipPending = (item: PendingMovement) => {
    if (item.source === 'cashback') {
      setCashbackRules((prev) => prev.map((r) => (r.id === item.sourceId ? { ...r, lastInvestedDate: getTodayIso() } : r)));
    } else if (item.source === 'recurring') {
      setRecurringTransactions((prev) => prev.map((t) => (t.id === item.sourceId ? { ...t, lastPostedDate: item.advanceTo } : t)));
    } else if (item.source === 'pac') {
      setPianiAccumulo((prev) => prev.map((p) => (p.id === item.sourceId ? { ...p, lastPostedDate: item.advanceTo } : p)));
    } else {
      setMortgages((prev) => prev.map((m) => (m.id === item.sourceId ? { ...m, lastPostedDate: item.advanceTo } : m)));
    }
    setStatusMessage(`"${item.name}" segnato come gestito senza registrare movimenti.`);
  };

  // Le uscite si salvano con importo negativo. Alcune funzioni (inserimenti automatici
  // di ricorrenti, PAC, mutui, saveback) le salvavano positive: i saldi non cambiano
  // (usano il valore assoluto), ma liste e totali le mostravano come entrate.
  useEffect(() => {
    if (!transactions.some((tx) => tx.kind === 'expense' && tx.amount > 0)) return;
    setTransactions((prev) =>
      prev.map((tx) => (tx.kind === 'expense' && tx.amount > 0 ? { ...tx, amount: -tx.amount } : tx))
    );
  }, [transactions]);

  // Automatic posting on startup
  useEffect(() => {
    if (!isStorageInitialized || autoPostCheckedRef.current) return;
    autoPostCheckedRef.current = true;
    executeAutoPostSync();
  }, [isStorageInitialized, executeAutoPostSync]);

  // La copia locale (localStorage) dei dati non si scrive più entità per
  // entità: la aggiorna il salvataggio automatico, dallo stesso payload che
  // finisce nel file (vedi `writeLocalDataCache`).
  useEffect(() => {
    setGlobalHideNumbers(hideNumbers);
  }, [hideNumbers]);

  const activeSectionConfig = sections.find((section) => section.id === activeSection) ?? sections[0];

  const orderedTransactions = useMemo(() => {
    const map = new Map(transactions.map((transaction) => [transaction.id, transaction]));
    const orderSet = new Set(transactionOrder);
    const ordered = transactionOrder.map((id) => map.get(id)).filter((transaction): transaction is Transaction => Boolean(transaction));
    const remaining = transactions.filter((transaction) => !orderSet.has(transaction.id));

    return [...ordered, ...remaining.sort((left, right) => right.createdAt - left.createdAt)];
  }, [transactions, transactionOrder]);

  const uniqueCategories = useMemo(() => {
    const categoriesSet = new Set<string>();
    transactions.forEach((tx) => {
      if (tx.category) categoriesSet.add(tx.category);
    });
    return Array.from(categoriesSet).sort();
  }, [transactions]);

  const uniqueSubcategories = useMemo(() => {
    const subSet = new Set<string>();
    transactions.forEach((tx) => {
      if (filterCategory) {
        if (tx.category.toLowerCase() === filterCategory.toLowerCase() && tx.subcategory) {
          subSet.add(tx.subcategory);
        }
      } else if (tx.subcategory) {
        subSet.add(tx.subcategory);
      }
    });
    return Array.from(subSet).sort();
  }, [transactions, filterCategory]);

  // Tutti i conti del registro (anche quelli senza movimenti o archiviati).
  const uniqueAccounts = useMemo(
    () => accounts.map((account) => account.name).sort((a, b) => a.localeCompare(b, 'it', { sensitivity: 'base' })),
    [accounts]
  );

  const transactionsById = useMemo(() => {
    const map = new Map<string, Transaction>();
    for (let i = 0; i < transactions.length; i++) {
      map.set(transactions[i].id, transactions[i]);
    }
    return map;
  }, [transactions]);

  const selectedTransactionIdsSet = useMemo(() => {
    return new Set(selectedTransactionIds);
  }, [selectedTransactionIds]);

  const [transactionPageSize, setTransactionPageSize] = useState<number>(100);

  const reimbursementMap = useMemo(() => {
    const map = new Map<string, ReimbursementInfo>();

    const refundsByExpenseId = new Map<string, Transaction[]>();
    for (const tx of transactions) {
      if (tx.kind === 'income' && tx.reimbursesTransactionId) {
        const list = refundsByExpenseId.get(tx.reimbursesTransactionId) || [];
        list.push(tx);
        refundsByExpenseId.set(tx.reimbursesTransactionId, list);
      }
    }

    for (const tx of transactions) {
      if (tx.kind === 'expense' && (tx.needsReimbursement || refundsByExpenseId.has(tx.id))) {
        const refunds = refundsByExpenseId.get(tx.id) || [];
        const totalReimbursed = refunds.reduce((sum, r) => sum + Math.abs(r.amount), 0);
        const originalAmount = Math.abs(tx.amount);
        const remainingAmount = Math.max(0, originalAmount - totalReimbursed);
        let status: ReimbursementStatus = 'pending';
        if (totalReimbursed >= originalAmount - 0.009) {
          status = 'reimbursed';
        } else if (totalReimbursed > 0) {
          status = 'partial';
        }

        map.set(tx.id, {
          totalReimbursed,
          remainingAmount,
          status,
          refunds,
        });
      }
    }

    return map;
  }, [transactions]);

  const reimbursementStats = useMemo(() => {
    let pendingCount = 0;
    let pendingAmount = 0;
    let partialCount = 0;
    let reimbursedCount = 0;
    let reimbursedAmount = 0;

    for (const [_, info] of reimbursementMap) {
      if (info.status === 'pending') {
        pendingCount++;
        pendingAmount += info.remainingAmount;
      } else if (info.status === 'partial') {
        partialCount++;
        pendingAmount += info.remainingAmount;
        reimbursedAmount += info.totalReimbursed;
      } else if (info.status === 'reimbursed') {
        reimbursedCount++;
        reimbursedAmount += info.totalReimbursed;
      }
    }

    return {
      pendingCount,
      pendingAmount,
      partialCount,
      reimbursedCount,
      reimbursedAmount,
      totalTracked: pendingCount + partialCount + reimbursedCount,
    };
  }, [reimbursementMap]);

  // Items handed to the notification service: expenses still awaiting a refund
  const reimbursementAlertItems = useMemo<ReimbursementAlertItem[]>(() => {
    const items: ReimbursementAlertItem[] = [];
    for (const [expenseId, info] of reimbursementMap) {
      if (info.status === 'reimbursed') continue;
      const tx = transactionsById.get(expenseId);
      if (!tx) continue;
      items.push({
        expenseId,
        merchant: tx.merchant || tx.category,
        category: tx.category,
        remainingAmount: info.remainingAmount,
        totalReimbursed: info.totalReimbursed,
        dueDate: tx.reimbursementDueDate || undefined,
        expenseDate: tx.date,
        status: info.status,
      });
    }
    return items;
  }, [reimbursementMap, transactionsById]);

  const candidateExpensesForReimbursement = useMemo(() => {
    return transactions
      .filter((t) => t.kind === 'expense')
      .sort((a, b) => {
        const aInfo = reimbursementMap.get(a.id);
        const bInfo = reimbursementMap.get(b.id);
        const aPending = a.needsReimbursement && aInfo?.status !== 'reimbursed';
        const bPending = b.needsReimbursement && bInfo?.status !== 'reimbursed';
        if (aPending && !bPending) return -1;
        if (!aPending && bPending) return 1;

        if (a.needsReimbursement && !b.needsReimbursement) return -1;
        if (!a.needsReimbursement && b.needsReimbursement) return 1;

        return b.date.localeCompare(a.date);
      });
  }, [transactions, reimbursementMap]);

  const filteredTransactions = useMemo(() => {
    let result = orderedTransactions;

    const minVal = filterMinAmount ? parseAmountInput(filterMinAmount) : NaN;
    const maxVal = filterMaxAmount ? parseAmountInput(filterMaxAmount) : NaN;
    const query = searchQuery.trim().toLowerCase();

    if (
      filterStartDate ||
      filterEndDate ||
      filterCategory ||
      filterSubcategory ||
      filterAccount ||
      filterKind ||
      filterReimbursement ||
      filterTransactionIds ||
      !isNaN(minVal) ||
      !isNaN(maxVal) ||
      query
    ) {
      const idSet = filterTransactionIds ? new Set(filterTransactionIds) : null;
      result = result.filter((tx) => {
        if (idSet && !idSet.has(tx.id)) return false;
        if (filterStartDate && tx.date < filterStartDate) return false;
        if (filterEndDate && tx.date > filterEndDate) return false;
        if (filterCategory && tx.category.toLowerCase() !== filterCategory.toLowerCase()) return false;
        if (filterSubcategory && tx.subcategory.toLowerCase() !== filterSubcategory.toLowerCase()) return false;
        if (filterAccount && tx.account.toLowerCase() !== filterAccount.toLowerCase()) return false;
        if (filterKind && tx.kind !== filterKind) return false;
        if (filterReimbursement) {
          const info = reimbursementMap.get(tx.id);
          if (filterReimbursement === 'pending') {
            if (tx.kind !== 'expense') return false;
            if (!info || info.status === 'reimbursed') return false;
          } else if (filterReimbursement === 'reimbursed') {
            if (tx.kind !== 'expense') return false;
            if (!info || info.status !== 'reimbursed') return false;
          } else if (filterReimbursement === 'all_reimbursable') {
            if (tx.kind !== 'expense' || !info) return false;
          } else if (filterReimbursement === 'refund_income') {
            if (tx.kind !== 'income' || !tx.reimbursesTransactionId) return false;
          }
        }
        if (!isNaN(minVal) && Math.abs(tx.amount) < minVal) return false;
        if (!isNaN(maxVal) && Math.abs(tx.amount) > maxVal) return false;

        if (query) {
          const matchMerchant = tx.merchant.toLowerCase().includes(query);
          const matchCategory = tx.category.toLowerCase().includes(query);
          const matchSubcategory = tx.subcategory?.toLowerCase().includes(query);
          const matchAccount = tx.account.toLowerCase().includes(query);
          const matchNote = tx.note?.toLowerCase().includes(query);
          const matchDate = tx.date.includes(query);
          const matchAmount = (() => {
            if (String(tx.amount).includes(query)) return true;
            // Consente anche la ricerca per importo scritto con la virgola.
            const parsedQuery = parseAmountInputStrict(query);
            if (parsedQuery === null) return false;
            return Math.abs(Math.abs(tx.amount) - parsedQuery) < 0.005;
          })();
          const matchReimbursement = (
            (query.includes('rimbors') || query.includes('da rimborsare')) && (
              Boolean(tx.needsReimbursement) ||
              Boolean(tx.reimbursesTransactionId) ||
              reimbursementMap.has(tx.id)
            )
          );
          if (
            matchMerchant ||
            matchCategory ||
            matchSubcategory ||
            matchAccount ||
            matchNote ||
            matchDate ||
            matchAmount ||
            matchReimbursement
          ) {
            return true;
          }

          // Lazy fallback for display date
          if (formatDisplayDate(tx.date).toLowerCase().includes(query)) return true;

          return false;
        }

        return true;
      });
    }

    // Apply sorting
    if (sortBy !== 'custom') {
      result = [...result].sort((left, right) => {
        let comparison = 0;
        if (sortBy === 'date') {
          comparison = left.date.localeCompare(right.date);
          if (comparison === 0) {
            comparison = left.createdAt - right.createdAt;
          }
        } else if (sortBy === 'amount') {
          comparison = left.amount - right.amount;
        } else if (sortBy === 'category') {
          comparison = left.category.localeCompare(right.category);
        } else if (sortBy === 'merchant') {
          comparison = left.merchant.localeCompare(right.merchant);
        } else if (sortBy === 'account') {
          comparison = left.account.localeCompare(right.account);
        }

        return sortOrder === 'asc' ? comparison : -comparison;
      });
    }

    return result;
  }, [
    searchQuery,
    orderedTransactions,
    filterStartDate,
    filterEndDate,
    filterCategory,
    filterSubcategory,
    filterAccount,
    filterKind,
    filterReimbursement,
    filterTransactionIds,
    filterMinAmount,
    filterMaxAmount,
    sortBy,
    sortOrder,
    reimbursementMap,
  ]);

  const reportTransactions = useMemo(() => {
    const start = reportRange.start ? new Date(`${reportRange.start}T00:00:00`).getTime() : Number.NEGATIVE_INFINITY;
    const end = reportRange.end ? new Date(`${reportRange.end}T23:59:59.999`).getTime() : Number.POSITIVE_INFINITY;

    return transactions.filter((transaction) => {
      const transactionTime = new Date(`${transaction.date}T12:00:00`).getTime();

      if (Number.isNaN(transactionTime)) {
        return false;
      }

      return transactionTime >= start && transactionTime <= end;
    });
  }, [reportRange, transactions]);

  const editingTransaction = useMemo(() => {
    if (!editingTransactionId) return null;
    return transactionsById.get(editingTransactionId) ?? null;
  }, [editingTransactionId, transactionsById]);

  const selectedTransactions = useMemo(() => {
    return transactions.filter((transaction) => selectedTransactionIdsSet.has(transaction.id));
  }, [transactions, selectedTransactionIdsSet]);

  const selectedTransactionsSum = useMemo(() => {
    return selectedTransactions.reduce((acc, t) => acc + t.amount, 0);
  }, [selectedTransactions]);

  const allFilteredSelected = useMemo(() => {
    return filteredTransactions.length > 0 && filteredTransactions.every((transaction) => selectedTransactionIdsSet.has(transaction.id));
  }, [filteredTransactions, selectedTransactionIdsSet]);

  const visibleTransactions = useMemo(() => {
    if (filteredTransactions.length <= transactionPageSize) return filteredTransactions;
    return filteredTransactions.slice(0, transactionPageSize);
  }, [filteredTransactions, transactionPageSize]);

  const filteredSummary = useMemo(() => {
    let totalIncome = 0;
    let totalExpense = 0;
    let incomeCount = 0;
    let expenseCount = 0;

    filteredTransactions.forEach((tx) => {
      const val = Math.abs(tx.amount);
      if (tx.kind === 'income' || tx.amount > 0) {
        totalIncome += val;
        incomeCount++;
      } else {
        totalExpense += val;
        expenseCount++;
      }
    });

    const netTotal = totalIncome - totalExpense;
    const totalCount = filteredTransactions.length;
    const avgTransaction = totalCount > 0 ? (totalIncome + totalExpense) / totalCount : 0;

    return {
      totalIncome,
      totalExpense,
      netTotal,
      incomeCount,
      expenseCount,
      totalCount,
      avgTransaction,
    };
  }, [filteredTransactions]);

  const selectedSummary = useMemo(() => {
    let totalIncome = 0;
    let totalExpense = 0;
    let incomeCount = 0;
    let expenseCount = 0;

    selectedTransactions.forEach((tx) => {
      const val = Math.abs(tx.amount);
      if (tx.kind === 'income' || tx.amount > 0) {
        totalIncome += val;
        incomeCount++;
      } else {
        totalExpense += val;
        expenseCount++;
      }
    });

    const netTotal = totalIncome - totalExpense;
    const totalCount = selectedTransactions.length;
    const avgTransaction = totalCount > 0 ? (totalIncome + totalExpense) / totalCount : 0;

    return {
      totalIncome,
      totalExpense,
      netTotal,
      incomeCount,
      expenseCount,
      totalCount,
      avgTransaction,
    };
  }, [selectedTransactions]);


  const getAssetCurrentQuantity = (asset: Asset) => {
    const txs = assetTransactions.filter((tx) => tx.assetId === asset.id);
    if (txs.length === 0) {
      return asset.quantity;
    }
    return txs.reduce((sum, tx) => {
      return tx.kind === 'buy' ? sum + tx.quantity : sum - tx.quantity;
    }, 0);
  };

  const activeTransactionsForBalances = useMemo(() => {
    return transactions.filter((transaction) => transaction.date >= openingDate);
  }, [transactions, openingDate]);

  const expenseTransactions = useMemo(() => {
    return activeTransactionsForBalances.filter((transaction) => transaction.kind === 'expense');
  }, [activeTransactionsForBalances]);

  const incomeTransactions = useMemo(() => {
    return activeTransactionsForBalances.filter((transaction) => transaction.kind === 'income');
  }, [activeTransactionsForBalances]);

  const reportExpenseTransactions = reportTransactions.filter(
    (transaction) => transaction.kind === 'expense' && !isTransferCategory(transaction.category, transaction.subcategory)
  );
  const reportIncomeTransactions = reportTransactions.filter(
    (transaction) => transaction.kind === 'income' && !isTransferCategory(transaction.category, transaction.subcategory)
  );

  const reportCategoryBreakdown = useMemo(() => {
    const categoryMap = new Map<string, { spent: number; color: string; subcategories: Map<string, number> }>();
    
    budgetCategories.forEach((cat) => {
      if (isTransferCategory(cat.name)) return;
      categoryMap.set(cat.name.toUpperCase(), {
        spent: 0,
        color: cat.color || 'var(--chart-6)',
        subcategories: new Map<string, number>()
      });
    });

    reportExpenseTransactions.forEach((tx) => {
      const catName = tx.category ? tx.category.trim() : 'Senza Categoria';
      const catKey = catName.toUpperCase();
      const subcatName = tx.subcategory ? tx.subcategory.trim() : 'Altro';
      const amount = Math.abs(tx.amount);

      if (!categoryMap.has(catKey)) {
        categoryMap.set(catKey, {
          spent: 0,
          color: 'var(--chart-8)',
          subcategories: new Map<string, number>()
        });
      }

      const catData = categoryMap.get(catKey)!;
      catData.spent += amount;
      
      const subcatKey = subcatName.toUpperCase();
      const currentSubspent = catData.subcategories.get(subcatKey) || 0;
      catData.subcategories.set(subcatKey, currentSubspent + amount);
    });

    return Array.from(categoryMap.entries())
      .map(([key, data]) => {
        const originalCategory = budgetCategories.find(c => c.name.toUpperCase() === key);
        const name = originalCategory ? originalCategory.name : (key === 'SENZA CATEGORIA' ? 'Senza Categoria' : key);
        
        const subcategoriesArray = Array.from(data.subcategories.entries())
          .map(([subKey, subSpent]) => {
            const originalSub = originalCategory?.subcategories.find(s => s.name.toUpperCase() === subKey);
            const subName = originalSub ? originalSub.name : (subKey === 'ALTRO' ? 'Altro' : subKey);
            return {
              name: subName,
              spent: subSpent
            };
          })
          .filter(sub => sub.spent > 0)
          .sort((a, b) => b.spent - a.spent);

        return {
          name,
          spent: data.spent,
          color: data.color,
          subcategories: subcategoriesArray
        };
      })
      .filter(cat => cat.spent > 0)
      .sort((a, b) => b.spent - a.spent);
  }, [budgetCategories, reportExpenseTransactions]);

  // Account balances always cover the whole account history: from the opening date
  // to the latest transaction entered, regardless of the report period selected.
  const reportAccountsBalances = useMemo(
    () =>
      computeAccountBalances({
        accountNames: uniqueAccounts,
        initialCapitals: accountInitialCapitals,
        transactions,
        assets,
        assetTransactions,
        tickerPrices: tickerData,
        openingDate,
      }),
    [uniqueAccounts, transactions, accountInitialCapitals, assets, assetTransactions, tickerData, openingDate]
  );

  // Riconciliazione: confronto tra il saldo reale indicato dall'utente e la liquidità calcolata a oggi.
  const [reconcileTarget, setReconcileTarget] = useState<string | null>(null);
  const [reconcileRealBalance, setReconcileRealBalance] = useState('');

  const liquidityTodayFor = useCallback(
    (accountName: string) =>
      liquidityAt({
        accountName,
        initialCapital: accountInitialCapitals[accountName] || 0,
        transactions,
        openingDate,
        date: getTodayIso(),
      }),
    [accountInitialCapitals, transactions, openingDate]
  );

  const handleConfirmReconciliation = (accountName: string) => {
    const real = parseAmountInputStrict(reconcileRealBalance);
    if (real === null) {
      setStatusMessage('Inserisci il saldo reale del conto (anche negativo, es. -120,50).');
      return;
    }
    const todayStr = getTodayIso();
    const adjustment = reconciliationAdjustment(liquidityTodayFor(accountName), real);
    if (adjustment.kind) {
      const adjustmentTx: Transaction = {
        id: createTransactionId(),
        createdAt: Date.now(),
        date: todayStr,
        merchant: 'Rettifica saldo',
        category: 'Rettifiche',
        subcategory: 'Riconciliazione saldo',
        account: accountName,
        amount: adjustment.kind === 'income' ? adjustment.amount : -adjustment.amount,
        kind: adjustment.kind,
        note: `Allineamento al saldo reale di ${formatEuro(real)} del ${formatDisplayDate(todayStr)}`,
      };
      upsertTransaction(adjustmentTx);
    }
    setAccounts((prev) =>
      prev.map((account) =>
        accountKey(account.name) === accountKey(accountName)
          ? { ...account, lastReconciledDate: todayStr, lastReconciledBalance: real }
          : account
      )
    );
    setReconcileTarget(null);
    setReconcileRealBalance('');
    setStatusMessage(
      adjustment.kind
        ? `Saldo di "${accountName}" riconciliato: registrata una rettifica di ${formatSignedEuro(adjustment.difference)}.`
        : `Saldo di "${accountName}" confermato: coincide con quello reale.`
    );
  };

  // === Controllo dati ===
  const [ignoredHealthIssues, setIgnoredHealthIssues] = useState<string[]>(() =>
    loadStoredValue<string[]>(DATA_HEALTH_IGNORED_KEY, [])
  );
  const [dataHealthNotify, setDataHealthNotify] = useState<boolean>(() =>
    loadStoredValue<boolean>(DATA_HEALTH_NOTIFY_KEY, true)
  );
  const [showIgnoredHealthIssues, setShowIgnoredHealthIssues] = useState(false);
  const [dataHealthLastRun, setDataHealthLastRun] = useState<number | null>(() =>
    loadStoredValue<number | null>(DATA_HEALTH_LAST_RUN_KEY, null)
  );
  const [healthTick, setHealthTick] = useState(0);

  useEffect(() => {
    try {
      window.localStorage.setItem(DATA_HEALTH_IGNORED_KEY, JSON.stringify(ignoredHealthIssues));
      window.localStorage.setItem(DATA_HEALTH_NOTIFY_KEY, JSON.stringify(dataHealthNotify));
    } catch {}
  }, [ignoredHealthIssues, dataHealthNotify]);

  const healthIssues = useMemo<HealthIssue[]>(() => {
    const todayStr = getTodayIso();
    const accountMeta = new Map(accounts.map((a) => [accountKey(a.name), a]));
    return runDataHealthChecks({
      openingDate,
      transactions,
      assets,
      assetTransactions,
      mortgages: mortgages
        .filter((m) => m.isActive)
        .map((m) => {
          const startRef = m.lastPostedDate || m.startDate;
          const unpostedDates = simulateMortgageTimeline(mortgageToTimelineInput(m))
            .rows.filter((r) => r.date > startRef && r.date <= todayStr)
            .map((r) => r.date);
          return { id: m.id, name: m.name, unpostedDates };
        }),
      accounts: reportAccountsBalances.map((b) => {
        const meta = accountMeta.get(accountKey(b.name));
        return { name: b.name, liquidity: b.liquidity, type: meta?.type, archived: meta?.archived };
      }),
      formatEuro,
    });
    // healthTick forza il ricalcolo una volta al giorno (cambia la data di oggi)
  }, [openingDate, transactions, assets, assetTransactions, mortgages, reportAccountsBalances, accounts, healthTick]);

  const ignoredHealthSet = useMemo(() => new Set(ignoredHealthIssues), [ignoredHealthIssues]);
  const activeHealthIssues = useMemo(() => healthIssues.filter((i) => !ignoredHealthSet.has(i.id)), [healthIssues, ignoredHealthSet]);
  const ignoredHealthIssueList = useMemo(() => healthIssues.filter((i) => ignoredHealthSet.has(i.id)), [healthIssues, ignoredHealthSet]);

  // Controllo all'apertura e poi una volta al giorno: notifica solo le segnalazioni nuove.
  const healthIssuesRef = useRef(healthIssues);
  healthIssuesRef.current = healthIssues;
  const runScheduledHealthCheck = useCallback(async () => {
    const now = Date.now();
    setDataHealthLastRun(now);
    try { window.localStorage.setItem(DATA_HEALTH_LAST_RUN_KEY, JSON.stringify(now)); } catch {}
    if (!dataHealthNotify) return;
    const notified = new Set(loadStoredValue<string[]>(DATA_HEALTH_NOTIFIED_KEY, []));
    const fresh = issuesToNotify(healthIssuesRef.current, ignoredHealthSet, notified);
    if (fresh.length === 0) return;
    const body =
      fresh.length === 1
        ? fresh[0].title
        : `${fresh[0].title} e altre ${fresh.length - 1}. Apri Impostazioni → Controllo dati.`;
    await sendAppNotification({
      title: fresh.length === 1 ? 'Controllo dati: 1 cosa da verificare' : `Controllo dati: ${fresh.length} cose da verificare`,
      body,
      category: 'system',
      tag: 'data-health',
    });
    // Teniamo solo gli id ancora presenti, così l'elenco non cresce all'infinito.
    const stillPresent = new Set(healthIssuesRef.current.map((i) => i.id));
    const next = [...notified].filter((id) => stillPresent.has(id)).concat(fresh.map((i) => i.id));
    try { window.localStorage.setItem(DATA_HEALTH_NOTIFIED_KEY, JSON.stringify(next)); } catch {}
  }, [dataHealthNotify, ignoredHealthSet]);

  const runScheduledHealthCheckRef = useRef(runScheduledHealthCheck);
  runScheduledHealthCheckRef.current = runScheduledHealthCheck;
  useEffect(() => {
    if (!isStorageInitialized) return;
    // piccolo ritardo: lascia finire l'inserimento automatico di rate e ricorrenti
    const first = window.setTimeout(() => void runScheduledHealthCheckRef.current(), 5000);
    const daily = window.setInterval(() => {
      setHealthTick((t) => t + 1);
      window.setTimeout(() => void runScheduledHealthCheckRef.current(), 1000);
    }, 24 * 60 * 60 * 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(daily);
    };
  }, [isStorageInitialized]);

  const openHealthIssue = (issue: HealthIssue) => {
    const link = issue.link;
    if (link.type === 'transactions' || link.type === 'account') {
      setFilterStartDate('');
      setFilterEndDate('');
      setActiveDatePreset('all');
      setFilterCategory('');
      setFilterSubcategory('');
      setFilterKind('');
      setFilterReimbursement('');
      setFilterMinAmount('');
      setFilterMaxAmount('');
      setFilterAmountPreset('all');
      setSearchQuery('');
      setFilterAccount(link.type === 'account' ? link.name : '');
      setFilterTransactionIds(link.type === 'transactions' ? link.ids : null);
      setActiveSection('transazioni');
      window.setTimeout(() => {
        document.querySelector('.transactions-layout .large-panel')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }, 80);
    } else if (link.type === 'assets') {
      setActiveSection('patrimonio');
    } else {
      setRecurringViewMode('mortgages');
      setActiveSection('ricorrenti');
    }
  };

  const expenseTotal = expenseTransactions.reduce((sum, transaction) => sum + Math.abs(transaction.amount), 0);
  const incomeTotal = incomeTransactions.reduce((sum, transaction) => sum + transaction.amount, 0);
  const netFlow = incomeTotal - expenseTotal;
  const cashAvailable = openingCash + netFlow;

  const currentMonthStr = useMemo(() => {
    const today = new Date();
    return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  }, []);

  const {
    projectedEndBalance,
    projectedRemainingRecurringIncomes,
    projectedRemainingRecurringExpenses,
    projectedRemainingPACs,
    upcomingMovementsList,
    minProjectedBalance,
    minProjectedBalanceDate,
  } = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const currentYear = today.getFullYear();
    const currentMonth = today.getMonth(); // 0-11

    let horizonEndDate: Date;
    if (scadenziarioHorizon === '30d') {
      horizonEndDate = new Date(today.getTime() + 30 * 24 * 60 * 60 * 1000);
    } else if (scadenziarioHorizon === '60d') {
      horizonEndDate = new Date(today.getTime() + 60 * 24 * 60 * 60 * 1000);
    } else if (scadenziarioHorizon === '90d') {
      horizonEndDate = new Date(today.getTime() + 90 * 24 * 60 * 60 * 1000);
    } else {
      // Default: end of current month
      horizonEndDate = new Date(currentYear, currentMonth + 1, 0, 23, 59, 59);
    }

    const todayStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const horizonEndStr = `${horizonEndDate.getFullYear()}-${String(horizonEndDate.getMonth() + 1).padStart(2, '0')}-${String(horizonEndDate.getDate()).padStart(2, '0')}`;

    type UpcomingMovement = {
      id: string;
      sourceId: string;
      name: string;
      amount: number;
      kind: 'income' | 'expense' | 'pac' | 'mortgage';
      dateStr: string;
      categoryOrAsset: string;
      subcategory?: string;
      account?: string;
      frequencyLabel?: string;
      note?: string;
      daysRemaining: number;
      projectedBalanceAfter?: number;
    };

    const movements: UpcomingMovement[] = [];

    // Calculate recurring transactions
    recurringTransactions.forEach((tx) => {
      if (!tx.isActive) return;

      if (tx.frequency === 'monthly') {
        const dom = tx.dayOfMonth || 1;
        let mRunner = new Date(currentYear, currentMonth, 1);
        while (mRunner <= horizonEndDate) {
          const y = mRunner.getFullYear();
          const m = mRunner.getMonth();
          const daysInThisMonth = new Date(y, m + 1, 0).getDate();
          const actualDay = Math.min(dom, daysInThisMonth);
          const eventDate = new Date(y, m, actualDay, 12, 0, 0);

          if (eventDate >= today && eventDate <= horizonEndDate) {
            const dateStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(actualDay).padStart(2, '0')}`;
            const diffDays = Math.ceil((eventDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
            movements.push({
              id: `rec-${tx.id}-${dateStr}`,
              sourceId: tx.id,
              name: tx.merchant,
              amount: tx.amount,
              kind: tx.kind,
              dateStr,
              categoryOrAsset: tx.category,
              subcategory: tx.subcategory,
              account: tx.account,
              frequencyLabel: `Mensile (il ${dom}°)`,
              note: tx.note,
              daysRemaining: diffDays,
            });
          }
          mRunner.setMonth(mRunner.getMonth() + 1);
        }
      } else if (tx.frequency === 'weekly') {
        const targetDow = tx.dayOfWeek !== undefined ? tx.dayOfWeek : 1; // Default Monday
        const runner = new Date(today);
        while (runner <= horizonEndDate) {
          if (runner.getDay() === targetDow) {
            const y = runner.getFullYear();
            const m = runner.getMonth();
            const d = runner.getDate();
            const dateStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            const diffDays = Math.ceil((runner.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
            movements.push({
              id: `rec-${tx.id}-${dateStr}`,
              sourceId: tx.id,
              name: `${tx.merchant}`,
              amount: tx.amount,
              kind: tx.kind,
              dateStr,
              categoryOrAsset: tx.category,
              subcategory: tx.subcategory,
              account: tx.account,
              frequencyLabel: 'Settimanale',
              note: tx.note,
              daysRemaining: diffDays,
            });
          }
          runner.setDate(runner.getDate() + 1);
        }
      } else if (tx.frequency === 'custom_days') {
        const interval = tx.intervalDays || 30;
        const start = new Date(tx.startDate + 'T12:00:00');
        if (!isNaN(start.getTime())) {
          const runner = new Date(start.getTime());
          const intervalMs = interval * 24 * 60 * 60 * 1000;
          while (runner <= horizonEndDate) {
            if (runner >= today) {
              const y = runner.getFullYear();
              const m = runner.getMonth();
              const d = runner.getDate();
              const dateStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
              const diffDays = Math.ceil((runner.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
              movements.push({
                id: `rec-${tx.id}-${dateStr}`,
                sourceId: tx.id,
                name: `${tx.merchant}`,
                amount: tx.amount,
                kind: tx.kind,
                dateStr,
                categoryOrAsset: tx.category,
                subcategory: tx.subcategory,
                account: tx.account,
                frequencyLabel: `Ogni ${interval} gg`,
                note: tx.note,
                daysRemaining: diffDays,
              });
            }
            runner.setTime(runner.getTime() + intervalMs);
          }
        }
      }
    });

    // Calculate Piani di Accumulo (PAC)
    pianiAccumulo.forEach((pac) => {
      if (!pac.isActive) return;

      const dom = pac.dayOfMonth || 1;
      let mRunner = new Date(currentYear, currentMonth, 1);
      while (mRunner <= horizonEndDate) {
        const y = mRunner.getFullYear();
        const m = mRunner.getMonth();
        const daysInThisMonth = new Date(y, m + 1, 0).getDate();
        const actualDay = Math.min(dom, daysInThisMonth);
        const eventDate = new Date(y, m, actualDay, 12, 0, 0);

        if (eventDate >= today && eventDate <= horizonEndDate) {
          const dateStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(actualDay).padStart(2, '0')}`;
          const targetAsset = assets.find((a) => a.id === pac.assetId);
          const assetName = targetAsset ? targetAsset.name : 'Asset Sconosciuto';
          const debitAccount = pac.account || (targetAsset ? targetAsset.institution : '') || 'Conto principale';
          const diffDays = Math.ceil((eventDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

          movements.push({
            id: `pac-${pac.id}-${dateStr}`,
            sourceId: pac.id,
            name: `PAC: ${pac.name}`,
            amount: pac.amount,
            kind: 'pac',
            dateStr,
            categoryOrAsset: assetName,
            account: debitAccount,
            frequencyLabel: `Mensile (il ${dom}°)`,
            daysRemaining: diffDays,
          });
        }
        mRunner.setMonth(mRunner.getMonth() + 1);
      }
    });

    // Calculate Mortgage installments
    mortgages.forEach((m) => {
      if (!m.isActive) return;
      const sim = simulateMortgageTimeline(mortgageToTimelineInput(m));
      sim.rows.forEach((row) => {
        if (row.date < todayStr || row.date > horizonEndStr) return;
        const diffDays = Math.ceil((new Date(row.date + 'T12:00:00').getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
        movements.push({
          id: `mut-${m.id}-${row.date}`,
          sourceId: m.id,
          name: `Rata Mutuo: ${m.name}`,
          amount: row.payment,
          kind: 'mortgage',
          dateStr: row.date,
          categoryOrAsset: m.bank ? `${m.category} · ${m.bank}` : m.category,
          subcategory: m.subcategory,
          account: m.account,
          frequencyLabel: `Rata mensile (${m.installmentDay}°)`,
          note: `Capitale ${formatEuro(row.principal)} · Interessi ${formatEuro(row.interest)}`,
          daysRemaining: diffDays,
        });
      });
    });

    // Calculate Cashback & Saveback scheduled investments
    cashbackRules.forEach((cb) => {
      if (!cb.isActive) return;

      const dom = cb.investmentDayOfMonth || 2;
      let mRunner = new Date(currentYear, currentMonth, 1);
      while (mRunner <= horizonEndDate) {
        const y = mRunner.getFullYear();
        const m = mRunner.getMonth();
        const daysInThisMonth = new Date(y, m + 1, 0).getDate();
        const actualDay = Math.min(dom, daysInThisMonth);
        const eventDate = new Date(y, m, actualDay, 12, 0, 0);

        if (eventDate >= today && eventDate <= horizonEndDate) {
          const dateStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(actualDay).padStart(2, '0')}`;
          const targetAsset = assets.find((a) => a.id === cb.assetId);
          const diffDays = Math.ceil((eventDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

          // Il cashback del mese si basa sulle spese del mese precedente; per i mesi
          // futuri si usa la media degli ultimi mesi. Niente stima se non c'è storico.
          const isCurrentMonth = m === currentMonth && y === currentYear;
          const executedThisMonth = Boolean(cb.lastInvestedDate && cb.lastInvestedDate.startsWith(currentMonthStr));
          const estAmount = estimateCashbackCredit(cb, transactions, dateStr.slice(0, 7), today);
          if ((isCurrentMonth && executedThisMonth) || estAmount <= 0) {
            mRunner.setMonth(mRunner.getMonth() + 1);
            continue;
          }

          movements.push({
            id: `cb-${cb.id}-${dateStr}`,
            sourceId: cb.id,
            name: cb.destination === 'asset' ? `Saveback: ${cb.name}` : `Cashback: ${cb.name}`,
            amount: roundMoney(estAmount),
            kind: cb.destination === 'asset' ? 'pac' : 'income',
            dateStr,
            categoryOrAsset: cb.destination === 'asset' ? (targetAsset ? targetAsset.name : 'Investimento Asset') : 'Cashback Conto',
            account: cb.account,
            frequencyLabel: `Mensile (il ${dom}°)`,
            note: `${cb.percentage}% ${cb.destination === 'asset' ? 'Saveback investito' : 'Cashback accreditato'}`,
            daysRemaining: diffDays,
          });
        }
        mRunner.setMonth(mRunner.getMonth() + 1);
      }
    });

    // Sort movements chronologically
    movements.sort((a, b) => a.dateStr.localeCompare(b.dateStr));

    // Calculate totals and running projected cash balance
    let expectedIncomes = 0;
    let expectedExpenses = 0;
    let expectedPACs = 0;

    let runningBalance = cashAvailable;
    let minBal = cashAvailable;
    let minBalDate = '';

    movements.forEach((mv) => {
      if (mv.kind === 'income') {
        expectedIncomes += mv.amount;
        runningBalance += mv.amount;
      } else if (mv.kind === 'expense' || mv.kind === 'mortgage') {
        expectedExpenses += mv.amount;
        runningBalance -= mv.amount;
      } else {
        expectedPACs += mv.amount;
        runningBalance -= mv.amount;
      }
      mv.projectedBalanceAfter = runningBalance;
      if (runningBalance < minBal) {
        minBal = runningBalance;
        minBalDate = mv.dateStr;
      }
    });

    const endBalance = cashAvailable + expectedIncomes - expectedExpenses - expectedPACs;

    return {
      projectedEndBalance: endBalance,
      projectedRemainingRecurringIncomes: expectedIncomes,
      projectedRemainingRecurringExpenses: expectedExpenses,
      projectedRemainingPACs: expectedPACs,
      upcomingMovementsList: movements,
      minProjectedBalance: minBal,
      minProjectedBalanceDate: minBalDate,
    };
  }, [cashAvailable, recurringTransactions, pianiAccumulo, mortgages, assets, scadenziarioHorizon]);

  const {
    currentMonthExpenseTransactions,
    currentMonthIncomeTransactions,
    currentMonthIncomeTotal,
    currentMonthExpenseTotal
  } = useMemo(() => {
    const currentMonth: Transaction[] = [];
    const expenses: Transaction[] = [];
    const incomes: Transaction[] = [];
    let incomeSum = 0;
    let expenseSum = 0;

    for (let i = 0; i < transactions.length; i++) {
      const tx = transactions[i];
      if (tx.date.startsWith(currentMonthStr)) {
        currentMonth.push(tx);
        const isTransfer = isTransferCategory(tx.category, tx.subcategory);
        if (tx.kind === 'expense') {
          if (!isTransfer) {
            expenses.push(tx);
            expenseSum += Math.abs(tx.amount);
          }
        } else if (tx.kind === 'income') {
          if (!isTransfer) {
            incomes.push(tx);
            incomeSum += tx.amount;
          }
        }
      }
    }

    return {
      currentMonthExpenseTransactions: expenses,
      currentMonthIncomeTransactions: incomes,
      currentMonthIncomeTotal: incomeSum,
      currentMonthExpenseTotal: expenseSum,
    };
  }, [transactions, currentMonthStr]);

  const currentMonthUpcomingRecurringExpenses = useMemo(() => {
    const today = new Date();
    const currentYear = today.getFullYear();
    const currentMonth = today.getMonth(); // 0-11
    const currentDay = today.getDate(); // 1-31
    const lastDateOfMonth = new Date(currentYear, currentMonth + 1, 0);
    const daysInMonth = lastDateOfMonth.getDate();
    const todayStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const lastDateStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

    const expected: { category: string; subcategory: string; amount: number }[] = [];

    recurringTransactions.forEach((tx) => {
      if (!tx.isActive || tx.kind !== 'expense' || isTransferCategory(tx.category, tx.subcategory)) return;

      if (tx.frequency === 'monthly') {
        const dom = tx.dayOfMonth || 1;
        if (dom >= currentDay && dom <= daysInMonth) {
          expected.push({
            category: tx.category,
            subcategory: tx.subcategory,
            amount: tx.amount
          });
        }
      } else if (tx.frequency === 'weekly') {
        const targetDow = tx.dayOfWeek !== undefined ? tx.dayOfWeek : 1;
        const runner = new Date(currentYear, currentMonth, currentDay);
        while (runner <= lastDateOfMonth) {
          if (runner.getDay() === targetDow) {
            expected.push({
              category: tx.category,
              subcategory: tx.subcategory,
              amount: tx.amount
            });
          }
          runner.setDate(runner.getDate() + 1);
        }
      } else if (tx.frequency === 'custom_days') {
        const interval = tx.intervalDays || 30;
        const start = new Date(tx.startDate + 'T12:00:00');
        if (!isNaN(start.getTime())) {
          const runner = new Date(start.getTime());
          const intervalMs = interval * 24 * 60 * 60 * 1000;
          const startOfToday = new Date(currentYear, currentMonth, currentDay);
          while (runner <= lastDateOfMonth) {
            if (runner >= startOfToday) {
              expected.push({
                category: tx.category,
                subcategory: tx.subcategory,
                amount: tx.amount
              });
            }
            runner.setTime(runner.getTime() + intervalMs);
          }
        }
      }
    });

    // Rate mutuo in scadenza nel mese corrente
    mortgages.forEach((m) => {
      if (!m.isActive) return;
      const sim = simulateMortgageTimeline(mortgageToTimelineInput(m));
      sim.rows.forEach((row) => {
        if (row.date >= todayStr && row.date <= lastDateStr) {
          expected.push({
            category: m.category,
            subcategory: m.subcategory,
            amount: row.payment,
          });
        }
      });
    });

    return expected;
  }, [recurringTransactions, mortgages]);

  const totalMonthIncome = useMemo(() => {
    return currentMonthIncomeTotal + projectedRemainingRecurringIncomes;
  }, [currentMonthIncomeTotal, projectedRemainingRecurringIncomes]);

  const budgetLimit = useMemo(() => {
    return budgetCategories.reduce((sum, category) => {
      const resolvedLimit = category.limitType === 'percentage'
        ? (totalMonthIncome * (category.limitPercent || 0)) / 100
        : category.limit;
      return sum + resolvedLimit;
    }, 0);
  }, [budgetCategories, totalMonthIncome]);

  const budgetSpent = useMemo(() => {
    return budgetCategories.reduce((sum, category) => {
      const categorySpent = currentMonthExpenseTransactions
        .filter((transaction) => transaction.category === category.name)
        .reduce((categorySum, transaction) => categorySum + Math.abs(transaction.amount), 0);

      const categoryExpected = currentMonthUpcomingRecurringExpenses
        .filter((tx) => tx.category === category.name)
        .reduce((sum, tx) => sum + tx.amount, 0);

      return sum + categorySpent + categoryExpected;
    }, 0);
  }, [budgetCategories, currentMonthExpenseTransactions, currentMonthUpcomingRecurringExpenses]);

  const budgetRemaining = useMemo(() => {
    return budgetLimit - budgetSpent;
  }, [budgetLimit, budgetSpent]);

  const budgetUsage = useMemo(() => {
    return budgetLimit > 0 ? Math.round((budgetSpent / budgetLimit) * 100) : 0;
  }, [budgetSpent, budgetLimit]);

  const assetMarketValue = useMemo(() => {
    return assets.reduce((sum, asset) => {
      const currentQty = getAssetCurrentQuantity(asset);
      const tickerClean = asset.ticker ? asset.ticker.toUpperCase() : '';
      const tData = tickerClean ? tickerData[tickerClean] : null;
      const price = tData && typeof tData.price === 'number' ? tData.price : asset.unitValue;
      return sum + currentQty * price;
    }, 0);
  }, [assets, assetTransactions, tickerData]);

  const currentNetWorth = cashAvailable + assetMarketValue;

  const monthlyExpensesAverage = useMemo(() => {
    const totalActiveExpenses = activeTransactionsForBalances
      .filter((tx) => tx.kind === 'expense' && !isTransferCategory(tx.category, tx.subcategory))
      .reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
    
    const startDate = new Date(openingDate);
    const endDate = new Date();
    let months = (endDate.getFullYear() - startDate.getFullYear()) * 12 + (endDate.getMonth() - startDate.getMonth());
    if (months <= 0) {
      months = 1;
    }
    
    return totalActiveExpenses / months;
  }, [activeTransactionsForBalances, openingDate]);

  const emergencyAutonomyMonths = useMemo(() => {
    const avgExpenses = monthlyExpensesAverage;
    if (avgExpenses <= 0) {
      return 12; // default fallback
    }
    const autonomy = (cashAvailable + assetMarketValue) / avgExpenses;
    return Math.max(0, parseFloat(autonomy.toFixed(1)));
  }, [cashAvailable, assetMarketValue, monthlyExpensesAverage]);

  const totalAssetsVal = useMemo(() => {
    const positiveLiquidity = reportAccountsBalances.reduce((sum, acc) => sum + Math.max(0, acc.liquidity), 0);
    return positiveLiquidity + assetMarketValue;
  }, [reportAccountsBalances, assetMarketValue]);

  const assetAllocationData = useMemo(() => {
    // Macro asset allocation: ETF azionari count as Azioni, ETF obbligazionari count as Obbligazioni
    const categories: Record<string, { value: number; color: string; label: string }> = {
      cash: { value: Math.max(0, cashAvailable), color: 'var(--chart-1)', label: 'Liquidità (Conti)' },
      azioni: { value: 0, color: 'var(--chart-2)', label: 'Azioni (incl. ETF Azionari)' },
      obbligazioni: { value: 0, color: 'var(--chart-3)', label: 'Obbligazioni (incl. ETF Obbligazionari)' },
      liquidita: { value: 0, color: 'var(--chart-4)', label: 'Liquidità (Titoli)' },
      fondo: { value: 0, color: 'var(--chart-5)', label: 'Fondi Comuni' },
      cripto: { value: 0, color: 'var(--chart-6)', label: 'Criptovalute' },
      proprieta_mobili: { value: 0, color: 'var(--chart-7)', label: 'Proprietà Mobili' },
      proprieta_immobili: { value: 0, color: 'var(--chart-8)', label: 'Proprietà Immobili' },
      altro: { value: 0, color: 'var(--chart-neutral)', label: 'Altro' },
    };

    assets.forEach((asset) => {
      const qty = getAssetCurrentQuantity(asset);
      const tickerClean = asset.ticker ? asset.ticker.toUpperCase() : '';
      const tData = tickerClean ? tickerData[tickerClean] : null;
      const price = tData && typeof tData.price === 'number' ? tData.price : asset.unitValue;
      const val = Math.max(0, qty) * price;

      if (val > 0) {
        if (isAssetEquityEtf(asset)) {
          categories.azioni.value += val;
        } else if (isAssetBondEtf(asset)) {
          categories.obbligazioni.value += val;
        } else if (asset.kind === 'azioni') {
          categories.azioni.value += val;
        } else if (asset.kind === 'obbligazioni') {
          categories.obbligazioni.value += val;
        } else if (asset.kind === 'cripto') {
          categories.cripto.value += val;
        } else {
          const kind = asset.kind;
          if (categories[kind]) {
            categories[kind].value += val;
          } else {
            // Custom dynamic categories
            categories[kind] = { value: val, color: 'var(--chart-7)', label: formatAssetKindLabel(kind, asset.etfSubtype) };
          }
        }
      }
    });

    const list = Object.entries(categories)
      .map(([key, item]) => ({
        key,
        label: item.label,
        value: item.value,
        color: item.color,
      }))
      .filter((item) => item.value > 0);

    const total = list.reduce((sum, item) => sum + item.value, 0);

    return {
      list: list.map((item) => ({
        ...item,
        percentage: total > 0 ? (item.value / total) * 100 : 0,
      })),
      total,
    };
  }, [assets, assetTransactions, tickerData, cashAvailable]);

  const totalLiabilitiesVal = useMemo(() => {
    return reportAccountsBalances.reduce((sum, acc) => sum + Math.abs(Math.min(0, acc.liquidity)), 0);
  }, [reportAccountsBalances]);

  const assetPortfolioTrend: PortfolioPoint[] = useMemo(() => {
    const activeAssets = selectedAssetIdsForChart.length === 0 ? assets : assets.filter((a) => selectedAssetIdsForChart.includes(a.id));
    if (activeAssets.length === 0) {
      return [{ label: 'Inizio', value: 0 }];
    }

    const activeAssetIds = new Set(activeAssets.map((a) => a.id));
    const activeAssetTransactions = assetTransactions.filter((tx) => activeAssetIds.has(tx.assetId));

    const txDates = activeAssetTransactions.map((tx) => tx.date);
    const tickerDates: string[] = [];
    Object.entries(tickerData).forEach(([ticker, data]) => {
      const hasActiveAssetWithTicker = activeAssets.some((a) => a.ticker && a.ticker.toUpperCase() === ticker.toUpperCase());
      if (hasActiveAssetWithTicker && data.history) {
        data.history.forEach((h) => tickerDates.push(h.date));
      }
    });

    const todayIso = getTodayIso();
    const allDatesSet = new Set<string>([...txDates, ...tickerDates, todayIso]);

    let earliestAvailableDate = todayIso;
    if (txDates.length > 0) {
      earliestAvailableDate = txDates.reduce((min, d) => d < min ? d : min);
    } else if (tickerDates.length > 0) {
      earliestAvailableDate = tickerDates.reduce((min, d) => d < min ? d : min);
    } else {
      const d = new Date();
      d.setFullYear(d.getFullYear() - 1);
      earliestAvailableDate = d.toISOString().split('T')[0];
    }

    const startFilter = assetRange.start || earliestAvailableDate;
    const endFilter = assetRange.end || todayIso;

    let dates = Array.from(allDatesSet)
      .filter((d) => d >= startFilter && d <= endFilter)
      .sort();

    if (dates.length === 0) {
      dates = [startFilter, endFilter].sort();
    }
    if (dates.length === 1) {
      const dObj = new Date(`${dates[0]}T12:00:00`);
      dObj.setDate(dObj.getDate() - 30);
      dates = [dObj.toISOString().split('T')[0], dates[0]].sort();
    }

    let sampledDates = dates;
    if (dates.length > 70) {
      const step = Math.ceil(dates.length / 60);
      const criticalSet = new Set([...txDates, dates[0], dates[dates.length - 1]]);
      sampledDates = dates.filter((d, idx) => idx % step === 0 || criticalSet.has(d) || idx === dates.length - 1);
      sampledDates = Array.from(new Set(sampledDates)).sort();
    }

    const getAssetQtyOnDate = (asset: Asset, d: string): number => {
      const assetTxs = assetTransactions.filter((tx) => tx.assetId === asset.id);
      if (assetTxs.length === 0) {
        return asset.quantity;
      }
      const priorTxs = assetTxs.filter((tx) => tx.date <= d);
      if (priorTxs.length === 0) return 0;
      return priorTxs.reduce((sum, tx) => tx.kind === 'buy' ? sum + tx.quantity : sum - tx.quantity, 0);
    };

    const getAssetPriceOnDate = (asset: Asset, d: string): number => {
      if (asset.ticker) {
        return getHistoricalTickerPrice(asset.ticker, d, asset.unitValue);
      }
      const assetTxs = assetTransactions
        .filter((tx) => tx.assetId === asset.id && tx.date <= d)
        .sort((a, b) => a.date.localeCompare(b.date));
      if (assetTxs.length > 0) {
        return assetTxs[assetTxs.length - 1].unitValue;
      }
      return asset.unitValue;
    };

    const points: PortfolioPoint[] = [];

    if (portfolioChartMode === 'total') {
      // MODALITÀ CON TRANSAZIONI (Valore Totale di Portafoglio in €)
      // Varia sia sulla base delle transazioni (quantità cambiano ad ogni acquisto/vendita),
      // sia sulla base dell'andamento delle quotazioni giornaliere
      sampledDates.forEach((date) => {
        let dateTotal = 0;
        activeAssets.forEach((asset) => {
          const qty = getAssetQtyOnDate(asset, date);
          const price = getAssetPriceOnDate(asset, date);
          dateTotal += Math.max(0, qty) * price;
        });

        points.push({
          label: formatPortfolioLabel(new Date(`${date}T12:00:00`).getTime()),
          value: Math.round(dateTotal * 100) / 100,
        });
      });

      let activeMarketValue = 0;
      activeAssets.forEach((asset) => {
        const currentQty = getAssetCurrentQuantity(asset);
        const tickerClean = asset.ticker ? asset.ticker.toUpperCase() : '';
        const tData = tickerClean ? tickerData[tickerClean] : null;
        const price = tData && typeof tData.price === 'number' ? tData.price : asset.unitValue;
        activeMarketValue += Math.max(0, currentQty) * price;
      });

      if (points.length > 0 && points[points.length - 1].label !== 'Oggi' && todayIso >= startFilter && todayIso <= endFilter) {
        points.push({
          label: 'Oggi',
          value: Math.round(activeMarketValue * 100) / 100,
        });
      }
    } else {
      // MODALITÀ SENZA TRANSAZIONI (Rendimento Quotazioni % - Time-Weighted Return)
      // Elimina completamente l'effetto distorsivo di versamenti/prelievi e acquisti/vendite:
      // ad ogni passaggio, il rendimento misura esclusivamente la variazione delle quotazioni dei titoli detenuti!
      let cumCompound = 1.0;
      points.push({
        label: formatPortfolioLabel(new Date(`${sampledDates[0]}T12:00:00`).getTime()),
        value: 0.0,
      });

      for (let i = 1; i < sampledDates.length; i++) {
        const prevDate = sampledDates[i - 1];
        const currDate = sampledDates[i];

        let prevValAtPrevPrices = 0;
        let prevValAtCurrPrices = 0;
        let purePriceSumPrev = 0;
        let purePriceSumCurr = 0;

        activeAssets.forEach((asset) => {
          const qtyPrev = getAssetQtyOnDate(asset, prevDate);
          const pricePrev = getAssetPriceOnDate(asset, prevDate);
          const priceCurr = getAssetPriceOnDate(asset, currDate);

          if (qtyPrev > 0) {
            prevValAtPrevPrices += qtyPrev * pricePrev;
            prevValAtCurrPrices += qtyPrev * priceCurr;
          }
          if (pricePrev > 0) {
            purePriceSumPrev += pricePrev;
            purePriceSumCurr += priceCurr;
          }
        });

        let stepReturn = 0;
        if (prevValAtPrevPrices > 0) {
          // Rendimento ponderato sui titoli detenuti prima del nuovo giorno (immune da depositi a currDate)
          stepReturn = (prevValAtCurrPrices - prevValAtPrevPrices) / prevValAtPrevPrices;
        } else if (purePriceSumPrev > 0) {
          // Fallback quotazioni pure se non ci sono ancora quote prima di tale data
          stepReturn = (purePriceSumCurr - purePriceSumPrev) / purePriceSumPrev;
        }

        cumCompound *= (1 + stepReturn);
        const cumPercent = (cumCompound - 1) * 100;

        points.push({
          label: formatPortfolioLabel(new Date(`${currDate}T12:00:00`).getTime()),
          value: Math.round(cumPercent * 100) / 100,
        });
      }
    }

    return points;
  }, [assets, assetTransactions, tickerData, getHistoricalTickerPrice, selectedAssetIdsForChart, assetRange, portfolioChartMode]);

  const assetTrendMax = useMemo(() => {
    if (assetPortfolioTrend.length === 0) return 1;
    const maxVal = Math.max(...assetPortfolioTrend.map((point) => point.value));
    if (portfolioChartMode === 'no-transactions') {
      const minVal = Math.min(...assetPortfolioTrend.map((point) => point.value));
      return maxVal === minVal ? maxVal + 2 : maxVal;
    }
    return Math.max(maxVal, 1);
  }, [assetPortfolioTrend, portfolioChartMode]);

  const assetTrendMin = useMemo(() => {
    if (assetPortfolioTrend.length === 0) return 0;
    const minVal = Math.min(...assetPortfolioTrend.map((point) => point.value));
    if (portfolioChartMode === 'no-transactions') {
      const maxVal = Math.max(...assetPortfolioTrend.map((point) => point.value));
      return maxVal === minVal ? minVal - 2 : minVal;
    }
    return Math.min(minVal, 0);
  }, [assetPortfolioTrend, portfolioChartMode]);

  const processedAssets = useMemo(() => {
    let result = [...assets];

    // Search filter
    if (assetSearch.trim()) {
      const query = assetSearch.toLowerCase();
      result = result.filter(
        (a) =>
          a.name.toLowerCase().includes(query) ||
          (a.ticker && a.ticker.toLowerCase().includes(query))
      );
    }

    // Category filter
    if (assetFilterCategory) {
      if (assetFilterCategory === 'azioni_all') {
        result = result.filter((a) => a.kind === 'azioni' || isAssetEquityEtf(a));
      } else if (assetFilterCategory === 'obbligazioni_all') {
        result = result.filter((a) => a.kind === 'obbligazioni' || isAssetBondEtf(a));
      } else if (assetFilterCategory === 'etf_azionario') {
        result = result.filter((a) => isAssetEquityEtf(a));
      } else if (assetFilterCategory === 'etf_obbligazionario') {
        result = result.filter((a) => isAssetBondEtf(a));
      } else {
        result = result.filter((a) => a.kind === assetFilterCategory);
      }
    }

    // Institution filter
    if (assetFilterInstitution) {
      result = result.filter((a) => a.institution === assetFilterInstitution);
    }

    // Sort
    result.sort((a, b) => {
      let valA: any = 0;
      let valB: any = 0;

      if (assetSortBy === 'name') {
        valA = a.name.toLowerCase();
        valB = b.name.toLowerCase();
      } else if (assetSortBy === 'qty') {
        valA = getAssetCurrentQuantity(a);
        valB = getAssetCurrentQuantity(b);
      } else if (assetSortBy === 'unitValue') {
        const tickerCleanA = a.ticker ? a.ticker.toUpperCase() : '';
        const tDataA = tickerCleanA ? tickerData[tickerCleanA] : null;
        valA = tDataA && typeof tDataA.price === 'number' ? tDataA.price : a.unitValue;

        const tickerCleanB = b.ticker ? b.ticker.toUpperCase() : '';
        const tDataB = tickerCleanB ? tickerData[tickerCleanB] : null;
        valB = tDataB && typeof tDataB.price === 'number' ? tDataB.price : b.unitValue;
      } else if (assetSortBy === 'roi') {
        const qtyA = getAssetCurrentQuantity(a);
        const tickerCleanA = a.ticker ? a.ticker.toUpperCase() : '';
        const tDataA = tickerCleanA ? tickerData[tickerCleanA] : null;
        const priceA = tDataA && typeof tDataA.price === 'number' ? tDataA.price : a.unitValue;
        valA = computeAssetPerformance(a, assetTransactions, priceA, qtyA).roiPercent;

        const qtyB = getAssetCurrentQuantity(b);
        const tickerCleanB = b.ticker ? b.ticker.toUpperCase() : '';
        const tDataB = tickerCleanB ? tickerData[tickerCleanB] : null;
        const priceB = tDataB && typeof tDataB.price === 'number' ? tDataB.price : b.unitValue;
        valB = computeAssetPerformance(b, assetTransactions, priceB, qtyB).roiPercent;
      } else if (assetSortBy === 'pmc') {
        const qtyA = getAssetCurrentQuantity(a);
        const tickerCleanA = a.ticker ? a.ticker.toUpperCase() : '';
        const tDataA = tickerCleanA ? tickerData[tickerCleanA] : null;
        const priceA = tDataA && typeof tDataA.price === 'number' ? tDataA.price : a.unitValue;
        valA = computeAssetPerformance(a, assetTransactions, priceA, qtyA).pmc;

        const qtyB = getAssetCurrentQuantity(b);
        const tickerCleanB = b.ticker ? b.ticker.toUpperCase() : '';
        const tDataB = tickerCleanB ? tickerData[tickerCleanB] : null;
        const priceB = tDataB && typeof tDataB.price === 'number' ? tDataB.price : b.unitValue;
        valB = computeAssetPerformance(b, assetTransactions, priceB, qtyB).pmc;
      } else {
        // 'value' (total value) is default
        const qtyA = getAssetCurrentQuantity(a);
        const tickerCleanA = a.ticker ? a.ticker.toUpperCase() : '';
        const tDataA = tickerCleanA ? tickerData[tickerCleanA] : null;
        const priceA = tDataA && typeof tDataA.price === 'number' ? tDataA.price : a.unitValue;
        valA = qtyA * priceA;

        const qtyB = getAssetCurrentQuantity(b);
        const tickerCleanB = b.ticker ? b.ticker.toUpperCase() : '';
        const tDataB = tickerCleanB ? tickerData[tickerCleanB] : null;
        const priceB = tDataB && typeof tDataB.price === 'number' ? tDataB.price : b.unitValue;
        valB = qtyB * priceB;
      }

      if (valA < valB) return assetSortOrder === 'asc' ? -1 : 1;
      if (valA > valB) return assetSortOrder === 'asc' ? 1 : -1;
      return 0;
    });

    return result;
  }, [assets, assetSearch, assetFilterCategory, assetFilterInstitution, assetSortBy, assetSortOrder, tickerData, assetTransactions]);

  const uniqueAssetKinds = useMemo(() => {
    return Array.from(new Set(assets.map((a) => a.kind))).sort();
  }, [assets]);

  const uniqueAssetInstitutions = useMemo(() => {
    return Array.from(new Set(assets.map((a) => a.institution))).sort();
  }, [assets]);

  const setAssetPresetRange = (preset: 'questo-mese' | 'mese-scorso' | 'quest-anno' | 'ultimi-3-mesi' | 'tutto') => {
    const today = new Date();
    let start = '';
    let end = '';

    switch (preset) {
      case 'questo-mese': {
        start = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().slice(0, 10);
        end = new Date(today.getFullYear(), today.getMonth() + 1, 0).toISOString().slice(0, 10);
        break;
      }
      case 'mese-scorso': {
        start = new Date(today.getFullYear(), today.getMonth() - 1, 1).toISOString().slice(0, 10);
        end = new Date(today.getFullYear(), today.getMonth(), 0).toISOString().slice(0, 10);
        break;
      }
      case 'quest-anno': {
        start = `${today.getFullYear()}-01-01`;
        end = `${today.getFullYear()}-12-31`;
        break;
      }
      case 'ultimi-3-mesi': {
        start = new Date(today.getFullYear(), today.getMonth() - 2, 1).toISOString().slice(0, 10);
        end = today.toISOString().slice(0, 10);
        break;
      }
      case 'tutto': {
        start = '';
        end = '';
        break;
      }
    }

    setAssetRange({ start, end });
  };

  const handleDeleteAssetDirect = (assetId: string) => {
    const targetAsset = assets.find((a) => a.id === assetId);
    if (!targetAsset) return;
    const relatedCount = assetTransactions.filter((tx) => tx.assetId === assetId).length;

    askConfirmation({
      title: 'Elimina Asset / Investimento',
      subtitle: targetAsset.name,
      message: `Sei sicuro di voler eliminare l'asset "${targetAsset.name}"? L'operazione cancellerà la posizione dal portafoglio e rimuoverà ${relatedCount} movimenti storici collegati.`,
      itemDetails: [
        { label: 'Asset', value: targetAsset.name },
        { label: 'Tipologia', value: formatAssetKindLabel(targetAsset.kind) },
        { label: 'Istituto', value: targetAsset.institution },
        { label: 'Operazioni collegate', value: `${relatedCount}` },
      ],
      confirmLabel: 'Elimina asset',
      onConfirm: () => {
        setAssets((currentAssets) => currentAssets.filter((a) => a.id !== assetId));
        setAssetTransactions((prev) => prev.filter((tx) => tx.assetId !== assetId));
        if (selectedAssetIdForDetails === assetId) {
          setSelectedAssetIdForDetails(null);
        }
        setStatusMessage(`Asset eliminato: ${targetAsset.name}.`);
      },
    });
  };

  const categoryOptions = Array.from(
    new Set([
      ...budgetCategories.map((category) => category.name),
      'Trasferimento',
      'Spesa alimentare',
      'Trasporti',
      'Ristoranti',
      'Casa',
      'Utenze',
      'Salute',
      'Tempo libero',
      'Shopping',
      'Altro',
    ])
  ).sort((a, b) => a.localeCompare(b, 'it', { sensitivity: 'base' }));

  const subcategoryOptions = Array.from(
    new Set([
      ...budgetCategories.flatMap((category) => category.subcategories.map((subcategory) => subcategory.name)),
      'Giroconto',
      'Versamento',
      'Prelievo',
      'Investimento',
      'Conto Deposito',
    ]),
  ).sort((a, b) => a.localeCompare(b, 'it', { sensitivity: 'base' }));

  // Conti selezionabili nei moduli: quelli del registro non archiviati.
  const accountOptions = useMemo(() => {
    const names = accounts.filter((account) => !account.archived).map((account) => account.name);
    if (names.length === 0) {
      names.push('Conto principale');
    }
    return names.sort((a, b) => a.localeCompare(b, 'it', { sensitivity: 'base' }));
  }, [accounts]);

  const categoryRows = useMemo(() => {
    return budgetCategories.map((category) => {
      const resolvedLimit = category.limitType === 'percentage'
        ? (totalMonthIncome * (category.limitPercent || 0)) / 100
        : category.limit;

      const actualSpent = currentMonthExpenseTransactions
        .filter((transaction) => transaction.category === category.name)
        .reduce((sum, transaction) => sum + Math.abs(transaction.amount), 0);

      const expectedSpent = currentMonthUpcomingRecurringExpenses
        .filter((tx) => tx.category === category.name)
        .reduce((sum, tx) => sum + tx.amount, 0);

      const totalProjectedSpent = actualSpent + expectedSpent;
      const remaining = resolvedLimit - totalProjectedSpent;
      const ratio = resolvedLimit > 0 ? Math.min((totalProjectedSpent / resolvedLimit) * 100, 100) : 0;

      const subcategories = category.subcategories.map((subcategory) => {
        const resolvedSubLimit = subcategory.limitType === 'percentage'
          ? (totalMonthIncome * (subcategory.limitPercent || 0)) / 100
          : subcategory.limit;

        const subcategoryActualSpent = currentMonthExpenseTransactions
          .filter((transaction) => transaction.category === category.name && transaction.subcategory === subcategory.name)
          .reduce((sum, transaction) => sum + Math.abs(transaction.amount), 0);

        const subcategoryExpectedSpent = currentMonthUpcomingRecurringExpenses
          .filter((tx) => tx.category === category.name && tx.subcategory === subcategory.name)
          .reduce((sum, tx) => sum + tx.amount, 0);

        const subcategoryTotalProjected = subcategoryActualSpent + subcategoryExpectedSpent;
        const subcategoryRemaining = resolvedSubLimit - subcategoryTotalProjected;
        const subcategoryRatio = resolvedSubLimit > 0 ? Math.min((subcategoryTotalProjected / resolvedSubLimit) * 100, 100) : 0;

        return {
          ...subcategory,
          limit: resolvedSubLimit,
          actualSpent: subcategoryActualSpent,
          expectedSpent: subcategoryExpectedSpent,
          spent: subcategoryTotalProjected,
          remaining: subcategoryRemaining,
          ratio: subcategoryRatio,
        };
      });

      return {
        ...category,
        limit: resolvedLimit,
        actualSpent,
        expectedSpent,
        spent: totalProjectedSpent,
        remaining,
        ratio,
        subcategories,
      };
    });
  }, [budgetCategories, currentMonthExpenseTransactions, currentMonthUpcomingRecurringExpenses, totalMonthIncome]);

  // Automated background evaluation for budget threshold alerts, recurring deadlines and periodic transaction reminders (macOS).
  // On macOS the window is only hidden when closed, so this keeps running in background:
  // every check is repeated periodically, not only when the data changes.
  useEffect(() => {
    const runAllChecks = () => {
      checkAndTriggerFinancialAlerts({
        categories: categoryRows.map((c) => ({
          name: c.name,
          budget: c.limit || 0,
          spent: c.actualSpent || 0,
        })),
        recurringTransactions: recurringTransactions.map((r) => ({
          id: r.id,
          merchant: r.merchant,
          amount: r.amount,
          account: r.account,
          startDate: r.startDate,
          frequency: r.frequency,
          dayOfMonth: r.dayOfMonth,
          isActive: r.isActive,
        })),
      }).catch((err) => {
        console.warn('Auto notification check warning:', err);
      });

      // Check periodic reminder to record/update transactions
      const latestTx = transactions.length > 0 ? transactions[0]?.date : undefined;
      checkTransactionReminder(latestTx).catch((err) => {
        console.warn('Transaction reminder check warning:', err);
      });

      // Check reimbursement due dates: overdue, due today and due within 7 days
      checkAndTriggerReimbursementAlerts({ items: reimbursementAlertItems }).catch((err) => {
        console.warn('Reimbursement alert check warning:', err);
      });
    };

    const timer = setTimeout(runAllChecks, 2500);
    // The checks de-duplicate themselves (one alert per day/month per item), so
    // running them every 15 minutes only catches the new day's deadlines.
    const intervalTimer = setInterval(runAllChecks, 15 * 60 * 1000);

    return () => {
      clearTimeout(timer);
      clearInterval(intervalTimer);
    };
  }, [categoryRows, recurringTransactions, transactions, reimbursementAlertItems]);

  const sortedCategoryRows = useMemo(() => {
    const rows = [...categoryRows];
    rows.sort((a, b) => {
      let comp = 0;
      if (budgetSortCriteria === 'name') {
        comp = a.name.localeCompare(b.name, 'it', { sensitivity: 'base' });
      } else if (budgetSortCriteria === 'spent') {
        comp = a.spent - b.spent;
      } else if (budgetSortCriteria === 'limit') {
        comp = a.limit - b.limit;
      } else if (budgetSortCriteria === 'remaining') {
        comp = a.remaining - b.remaining;
      }
      return budgetSortOrder === 'asc' ? comp : -comp;
    });
    return rows;
  }, [categoryRows, budgetSortCriteria, budgetSortOrder]);

  const currentYear = new Date().getFullYear();

  const currentYearMonthlyData = useMemo(() => {
    const today = new Date();
    const currentYear = today.getFullYear();
    const currentMonthIndex = today.getMonth(); // 0-11
    
    const italianMonths = [
      'Gen', 'Feb', 'Mar', 'Apr', 'Mag', 'Giu',
      'Lug', 'Ago', 'Set', 'Ott', 'Nov', 'Dic'
    ];

    // Solamente i mesi trascorsi e quello in corso
    const monthsToShow = italianMonths.slice(0, currentMonthIndex + 1);

    return monthsToShow.map((label, index) => {
      const prefix = `${currentYear}-${String(index + 1).padStart(2, '0')}`;
      const monthTx = transactions.filter((tx) => tx.date.startsWith(prefix));

      const expenses = monthTx
        .filter((tx) => tx.kind === 'expense' && !isTransferCategory(tx.category, tx.subcategory))
        .reduce((sum, tx) => sum + Math.abs(tx.amount), 0);

      const income = monthTx
        .filter((tx) => tx.kind === 'income' && !isTransferCategory(tx.category, tx.subcategory))
        .reduce((sum, tx) => sum + Math.abs(tx.amount), 0);

      return {
        label,
        expenses,
        income,
      };
    });
  }, [transactions]);

  const currentMonthSavings = useMemo(() => {
    const incomes = currentMonthIncomeTransactions.reduce((sum, tx) => sum + tx.amount, 0);
    const expenses = currentMonthExpenseTransactions.reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
    return incomes - expenses;
  }, [currentMonthIncomeTransactions, currentMonthExpenseTransactions]);

  const previousMonthNetFlow = useMemo(() => {
    const today = new Date();
    const prevMonthDate = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const prevYear = prevMonthDate.getFullYear();
    const prevMonth = prevMonthDate.getMonth(); // 0-11
    
    const prevYearStr = String(prevYear);
    const prevMonthStr = String(prevMonth + 1).padStart(2, '0');
    const yearMonthPrefix = `${prevYearStr}-${prevMonthStr}`;
    
    const prevMonthTxs = transactions.filter(
      (tx) => tx.date.startsWith(yearMonthPrefix) && tx.date >= openingDate
    );
    const incomes = prevMonthTxs
      .filter((tx) => tx.kind === 'income' && !isTransferCategory(tx.category, tx.subcategory))
      .reduce((sum, tx) => sum + tx.amount, 0);
    const expenses = prevMonthTxs
      .filter((tx) => tx.kind === 'expense' && !isTransferCategory(tx.category, tx.subcategory))
      .reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
    return incomes - expenses;
  }, [transactions, openingDate]);

  const dashboardCards = [
    {
      label: 'Liquidità disponibile',
      value: formatEuro(cashAvailable),
      delta: `Flusso netto: ${formatSignedEuro(netFlow)} rispetto alla base iniziale`,
    },
    {
      label: 'Saldo previsto a fine mese',
      value: formatEuro(projectedEndBalance),
      delta: 'Stima costruita su uscite ricorrenti e movimenti attesi',
    },
    {
      label: 'Risparmio del mese',
      value: formatEuro(currentMonthSavings),
      delta: `Mese prec: ${formatSignedEuro(previousMonthNetFlow)}`,
      subValue: (
        <span style={{ fontSize: '0.73rem', color: 'var(--muted)' }}>
          Differenza: <strong style={{ color: currentMonthSavings - previousMonthNetFlow >= 0 ? 'var(--success)' : 'var(--danger)' }}>{formatSignedEuro(currentMonthSavings - previousMonthNetFlow)}</strong>
        </span>
      ),
    },
    {
      label: 'Patrimonio netto',
      value: formatEuro(currentNetWorth),
      delta: 'Aggiornato in base al flusso netto corrente e al portafoglio asset',
    },
  ];

  const reportExpenseTotal = reportExpenseTransactions.reduce((sum, transaction) => sum + Math.abs(transaction.amount), 0);
  const reportIncomeTotal = reportIncomeTransactions.reduce((sum, transaction) => sum + transaction.amount, 0);
  const reportNetFlow = reportIncomeTotal - reportExpenseTotal;

  // Trend di spesa a 6 mesi: usato dal grafico MoM in Panoramica e in Report & Patrimonio
  const dashboardMonthlyTrend = useMonthlyTrend(transactions);

  useEffect(() => {
    setSelectedTransactionIds((currentSelected) =>
      currentSelected.filter((id) => transactions.some((transaction) => transaction.id === id)),
    );
  }, [transactions]);

  const handleAddRecurringTransaction = (e: FormEvent) => {
    e.preventDefault();
    const amountVal = roundMoney(parseAmountInput(recurringDraft.amount));
    if (isNaN(amountVal) || amountVal <= 0) {
      setStatusMessage('Inserisci un importo valido maggiore di zero.');
      return;
    }
    if (!recurringDraft.merchant.trim()) {
      setStatusMessage('Inserisci un nome o esercente.');
      return;
    }

    if (editingRecurringId) {
      setRecurringTransactions((prev) =>
        prev.map((tx) =>
          tx.id === editingRecurringId
            ? {
                ...tx,
                merchant: recurringDraft.merchant.trim(),
                amount: amountVal,
                kind: recurringDraft.kind,
                category: recurringDraft.category || (recurringDraft.kind === 'income' ? 'Entrate' : 'Altro'),
                subcategory: recurringDraft.subcategory.trim(),
                account: recurringDraft.account.trim() || 'Conto principale',
                frequency: recurringDraft.frequency,
                dayOfMonth: recurringDraft.frequency === 'monthly' ? parseAmountInput(recurringDraft.dayOfMonth) : undefined,
                dayOfWeek: recurringDraft.frequency === 'weekly' ? parseAmountInput(recurringDraft.dayOfWeek) : undefined,
                intervalDays: recurringDraft.frequency === 'custom_days' ? parseAmountInput(recurringDraft.intervalDays) : undefined,
                startDate: recurringDraft.startDate || getTodayIso(),
                note: recurringDraft.note.trim(),
                autoPost: recurringDraft.autoPost,
              }
            : tx
        )
      );
      setEditingRecurringId(null);
      setRecurringDraft({
        merchant: '',
        amount: '',
        kind: 'expense',
        category: '',
        subcategory: '',
        account: '',
        frequency: 'monthly',
        dayOfMonth: '1',
        dayOfWeek: '1',
        intervalDays: '15',
        startDate: getTodayIso(),
        note: '',
        autoPost: false,
      });
      setStatusMessage('Transazione ricorrente aggiornata con successo!');
    } else {
      const newRec: RecurringTransaction = {
        id: `recurring-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        merchant: recurringDraft.merchant.trim(),
        amount: amountVal,
        kind: recurringDraft.kind,
        category: recurringDraft.category || (recurringDraft.kind === 'income' ? 'Entrate' : 'Altro'),
        subcategory: recurringDraft.subcategory.trim(),
        account: recurringDraft.account.trim() || 'Conto principale',
        frequency: recurringDraft.frequency,
        dayOfMonth: recurringDraft.frequency === 'monthly' ? parseAmountInput(recurringDraft.dayOfMonth) : undefined,
        dayOfWeek: recurringDraft.frequency === 'weekly' ? parseAmountInput(recurringDraft.dayOfWeek) : undefined,
        intervalDays: recurringDraft.frequency === 'custom_days' ? parseAmountInput(recurringDraft.intervalDays) : undefined,
        startDate: recurringDraft.startDate || getTodayIso(),
        note: recurringDraft.note.trim(),
        isActive: true,
        createdAt: Date.now(),
        autoPost: recurringDraft.autoPost,
      };

      setRecurringTransactions((prev) => [newRec, ...prev]);
      setRecurringDraft({
        merchant: '',
        amount: '',
        kind: 'expense',
        category: '',
        subcategory: '',
        account: '',
        frequency: 'monthly',
        dayOfMonth: '1',
        dayOfWeek: '1',
        intervalDays: '15',
        startDate: getTodayIso(),
        note: '',
        autoPost: false,
      });
      setStatusMessage(`Transazione ricorrente "${newRec.merchant}" creata con successo!`);
    }
  };

  const handleEditRecurringTransaction = (tx: RecurringTransaction) => {
    setEditingRecurringId(tx.id);
    setRecurringDraft({
      merchant: tx.merchant,
      amount: formatAmountInput(tx.amount),
      kind: tx.kind,
      category: tx.category,
      subcategory: tx.subcategory,
      account: tx.account,
      frequency: tx.frequency,
      dayOfMonth: String(tx.dayOfMonth || '1'),
      dayOfWeek: String(tx.dayOfWeek !== undefined ? tx.dayOfWeek : '1'),
      intervalDays: String(tx.intervalDays || '15'),
      startDate: tx.startDate,
      note: tx.note,
      autoPost: !!tx.autoPost,
    });
  };

  const handleCancelEditRecurringTransaction = () => {
    setEditingRecurringId(null);
    setRecurringDraft({
      merchant: '',
      amount: '',
      kind: 'expense',
      category: '',
      subcategory: '',
      account: '',
      frequency: 'monthly',
      dayOfMonth: '1',
      dayOfWeek: '1',
      intervalDays: '15',
      startDate: getTodayIso(),
      note: '',
      autoPost: false,
    });
  };

  const handleDeleteRecurringTransaction = (id: string) => {
    const target = recurringTransactions.find((tx) => tx.id === id);
    const merchant = target ? target.merchant : 'questa transazione ricorrente';

    askConfirmation({
      title: 'Elimina transazione ricorrente',
      subtitle: merchant,
      message: `Sei sicuro di voler eliminare la transazione ricorrente "${merchant}"? I movimenti futuri non verranno più generati o proiettati nelle scadenze.`,
      itemDetails: target ? [
        { label: 'Esercente / Voce', value: target.merchant },
        { label: 'Importo', value: formatEuro(target.amount) },
        { label: 'Frequenza', value: target.frequency },
        { label: 'Giorno addebito', value: `Giorno ${target.dayOfMonth}` },
      ] : undefined,
      confirmLabel: 'Elimina ricorrente',
      onConfirm: () => {
        if (editingRecurringId === id) {
          handleCancelEditRecurringTransaction();
        }
        setRecurringTransactions((prev) => prev.filter((tx) => tx.id !== id));
        setStatusMessage(`Transazione ricorrente "${merchant}" eliminata.`);
      },
    });
  };

  const handleToggleRecurringTransaction = (id: string) => {
    setRecurringTransactions((prev) =>
      prev.map((tx) => (tx.id === id ? { ...tx, isActive: !tx.isActive } : tx))
    );
    setStatusMessage('Stato transazione ricorrente modificato.');
  };

  const handleAddPAC = (e: FormEvent) => {
    e.preventDefault();
    const amountVal = roundMoney(parseAmountInput(pacDraft.amount));
    if (isNaN(amountVal) || amountVal <= 0) {
      setStatusMessage('Inserisci un importo PAC valido maggiore di zero.');
      return;
    }
    if (!pacDraft.name.trim()) {
      setStatusMessage('Inserisci un nome per il piano di accumulo.');
      return;
    }
    if (!pacDraft.assetId) {
      setStatusMessage('Seleziona un asset valido da associare al PAC.');
      return;
    }

    if (editingPacId) {
      setPianiAccumulo((prev) =>
        prev.map((p) =>
          p.id === editingPacId
            ? {
                ...p,
                name: pacDraft.name.trim(),
                assetId: pacDraft.assetId,
                amount: amountVal,
                dayOfMonth: parseAmountInput(pacDraft.dayOfMonth) || 1,
                startDate: pacDraft.startDate || getTodayIso(),
                account: pacDraft.account,
                category: pacDraft.category || 'Investimenti',
                subcategory: pacDraft.subcategory || 'PAC',
                autoPost: pacDraft.autoPost,
                createAssetTransaction: pacDraft.createAssetTransaction,
              }
            : p
        )
      );
      setEditingPacId(null);
      setPacDraft({
        name: '',
        assetId: '',
        amount: '',
        dayOfMonth: '1',
        startDate: getTodayIso(),
        account: '',
        category: 'Investimenti',
        subcategory: 'PAC',
        autoPost: true,
        createAssetTransaction: true,
      });
      setStatusMessage(`Piano di accumulo (PAC) aggiornato con successo!`);
    } else {
      const newPac: PAC = {
        id: `pac-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        name: pacDraft.name.trim(),
        assetId: pacDraft.assetId,
        amount: amountVal,
        dayOfMonth: parseAmountInput(pacDraft.dayOfMonth) || 1,
        startDate: pacDraft.startDate || getTodayIso(),
        isActive: true,
        createdAt: Date.now(),
        account: pacDraft.account,
        category: pacDraft.category || 'Investimenti',
        subcategory: pacDraft.subcategory || 'PAC',
        autoPost: pacDraft.autoPost !== false,
        createAssetTransaction: pacDraft.createAssetTransaction !== false,
      };

      setPianiAccumulo((prev) => [newPac, ...prev]);
      setPacDraft({
        name: '',
        assetId: '',
        amount: '',
        dayOfMonth: '1',
        startDate: getTodayIso(),
        account: '',
        category: 'Investimenti',
        subcategory: 'PAC',
        autoPost: true,
        createAssetTransaction: true,
      });
      setStatusMessage(`Piano di accumulo (PAC) "${newPac.name}" programmato con successo!`);
    }
  };

  const handleEditPAC = (pac: PAC) => {
    setEditingPacId(pac.id);
    setPacDraft({
      name: pac.name,
      assetId: pac.assetId,
      amount: formatAmountInput(pac.amount),
      dayOfMonth: String(pac.dayOfMonth),
      startDate: pac.startDate,
      account: pac.account || '',
      category: pac.category || 'Investimenti',
      subcategory: pac.subcategory || 'PAC',
      autoPost: pac.autoPost !== false,
      createAssetTransaction: pac.createAssetTransaction !== false,
    });
  };

  const handleCancelEditPAC = () => {
    setEditingPacId(null);
    setPacDraft({
      name: '',
      assetId: '',
      amount: '',
      dayOfMonth: '1',
      startDate: getTodayIso(),
      account: '',
      category: 'Investimenti',
      subcategory: 'PAC',
      autoPost: true,
      createAssetTransaction: true,
    });
  };

  const handleDeletePAC = (id: string) => {
    const target = pianiAccumulo.find((p) => p.id === id);
    const pacName = target ? target.name : 'questo piano di accumulo';

    askConfirmation({
      title: 'Elimina Piano di Accumulo (PAC)',
      subtitle: pacName,
      message: `Sei sicuro di voler eliminare il piano di accumulo "${pacName}"? I versamenti futuri programmati non verranno più eseguiti.`,
      itemDetails: target ? [
        { label: 'Nome PAC', value: target.name },
        { label: 'Rata periodica', value: formatEuro(target.amount) },
        { label: 'Giorno addebito', value: `Giorno ${target.dayOfMonth}` },
      ] : undefined,
      confirmLabel: 'Elimina PAC',
      onConfirm: () => {
        if (editingPacId === id) {
          handleCancelEditPAC();
        }
        setPianiAccumulo((prev) => prev.filter((p) => p.id !== id));
        setStatusMessage(`Piano di accumulo (PAC) "${pacName}" rimosso.`);
      },
    });
  };

  const handleTogglePAC = (id: string) => {
    setPianiAccumulo((prev) =>
      prev.map((p) => (p.id === id ? { ...p, isActive: !p.isActive } : p))
    );
    setStatusMessage('Stato piano di accumulo (PAC) modificato.');
  };

  const handleTogglePACAutoPost = (id: string) => {
    setPianiAccumulo((prev) =>
      prev.map((p) => (p.id === id ? { ...p, autoPost: p.autoPost === false ? true : false } : p))
    );
    setStatusMessage('Impostazione inserimento automatico PAC aggiornata.');
  };

  const handlePostPACManual = (pac: PAC) => {
    const todayStr = getTodayIso();
    const targetAsset = assets.find((a) => a.id === pac.assetId);
    const debitAccount = pac.account || (targetAsset ? targetAsset.institution : '') || 'Conto principale';

    const newTx: Transaction = {
      id: createTransactionId(),
      createdAt: Date.now(),
      date: todayStr,
      merchant: `PAC: ${pac.name}`,
      category: pac.category || 'Investimenti',
      subcategory: pac.subcategory || 'PAC',
      account: debitAccount,
      amount: pac.amount,
      kind: 'expense',
      note: `Versamento manuale PAC (${pac.name}) su ${targetAsset ? targetAsset.name : 'Asset'}`,
    };

    const newAssetTxs: AssetTransaction[] = [];
    if (targetAsset && pac.createAssetTransaction !== false) {
      const unitPrice = targetAsset.unitValue > 0 ? targetAsset.unitValue : pac.amount;
      const qty = targetAsset.unitValue > 0 ? +(pac.amount / targetAsset.unitValue).toFixed(6) : 1;
      const newAssetTx: AssetTransaction = {
        id: createTransactionId(),
        assetId: targetAsset.id,
        date: todayStr,
        kind: 'buy',
        quantity: qty,
        unitValue: unitPrice,
        note: `Acquisto manuale PAC: ${pac.name}`,
        createdAt: Date.now(),
      };
      newAssetTxs.push(newAssetTx);
    }

    setTransactions((prev) => [newTx, ...prev]);
    if (newAssetTxs.length > 0) {
      setAssetTransactions((prev) => [...prev, ...newAssetTxs]);
    }
    setPianiAccumulo((prev) =>
      prev.map((p) => (p.id === pac.id ? { ...p, lastPostedDate: todayStr } : p))
    );
    setStatusMessage(`Rata PAC "${pac.name}" di ${formatEuro(pac.amount)} registrata per la data di oggi!`);
  };

  // === Mutui & Rinegoziazioni ===

  const handleAddMortgage = (e: FormEvent) => {
    e.preventDefault();
    const principalVal = parseAmountInput(mortgageDraft.principal);
    const yearsVal = parseAmountInput(mortgageDraft.years);
    const rateVal = parseAmountInput(mortgageDraft.annualRatePercent);
    const dayVal = parseAmountInput(mortgageDraft.installmentDay);

    if (!mortgageDraft.name.trim()) {
      setStatusMessage('Inserisci un nome per il mutuo.');
      return;
    }
    if (isNaN(principalVal) || principalVal <= 0) {
      setStatusMessage('Inserisci un capitale del mutuo valido maggiore di zero.');
      return;
    }
    if (isNaN(yearsVal) || yearsVal <= 0) {
      setStatusMessage('Inserisci una durata valida in anni.');
      return;
    }
    if (isNaN(rateVal) || rateVal < 0) {
      setStatusMessage('Inserisci un tasso di interesse annuo valido (0 o superiore).');
      return;
    }

    if (editingMortgageId) {
      setMortgages((prev) =>
        prev.map((m) =>
          m.id === editingMortgageId
            ? {
                ...m,
                name: mortgageDraft.name.trim(),
                bank: mortgageDraft.bank.trim(),
                principal: principalVal,
                startDate: mortgageDraft.startDate || getTodayIso(),
                years: yearsVal,
                annualRatePercent: rateVal,
                type: mortgageDraft.type,
                installmentDay: isNaN(dayVal) ? 1 : Math.min(31, Math.max(1, dayVal)),
                account: mortgageDraft.account,
                category: mortgageDraft.category || 'Casa',
                subcategory: mortgageDraft.subcategory.trim() || 'Rata mutuo',
                extraMonthlyPayment: Math.max(0, parseAmountInput(mortgageDraft.extraMonthlyPayment) || 0),
                initialCosts: Math.max(0, parseAmountInput(mortgageDraft.initialCosts) || 0),
                notes: mortgageDraft.notes.trim(),
                autoPost: mortgageDraft.autoPost,
              }
            : m
        )
      );
      setEditingMortgageId(null);
      setMortgageDraft(createEmptyMortgageDraft());
      setStatusMessage(`Mutuo "${mortgageDraft.name.trim()}" aggiornato con successo!`);
    } else {
      const newMortgage: Mortgage = {
        id: `mortgage-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        name: mortgageDraft.name.trim(),
        bank: mortgageDraft.bank.trim(),
        principal: principalVal,
        startDate: mortgageDraft.startDate || getTodayIso(),
        years: yearsVal,
        annualRatePercent: rateVal,
        type: mortgageDraft.type,
        installmentDay: isNaN(dayVal) ? 1 : Math.min(31, Math.max(1, dayVal)),
        account: mortgageDraft.account,
        category: mortgageDraft.category || 'Casa',
        subcategory: mortgageDraft.subcategory.trim() || 'Rata mutuo',
        extraMonthlyPayment: Math.max(0, parseAmountInput(mortgageDraft.extraMonthlyPayment) || 0),
        initialCosts: Math.max(0, parseAmountInput(mortgageDraft.initialCosts) || 0),
        notes: mortgageDraft.notes.trim(),
        isActive: true,
        autoPost: mortgageDraft.autoPost !== false,
        createdAt: Date.now(),
        renegotiations: [],
      };

      setMortgages((prev) => [newMortgage, ...prev]);
      setMortgageDraft(createEmptyMortgageDraft());
      setStatusMessage(`Mutuo "${newMortgage.name}" creato con successo! Le rate saranno proiettate nello scadenziario.`);
    }
  };

  const handleEditMortgage = (m: Mortgage) => {
    setEditingMortgageId(m.id);
    setRenegotiationForId(null);
    setMortgageDraft({
      name: m.name,
      bank: m.bank,
      principal: formatAmountInput(m.principal),
      startDate: m.startDate,
      years: String(m.years),
      annualRatePercent: formatAmountInput(m.annualRatePercent),
      type: m.type,
      installmentDay: String(m.installmentDay),
      account: m.account,
      category: m.category,
      subcategory: m.subcategory,
      extraMonthlyPayment: m.extraMonthlyPayment ? formatAmountInput(m.extraMonthlyPayment) : '',
      initialCosts: m.initialCosts ? formatAmountInput(m.initialCosts) : '',
      notes: m.notes,
      autoPost: m.autoPost !== false,
    });
  };

  const handleCancelEditMortgage = () => {
    setEditingMortgageId(null);
    setMortgageDraft(createEmptyMortgageDraft());
  };

  const handleDeleteMortgage = (id: string) => {
    const target = mortgages.find((m) => m.id === id);
    const mortgageName = target ? target.name : 'questo mutuo';

    askConfirmation({
      title: 'Elimina Mutuo',
      subtitle: mortgageName,
      message: `Sei sicuro di voler eliminare il mutuo "${mortgageName}"? Le rate future non verranno più proiettate né inserite automaticamente. Le transazioni già registrate non vengono modificate.`,
      itemDetails: target ? [
        { label: 'Nome mutuo', value: target.name },
        { label: 'Banca', value: target.bank || '—' },
        { label: 'Capitale iniziale', value: formatEuro(target.principal) },
        { label: 'Rinegoziazioni', value: String((target.renegotiations || []).length) },
      ] : undefined,
      confirmLabel: 'Elimina mutuo',
      onConfirm: () => {
        if (editingMortgageId === id) handleCancelEditMortgage();
        if (renegotiationForId === id) setRenegotiationForId(null);
        if (expandedMortgageId === id) setExpandedMortgageId(null);
        setMortgages((prev) => prev.filter((m) => m.id !== id));
        setStatusMessage(`Mutuo "${mortgageName}" eliminato.`);
      },
    });
  };

  const handleToggleMortgage = (id: string) => {
    setMortgages((prev) =>
      prev.map((m) => (m.id === id ? { ...m, isActive: !m.isActive } : m))
    );
    setStatusMessage('Stato del mutuo modificato (attivo/pausa).');
  };

  const handleToggleMortgageAutoPost = (id: string) => {
    setMortgages((prev) =>
      prev.map((m) => (m.id === id ? { ...m, autoPost: m.autoPost === false ? true : false } : m))
    );
    setStatusMessage('Inserimento automatico delle rate del mutuo aggiornato.');
  };

  const handlePostMortgageInstallmentManual = (m: Mortgage) => {
    const todayStr = getTodayIso();
    const sim = simulateMortgageTimeline(mortgageToTimelineInput(m));
    const nextRow = sim.rows.find((r) => r.date >= todayStr) || sim.rows[sim.rows.length - 1];

    if (!nextRow) {
      setStatusMessage(`Nessuna rata disponibile per il mutuo "${m.name}".`);
      return;
    }

    const newTx: Transaction = {
      id: createTransactionId(),
      createdAt: Date.now(),
      date: todayStr,
      merchant: `Rata Mutuo: ${m.name}`,
      category: m.category,
      subcategory: m.subcategory,
      account: m.account,
      amount: nextRow.payment,
      kind: 'expense',
      note: `Rata mutuo ${m.name} registrata manualmente — quota capitale ${formatEuro(nextRow.principal)}, interessi ${formatEuro(nextRow.interest)}${m.bank ? ` (${m.bank})` : ''}`,
    };

    setTransactions((prev) => [newTx, ...prev]);

    const isPaidOff = nextRow.remaining <= 0.005;
    setMortgages((prev) =>
      prev.map((mm) =>
        mm.id === m.id
          ? {
              ...mm,
              lastPostedDate: nextRow.date > (mm.lastPostedDate || '') ? nextRow.date : mm.lastPostedDate,
              isActive: isPaidOff ? false : mm.isActive,
            }
          : mm
      )
    );

    setStatusMessage(
      `Rata di ${formatEuro(nextRow.payment)} registrata per "${m.name}"${isPaidOff ? ' — mutuo estinto!' : '.'}`
    );
  };

  const handleStartRenegotiation = (m: Mortgage) => {
    const todayStr = getTodayIso();
    const sim = simulateMortgageTimeline(mortgageToTimelineInput(m));
    const futureRows = sim.rows.filter((r) => r.date >= todayStr);
    const remainingYearsEstimate = Math.max(1, Math.ceil(futureRows.length / 12));

    setRenegotiationDraft({
      date: todayStr,
      newAnnualRatePercent: String(sim.currentRatePercent),
      newRemainingYears: String(remainingYearsEstimate),
      costs: '',
      recordCosts: true,
      notes: '',
    });
    setRenegotiationForId(m.id);
    setEditingMortgageId(null);
    setExpandedMortgageId(m.id);
    setStatusMessage(`Rinegoziazione del mutuo "${m.name}": indica i nuovi termini nel modulo.`);
  };

  const handleApplyRenegotiation = (e: FormEvent) => {
    e.preventDefault();
    const target = mortgages.find((m) => m.id === renegotiationForId);
    if (!target) {
      setRenegotiationForId(null);
      return;
    }

    const rateVal = parseAmountInput(renegotiationDraft.newAnnualRatePercent);
    const yearsVal = parseAmountInput(renegotiationDraft.newRemainingYears);

    if (isNaN(rateVal) || rateVal < 0) {
      setStatusMessage('Inserisci un nuovo tasso annuo valido (0 o superiore).');
      return;
    }
    if (isNaN(yearsVal) || yearsVal <= 0) {
      setStatusMessage('Inserisci una nuova durata residua valida (almeno 1 anno).');
      return;
    }
    if (!renegotiationDraft.date || renegotiationDraft.date < target.startDate) {
      setStatusMessage('La data della rinegoziazione non può precedere l\'erogazione del mutuo.');
      return;
    }

    const costsVal = Math.max(0, parseAmountInput(renegotiationDraft.costs) || 0);

    const newRen: MortgageRenegotiation = {
      id: `reneg-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      date: renegotiationDraft.date,
      newAnnualRatePercent: rateVal,
      newRemainingYears: yearsVal,
      costs: costsVal,
      notes: renegotiationDraft.notes.trim(),
      createdAt: Date.now(),
    };

    setMortgages((prev) =>
      prev.map((m) =>
        m.id === target.id
          ? {
              ...m,
              renegotiations: [...(m.renegotiations || []), newRen].sort(
                (a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt
              ),
            }
          : m
      )
    );

    if (costsVal > 0 && renegotiationDraft.recordCosts) {
      const newTx: Transaction = {
        id: createTransactionId(),
        createdAt: Date.now(),
        date: newRen.date,
        merchant: `Rinegoziazione Mutuo: ${target.name}`,
        category: target.category,
        subcategory: 'Spese rinegoziazione',
        account: target.account,
        amount: costsVal,
        kind: 'expense',
        note: `Spese rinegoziazione mutuo ${target.name}${newRen.notes ? ` — ${newRen.notes}` : ''}`,
      };
      setTransactions((prev) => [newTx, ...prev]);
    }

    setRenegotiationForId(null);
    setRenegotiationDraft(createEmptyRenegotiationDraft());
    setExpandedMortgageId(target.id);
    setStatusMessage(
      `Rinegoziazione applicata a "${target.name}". Nuova rata ricalcolata sul capitale residuo.${costsVal > 0 && renegotiationDraft.recordCosts ? ' Spese registrate come transazione.' : ''}`
    );
  };

  const handleCancelRenegotiation = () => {
    setRenegotiationForId(null);
    setRenegotiationDraft(createEmptyRenegotiationDraft());
  };

  const handleDeleteRenegotiation = (mortgageId: string, renegId: string) => {
    const target = mortgages.find((m) => m.id === mortgageId);
    const reneg = target?.renegotiations?.find((r) => r.id === renegId);
    if (!target || !reneg) return;

    askConfirmation({
      title: 'Elimina Rinegoziazione',
      subtitle: target.name,
      message: `Rimuovere la rinegoziazione del ${formatDisplayDate(reneg.date)} dal mutuo "${target.name}"? Il piano di ammortamento tornerà a usare le condizioni precedenti da quella data.`,
      itemDetails: [
        { label: 'Data', value: formatDisplayDate(reneg.date) },
        { label: 'Nuovo tasso', value: `${formatNumber(reneg.newAnnualRatePercent, 2)}%` },
        { label: 'Nuova durata residua', value: `${reneg.newRemainingYears} anni` },
      ],
      confirmLabel: 'Elimina rinegoziazione',
      onConfirm: () => {
        setMortgages((prev) =>
          prev.map((m) =>
            m.id === mortgageId
              ? { ...m, renegotiations: (m.renegotiations || []).filter((r) => r.id !== renegId) }
              : m
          )
        );
        setStatusMessage('Rinegoziazione rimossa e piano ricalcolato.');
      },
    });
  };

  const handleAddCashbackRule = (ruleData: Omit<CashbackRule, 'id' | 'createdAt'>, newAsset?: NewAssetPayload) => {
    let finalAssetId = ruleData.assetId;
    if (newAsset) {
      const createdAssetId = createTransactionId();
      const createdAsset: Asset = {
        id: createdAssetId,
        name: newAsset.name.trim(),
        kind: newAsset.kind,
        institution: newAsset.institution.trim() || ruleData.account,
        quantity: 0,
        unitValue: parseAmountInput(newAsset.unitValue) || 1,
        note: 'Creato da regola Cashback / Saveback',
        createdAt: Date.now(),
        ticker: newAsset.ticker?.trim().toUpperCase(),
      };
      setAssets((prev) => [...prev, createdAsset]);
      finalAssetId = createdAssetId;
    }

    const newRule: CashbackRule = {
      ...ruleData,
      id: createTransactionId(),
      assetId: finalAssetId,
      createdAt: Date.now(),
    };
    setCashbackRules((prev) => [...prev, newRule]);
    setStatusMessage(`Regola cashback "${newRule.name}" salvata con successo!`);
  };

  const handleUpdateCashbackRule = (id: string, updates: Partial<CashbackRule>, newAsset?: NewAssetPayload) => {
    let finalAssetId = updates.assetId;
    if (newAsset) {
      const createdAssetId = createTransactionId();
      const createdAsset: Asset = {
        id: createdAssetId,
        name: newAsset.name.trim(),
        kind: newAsset.kind,
        institution: newAsset.institution.trim() || (updates.account || 'Conto'),
        quantity: 0,
        unitValue: parseAmountInput(newAsset.unitValue) || 1,
        note: 'Creato da regola Cashback / Saveback',
        createdAt: Date.now(),
        ticker: newAsset.ticker?.trim().toUpperCase(),
      };
      setAssets((prev) => [...prev, createdAsset]);
      finalAssetId = createdAssetId;
    }

    setCashbackRules((prev) =>
      prev.map((r) => (r.id === id ? { ...r, ...updates, ...(finalAssetId ? { assetId: finalAssetId } : {}) } : r))
    );
    setStatusMessage('Regola cashback aggiornata con successo.');
  };

  const handleDeleteCashbackRule = (id: string) => {
    setCashbackRules((prev) => prev.filter((r) => r.id !== id));
    setStatusMessage('Regola cashback rimossa.');
  };

  const handleToggleCashbackRule = (id: string) => {
    setCashbackRules((prev) =>
      prev.map((r) => (r.id === id ? { ...r, isActive: !r.isActive } : r))
    );
    setStatusMessage('Stato della regola cashback aggiornato.');
  };

  const handleExecuteCashback = (rule: CashbackRule, amount: number, qualifyingSpent: number) => {
    const todayStr = getTodayIso();
    const currentRule = cashbackRules.find((r) => r.id === rule.id) || rule;
    if (currentRule.lastInvestedDate && currentRule.lastInvestedDate.slice(0, 7) === todayStr.slice(0, 7)) {
      setStatusMessage(`Il cashback "${rule.name}" è già stato registrato questo mese (${formatDisplayDate(currentRule.lastInvestedDate)}).`);
      return;
    }
    const targetAsset = rule.destination === 'asset' && rule.assetId ? assets.find((a) => a.id === rule.assetId) : undefined;

    if (rule.destination === 'asset') {
      // 1. Accredit the cashback as an income on rule.account
      const incomeTx: Transaction = {
        id: createTransactionId(),
        createdAt: Date.now(),
        date: todayStr,
        merchant: `Cashback maturato: ${rule.name}`,
        category: 'Entrate',
        subcategory: 'Cashback',
        account: rule.account,
        amount: amount,
        kind: 'income',
        note: `Saveback maturato (${rule.percentage}% su spese di ${formatEuro(qualifyingSpent)}) su ${rule.account}`,
      };

      // 2. Invest it in target asset (creates an expense/investment from rule.account)
      const investTx: Transaction = {
        id: createTransactionId(),
        createdAt: Date.now() + 1,
        date: todayStr,
        merchant: `Investimento Saveback: ${targetAsset ? targetAsset.name : rule.name}`,
        category: 'Investimenti',
        subcategory: 'Saveback',
        account: rule.account,
        amount: amount,
        kind: 'expense',
        note: `Acquisto quote con Saveback ${rule.percentage}% in ${targetAsset ? targetAsset.name : 'Asset'}`,
      };

      // 3. Asset transaction (buy quote)
      if (targetAsset) {
        const unitPrice = targetAsset.unitValue > 0 ? targetAsset.unitValue : amount;
        const qty = targetAsset.unitValue > 0 ? +(amount / targetAsset.unitValue).toFixed(6) : 1;
        const newAssetTx: AssetTransaction = {
          id: createTransactionId(),
          assetId: targetAsset.id,
          date: todayStr,
          kind: 'buy',
          quantity: qty,
          unitValue: unitPrice,
          note: `Saveback ${rule.name}: accredito e acquisto quote`,
          createdAt: Date.now(),
        };
        setAssetTransactions((prev) => [...prev, newAssetTx]);
        setAssets((prev) =>
          prev.map((a) => (a.id === targetAsset.id ? { ...a, quantity: +(a.quantity + qty).toFixed(6) } : a))
        );
      }

      setTransactions((prev) => [investTx, incomeTx, ...prev]);
      setCashbackRules((prev) =>
        prev.map((r) => (r.id === rule.id ? { ...r, lastInvestedDate: todayStr } : r))
      );
      setStatusMessage(
        `Saveback di ${formatEuro(amount)} accreditato e investito con successo in ${targetAsset ? targetAsset.name : 'asset'}!`
      );
    } else {
      // Cash destination: direct credit on account
      const incomeTx: Transaction = {
        id: createTransactionId(),
        createdAt: Date.now(),
        date: todayStr,
        merchant: `Cashback: ${rule.name}`,
        category: 'Entrate',
        subcategory: 'Cashback',
        account: rule.account,
        amount: amount,
        kind: 'income',
        note: `Accredito cashback ${rule.percentage}% su spese di ${formatEuro(qualifyingSpent)}`,
      };

      setTransactions((prev) => [incomeTx, ...prev]);
      setCashbackRules((prev) =>
        prev.map((r) => (r.id === rule.id ? { ...r, lastInvestedDate: todayStr } : r))
      );
      setStatusMessage(`Cashback di ${formatEuro(amount)} accreditato sul conto "${rule.account}".`);
    }
  };

  const startNewTransaction = () => {
    setEditorMode('create');
    setEditingTransactionId(null);
    setDraft(defaultDraft());
    setActiveSection('transazioni');
    setStatusMessage('Nuova transazione pronta per l’inserimento.');
  };

  const openEditTransaction = (transaction: Transaction) => {
    setEditorMode('edit');
    setEditingTransactionId(transaction.id);
    const isReimb = Boolean(transaction.reimbursesTransactionId);
    const legs = findTransferLegs(transactions, transaction.id);
    if (legs.out && legs.in) {
      setDraft({
        ...defaultDraft(),
        date: legs.out.date,
        merchant: transferDescription(legs.out),
        category: TRANSFER_CATEGORY,
        subcategory: TRANSFER_SUBCATEGORY,
        account: legs.out.account,
        amount: formatAmountInput(Math.abs(legs.out.amount)),
        kind: 'expense',
        note: legs.out.note,
        isTransfer: true,
        transferToAccount: legs.in.account,
      });
      setActiveSection('transazioni');
      setStatusMessage(`Modifica aperta per il giroconto ${legs.out.account} → ${legs.in.account}.`);
      return;
    }
    setDraft({
      date: transaction.date,
      merchant: transaction.merchant,
      category: transaction.category,
      subcategory: transaction.subcategory,
      account: transaction.account,
      amount: formatAmountInput(Math.abs(transaction.amount)),
      kind: transaction.kind,
      note: transaction.note,
      needsReimbursement: Boolean(transaction.needsReimbursement),
      reimbursementDueDate: transaction.reimbursementDueDate || '',
      isReimbursement: isReimb,
      reimbursesTransactionId: transaction.reimbursesTransactionId || '',
      isTransfer: false,
      transferToAccount: '',
    });
    setActiveSection('transazioni');
    setStatusMessage(`Modifica aperta per ${transaction.merchant}.`);
  };

  const handleStartReimbursementForExpense = (expense: Transaction) => {
    const alreadyReimbursed = transactions
      .filter((t) => t.kind === 'income' && t.reimbursesTransactionId === expense.id)
      .reduce((sum, t) => sum + Math.abs(t.amount), 0);
    const remaining = Math.max(0, Math.abs(expense.amount) - alreadyReimbursed);

    setEditorMode('create');
    setEditingTransactionId(null);
    setDraft({
      date: getTodayIso(),
      merchant: `Rimborso da ${expense.merchant}`,
      category: expense.category || 'Entrate',
      subcategory: expense.subcategory || '',
      account: expense.account || accountOptions[0] || 'Conto principale',
      amount: formatAmountInput(remaining > 0 ? remaining : Math.abs(expense.amount)),
      kind: 'income',
      note: `Rimborso per la spesa "${expense.merchant}" del ${formatDisplayDate(expense.date)}`,
      needsReimbursement: false,
      reimbursementDueDate: '',
      isReimbursement: true,
      reimbursesTransactionId: expense.id,
      isTransfer: false,
      transferToAccount: '',
    });
    setActiveSection('transazioni');
    setStatusMessage(`Modulo pronto per registrare il rimborso di "${expense.merchant}".`);
  };

  const handleUpdateReimbursementDueDate = (expenseId: string, newDueDate: string) => {
    setTransactions((prev) =>
      prev.map((tx) => (tx.id === expenseId ? { ...tx, reimbursementDueDate: newDueDate } : tx))
    );
    setStatusMessage(`Scadenza rimborso aggiornata: ${newDueDate ? formatDisplayDate(newDueDate) : 'rimossa'}.`);
  };

  const resetEditor = () => {
    setEditorMode('create');
    setEditingTransactionId(null);
    setDraft(defaultDraft());
    setStatusMessage('Modulo transazione svuotato.');
  };

  const updateDraft = <K extends keyof TransactionDraft>(field: K, value: TransactionDraft[K]) => {
    setDraft((currentDraft) => ({ ...currentDraft, [field]: value }));
  };

  const upsertTransaction = (nextTransaction: Transaction) => {
    setTransactions((currentTransactions) => {
      const existingIndex = currentTransactions.findIndex((transaction) => transaction.id === nextTransaction.id);
      setTransactionOrder((currentOrder) => (currentOrder.includes(nextTransaction.id) ? currentOrder : [nextTransaction.id, ...currentOrder]));

      if (existingIndex >= 0) {
        const nextTransactions = [...currentTransactions];
        nextTransactions[existingIndex] = nextTransaction;
        return nextTransactions.sort((left, right) => right.createdAt - left.createdAt);
      }

      return [nextTransaction, ...currentTransactions].sort((left, right) => right.createdAt - left.createdAt);
    });
  };

  const deleteTransaction = () => {
    if (!editingTransaction) {
      return;
    }
    const targetTransaction = editingTransaction;

    askConfirmation({
      title: 'Elimina transazione',
      subtitle: targetTransaction.merchant,
      message: targetTransaction.transferId
        ? `Eliminare il giroconto "${targetTransaction.merchant}"? Verranno rimosse entrambe le righe (uscita ed entrata) sui due conti.`
        : `Sei sicuro di voler eliminare la transazione "${targetTransaction.merchant}"? L'operazione rimuoverà il movimento dal registro e ricalcolerà i totali.`,
      itemDetails: [
        { label: 'Esercente', value: targetTransaction.merchant },
        { label: 'Importo', value: formatEuro(targetTransaction.amount) },
        { label: 'Data', value: targetTransaction.date },
        { label: 'Conto', value: targetTransaction.account },
      ],
      confirmLabel: 'Elimina transazione',
      onConfirm: () => {
        const idsToDelete = expandWithTransferLegs(transactions, [targetTransaction.id]);
        setTransactions((currentTransactions) => currentTransactions.filter((transaction) => !idsToDelete.includes(transaction.id)));
        setTransactionOrder((currentOrder) => currentOrder.filter((id) => !idsToDelete.includes(id)));
        resetEditor();
        setStatusMessage(`Transazione eliminata: ${targetTransaction.merchant}. (salvato automaticamente)`);
      },
    });
  };

  const handleDeleteSpecificTransaction = (id: string, merchant: string) => {
    const targetTransaction = transactions.find((t) => t.id === id);

    askConfirmation({
      title: 'Elimina transazione',
      subtitle: merchant,
      message: targetTransaction?.transferId
        ? `Eliminare il giroconto "${merchant}"? Verranno rimosse entrambe le righe (uscita ed entrata) sui due conti.`
        : `Sei sicuro di voler eliminare la transazione "${merchant}"? L'operazione rimuoverà il movimento dal registro.`,
      itemDetails: targetTransaction ? [
        { label: 'Esercente', value: targetTransaction.merchant },
        { label: 'Importo', value: formatEuro(targetTransaction.amount) },
        { label: 'Data', value: targetTransaction.date },
        { label: 'Conto', value: targetTransaction.account },
      ] : undefined,
      confirmLabel: 'Elimina transazione',
      onConfirm: () => {
        const idsToDelete = expandWithTransferLegs(transactions, [id]);
        setTransactions((currentTransactions) => currentTransactions.filter((transaction) => !idsToDelete.includes(transaction.id)));
        setTransactionOrder((currentOrder) => currentOrder.filter((itemId) => !idsToDelete.includes(itemId)));
        if (editingTransactionId && idsToDelete.includes(editingTransactionId)) {
          resetEditor();
        }
        setStatusMessage(`Transazione eliminata: ${merchant}. (salvato automaticamente)`);
      },
    });
  };

  const bulkDeleteTransactions = () => {
    if (!selectedTransactionIds.length) {
      setStatusMessage('Seleziona almeno una transazione da eliminare.');
      return;
    }

    const count = selectedTransactionIds.length;
    const sum = selectedTransactions.reduce((acc, t) => acc + t.amount, 0);
    const idsToDelete = expandWithTransferLegs(transactions, selectedTransactionIds);
    const linkedExtra = idsToDelete.length - count;

    askConfirmation({
      title: 'Elimina transazioni selezionate',
      subtitle: `${count} movimenti selezionati`,
      message: `Sei sicuro di voler eliminare definitivamente le ${count} transazioni selezionate?${linkedExtra > 0 ? ` Verranno eliminate anche ${linkedExtra} righe gemelle dei giroconti selezionati.` : ''} Questa operazione non può essere annullata.`,
      itemDetails: [
        { label: 'Movimenti selezionati', value: `${count}` },
        { label: 'Saldo totale elementi', value: formatEuro(sum) },
      ],
      confirmLabel: `Elimina ${count} transazioni`,
      onConfirm: () => {
        setTransactions((currentTransactions) =>
          currentTransactions.filter((transaction) => !idsToDelete.includes(transaction.id))
        );
        setTransactionOrder((currentOrder) =>
          currentOrder.filter((id) => !idsToDelete.includes(id))
        );
        clearTransactionSelection();
        setStatusMessage(`Eliminate con successo ${count} transazioni. (salvato automaticamente)`);
      },
    });
  };

  const toggleTransactionSelection = (transactionId: string) => {
    setSelectedTransactionIds((currentSelected) =>
      currentSelected.includes(transactionId)
        ? currentSelected.filter((id) => id !== transactionId)
        : [...currentSelected, transactionId],
    );
  };

  const toggleAllFilteredTransactions = () => {
    setSelectedTransactionIds((currentSelected) => {
      if (allFilteredSelected) {
        const filteredIds = new Set(filteredTransactions.map((transaction) => transaction.id));
        return currentSelected.filter((id) => !filteredIds.has(id));
      }

      return Array.from(new Set([...currentSelected, ...filteredTransactions.map((transaction) => transaction.id)]));
    });
  };

  const clearTransactionSelection = () => {
    setSelectedTransactionIds([]);
  };

  const applyBulkUpdate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!selectedTransactionIds.length) {
      setStatusMessage('Seleziona almeno una transazione da modificare in blocco.');
      return;
    }

    setTransactions((currentTransactions) =>
      currentTransactions.map((transaction) => {
        if (!selectedTransactionIds.includes(transaction.id)) {
          return transaction;
        }

        const nextAmount = bulkDraft.kind ? Math.abs(transaction.amount) * (bulkDraft.kind === 'expense' ? -1 : 1) : transaction.amount;

        return {
          ...transaction,
          date: bulkDraft.date || transaction.date,
          category: bulkDraft.category.trim() || transaction.category,
          subcategory: bulkDraft.subcategory.trim() || transaction.subcategory,
          account: bulkDraft.account.trim() || transaction.account,
          kind: bulkDraft.kind || transaction.kind,
          note: bulkDraft.note.trim() || transaction.note,
          amount: bulkDraft.kind ? nextAmount : transaction.amount,
        };
      }),
    );

    setStatusMessage(`Aggiornate in blocco ${selectedTransactionIds.length} transazioni. (salvato automaticamente)`);
    setBulkDraft({
      date: '',
      category: '',
      subcategory: '',
      account: '',
      kind: '',
      note: '',
    });
    clearTransactionSelection();
  };

  /**
   * Crea la transazione a partire dai dati riconosciuti da uno scontrino.
   * La categoria viene adattata alle categorie gia' presenti nel budget,
   * cosi' i report aggregano correttamente.
   */
  const handleConfirmReceipt = useCallback(
    (receipt: ReceiptDraft) => {
      const amount = roundMoney(Math.abs(Number(receipt.amount)));
      if (!Number.isFinite(amount) || amount <= 0) {
        setStatusMessage('Importo non valido: la transazione non e\' stata creata.');
        return;
      }

      const merchant = receipt.merchant.trim() || 'Scontrino';
      const category = receipt.category.trim() || 'Altro';

      const nextTransaction: Transaction = {
        id: `txn-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        date: receipt.date,
        merchant,
        category,
        subcategory: '',
        account: receipt.account.trim() || 'Conto principale',
        amount: -amount,
        kind: 'expense',
        note: receipt.note.trim(),
        createdAt: Date.now(),
        needsReimbursement: false,
      };

      upsertTransaction(nextTransaction);
      setActiveSection('transazioni');
      setStatusMessage(
        `Transazione da scontrino aggiunta: ${merchant}, ${formatNumber(amount, 2)} € (${category}).`
      );
    },
    [upsertTransaction]
  );

  const handleSubmitTransfer = () => {
    const amountValue = roundMoney(parseAmountInput(draft.amount));
    const fromAccount = draft.account.trim();
    const toAccount = draft.transferToAccount.trim();
    if (!fromAccount || !toAccount) {
      setStatusMessage('Scegli il conto di partenza e quello di arrivo del giroconto.');
      return;
    }
    if (accountKey(fromAccount) === accountKey(toAccount)) {
      setStatusMessage('Il conto di partenza e quello di arrivo devono essere diversi.');
      return;
    }
    if (!Number.isFinite(amountValue) || amountValue <= 0) {
      setStatusMessage('Inserisci un importo valido maggiore di zero.');
      return;
    }

    // In modifica si riusano gli id esistenti: se la riga modificata era una transazione
    // normale diventa l'uscita del giroconto, e la sua gemella viene creata ora.
    const legs = editingTransaction ? findTransferLegs(transactions, editingTransaction.id) : {};
    const transferId = editingTransaction?.transferId || createTransferId();
    const outId = legs.out?.id || editingTransaction?.id || createTransactionId();
    const inId = legs.in?.id || createTransactionId();
    const [outLeg, inLeg] = buildTransferPair({
      transferId,
      outId,
      inId,
      createdAt: legs.out?.createdAt ?? editingTransaction?.createdAt ?? Date.now(),
      date: draft.date,
      fromAccount,
      toAccount,
      amount: amountValue,
      description: draft.merchant,
      note: draft.note,
    });
    const legIds = new Set([outId, inId]);
    setTransactions((current) =>
      [outLeg, inLeg, ...current.filter((tx) => !legIds.has(tx.id))].sort((a, b) => b.createdAt - a.createdAt)
    );
    setTransactionOrder((current) => [...[outId, inId].filter((id) => !current.includes(id)), ...current]);
    setStatusMessage(
      `${editorMode === 'edit' ? 'Giroconto aggiornato' : 'Giroconto registrato'}: ${formatEuro(amountValue)} da ${fromAccount} a ${toAccount}. (salvato automaticamente)`
    );
    setEditorMode('create');
    setEditingTransactionId(null);
    setDraft(defaultDraft());
  };

  const handleSubmitTransaction = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (draft.isTransfer) {
      handleSubmitTransfer();
      return;
    }

    const amountValue = roundMoney(parseAmountInput(draft.amount));

    if (!draft.merchant.trim() || !draft.category.trim() || !draft.account.trim()) {
      setStatusMessage('Compila almeno esercente, categoria e conto.');
      return;
    }

    const targetAccount = draft.account.trim();

    if (!Number.isFinite(amountValue) || amountValue <= 0) {
      setStatusMessage('Inserisci un importo valido maggiore di zero.');
      return;
    }

    const nextTransaction: Transaction = {
      id: editingTransaction?.id ?? `txn-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      date: draft.date,
      merchant: draft.merchant.trim(),
      category: draft.category.trim(),
      subcategory: draft.subcategory.trim(),
      account: targetAccount,
      amount: draft.kind === 'income' ? amountValue : -amountValue,
      kind: draft.kind,
      note: draft.note.trim(),
      createdAt: editingTransaction?.createdAt ?? Date.now(),
      needsReimbursement: draft.kind === 'expense' ? draft.needsReimbursement : false,
      reimbursementDueDate:
        draft.kind === 'expense' && draft.needsReimbursement && draft.reimbursementDueDate
          ? draft.reimbursementDueDate
          : undefined,
      reimbursesTransactionId:
        draft.kind === 'income' && draft.isReimbursement && draft.reimbursesTransactionId
          ? draft.reimbursesTransactionId
          : undefined,
    };

    upsertTransaction(nextTransaction);

    // Un giroconto trasformato in uscita/entrata normale perde la riga gemella.
    if (editingTransaction?.transferId) {
      const siblingIds = transactions
        .filter((tx) => tx.transferId === editingTransaction.transferId && tx.id !== editingTransaction.id)
        .map((tx) => tx.id);
      setTransactions((current) => current.filter((tx) => !siblingIds.includes(tx.id)));
      setTransactionOrder((current) => current.filter((id) => !siblingIds.includes(id)));
    }

    if (nextTransaction.reimbursesTransactionId) {
      setTransactions((currentTransactions) =>
        currentTransactions.map((tx) =>
          tx.id === nextTransaction.reimbursesTransactionId && !tx.needsReimbursement
            ? { ...tx, needsReimbursement: true }
            : tx
        )
      );

      // Confirm the refund arrival with a system notification (partial or full settlement)
      const linkedExpense = transactions.find((t) => t.id === nextTransaction.reimbursesTransactionId);
      if (linkedExpense) {
        const refundedTotal =
          transactions
            .filter((t) => t.kind === 'income' && t.reimbursesTransactionId === linkedExpense.id)
            .reduce((sum, t) => sum + Math.abs(t.amount), 0) + Math.abs(nextTransaction.amount);
        const remainingAmount = Math.max(0, Math.abs(linkedExpense.amount) - refundedTotal);
        sendReimbursementReceivedNotification({
          expenseMerchant: linkedExpense.merchant || linkedExpense.category,
          amount: Math.abs(nextTransaction.amount),
          remainingAmount,
        }).catch(() => {});
      }
    }
    setStatusMessage(
      editorMode === 'edit'
        ? `Transazione aggiornata: ${nextTransaction.merchant}. (salvato automaticamente)`
        : `Transazione aggiunta: ${nextTransaction.merchant}. (salvato automaticamente)`,
    );
    setEditorMode('create');
    setEditingTransactionId(null);
    setDraft(defaultDraft());
  };

  const getSpecificAssetTrendPoints = (assetId: string, mode: 'capital' | 'price' | 'return') => {
    const asset = assets.find((a) => a.id === assetId);
    if (!asset) return [];

    const txs = assetTransactions
      .filter((tx) => tx.assetId === assetId)
      .sort((a, b) => a.date.localeCompare(b.date));

    const tickerClean = asset.ticker ? asset.ticker.toUpperCase() : '';
    const tData = tickerClean ? tickerData[tickerClean] : null;
    const todayIso = getTodayIso();

    const txDates = txs.map((tx) => tx.date);
    const histDates = (tData && tData.history) ? tData.history.map((h) => h.date) : [];

    let earliestDate = todayIso;
    if (txDates.length > 0) {
      earliestDate = txDates.reduce((min, d) => d < min ? d : min);
    } else if (histDates.length > 0) {
      earliestDate = histDates.reduce((min, d) => d < min ? d : min);
    } else {
      const d = new Date();
      d.setFullYear(d.getFullYear() - 1);
      earliestDate = d.toISOString().split('T')[0];
    }

    const startFilter = assetRange.start || earliestDate;
    const endFilter = assetRange.end || todayIso;

    const allDatesSet = new Set<string>([...txDates, ...histDates, todayIso]);
    let dates = Array.from(allDatesSet)
      .filter((d) => d >= startFilter && d <= endFilter)
      .sort();

    if (dates.length === 0) {
      dates = [startFilter, endFilter].sort();
    }
    if (dates.length === 1) {
      const dObj = new Date(`${dates[0]}T12:00:00`);
      dObj.setDate(dObj.getDate() - 30);
      dates = [dObj.toISOString().split('T')[0], dates[0]].sort();
    }

    let sampledDates = dates;
    if (dates.length > 70) {
      const step = Math.ceil(dates.length / 60);
      const criticalSet = new Set([...txDates, dates[0], dates[dates.length - 1]]);
      sampledDates = dates.filter((d, idx) => idx % step === 0 || criticalSet.has(d) || idx === dates.length - 1);
      sampledDates = Array.from(new Set(sampledDates)).sort();
    }

    const getQtyOnDate = (d: string): number => {
      if (txs.length === 0) return asset.quantity;
      const priorTxs = txs.filter((tx) => tx.date <= d);
      if (priorTxs.length === 0) return 0;
      return priorTxs.reduce((sum, tx) => tx.kind === 'buy' ? sum + tx.quantity : sum - tx.quantity, 0);
    };

    const getPriceOnDate = (d: string): number => {
      if (tickerClean) {
        return getHistoricalTickerPrice(tickerClean, d, asset.unitValue);
      }
      const priorTxs = txs.filter((tx) => tx.date <= d);
      if (priorTxs.length > 0) {
        return priorTxs[priorTxs.length - 1].unitValue;
      }
      return asset.unitValue;
    };

    const basePrice = getPriceOnDate(sampledDates[0]) || asset.unitValue || 1;
    const points: PortfolioPoint[] = [];

    sampledDates.forEach((date) => {
      const qty = getQtyOnDate(date);
      const price = getPriceOnDate(date);

      let val = 0;
      if (mode === 'capital') {
        // Con transazioni: varia per acquisti/vendite (quote) e per quotazioni
        val = Math.round(qty * price * 100) / 100;
      } else if (mode === 'return') {
        // Senza transazioni: variazione percentuale % pura della quotazione
        val = Math.round(((price - basePrice) / basePrice) * 10000) / 100;
      } else {
        // mode === 'price' (Senza transazioni: prezzo unitario della sola quotazione)
        val = Math.round(price * 100) / 100;
      }

      points.push({
        label: formatPortfolioLabel(new Date(`${date}T12:00:00`).getTime()),
        value: val,
      });
    });

    return points;
  };

  const handleStartEditAssetTransaction = (tx: AssetTransaction) => {
    setEditingAssetTxId(tx.id);
    setAssetTxDraft({
      date: tx.date,
      kind: tx.kind,
      quantity: tx.quantity.toString(),
      unitValue: tx.unitValue.toString(),
      note: tx.note || '',
    });
    setStatusMessage(`Modifica dell'operazione del ${formatDisplayDate(tx.date)} attivata.`);
  };

  const handleCancelEditAssetTransaction = () => {
    setEditingAssetTxId(null);
    setAssetTxDraft({
      date: getTodayIso(),
      kind: 'buy',
      quantity: '',
      unitValue: '',
      note: '',
    });
  };

  const handleSubmitAssetTransaction = (event: FormEvent<HTMLFormElement>, assetId: string) => {
    event.preventDefault();

    const quantity = parseAmountInput(assetTxDraft.quantity);
    const unitValue = parseAmountInput(assetTxDraft.unitValue);

    if (!assetTxDraft.date || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitValue) || unitValue <= 0) {
      setStatusMessage('Inserisci una data, quantità e valore unitario validi.');
      return;
    }

    if (editingAssetTxId) {
      setAssetTransactions((prev) =>
        prev.map((tx) =>
          tx.id === editingAssetTxId
            ? {
                ...tx,
                date: assetTxDraft.date,
                kind: assetTxDraft.kind,
                quantity,
                unitValue,
                note: assetTxDraft.note.trim() || (assetTxDraft.kind === 'buy' ? 'Acquisto' : 'Vendita'),
              }
            : tx
        )
      );
      setEditingAssetTxId(null);
      setAssetTxDraft({
        date: getTodayIso(),
        kind: 'buy',
        quantity: '',
        unitValue: '',
        note: '',
      });
      setStatusMessage('Transazione dell\'asset modificata con successo. (salvato automaticamente)');
      return;
    }

    const newTx: AssetTransaction = {
      id: `asset-tx-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      assetId,
      date: assetTxDraft.date,
      kind: assetTxDraft.kind,
      quantity,
      unitValue,
      note: assetTxDraft.note.trim() || (assetTxDraft.kind === 'buy' ? 'Acquisto' : 'Vendita'),
      createdAt: Date.now(),
    };

    setAssetTransactions((prev) => [...prev, newTx]);
    setAssetTxDraft({
      date: getTodayIso(),
      kind: 'buy',
      quantity: '',
      unitValue: '',
      note: '',
    });
    setStatusMessage(assetTxDraft.kind === 'buy' ? `Registrato acquisto di ${quantity} quote. (salvato automaticamente)` : `Registrata vendita di ${quantity} quote. (salvato automaticamente)`);
  };

  const handleDeleteAssetTransaction = (txId: string) => {
    const targetTx = assetTransactions.find((tx) => tx.id === txId);

    askConfirmation({
      title: 'Elimina movimento asset',
      message: 'Sei sicuro di voler eliminare questa operazione dell\'asset? La quantità e i rendimenti verranno ricalcolati automaticamente.',
      itemDetails: targetTx ? [
        { label: 'Tipo', value: targetTx.kind === 'buy' ? 'Acquisto quote' : 'Vendita quote' },
        { label: 'Data', value: targetTx.date },
        { label: 'Quantità', value: `${targetTx.quantity}` },
        { label: 'Prezzo unitario', value: formatEuro(targetTx.unitValue) },
      ] : undefined,
      confirmLabel: 'Elimina movimento',
      onConfirm: () => {
        if (editingAssetTxId === txId) {
          handleCancelEditAssetTransaction();
        }
        setAssetTransactions((prev) => prev.filter((tx) => tx.id !== txId));
        setStatusMessage('Transazione dell\'asset eliminata. (salvato automaticamente)');
      },
    });
  };

  const renderAssetDetailsPanel = (asset: Asset) => {
    const txs = assetTransactions
      .filter((tx) => tx.assetId === asset.id)
      .sort((a, b) => b.date.localeCompare(a.date));

    const currentQty = getAssetCurrentQuantity(asset);
    const trendPoints = getSpecificAssetTrendPoints(asset.id, assetChartMode);
    const maxVal = Math.max(...trendPoints.map((p) => p.value));
    const minVal = Math.min(...trendPoints.map((p) => p.value));
    const trendMax = assetChartMode === 'return' ? (maxVal === minVal ? maxVal + 2 : maxVal) : Math.max(maxVal, 1);
    const trendMin = assetChartMode === 'return' ? (maxVal === minVal ? minVal - 2 : minVal) : Math.min(minVal, 0);
    const tickerClean = asset.ticker ? asset.ticker.toUpperCase() : '';
    const tData = tickerClean ? tickerData[tickerClean] : null;

    const showSpecificChart = trendPoints.length > 1;

    const formatAssetPointVal = (val: number) => {
      if (assetChartMode === 'return') {
        return `${val >= 0 ? '+' : ''}${formatNumber(val, 2)}%`;
      }
      return tData && assetChartMode === 'price'
        ? formatTickerCurrency(val, tData.currency)
        : formatEuro(val);
    };

    const currentPrice = tData && typeof tData.price === 'number' ? tData.price : asset.unitValue;
    const perf = computeAssetPerformance(asset, assetTransactions, currentPrice, currentQty);

    return (
      <div className="panel panel-large" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
        <div className="panel-header panel-header-wrap" style={{ borderBottom: '1px solid var(--border)', paddingBottom: '0.75rem', marginBottom: '0.25rem' }}>
          <div>
            <p className="section-label" style={{ margin: 0, textTransform: 'uppercase', letterSpacing: '0.05em', fontSize: '0.75rem', color: 'var(--muted)' }}>Dettaglio Strumento</p>
            <h2 style={{ fontSize: '1.35rem', fontWeight: 700, margin: '4px 0 0 0' }}>{asset.name}</h2>
            <p className="asset-institution-label" style={{ fontSize: '0.8rem', color: 'var(--muted)', margin: '4px 0 0 0' }}>
              Gestito su: <strong style={{ color: 'var(--text)' }}>{asset.institution}</strong> · Tipo: <strong style={{ color: 'var(--text)' }}>{formatAssetKindLabel(asset.kind)}</strong>
            </p>
          </div>
          <button className="secondary-button" type="button" onClick={() => { setSelectedAssetIdForDetails(null); handleCancelEditAssetTransaction(); }} style={{ padding: '6px 12px', fontSize: '0.8rem' }}>
            Chiudi scheda
          </button>
        </div>

        <div className="mini-stat-list" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '8px' }}>
          <div className="mini-stat-card" style={{ padding: '10px 12px', borderRadius: '12px', backgroundColor: 'var(--overlay-subtle)', border: '1px solid var(--border)' }}>
            <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.02em' }}>Quantità</span>
            <strong style={{ fontSize: '1rem', display: 'block', marginTop: '2px', color: 'var(--text)' }}>{currentQty}</strong>
          </div>
          <div className="mini-stat-card" style={{ padding: '10px 12px', borderRadius: '12px', backgroundColor: 'var(--overlay-subtle)', border: '1px solid var(--border)' }}>
            <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.02em' }}>PMC (Carico)</span>
            <strong style={{ fontSize: '1rem', display: 'block', marginTop: '2px', color: 'var(--text)' }}>
              {formatEuro(perf.pmc)}
            </strong>
          </div>
          <div className="mini-stat-card" style={{ padding: '10px 12px', borderRadius: '12px', backgroundColor: 'var(--overlay-subtle)', border: '1px solid var(--border)' }}>
            <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.02em' }}>Quotazione</span>
            <strong style={{ fontSize: '1rem', display: 'block', marginTop: '2px', color: 'var(--info)' }}>
              {tData && typeof tData.price === 'number' ? formatTickerCurrency(tData.price, tData.currency) : formatEuro(asset.unitValue)}
            </strong>
          </div>
          <div className="mini-stat-card" style={{ padding: '10px 12px', borderRadius: '12px', backgroundColor: 'var(--overlay-subtle)', border: '1px solid var(--border)' }}>
            <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.02em' }}>Valore Totale</span>
            <strong style={{ fontSize: '1rem', display: 'block', marginTop: '2px', color: 'var(--success)' }}>
              {tData ? formatTickerCurrency(perf.totalMarketValue, tData.currency) : formatEuro(perf.totalMarketValue)}
            </strong>
          </div>
          <div className="mini-stat-card" style={{ padding: '10px 12px', borderRadius: '12px', backgroundColor: 'var(--overlay-subtle)', border: '1px solid var(--border)' }}>
            <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.02em' }}>Rendimento (ROI)</span>
            <strong style={{ fontSize: '1rem', display: 'block', marginTop: '2px', color: perf.roiPercent > 0 ? 'var(--success)' : perf.roiPercent < 0 ? 'var(--danger)' : 'var(--muted)' }}>
              {perf.roiPercent > 0 ? '+' : ''}{formatNumber(perf.roiPercent, 2)}%
            </strong>
            <span style={{ fontSize: '0.68rem', color: perf.pnlEuro > 0 ? 'var(--success)' : perf.pnlEuro < 0 ? 'var(--danger)' : 'var(--muted)' }}>
              {perf.pnlEuro >= 0 ? '+' : ''}{formatEuro(perf.pnlEuro)}
            </span>
          </div>
        </div>

        {showSpecificChart ? (
          <div className="asset-trend-card" style={{ padding: '1rem', border: '1px solid var(--border)', borderRadius: '16px', backgroundColor: 'var(--overlay-subtle)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '8px' }}>
              <div>
                <p className="panel-title" style={{ fontSize: '0.75rem', margin: 0, textTransform: 'uppercase', color: 'var(--muted)', letterSpacing: '0.02em' }}>
                  {assetChartMode === 'capital' ? 'Andamento Capitale (Transazioni + Quotazioni)' : 'Andamento Quotazioni (Escluse Transazioni)'}
                </p>
                <h3 style={{ fontSize: '0.95rem', margin: '2px 0 0 0', fontWeight: 600 }}>
                  {assetChartMode === 'capital' && 'Capitale dell\'asset nel tempo'}
                  {assetChartMode === 'price' && 'Quotazione Unitaria nel tempo'}
                  {assetChartMode === 'return' && 'Rendimento % della Quotazione'}
                </h3>
                <p style={{ margin: '2px 0 0 0', fontSize: '0.72rem', color: 'var(--muted)' }}>
                  {assetChartMode === 'capital'
                    ? 'La linea riflette sia le compravendite di quote sia le oscillazioni di prezzo.'
                    : 'Influenza transazioni neutralizzata: isola l\'andamento puro del valore di mercato.'}
                </p>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px' }}>
                <div style={{ display: 'flex', gap: '4px', backgroundColor: 'var(--overlay-subtle)', padding: '2px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                  <button
                    type="button"
                    className={`pill-button ${assetChartMode === 'capital' ? 'active' : ''}`}
                    onClick={() => setAssetChartMode('capital')}
                    style={{
                      padding: '4px 8px',
                      borderRadius: '6px',
                      fontSize: '0.7rem',
                      backgroundColor: assetChartMode === 'capital' ? 'var(--accent)' : 'transparent',
                      color: assetChartMode === 'capital' ? 'var(--pill-primary-text)' : 'var(--muted)',
                      border: 'none',
                      cursor: 'pointer',
                      fontWeight: 500
                    }}
                    title="Varia per compravendite e quotazioni"
                  >
                    💼 Capitale
                  </button>
                  <button
                    type="button"
                    className={`pill-button ${assetChartMode === 'price' ? 'active' : ''}`}
                    onClick={() => setAssetChartMode('price')}
                    style={{
                      padding: '4px 8px',
                      borderRadius: '6px',
                      fontSize: '0.7rem',
                      backgroundColor: assetChartMode === 'price' ? 'var(--accent)' : 'transparent',
                      color: assetChartMode === 'price' ? 'var(--pill-primary-text)' : 'var(--muted)',
                      border: 'none',
                      cursor: 'pointer',
                      fontWeight: 500
                    }}
                    title="Prezzo unitario: esclude influenza transazioni"
                  >
                    🏷️ Prezzo
                  </button>
                  <button
                    type="button"
                    className={`pill-button ${assetChartMode === 'return' ? 'active' : ''}`}
                    onClick={() => setAssetChartMode('return')}
                    style={{
                      padding: '4px 8px',
                      borderRadius: '6px',
                      fontSize: '0.7rem',
                      backgroundColor: assetChartMode === 'return' ? 'var(--accent)' : 'transparent',
                      color: assetChartMode === 'return' ? 'var(--pill-primary-text)' : 'var(--muted)',
                      border: 'none',
                      cursor: 'pointer',
                      fontWeight: 500
                    }}
                    title="Rendimento % quotazione: esclude influenza transazioni"
                  >
                    📈 Rendimento %
                  </button>
                </div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: 'pointer', fontSize: '0.68rem', color: 'var(--text)', userSelect: 'none' }}>
                  <input
                    type="checkbox"
                    checked={assetChartMode !== 'capital'}
                    onChange={(e) => setAssetChartMode(e.target.checked ? 'price' : 'capital')}
                    style={{ cursor: 'pointer', accentColor: 'var(--success)' }}
                  />
                  <span style={{ color: assetChartMode !== 'capital' ? 'var(--success)' : 'var(--muted)', fontWeight: assetChartMode !== 'capital' ? 600 : 400 }}>
                    Elimina influenza transazioni
                  </span>
                </label>
              </div>
            </div>

            <div className="line-chart asset-line-chart" aria-label="Andamento dello specifico asset" style={{ height: '110px', position: 'relative' }}>
              <div className="line-chart-scale" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', height: '100%', position: 'absolute', left: 0, top: 0, fontSize: '0.65rem', color: 'var(--muted)', zIndex: 1, pointerEvents: 'none', padding: '4px 0' }}>
                <span>{formatAssetPointVal(trendMax)}</span>
                <span>{formatAssetPointVal(trendMin)}</span>
              </div>
              <svg 
                viewBox="0 0 100 100" 
                preserveAspectRatio="none" 
                role="img" 
                aria-hidden="true"
                onMouseMove={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  const x = event.clientX - rect.left;
                  const pctX = (x / rect.width) * 100;
                  const numPoints = trendPoints.length;
                  if (numPoints > 0) {
                    let closestIdx = 0;
                    let minDiff = Infinity;
                    for (let i = 0; i < numPoints; i++) {
                      const ptX = numPoints > 1 ? (i / (numPoints - 1)) * 100 : 100;
                      const diff = Math.abs(ptX - pctX);
                      if (diff < minDiff) {
                        minDiff = diff;
                        closestIdx = i;
                      }
                    }
                    setHoveredSpecificPointIndex(closestIdx);
                  }
                }}
                onMouseLeave={() => setHoveredSpecificPointIndex(null)}
                style={{ cursor: 'crosshair', overflow: 'visible', width: '100%', height: '100%' }}
              >
                <defs>
                  <linearGradient id="specificAssetTrendStroke" x1="0%" x2="100%" y1="0%" y2="0%">
                    <stop offset="0%" stopColor="var(--success)" />
                    <stop offset="100%" stopColor="var(--success-strong)" />
                  </linearGradient>
                </defs>

                {assetChartMode === 'return' && trendMin < 0 && trendMax > 0 && (() => {
                  const zeroY = 100 - ((0 - trendMin) / (trendMax - trendMin || 1)) * 76 - 8;
                  return (
                    <line
                      x1={0}
                      y1={zeroY}
                      x2={100}
                      y2={zeroY}
                      stroke="var(--chart-grid)"
                      strokeWidth={0.5}
                      strokeDasharray="2,2"
                    />
                  );
                })()}

                <path
                  className="line-chart-area"
                  d={`M 0 100 ${trendPoints
                    .map((point, index) => {
                      const x = trendPoints.length > 1 ? (index / (trendPoints.length - 1)) * 100 : 100;
                      const y = 100 - ((point.value - trendMin) / (trendMax - trendMin || 1)) * 76 - 8;
                      return `L ${x.toFixed(2)} ${y.toFixed(2)}`;
                    })
                    .join(' ')} L 100 100 Z`}
                  fill="var(--success-soft)"
                />
                <path
                  className="line-chart-line"
                  d={trendPoints
                    .map((point, index) => {
                      const x = trendPoints.length > 1 ? (index / (trendPoints.length - 1)) * 100 : 100;
                      const y = 100 - ((point.value - trendMin) / (trendMax - trendMin || 1)) * 76 - 8;
                      return `${index === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`;
                    })
                    .join(' ')}
                  stroke="url(#specificAssetTrendStroke)"
                  strokeWidth={1.5}
                  fill="none"
                />

                {/* Interactive guides */}
                {hoveredSpecificPointIndex !== null && trendPoints[hoveredSpecificPointIndex] && (
                  <>
                    <line
                      x1={(hoveredSpecificPointIndex / (trendPoints.length - 1)) * 100}
                      y1={0}
                      x2={(hoveredSpecificPointIndex / (trendPoints.length - 1)) * 100}
                      y2={100}
                      stroke="var(--success-border)"
                      strokeWidth={0.4}
                      strokeDasharray="1.5,1.5"
                    />
                    {(() => {
                      const point = trendPoints[hoveredSpecificPointIndex];
                      const x = trendPoints.length > 1 ? (hoveredSpecificPointIndex / (trendPoints.length - 1)) * 100 : 100;
                      const y = 100 - ((point.value - trendMin) / (trendMax - trendMin || 1)) * 76 - 8;
                      return (
                        <>
                          <circle
                            cx={x}
                            cy={y}
                            r={1.8}
                            fill="var(--success)"
                            stroke="var(--bg)"
                            strokeWidth={0.4}
                          />
                          <circle
                            cx={x}
                            cy={y}
                            r={3.5}
                            fill="none"
                            stroke="var(--success)"
                            strokeWidth={0.2}
                            opacity={0.6}
                          />
                        </>
                      );
                    })()}
                  </>
                )}
              </svg>

              {/* Tooltip Overlay */}
              {hoveredSpecificPointIndex !== null && trendPoints[hoveredSpecificPointIndex] && (
                <div
                  style={{
                    position: 'absolute',
                    top: '-50px',
                    left: `${Math.max(12, Math.min(88, (hoveredSpecificPointIndex / (trendPoints.length - 1)) * 100))}%`,
                    transform: 'translateX(-50%)',
                    backgroundColor: 'var(--panel-strong)',
                    border: '1px solid var(--success-border)',
                    borderRadius: '8px',
                    padding: '4px 8px',
                    color: 'var(--text)',
                    pointerEvents: 'none',
                    zIndex: 10,
                    boxShadow: '0 4px 14px var(--scrim)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '1px',
                    backdropFilter: 'blur(4px)',
                    whiteSpace: 'nowrap'
                  }}
                >
                  <span style={{ color: 'var(--muted)', fontSize: '0.625rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.02em' }}>
                    {trendPoints[hoveredSpecificPointIndex].label}
                  </span>
                  <strong style={{
                    color: assetChartMode === 'return'
                      ? (trendPoints[hoveredSpecificPointIndex].value >= 0 ? 'var(--success)' : 'var(--danger)')
                      : 'var(--success)',
                    fontSize: '0.8rem',
                    fontFamily: 'var(--font-mono)'
                  }}>
                    {formatAssetPointVal(trendPoints[hoveredSpecificPointIndex].value)}
                  </strong>
                  {assetChartMode !== 'capital' && (
                    <span style={{ fontSize: '0.55rem', color: 'var(--muted)', marginTop: '-2px' }}>
                      Pura quotazione
                    </span>
                  )}
                </div>
              )}
            </div>
            <div className="asset-trend-points" style={{ marginTop: '0.5rem', display: 'flex', justifyContent: 'space-between', gap: '8px', borderTop: '1px solid var(--border)', paddingTop: '6px' }}>
              {trendPoints.slice(-3).map((point) => (
                <div className="asset-trend-point" key={`${point.label}-${point.value}`} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1 }}>
                  <span style={{ fontSize: '0.65rem', color: 'var(--muted)' }}>{point.label}</span>
                  <strong style={{
                    fontSize: '0.75rem',
                    color: assetChartMode === 'return'
                      ? (point.value >= 0 ? 'var(--success)' : 'var(--danger)')
                      : 'var(--muted)',
                    fontFamily: 'var(--font-mono)'
                  }}>
                    {formatAssetPointVal(point.value)}
                  </strong>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div style={{ padding: '12px', border: '1px dashed var(--border)', borderRadius: '12px', textAlign: 'center', backgroundColor: 'var(--overlay-subtle)', color: 'var(--muted)' }}>
            <p style={{ fontSize: '0.75rem', margin: 0, fontWeight: 500 }}>Nessun andamento storico disponibile.</p>
            <p style={{ fontSize: '0.68rem', margin: '2px 0 0 0', opacity: 0.75 }}>Registra transazioni o inserisci un ticker valido per tracciare le quotazioni storiche.</p>
          </div>
        )}

        <div style={{ padding: '0.75rem 1rem', border: editingAssetTxId ? '1px solid var(--info)' : '1px solid var(--border)', borderRadius: '12px', backgroundColor: editingAssetTxId ? 'var(--info-soft)' : 'var(--overlay-subtle)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
            <h3 style={{ fontSize: '0.85rem', margin: 0, fontWeight: 650, textTransform: 'uppercase', letterSpacing: '0.03em', color: editingAssetTxId ? 'var(--info)' : 'var(--muted)' }}>
              {editingAssetTxId ? '✏️ Modifica Operazione Asset' : 'Registra Operazione'}
            </h3>
            {editingAssetTxId && (
              <button
                className="ghost-button"
                type="button"
                onClick={handleCancelEditAssetTransaction}
                style={{ fontSize: '0.7rem', padding: '2px 8px', color: 'var(--muted)', cursor: 'pointer' }}
              >
                Annulla Modifica
              </button>
            )}
          </div>
          <form className="editor-form" onSubmit={(e) => handleSubmitAssetTransaction(e, asset.id)} style={{ gap: '0.5rem', display: 'flex', flexDirection: 'column' }}>
            <div className="form-row" style={{ gap: '0.5rem', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
              <label style={{ margin: 0 }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>Data</span>
                <DateInput value={assetTxDraft.date} onChange={(event) => setAssetTxDraft((current) => ({ ...current, date: event.target.value }))} required style={{ padding: '5px 8px', fontSize: '0.8rem', borderRadius: '6px' }} />
              </label>
              <label style={{ margin: 0 }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>Operazione</span>
                <select value={assetTxDraft.kind} onChange={(event) => setAssetTxDraft((current) => ({ ...current, kind: event.target.value as AssetTransactionKind }))} style={{ padding: '5px 8px', fontSize: '0.8rem', borderRadius: '6px' }}>
                  <option value="buy">Compra (Buy)</option>
                  <option value="sell">Vendi (Sell)</option>
                </select>
              </label>
            </div>
            <div className="form-row" style={{ gap: '0.5rem', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
              <label style={{ margin: 0 }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>Quantità</span>
                <AmountInput value={assetTxDraft.quantity} onChange={(event) => setAssetTxDraft((current) => ({ ...current, quantity: event.target.value }))} placeholder="0" required step="any" style={{ padding: '5px 8px', fontSize: '0.8rem', borderRadius: '6px' }} />
              </label>
              <label style={{ margin: 0 }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>Prezzo Unitario (€)</span>
                <AmountInput value={assetTxDraft.unitValue} onChange={(event) => setAssetTxDraft((current) => ({ ...current, unitValue: event.target.value }))} placeholder={formatAmountInput(asset.unitValue)} required step="any" style={{ padding: '5px 8px', fontSize: '0.8rem', borderRadius: '6px' }} />
              </label>
            </div>
            <label style={{ margin: 0 }}>
              <span style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>Nota</span>
              <input value={assetTxDraft.note} onChange={(event) => setAssetTxDraft((current) => ({ ...current, note: event.target.value }))} placeholder="Es. Acquisto aggiuntivo o dividendo" style={{ padding: '5px 8px', fontSize: '0.8rem', borderRadius: '6px' }} />
            </label>
            <div style={{ display: 'flex', gap: '8px', marginTop: '0.25rem' }}>
              <button
                className="primary-button"
                type="submit"
                style={{
                  flex: 1,
                  padding: '6px 12px',
                  fontSize: '0.8rem',
                  borderRadius: '8px',
                  background: editingAssetTxId ? 'var(--info)' : undefined,
                  color: editingAssetTxId ? 'var(--pill-primary-text)' : undefined,
                  fontWeight: editingAssetTxId ? 600 : undefined
                }}
              >
                {editingAssetTxId ? 'Salva Modifiche Transazione' : 'Registra Transazione'}
              </button>
              {editingAssetTxId && (
                <button
                  className="secondary-button"
                  type="button"
                  onClick={handleCancelEditAssetTransaction}
                  style={{ padding: '6px 12px', fontSize: '0.8rem', borderRadius: '8px' }}
                >
                  Annulla
                </button>
              )}
            </div>
          </form>
        </div>

        <div>
          <h3 style={{ fontSize: '0.85rem', marginBottom: '0.4rem', fontWeight: 650, textTransform: 'uppercase', letterSpacing: '0.03em', color: 'var(--muted)' }}>Registro Operazioni</h3>
          {txs.length === 0 ? (
            <p style={{ fontSize: '0.75rem', color: 'var(--muted)', fontStyle: 'italic', margin: 0 }}>Nessuna operazione registrata.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', maxHeight: '160px', overflowY: 'auto', paddingRight: '4px' }}>
              {txs.map((tx) => {
                const totalTxVal = tx.quantity * tx.unitValue;
                const isBeingEdited = editingAssetTxId === tx.id;
                return (
                  <div
                    key={tx.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '6px 8px',
                      border: isBeingEdited ? '1px solid var(--info)' : '1px solid var(--border)',
                      borderRadius: '8px',
                      fontSize: '0.75rem',
                      backgroundColor: isBeingEdited ? 'var(--info-soft)' : 'var(--overlay-subtle)',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span style={{ color: tx.kind === 'buy' ? 'var(--success)' : 'var(--danger)', fontWeight: 700, fontSize: '0.7rem' }}>
                          {tx.kind === 'buy' ? 'BUY' : 'SELL'}
                        </span>
                        <span style={{ color: 'var(--muted)', fontSize: '0.7rem' }}>{formatDisplayDate(tx.date)}</span>
                        {isBeingEdited && (
                          <span style={{ fontSize: '0.625rem', backgroundColor: 'var(--info)', color: 'var(--pill-primary-text)', padding: '1px 5px', borderRadius: '4px', fontWeight: 700, letterSpacing: '0.02em' }}>
                            IN MODIFICA
                          </span>
                        )}
                      </div>
                      <div style={{ marginTop: '2px', color: 'var(--text)' }}>
                        Qty: <strong>{tx.quantity}</strong> @ <strong>{tData ? formatTickerCurrency(tx.unitValue, tData.currency) : formatEuro(tx.unitValue)}</strong>
                      </div>
                      {tx.note ? <p style={{ fontSize: '0.65rem', color: 'var(--muted)', marginTop: '2px', margin: 0 }}>{tx.note}</p> : null}
                    </div>
                    <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
                      <strong style={{ color: 'var(--text)', fontFamily: 'var(--font-mono)' }}>{tData ? formatTickerCurrency(totalTxVal, tData.currency) : formatEuro(totalTxVal)}</strong>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <button
                          className="text-button"
                          type="button"
                          onClick={() => {
                            if (isBeingEdited) {
                              handleCancelEditAssetTransaction();
                            } else {
                              handleStartEditAssetTransaction(tx);
                            }
                          }}
                          style={{ color: isBeingEdited ? 'var(--warning)' : 'var(--info)', fontSize: '0.7rem', padding: 0, fontWeight: 500 }}
                        >
                          {isBeingEdited ? 'Annulla' : 'Modifica'}
                        </button>
                        <button
                          className="text-button"
                          type="button"
                          onClick={() => handleDeleteAssetTransaction(tx.id)}
                          style={{ color: 'var(--danger)', fontSize: '0.7rem', padding: 0 }}
                        >
                          Elimina
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderAssets = () => {
    const selectedAsset = assets.find((a) => a.id === selectedAssetIdForDetails) ?? null;
    const showPortfolioChart = assetPortfolioTrend.length > 1;

    return (
      <section className="section-grid assets-split-grid">
        <div className="panel panel-large" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <div className="panel-header panel-header-wrap" style={{ borderBottom: '1px solid var(--border)', paddingBottom: '0.75rem', marginBottom: '0.25rem' }}>
            <div>
              <p className="section-label" style={{ margin: 0, textTransform: 'uppercase', letterSpacing: '0.05em', fontSize: '0.75rem', color: 'var(--muted)' }}>Portafoglio Asset</p>
              <h2 style={{ fontSize: '1.35rem', fontWeight: 700, margin: '4px 0 0 0' }}>Strumenti & Investimenti</h2>
            </div>
            <div className="panel-actions" style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
              {assets.some((a) => a.ticker) && (
                <button
                  className="pill pill-soft"
                  type="button"
                  onClick={() => fetchAllTickers(true)}
                  disabled={isFetchingTickers}
                  style={{
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    backgroundColor: isFetchingTickers ? 'var(--overlay-subtle)' : 'var(--info-soft)',
                    borderColor: 'var(--info-border)',
                    color: 'var(--info)',
                    padding: '4px 10px',
                    borderRadius: '999px',
                    fontSize: '0.75rem',
                    fontWeight: 500,
                  }}
                >
                  {isFetchingTickers ? 'Aggiornamento...' : '🔄 Aggiorna Quotazioni'}
                </button>
              )}
              <span className="pill pill-soft" style={{ fontSize: '0.75rem', padding: '4px 10px', borderRadius: '999px', backgroundColor: 'var(--success-soft)', color: 'var(--success)', border: '1px solid var(--success-border)' }}>
                Totale: {formatEuro(assetMarketValue)}
              </span>
              <button className="primary-button" type="button" onClick={startNewAsset} style={{ padding: '5px 10px', fontSize: '0.75rem', borderRadius: '8px' }}>
                + Nuovo Asset
              </button>
            </div>
          </div>

          {showPortfolioChart ? (
            <div className="asset-trend-card" style={{ padding: '1rem', border: '1px solid var(--border)', borderRadius: '16px', backgroundColor: 'var(--overlay-subtle)' }}>
              <div className="asset-trend-copy" style={{ paddingBottom: '0.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem' }}>
                <div style={{ flex: '1 1 240px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <p className="panel-title" style={{ fontSize: '0.75rem', margin: 0, textTransform: 'uppercase', color: 'var(--muted)', letterSpacing: '0.02em' }}>
                      {portfolioChartMode === 'total' ? 'Andamento Totale di Portafoglio' : 'Andamento Quotazioni (Escluse Transazioni)'}
                    </p>
                    <span style={{
                      fontSize: '0.65rem',
                      padding: '2px 7px',
                      borderRadius: '4px',
                      backgroundColor: portfolioChartMode === 'total' ? 'var(--info-soft)' : 'var(--success-soft)',
                      color: portfolioChartMode === 'total' ? 'var(--info)' : 'var(--success)',
                      border: `1px solid ${portfolioChartMode === 'total' ? 'var(--info-border)' : 'var(--success-border)'}`,
                      fontWeight: 600
                    }}>
                      {portfolioChartMode === 'total' ? 'Transazioni + Quotazioni' : 'Solo Quotazioni (Time-Weighted)'}
                    </span>
                  </div>
                  <h3 style={{ fontSize: '0.95rem', margin: '3px 0 0 0', fontWeight: 600 }}>
                    {portfolioChartMode === 'total' ? 'Evoluzione del Capitale Investito' : 'Rendimento Puro delle Quotazioni di Mercato'}
                  </h3>
                  <p style={{ margin: '3px 0 6px 0', fontSize: '0.72rem', color: 'var(--muted)', lineHeight: 1.4 }}>
                    {portfolioChartMode === 'total'
                      ? 'La curva varia sia per le transazioni (acquisti, vendite, nuovi versamenti) sia per le oscillazioni quotidiane delle quotazioni di mercato.'
                      : 'Influenza delle transazioni neutralizzata: il grafico isola il rendimento reale delle quotazioni di mercato (Time-Weighted Return), eliminando i salti dovuti a versamenti o prelievi.'}
                  </p>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', gap: '4px', backgroundColor: 'var(--overlay-subtle)', padding: '2px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                      <button
                        type="button"
                        className={`pill-button ${portfolioChartMode === 'total' ? 'active' : ''}`}
                        onClick={() => setPortfolioChartMode('total')}
                        style={{
                          padding: '4px 9px',
                          borderRadius: '6px',
                          fontSize: '0.72rem',
                          backgroundColor: portfolioChartMode === 'total' ? 'var(--info)' : 'transparent',
                          color: portfolioChartMode === 'total' ? 'var(--on-solid)' : 'var(--muted)',
                          border: 'none',
                          cursor: 'pointer',
                          fontWeight: 500,
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                        title="Mostra il valore in Euro (€), combinando transazioni e quotazioni"
                      >
                        💼 Valore Totale (€)
                      </button>
                      <button
                        type="button"
                        className={`pill-button ${portfolioChartMode === 'no-transactions' ? 'active' : ''}`}
                        onClick={() => setPortfolioChartMode('no-transactions')}
                        style={{
                          padding: '4px 9px',
                          borderRadius: '6px',
                          fontSize: '0.72rem',
                          backgroundColor: portfolioChartMode === 'no-transactions' ? 'var(--success-strong)' : 'transparent',
                          color: portfolioChartMode === 'no-transactions' ? 'var(--on-solid)' : 'var(--muted)',
                          border: 'none',
                          cursor: 'pointer',
                          fontWeight: 500,
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                        title="Elimina l'influenza delle transazioni: mostra la pura variazione percentuale % delle quotazioni di mercato"
                      >
                        📈 Senza Transazioni (Quotazioni %)
                      </button>
                    </div>

                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '0.72rem', color: 'var(--text)', userSelect: 'none', padding: '3px 6px', borderRadius: '6px', backgroundColor: 'var(--overlay-subtle)', border: '1px solid var(--border)' }}>
                      <input
                        type="checkbox"
                        checked={portfolioChartMode === 'no-transactions'}
                        onChange={(e) => setPortfolioChartMode(e.target.checked ? 'no-transactions' : 'total')}
                        style={{ cursor: 'pointer', accentColor: 'var(--success)' }}
                      />
                      <span style={{ color: portfolioChartMode === 'no-transactions' ? 'var(--success)' : 'var(--muted)', fontWeight: portfolioChartMode === 'no-transactions' ? 600 : 400 }}>
                        Elimina influenza transazioni
                      </span>
                    </label>
                  </div>

                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <label style={{ display: 'flex', flexDirection: 'column', fontSize: '0.7rem', color: 'var(--muted)' }}>
                      <span>Inizio intervallo</span>
                      <DateInput
                        value={assetRange.start}
                        onChange={(e) => setAssetRange(curr => ({ ...curr, start: e.target.value }))}
                        style={{
                          background: 'var(--input-bg)',
                          border: '1px solid var(--border)',
                          borderRadius: '8px',
                          padding: '4px 6px',
                          color: 'var(--text)',
                          marginTop: '2px',
                          font: 'inherit',
                          fontSize: '0.75rem'
                        }}
                      />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', fontSize: '0.7rem', color: 'var(--muted)' }}>
                      <span>Fine intervallo</span>
                      <DateInput
                        value={assetRange.end}
                        onChange={(e) => setAssetRange(curr => ({ ...curr, end: e.target.value }))}
                        style={{
                          background: 'var(--input-bg)',
                          border: '1px solid var(--border)',
                          borderRadius: '8px',
                          padding: '4px 6px',
                          color: 'var(--text)',
                          marginTop: '2px',
                          font: 'inherit',
                          fontSize: '0.75rem'
                        }}
                      />
                    </label>
                  </div>
                  <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <button className="pill" type="button" onClick={() => setAssetPresetRange('questo-mese')} style={{ fontSize: '0.65rem', padding: '3px 8px', borderRadius: '6px', cursor: 'pointer', border: '1px solid var(--border)', backgroundColor: 'var(--overlay-subtle)', color: 'var(--text)' }}>Questo mese</button>
                    <button className="pill" type="button" onClick={() => setAssetPresetRange('mese-scorso')} style={{ fontSize: '0.65rem', padding: '3px 8px', borderRadius: '6px', cursor: 'pointer', border: '1px solid var(--border)', backgroundColor: 'var(--overlay-subtle)', color: 'var(--text)' }}>Mese scorso</button>
                    <button className="pill" type="button" onClick={() => setAssetPresetRange('ultimi-3-mesi')} style={{ fontSize: '0.65rem', padding: '3px 8px', borderRadius: '6px', cursor: 'pointer', border: '1px solid var(--border)', backgroundColor: 'var(--overlay-subtle)', color: 'var(--text)' }}>3 Mesi</button>
                    <button className="pill" type="button" onClick={() => setAssetPresetRange('quest-anno')} style={{ fontSize: '0.65rem', padding: '3px 8px', borderRadius: '6px', cursor: 'pointer', border: '1px solid var(--border)', backgroundColor: 'var(--overlay-subtle)', color: 'var(--text)' }}>Anno</button>
                    <button className="pill" type="button" onClick={() => setAssetPresetRange('tutto')} style={{ fontSize: '0.65rem', padding: '3px 8px', borderRadius: '6px', cursor: 'pointer', border: '1px solid var(--border)', backgroundColor: 'var(--overlay-subtle)', color: 'var(--text)' }}>Tutto</button>
                  </div>
                </div>
              </div>
                
                {assets.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', borderTop: '1px solid var(--border)', paddingTop: '0.5rem', marginTop: '0.5rem' }}>
                    <span style={{ fontSize: '0.7rem', fontWeight: 500, color: 'var(--muted)' }}>Filtra strumenti nel grafico:</span>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {assets.map((asset) => {
                        const isSelected = selectedAssetIdsForChart.length === 0 || selectedAssetIdsForChart.includes(asset.id);
                        return (
                          <button
                            key={asset.id}
                            className="pill"
                            type="button"
                            onClick={() => {
                              let currentSelected = selectedAssetIdsForChart.length === 0 ? assets.map(a => a.id) : [...selectedAssetIdsForChart];
                              if (currentSelected.includes(asset.id)) {
                                currentSelected = currentSelected.filter(id => id !== asset.id);
                              } else {
                                currentSelected.push(asset.id);
                              }
                              if (currentSelected.length === assets.length) {
                                setSelectedAssetIdsForChart([]);
                              } else {
                                setSelectedAssetIdsForChart(currentSelected);
                              }
                            }}
                            style={{
                              fontSize: '0.68rem',
                              padding: '2px 8px',
                              borderRadius: '999px',
                              border: '1px solid var(--border)',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              backgroundColor: isSelected ? 'var(--info-soft)' : 'var(--overlay-subtle)',
                              color: isSelected ? 'var(--info)' : 'var(--muted)',
                              borderColor: isSelected ? 'var(--info-border)' : 'var(--border)',
                              transition: 'all 0.15s ease',
                            }}
                          >
                            <span style={{
                              width: '5px',
                              height: '5px',
                              borderRadius: '50%',
                              backgroundColor: isSelected ? 'var(--info)' : 'var(--overlay-strong)'
                            }} />
                            {asset.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

              <div className="line-chart asset-line-chart" aria-label="Andamento del portafoglio asset" style={{ height: '110px', position: 'relative' }}>
                <div className="line-chart-scale" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', height: '100%', position: 'absolute', left: 0, top: 0, fontSize: '0.65rem', color: 'var(--muted)', zIndex: 1, pointerEvents: 'none', padding: '4px 0' }}>
                  <span>{portfolioChartMode === 'no-transactions' ? `${assetTrendMax >= 0 ? '+' : ''}${formatNumber(assetTrendMax, 2)}%` : formatEuro(assetTrendMax)}</span>
                  <span>{portfolioChartMode === 'no-transactions' ? `${assetTrendMin >= 0 ? '+' : ''}${formatNumber(assetTrendMin, 2)}%` : formatEuro(assetTrendMin)}</span>
                </div>
                <svg 
                  viewBox="0 0 100 100" 
                  preserveAspectRatio="none" 
                  role="img" 
                  aria-hidden="true"
                  onMouseMove={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    const x = event.clientX - rect.left;
                    const pctX = (x / rect.width) * 100;
                    const numPoints = assetPortfolioTrend.length;
                    if (numPoints > 0) {
                      let closestIdx = 0;
                      let minDiff = Infinity;
                      for (let i = 0; i < numPoints; i++) {
                        const ptX = numPoints > 1 ? (i / (numPoints - 1)) * 100 : 100;
                        const diff = Math.abs(ptX - pctX);
                        if (diff < minDiff) {
                          minDiff = diff;
                          closestIdx = i;
                        }
                      }
                      setHoveredPointIndex(closestIdx);
                    }
                  }}
                  onMouseLeave={() => setHoveredPointIndex(null)}
                  style={{ cursor: 'crosshair', overflow: 'visible', width: '100%', height: '100%' }}
                >
                  <defs>
                    <linearGradient id="assetTrendStrokeTotal" x1="0%" x2="100%" y1="0%" y2="0%">
                      <stop offset="0%" stopColor="var(--accent)" />
                      <stop offset="100%" stopColor="var(--info)" />
                    </linearGradient>
                    <linearGradient id="assetTrendStrokeNoTx" x1="0%" x2="100%" y1="0%" y2="0%">
                      <stop offset="0%" stopColor="var(--success)" />
                      <stop offset="100%" stopColor="var(--success-strong)" />
                    </linearGradient>
                  </defs>

                  {portfolioChartMode === 'no-transactions' && assetTrendMin < 0 && assetTrendMax > 0 && (() => {
                    const zeroY = 100 - ((0 - assetTrendMin) / (assetTrendMax - assetTrendMin || 1)) * 76 - 8;
                    return (
                      <line
                        x1={0}
                        y1={zeroY}
                        x2={100}
                        y2={zeroY}
                        stroke="var(--chart-grid)"
                        strokeWidth={0.5}
                        strokeDasharray="2,2"
                      />
                    );
                  })()}

                  <path
                    className="line-chart-area"
                    d={`M 0 100 ${assetPortfolioTrend
                      .map((point, index) => {
                        const x = assetPortfolioTrend.length > 1 ? (index / (assetPortfolioTrend.length - 1)) * 100 : 100;
                        const y = 100 - ((point.value - assetTrendMin) / (assetTrendMax - assetTrendMin || 1)) * 76 - 8;
                        return `L ${x.toFixed(2)} ${y.toFixed(2)}`;
                      })
                      .join(' ')} L 100 100 Z`}
                    fill={portfolioChartMode === 'total' ? 'var(--info-soft)' : 'var(--success-soft)'}
                  />
                  <path
                    className="line-chart-line"
                    d={assetPortfolioTrend
                      .map((point, index) => {
                        const x = assetPortfolioTrend.length > 1 ? (index / (assetPortfolioTrend.length - 1)) * 100 : 100;
                        const y = 100 - ((point.value - assetTrendMin) / (assetTrendMax - assetTrendMin || 1)) * 76 - 8;
                        return `${index === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`;
                      })
                      .join(' ')}
                    stroke={portfolioChartMode === 'total' ? 'url(#assetTrendStrokeTotal)' : 'url(#assetTrendStrokeNoTx)'}
                    strokeWidth={1.5}
                    fill="none"
                  />

                  {/* Interactive guides */}
                  {hoveredPointIndex !== null && assetPortfolioTrend[hoveredPointIndex] && (
                    <>
                      <line
                        x1={(hoveredPointIndex / (assetPortfolioTrend.length - 1)) * 100}
                        y1={0}
                        x2={(hoveredPointIndex / (assetPortfolioTrend.length - 1)) * 100}
                        y2={100}
                        stroke={portfolioChartMode === 'total' ? 'var(--info-border)' : 'var(--success-border)'}
                        strokeWidth={0.4}
                        strokeDasharray="1.5,1.5"
                      />
                      {(() => {
                        const point = assetPortfolioTrend[hoveredPointIndex];
                        const x = assetPortfolioTrend.length > 1 ? (hoveredPointIndex / (assetPortfolioTrend.length - 1)) * 100 : 100;
                        const y = 100 - ((point.value - assetTrendMin) / (assetTrendMax - assetTrendMin || 1)) * 76 - 8;
                        const guideColor = portfolioChartMode === 'total' ? 'var(--info)' : 'var(--success)';
                        return (
                          <>
                            <circle
                              cx={x}
                              cy={y}
                              r={1.8}
                              fill={guideColor}
                              stroke="var(--bg)"
                              strokeWidth={0.4}
                            />
                            <circle
                              cx={x}
                              cy={y}
                              r={3.5}
                              fill="none"
                              stroke={guideColor}
                              strokeWidth={0.2}
                              opacity={0.6}
                            />
                          </>
                        );
                      })()}
                    </>
                  )}
                </svg>

                {/* Tooltip Overlay */}
                {hoveredPointIndex !== null && assetPortfolioTrend[hoveredPointIndex] && (
                  <div
                    style={{
                      position: 'absolute',
                      top: '-50px',
                      left: `${Math.max(12, Math.min(88, (hoveredPointIndex / (assetPortfolioTrend.length - 1)) * 100))}%`,
                      transform: 'translateX(-50%)',
                      backgroundColor: 'var(--panel-strong)',
                      border: `1px solid ${portfolioChartMode === 'total' ? 'var(--info-border)' : 'var(--success-border)'}`,
                      borderRadius: '8px',
                      padding: '4px 8px',
                      color: 'var(--text)',
                      pointerEvents: 'none',
                      zIndex: 10,
                      boxShadow: '0 4px 14px var(--scrim)',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '1px',
                      backdropFilter: 'blur(4px)',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    <span style={{ color: 'var(--muted)', fontSize: '0.625rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.02em' }}>
                      {assetPortfolioTrend[hoveredPointIndex].label}
                    </span>
                    <strong style={{
                      color: portfolioChartMode === 'no-transactions'
                        ? (assetPortfolioTrend[hoveredPointIndex].value >= 0 ? 'var(--success)' : 'var(--danger)')
                        : 'var(--info)',
                      fontSize: '0.8rem',
                      fontFamily: 'var(--font-mono)'
                    }}>
                      {portfolioChartMode === 'no-transactions'
                        ? `${assetPortfolioTrend[hoveredPointIndex].value >= 0 ? '+' : ''}${formatNumber(assetPortfolioTrend[hoveredPointIndex].value, 2)}%`
                        : formatEuro(assetPortfolioTrend[hoveredPointIndex].value)}
                    </strong>
                    {portfolioChartMode === 'no-transactions' && (
                      <span style={{ fontSize: '0.55rem', color: 'var(--muted)', marginTop: '-2px' }}>
                        Rendimento quotazioni
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="asset-trend-points" style={{ marginTop: '0.5rem', display: 'flex', justifyContent: 'space-between', gap: '8px', borderTop: '1px solid var(--border)', paddingTop: '6px' }}>
                {assetPortfolioTrend.slice(-4).map((point) => (
                  <div className="asset-trend-point" key={`${point.label}-${point.value}`} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1 }}>
                    <span style={{ fontSize: '0.65rem', color: 'var(--muted)' }}>{point.label}</span>
                    <strong style={{
                      fontSize: '0.75rem',
                      color: portfolioChartMode === 'no-transactions'
                        ? (point.value >= 0 ? 'var(--success)' : 'var(--danger)')
                        : 'var(--muted)',
                      fontFamily: 'var(--font-mono)'
                    }}>
                      {portfolioChartMode === 'no-transactions'
                        ? `${point.value >= 0 ? '+' : ''}${formatNumber(point.value, 2)}%`
                        : formatEuro(point.value)}
                    </strong>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div style={{ padding: '16px', border: '1px dashed var(--border)', borderRadius: '16px', textAlign: 'center', backgroundColor: 'var(--overlay-subtle)', color: 'var(--muted)', margin: '0.25rem 0' }}>
              <p style={{ fontSize: '0.8rem', margin: 0, fontWeight: 500 }}>Nessun grafico di portafoglio disponibile.</p>
              <p style={{ fontSize: '0.7rem', margin: '4px 0 0 0', opacity: 0.75 }}>Fornisci degli strumenti con transazioni storiche per tracciare la crescita cumulativa.</p>
            </div>
          )}

          <div className="asset-summary-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' }}>
            <article className="mini-stat-card" style={{ padding: '12px', borderRadius: '12px', border: '1px solid var(--border)', backgroundColor: 'var(--overlay-subtle)' }}>
              <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.02em' }}>Valore di Mercato</span>
              <strong style={{ fontSize: '1.05rem', display: 'block', marginTop: '2px', color: 'var(--success)' }}>{formatEuro(assetMarketValue)}</strong>
              <p style={{ fontSize: '0.68rem', color: 'var(--muted)', margin: '4px 0 0 0', lineHeight: 1.25 }}>Valore attuale dei titoli.</p>
            </article>
            <article className="mini-stat-card" style={{ padding: '12px', borderRadius: '12px', border: '1px solid var(--border)', backgroundColor: 'var(--overlay-subtle)' }}>
              <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.02em' }}>Strumenti</span>
              <strong style={{ fontSize: '1.05rem', display: 'block', marginTop: '2px', color: 'var(--muted)' }}>{assets.length}</strong>
              <p style={{ fontSize: '0.68rem', color: 'var(--muted)', margin: '4px 0 0 0', lineHeight: 1.25 }}>Quantità di asset unici.</p>
            </article>
            <article className="mini-stat-card" style={{ padding: '12px', borderRadius: '12px', border: '1px solid var(--border)', backgroundColor: 'var(--overlay-subtle)' }}>
              <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.02em' }}>Patrimonio Totale</span>
              <strong style={{ fontSize: '1.05rem', display: 'block', marginTop: '2px', color: 'var(--info)' }}>{formatEuro(currentNetWorth)}</strong>
              <p style={{ fontSize: '0.68rem', color: 'var(--muted)', margin: '4px 0 0 0', lineHeight: 1.25 }}>Saldo conti + titoli.</p>
            </article>
          </div>

          {/* Asset Allocation Chart Card */}
          <div className="asset-allocation-card" style={{ padding: '1.25rem', border: '1px solid var(--border)', borderRadius: '16px', backgroundColor: 'var(--overlay-subtle)', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div>
              <p className="panel-title" style={{ fontSize: '0.75rem', margin: 0, textTransform: 'uppercase', color: 'var(--muted)', letterSpacing: '0.02em' }}>Ripartizione Patrimoniale</p>
              <h3 style={{ fontSize: '0.95rem', margin: '2px 0 0 0', fontWeight: 600 }}>Allocazione di Asset &amp; Liquidità</h3>
              <p style={{ margin: '4px 0 0 0', fontSize: '0.75rem', color: 'var(--muted)', lineHeight: '1.3' }}>
                Suddivisione percentuale del capitale totale tra la liquidità liquida nei conti correnti e gli investimenti in portafoglio.
              </p>
            </div>

            {assetAllocationData.list.length === 0 ? (
              <div style={{ padding: '24px', border: '1px dashed var(--border)', borderRadius: '12px', textAlign: 'center', color: 'var(--muted)', fontSize: '0.8rem' }}>
                <p style={{ margin: 0, fontWeight: 500 }}>Nessuna allocazione disponibile.</p>
                <p style={{ margin: '4px 0 0 0', fontSize: '0.7rem', opacity: 0.75 }}>Aggiungi dei fondi nei conti in Settings o crea degli asset per visualizzare il grafico di ripartizione.</p>
              </div>
            ) : (
              <div className="pie-chart-container" style={{ display: 'flex', gap: '32px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center', marginTop: '4px' }}>
                
                {/* SVG DONUT CHART */}
                <div style={{ position: 'relative', width: '160px', height: '160px', flexShrink: 0 }}>
                  <svg viewBox="0 0 120 120" style={{ width: '100%', height: '100%', overflow: 'visible' }}>
                    <g>
                      {(() => {
                        let currentAngle = 0;
                        return assetAllocationData.list.map((item) => {
                          const angleSpan = (item.value / assetAllocationData.total) * 360;
                          const startAngle = currentAngle;
                          const endAngle = currentAngle + angleSpan;
                          currentAngle = endAngle;

                          const isHovered = hoveredAllocationSlice?.name === item.label;
                          const scale = isHovered ? 1.05 : 1.0;
                          const slicePath = getDonutSlicePath(60, 60, 24 * scale, 42 * scale, startAngle, endAngle);

                          return (
                            <path
                              key={`alloc-slice-${item.key}`}
                              d={slicePath}
                              fill={item.color}
                              stroke="var(--bg)"
                              strokeWidth="1.2"
                              style={{ transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)', cursor: 'pointer' }}
                              onMouseEnter={() => {
                                setHoveredAllocationSlice({
                                  name: item.label,
                                  value: item.value,
                                  percentage: item.percentage,
                                  color: item.color,
                                });
                              }}
                              onMouseLeave={() => {
                                setHoveredAllocationSlice(null);
                              }}
                            />
                          );
                        });
                      })()}
                    </g>
                  </svg>
                  
                  {/* Center Text (dynamic) */}
                  <div style={{
                    position: 'absolute',
                    top: '50%',
                    left: '50%',
                    transform: 'translate(-50%, -50%)',
                    textAlign: 'center',
                    pointerEvents: 'none',
                    width: '85px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'center',
                    alignItems: 'center'
                  }}>
                    {hoveredAllocationSlice ? (
                      <>
                        <span style={{ fontSize: '0.625rem', color: 'var(--muted)', fontWeight: 600, display: 'block', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap', width: '100%', textTransform: 'uppercase' }}>
                          {hoveredAllocationSlice.name}
                        </span>
                        <strong style={{ fontSize: '0.8rem', color: hoveredAllocationSlice.color, fontFamily: 'var(--font-mono)', display: 'block', marginTop: '1px' }}>
                          {formatNumber(hoveredAllocationSlice.percentage, 1)}%
                        </strong>
                      </>
                    ) : (
                      <>
                        <span style={{ fontSize: '0.625rem', color: 'var(--muted)', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.02em' }}>Totale</span>
                        <strong style={{ fontSize: '0.725rem', color: 'var(--text)', fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap', display: 'block', marginTop: '1px' }}>
                          {formatEuro(assetAllocationData.total)}
                        </strong>
                      </>
                    )}
                  </div>
                </div>

                {/* Legend and stats */}
                <div style={{ flex: 1, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '8px', minWidth: '180px' }}>
                  {assetAllocationData.list.map((item) => {
                    const isHovered = hoveredAllocationSlice?.name === item.label;
                    return (
                      <div
                        key={`alloc-legend-${item.key}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '10px',
                          padding: '8px 10px',
                          borderRadius: '10px',
                          backgroundColor: isHovered ? 'var(--overlay-subtle)' : 'transparent',
                          border: isHovered ? '1px solid var(--border)' : '1px solid transparent',
                          transition: 'all 0.15s ease',
                          cursor: 'pointer'
                        }}
                        onMouseEnter={() => {
                          setHoveredAllocationSlice({
                            name: item.label,
                            value: item.value,
                            percentage: item.percentage,
                            color: item.color,
                          });
                        }}
                        onMouseLeave={() => {
                          setHoveredAllocationSlice(null);
                        }}
                      >
                        <span style={{
                          width: '10px',
                          height: '10px',
                          borderRadius: '50%',
                          backgroundColor: item.color,
                          flexShrink: 0,
                          boxShadow: isHovered ? `0 0 8px ${item.color}` : 'none',
                          transition: 'all 0.15s ease'
                        }} />
                        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                          <span style={{ fontSize: '0.75rem', color: isHovered ? 'var(--text)' : 'var(--muted)', fontWeight: isHovered ? 600 : 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.label}
                          </span>
                          <span style={{ fontSize: '0.68rem', color: 'var(--muted)', fontFamily: 'var(--font-mono)', marginTop: '1px' }}>
                            {formatEuro(item.value)} <span style={{ opacity: 0.7, fontSize: '0.625rem' }}>({formatNumber(item.percentage, 1)}%)</span>
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Asset Filtering and Sorting Bar */}
          {assets.length > 0 && (
            <div className="asset-filters-bar" style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
              gap: '8px',
              padding: '12px',
              borderRadius: '16px',
              backgroundColor: 'var(--overlay-subtle)',
              border: '1px solid var(--border)',
              marginTop: '4px',
              marginBottom: '4px'
            }}>
              {/* Search Input */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)', fontWeight: 500 }}>Cerca</span>
                <input
                  type="text"
                  value={assetSearch}
                  onChange={(e) => setAssetSearch(e.target.value)}
                  placeholder="Nome o ticker..."
                  style={{
                    padding: '6px 10px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    backgroundColor: 'var(--input-bg)',
                    color: 'var(--text)',
                    fontSize: '0.8rem',
                    width: '100%'
                  }}
                />
              </div>

              {/* Category Filter */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)', fontWeight: 500 }}>Categoria</span>
                <select
                  value={assetFilterCategory}
                  onChange={(e) => setAssetFilterCategory(e.target.value)}
                  style={{
                    padding: '6px 10px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    backgroundColor: 'var(--input-bg)',
                    color: 'var(--text)',
                    fontSize: '0.8rem',
                    width: '100%'
                  }}
                >
                  <option value="">Tutte le categorie</option>
                  <option value="azioni_all">📊 Azioni &amp; ETF Azionari (Macro)</option>
                  <option value="obbligazioni_all">🏛️ Obbligazioni &amp; ETF Obbligazionari (Macro)</option>
                  <option value="etf_azionario">📈 Solo ETF Azionari</option>
                  <option value="etf_obbligazionario">🏛️ Solo ETF Obbligazionari</option>
                  <option value="azioni">🏢 Solo Azioni Singole</option>
                  <option value="obbligazioni">📜 Solo Obbligazioni Singole</option>
                  <option value="liquidita">💳 Liquidità / Depositi</option>
                  {uniqueAssetKinds
                    .filter((kind) => !['azioni', 'obbligazioni', 'etf', 'etf_azionario', 'etf_obbligazionario', 'liquidita'].includes(kind))
                    .map((kind) => (
                      <option key={kind} value={kind}>{formatAssetKindLabel(kind)}</option>
                    ))}
                </select>
              </div>

              {/* Institution Filter */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)', fontWeight: 500 }}>Istituzione</span>
                <select
                  value={assetFilterInstitution}
                  onChange={(e) => setAssetFilterInstitution(e.target.value)}
                  style={{
                    padding: '6px 10px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    backgroundColor: 'var(--input-bg)',
                    color: 'var(--text)',
                    fontSize: '0.8rem',
                    width: '100%'
                  }}
                >
                  <option value="">Tutte ({uniqueAssetInstitutions.length})</option>
                  {uniqueAssetInstitutions.map((inst) => (
                    <option key={inst} value={inst}>{inst}</option>
                  ))}
                </select>
              </div>

              {/* Sort By Selector */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)', fontWeight: 500 }}>Ordina per</span>
                <select
                  value={assetSortBy}
                  onChange={(e) => setAssetSortBy(e.target.value)}
                  style={{
                    padding: '6px 10px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    backgroundColor: 'var(--input-bg)',
                    color: 'var(--text)',
                    fontSize: '0.8rem',
                    width: '100%'
                  }}
                >
                  <option value="value">Valore Totale</option>
                  <option value="roi">Rendimento % (ROI)</option>
                  <option value="pmc">Prezzo Medio Carico (PMC)</option>
                  <option value="name">Nome</option>
                  <option value="qty">Quantità</option>
                  <option value="unitValue">Quotazione</option>
                </select>
              </div>

              {/* Sort Direction Toggle */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)', fontWeight: 500 }}>Ordinamento</span>
                <button
                  type="button"
                  onClick={() => setAssetSortOrder(prev => prev === 'asc' ? 'desc' : 'asc')}
                  style={{
                    padding: '6px 10px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    backgroundColor: 'var(--overlay-medium)',
                    color: 'var(--text)',
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    textAlign: 'center',
                    fontWeight: 500,
                    width: '100%'
                  }}
                >
                  {assetSortOrder === 'asc' ? '⬆️ Ascendente' : '⬇️ Discendente'}
                </button>
              </div>
            </div>
          )}

          {/* Header with Counter and Table/Cards View Toggle */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '6px', marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
            <span style={{ fontSize: '0.8rem', color: 'var(--muted)', fontWeight: 600 }}>
              {processedAssets.length} {processedAssets.length === 1 ? 'Strumento' : 'Strumenti in Portafoglio'}
            </span>
            <div style={{ display: 'flex', gap: '4px', backgroundColor: 'var(--overlay-subtle)', padding: '3px', borderRadius: '8px', border: '1px solid var(--border)' }}>
              <button
                type="button"
                onClick={() => setAssetViewMode('table')}
                style={{
                  padding: '4px 10px',
                  borderRadius: '6px',
                  fontSize: '0.74rem',
                  fontWeight: 600,
                  backgroundColor: assetViewMode === 'table' ? 'var(--accent)' : 'transparent',
                  color: assetViewMode === 'table' ? 'var(--pill-primary-text)' : 'var(--muted)',
                  border: 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                📊 Vista Tabella (con ROI)
              </button>
              <button
                type="button"
                onClick={() => setAssetViewMode('cards')}
                style={{
                  padding: '4px 10px',
                  borderRadius: '6px',
                  fontSize: '0.74rem',
                  fontWeight: 600,
                  backgroundColor: assetViewMode === 'cards' ? 'var(--accent)' : 'transparent',
                  color: assetViewMode === 'cards' ? 'var(--pill-primary-text)' : 'var(--muted)',
                  border: 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                🗂️ Vista Schede
              </button>
            </div>
          </div>

          <div className="asset-list" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {assets.length === 0 ? (
              <p style={{ fontSize: '0.8rem', color: 'var(--muted)', textAlign: 'center', fontStyle: 'italic', padding: '1.5rem 0' }}>Nessun asset in portafoglio. Creane uno usando il modulo a destra.</p>
            ) : processedAssets.length === 0 ? (
              <p style={{ fontSize: '0.8rem', color: 'var(--muted)', textAlign: 'center', fontStyle: 'italic', padding: '1.5rem 0' }}>Nessun asset corrisponde ai filtri impostati.</p>
            ) : assetViewMode === 'table' ? (
              <div className="transaction-table" style={{ width: '100%', overflowX: 'auto', borderRadius: '14px', border: '1px solid var(--border)', background: 'var(--overlay-subtle)' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border)' }}>
                      <th style={{ padding: '10px 14px', fontSize: '0.78rem', color: 'var(--muted)' }}>Strumento</th>
                      <th style={{ padding: '10px 12px', fontSize: '0.78rem', color: 'var(--muted)' }}>Classe</th>
                      <th style={{ padding: '10px 12px', fontSize: '0.78rem', textAlign: 'right', color: 'var(--muted)' }}>Quantità</th>
                      <th style={{ padding: '10px 12px', fontSize: '0.78rem', textAlign: 'right', color: 'var(--muted)' }} title="Prezzo Medio di Carico ponderato sulle transazioni storiche di acquisto">
                        PMC (Carico)
                      </th>
                      <th style={{ padding: '10px 12px', fontSize: '0.78rem', textAlign: 'right', color: 'var(--muted)' }}>Quotazione</th>
                      <th style={{ padding: '10px 12px', fontSize: '0.78rem', textAlign: 'right', color: 'var(--muted)' }}>Valore Attuale</th>
                      <th style={{ padding: '10px 14px', fontSize: '0.78rem', textAlign: 'right', color: 'var(--info)' }} title="Rendimento percentuale calcolato tra Prezzo Medio di Carico e Quotazione attuale">
                        Rendimento % (ROI)
                      </th>
                      <th style={{ padding: '10px 12px', fontSize: '0.78rem', textAlign: 'center', color: 'var(--muted)' }}>Azioni</th>
                    </tr>
                  </thead>
                  <tbody>
                    {processedAssets.map((asset) => {
                      const currentQty = getAssetCurrentQuantity(asset);
                      const tickerClean = asset.ticker ? asset.ticker.toUpperCase() : '';
                      const tData = tickerClean ? tickerData[tickerClean] : null;
                      const currentPrice = tData && typeof tData.price === 'number' ? tData.price : asset.unitValue;
                      const perf = computeAssetPerformance(asset, assetTransactions, currentPrice, currentQty);
                      const isSelected = selectedAssetIdForDetails === asset.id;

                      return (
                        <tr
                          key={asset.id}
                          onClick={() => {
                            if (selectedAssetIdForDetails !== asset.id) {
                              handleCancelEditAssetTransaction();
                            }
                            setSelectedAssetIdForDetails(asset.id);
                          }}
                          style={{
                            borderBottom: '1px solid var(--border)',
                            backgroundColor: isSelected ? 'var(--success-soft)' : 'transparent',
                            cursor: 'pointer',
                            transition: 'background-color 0.15s ease',
                          }}
                        >
                          <td style={{ padding: '12px 14px' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <strong style={{ fontSize: '0.88rem', color: 'var(--text)' }}>{asset.name}</strong>
                                {asset.ticker && (
                                  <span
                                    style={{
                                      fontSize: '0.625rem',
                                      fontWeight: 700,
                                      padding: '1px 5px',
                                      borderRadius: '4px',
                                      backgroundColor: 'var(--info-soft)',
                                      color: 'var(--info)',
                                      border: '1px solid var(--info-border)',
                                      fontFamily: 'var(--font-mono)',
                                    }}
                                  >
                                    {tickerClean}
                                  </span>
                                )}
                              </div>
                              <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>{asset.institution}</span>
                            </div>
                          </td>
                          <td style={{ padding: '12px' }}>
                            <span
                              style={{
                                fontSize: '0.72rem',
                                padding: '2px 8px',
                                borderRadius: '6px',
                                background: isAssetBondEtf(asset)
                                  ? 'var(--success-soft)'
                                  : isAssetEquityEtf(asset)
                                  ? 'var(--accent-soft)'
                                  : 'var(--overlay-medium)',
                                color: isAssetBondEtf(asset)
                                  ? 'var(--success)'
                                  : isAssetEquityEtf(asset)
                                  ? 'var(--chart-6)'
                                  : 'var(--text)',
                                fontWeight: 600,
                              }}
                            >
                              {formatAssetKindLabel(asset.kind, asset.etfSubtype)}
                            </span>
                          </td>
                          <td style={{ padding: '12px', textAlign: 'right', fontWeight: 600 }}>
                            {currentQty}
                          </td>
                          <td style={{ padding: '12px', textAlign: 'right' }}>
                            <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>
                              {formatEuro(perf.pmc)}
                            </div>
                            <div style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>
                              Cap: {formatEuro(perf.totalCostInvested)}
                            </div>
                          </td>
                          <td style={{ padding: '12px', textAlign: 'right' }}>
                            <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>
                              {tData && typeof tData.price === 'number'
                                ? formatTickerCurrency(tData.price, tData.currency)
                                : formatEuro(asset.unitValue)}
                            </div>
                            {tData && (
                              <div style={{ fontSize: '0.68rem', color: tData.price >= tData.previousClose ? 'var(--success)' : 'var(--danger)' }}>
                                ● {tData.price >= tData.previousClose ? '+' : ''}{formatNumber(((tData.price - tData.previousClose) / (tData.previousClose || 1) * 100), 2)}%
                              </div>
                            )}
                          </td>
                          <td style={{ padding: '12px', textAlign: 'right', fontWeight: 700, color: 'var(--success)' }}>
                            {tData ? formatTickerCurrency(perf.totalMarketValue, tData.currency) : formatEuro(perf.totalMarketValue)}
                          </td>
                          <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '1px' }}>
                              <span
                                style={{
                                  fontWeight: 700,
                                  fontSize: '0.9rem',
                                  color: perf.roiPercent > 0 ? 'var(--success)' : perf.roiPercent < 0 ? 'var(--danger)' : 'var(--muted)',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '2px',
                                }}
                              >
                                {perf.roiPercent > 0 ? '▲ +' : perf.roiPercent < 0 ? '▼ ' : ''}
                                {formatNumber(perf.roiPercent, 2)}%
                              </span>
                              <span
                                style={{
                                  fontSize: '0.72rem',
                                  color: perf.pnlEuro > 0 ? 'var(--success)' : perf.pnlEuro < 0 ? 'var(--danger)' : 'var(--muted)',
                                  opacity: 0.85,
                                  fontFamily: 'var(--font-mono)',
                                }}
                              >
                                {perf.pnlEuro >= 0 ? '+' : ''}{formatEuro(perf.pnlEuro)}
                              </span>
                            </div>
                          </td>
                          <td style={{ padding: '12px', textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
                            <div style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
                              <button
                                className="text-button"
                                type="button"
                                onClick={() => {
                                  if (selectedAssetIdForDetails !== asset.id) {
                                    handleCancelEditAssetTransaction();
                                  }
                                  setSelectedAssetIdForDetails(asset.id);
                                }}
                                style={{ fontSize: '0.72rem', color: 'var(--info)', padding: '2px 4px' }}
                                title="Visualizza transazioni e grafico specifico"
                              >
                                Dettagli
                              </button>
                              <button
                                className="text-button"
                                type="button"
                                onClick={(e) => { e.stopPropagation(); openEditAsset(asset); }}
                                style={{ fontSize: '0.72rem', color: 'var(--muted)', padding: '2px 4px' }}
                              >
                                Modifica
                              </button>
                              <button
                                className="text-button"
                                type="button"
                                onClick={(e) => { e.stopPropagation(); handleDeleteAssetDirect(asset.id); }}
                                style={{ fontSize: '0.72rem', color: 'var(--danger)', padding: '2px 4px' }}
                              >
                                Elimina
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  {processedAssets.length > 0 && (
                    <tfoot>
                      {(() => {
                        let totalCost = 0;
                        let totalMkt = 0;
                        processedAssets.forEach((asset) => {
                          const currentQty = getAssetCurrentQuantity(asset);
                          const tickerClean = asset.ticker ? asset.ticker.toUpperCase() : '';
                          const tData = tickerClean ? tickerData[tickerClean] : null;
                          const currentPrice = tData && typeof tData.price === 'number' ? tData.price : asset.unitValue;
                          const perf = computeAssetPerformance(asset, assetTransactions, currentPrice, currentQty);
                          totalCost += perf.totalCostInvested;
                          totalMkt += perf.totalMarketValue;
                        });
                        const totalPnl = totalMkt - totalCost;
                        const totalRoi = totalCost > 0 ? (totalPnl / totalCost) * 100 : 0;

                        return (
                          <tr style={{ background: 'var(--overlay-medium)', fontWeight: 700, borderTop: '2px solid var(--border)' }}>
                            <td colSpan={3} style={{ padding: '12px 14px', fontSize: '0.84rem' }}>
                              Totale Strumenti Filtrati ({processedAssets.length})
                            </td>
                            <td style={{ padding: '12px', textAlign: 'right', fontSize: '0.84rem' }}>
                              <div>{formatEuro(totalCost)}</div>
                              <span style={{ fontSize: '0.68rem', color: 'var(--muted)', fontWeight: 400 }}>Capitale Investito</span>
                            </td>
                            <td style={{ padding: '12px' }}></td>
                            <td style={{ padding: '12px', textAlign: 'right', fontSize: '0.9rem', color: 'var(--success)' }}>
                              <div>{formatEuro(totalMkt)}</div>
                              <span style={{ fontSize: '0.68rem', color: 'var(--muted)', fontWeight: 400 }}>Controvalore Attuale</span>
                            </td>
                            <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
                                <span style={{ fontSize: '0.95rem', color: totalRoi >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                                  {totalRoi > 0 ? '▲ +' : totalRoi < 0 ? '▼ ' : ''}{formatNumber(totalRoi, 2)}%
                                </span>
                                <span style={{ fontSize: '0.72rem', color: totalPnl >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                                  {totalPnl >= 0 ? '+' : ''}{formatEuro(totalPnl)}
                                </span>
                              </div>
                            </td>
                            <td></td>
                          </tr>
                        );
                      })()}
                    </tfoot>
                  )}
                </table>
              </div>
            ) : (
              processedAssets.map((asset) => {
                const currentQty = getAssetCurrentQuantity(asset);
                const tickerClean = asset.ticker ? asset.ticker.toUpperCase() : '';
                const tData = tickerClean ? tickerData[tickerClean] : null;
                const currentPrice = tData && typeof tData.price === 'number' ? tData.price : asset.unitValue;
                const perf = computeAssetPerformance(asset, assetTransactions, currentPrice, currentQty);
                const totalValue = perf.totalMarketValue;

                return (
                  <article
                    className={`asset-card ${selectedAssetIdForDetails === asset.id ? 'active-asset-card' : ''}`}
                    key={asset.id}
                    onClick={() => {
                      if (selectedAssetIdForDetails !== asset.id) {
                        handleCancelEditAssetTransaction();
                      }
                      setSelectedAssetIdForDetails(asset.id);
                    }}
                    style={{
                      padding: '16px 18px',
                      borderRadius: '16px',
                      border: '1px solid var(--border)',
                      backgroundColor: selectedAssetIdForDetails === asset.id ? 'var(--success-soft)' : 'var(--overlay-subtle)',
                      borderLeft: selectedAssetIdForDetails === asset.id ? '4px solid var(--success)' : '1px solid var(--border)',
                      transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                      boxShadow: selectedAssetIdForDetails === asset.id ? '0 4px 12px var(--shadow-sm)' : 'none',
                      cursor: 'pointer'
                    }}
                  >
                    <div className="asset-card-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                      <div>
                        <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '1.15rem', fontWeight: 500, margin: 0, color: 'var(--text)', letterSpacing: '-0.02em' }}>
                          {asset.name}
                          {asset.ticker ? (
                            <span className="ticker-badge" style={{
                              fontSize: '0.625rem',
                              fontWeight: 700,
                              padding: '2px 6px',
                              borderRadius: '4px',
                              backgroundColor: 'var(--info-soft)',
                              color: 'var(--info)',
                              border: '1px solid var(--info-border)',
                              letterSpacing: '0.03em',
                              fontFamily: 'var(--font-mono)'
                            }}>
                              {tickerClean}
                            </span>
                          ) : null}
                        </h3>
                        <p style={{ margin: '6px 0 0 0', fontSize: '0.78rem', color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span>{formatAssetKindLabel(asset.kind, asset.etfSubtype)} · <strong style={{ color: 'var(--text)', fontWeight: 500 }}>{asset.institution}</strong></span>
                          {(asset.kind.includes('etf') || asset.etfSubtype) && (
                            <span
                              style={{
                                fontSize: '0.68rem',
                                padding: '2px 8px',
                                borderRadius: '6px',
                                fontWeight: 650,
                                background: isAssetBondEtf(asset) ? 'var(--success-soft)' : 'var(--accent-soft)',
                                color: isAssetBondEtf(asset) ? 'var(--success)' : 'var(--chart-6)',
                                border: `1px solid ${isAssetBondEtf(asset) ? 'var(--success-border)' : 'var(--chart-6)'}`,
                              }}
                            >
                              {isAssetBondEtf(asset) ? '🏛️ ETF Obbligazionario (conta in Obbligazioni)' : '📈 ETF Azionario (conta in Azioni)'}
                            </span>
                          )}
                        </p>
                      </div>
                      <div className="asset-card-meta" style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                        <strong style={{ fontSize: '1.2rem', color: 'var(--success)', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                          {tData ? formatTickerCurrency(totalValue, tData.currency) : formatEuro(totalValue)}
                        </strong>
                        <div style={{ display: 'flex', gap: '8px', marginTop: '6px', justifyContent: 'flex-end', alignItems: 'center' }}>
                          <button
                            className="text-button"
                            type="button"
                            onClick={() => {
                              if (selectedAssetIdForDetails !== asset.id) {
                                handleCancelEditAssetTransaction();
                              }
                              setSelectedAssetIdForDetails(asset.id);
                            }}
                            style={{ fontSize: '0.725rem', padding: 0, color: 'var(--info)', fontWeight: 500 }}
                          >
                            Dettagli & Transazioni
                          </button>
                          <button className="text-button" type="button" onClick={(e) => { e.stopPropagation(); openEditAsset(asset); }} style={{ fontSize: '0.725rem', padding: 0, color: 'var(--muted)', fontWeight: 500 }}>
                            Modifica
                          </button>
                          <button
                            className="text-button"
                            type="button"
                            onClick={(e) => { e.stopPropagation(); handleDeleteAssetDirect(asset.id); }}
                            style={{
                              fontSize: '0.725rem',
                              padding: 0,
                              color: 'var(--danger)',
                              fontWeight: 600,
                              textDecoration: 'none',
                              cursor: 'pointer',
                            }}
                          >
                            Elimina
                          </button>
                        </div>
                      </div>
                    </div>
                    <div className="asset-details" style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', fontSize: '0.78rem', color: 'var(--muted)', marginTop: '10px', borderTop: '1px solid var(--border)', paddingTop: '8px', alignItems: 'center' }}>
                      <span>Qta: <strong style={{ color: 'var(--text)' }}>{currentQty}</strong></span>
                      <span>PMC: <strong style={{ color: 'var(--text)' }}>{formatEuro(perf.pmc)}</strong></span>
                      <span>Quotazione: <strong style={{ color: 'var(--text)' }}>{tData && typeof tData.price === 'number' ? formatTickerCurrency(tData.price, tData.currency) : formatEuro(asset.unitValue)}</strong></span>
                      <span style={{ color: perf.roiPercent > 0 ? 'var(--success)' : perf.roiPercent < 0 ? 'var(--danger)' : 'var(--muted)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        ROI: {perf.roiPercent > 0 ? '▲ +' : perf.roiPercent < 0 ? '▼ ' : ''}{formatNumber(perf.roiPercent, 2)}%
                        <span style={{ fontSize: '0.72rem', opacity: 0.85, fontWeight: 500 }}>({perf.pnlEuro >= 0 ? '+' : ''}{formatEuro(perf.pnlEuro)})</span>
                      </span>
                      {tData ? (
                        <span style={{ color: tData.price >= tData.previousClose ? 'var(--success)' : 'var(--danger)', display: 'flex', alignItems: 'center', gap: '4px', marginLeft: 'auto' }}>
                          <span style={{ fontSize: '0.55rem' }}>●</span> Oggi: <strong style={{ fontFamily: 'var(--font-mono)', color: 'var(--text)' }}>{formatTickerCurrency(tData.price, tData.currency)}</strong>
                          <span style={{ fontSize: '0.7rem', fontWeight: 600 }}>
                            ({tData.price >= tData.previousClose ? '+' : ''}{formatNumber(((tData.price - tData.previousClose) / (tData.previousClose || 1) * 100), 2)}%)
                          </span>
                        </span>
                      ) : null}
                    </div>
                    {asset.note ? (
                      <p className="asset-note" style={{ margin: '8px 0 0 0', fontSize: '0.725rem', color: 'var(--muted)', fontStyle: 'italic', backgroundColor: 'var(--overlay-subtle)', padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                        {asset.note}
                      </p>
                    ) : null}
                  </article>
                );
              })
            )}
          </div>
        </div>

        {selectedAsset ? renderAssetDetailsPanel(selectedAsset) : (
          <div className="panel panel-large" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div className="panel-header panel-header-wrap" style={{ borderBottom: '1px solid var(--border)', paddingBottom: '0.75rem', marginBottom: '0.25rem' }}>
              <div>
                <p className="section-label" style={{ margin: 0, textTransform: 'uppercase', letterSpacing: '0.05em', fontSize: '0.75rem', color: 'var(--muted)' }}>Editor Asset</p>
                <h2 style={{ fontSize: '1.35rem', fontWeight: 700, margin: '4px 0 0 0' }}>{editingAssetId ? 'Aggiorna Asset' : 'Aggiungi Titolo'}</h2>
              </div>
              {editingAssetId ? <span className="pill pill-soft" style={{ fontSize: '0.7rem', padding: '3px 8px', backgroundColor: 'var(--warning-soft)', color: 'var(--warning)', border: '1px solid var(--warning-border)' }}>Modifica attiva</span> : null}
            </div>
            <form className="transaction-form" onSubmit={handleSubmitAsset}>
              <div className="form-grid">
                <label className="form-field">
                  <span>Nome Strumento</span>
                  <input value={assetDraft.name} onChange={(event) => setAssetDraft((current) => ({ ...current, name: event.target.value }))} placeholder="Es. ETF S&P 500 o Azione Apple" required />
                </label>
                <label className="form-field">
                  <span>Categoria</span>
                  <select
                    value={['azioni', 'obbligazioni', 'etf', 'etf_azionario', 'etf_obbligazionario', 'liquidita', 'fondo', 'cripto', 'proprieta_mobili', 'proprieta_immobili', 'altro'].includes(assetDraft.kind) ? assetDraft.kind : 'custom'}
                    onChange={(event) => {
                      const val = event.target.value;
                      if (val === 'custom') {
                        setAssetDraft((current) => ({ ...current, kind: '', etfSubtype: '' }));
                      } else if (val === 'etf_azionario') {
                        setAssetDraft((current) => ({ ...current, kind: 'etf_azionario', etfSubtype: 'azionario' }));
                      } else if (val === 'etf_obbligazionario') {
                        setAssetDraft((current) => ({ ...current, kind: 'etf_obbligazionario', etfSubtype: 'obbligazionario' }));
                      } else if (val === 'etf') {
                        setAssetDraft((current) => ({ ...current, kind: 'etf', etfSubtype: current.etfSubtype || 'azionario' }));
                      } else {
                        setAssetDraft((current) => ({ ...current, kind: val, etfSubtype: '' }));
                      }
                    }}
                  >
                    <option value="etf_azionario">📈 ETF Azionario (conta come Azioni)</option>
                    <option value="etf_obbligazionario">🏛️ ETF Obbligazionario (conta come Obbligazioni)</option>
                    <option value="azioni">🏢 Azioni Singole</option>
                    <option value="obbligazioni">📜 Obbligazioni Singole / Titoli di Stato</option>
                    <option value="liquidita">💳 Liquidità / Conto Deposito</option>
                    <option value="fondo">📦 Fondo Comune</option>
                    <option value="cripto">🪙 Criptovalute</option>
                    <option value="proprieta_mobili">🚗 Proprietà Mobili</option>
                    <option value="proprieta_immobili">🏠 Proprietà Immobili</option>
                    <option value="altro">Altro</option>
                    <option value="custom">Nuova categoria...</option>
                  </select>
                </label>
                <label className="form-field">
                  <span>Istituzione</span>
                  <input value={assetDraft.institution} onChange={(event) => setAssetDraft((current) => ({ ...current, institution: event.target.value }))} placeholder="Es. Fineco, Degiro, N26" required />
                </label>
                {/* Dedicated ETF Subtype Selector */}
                {(assetDraft.kind === 'etf' || assetDraft.kind === 'etf_azionario' || assetDraft.kind === 'etf_obbligazionario') && (
                  <div className="form-field" style={{ gridColumn: 'span 2' }}>
                    <span style={{ fontSize: '0.78rem', fontWeight: 600 }}>Classificazione ETF per Asset Allocation</span>
                    <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
                      <button
                        type="button"
                        className={assetDraft.etfSubtype === 'azionario' || assetDraft.kind === 'etf_azionario' || (assetDraft.kind === 'etf' && assetDraft.etfSubtype !== 'obbligazionario') ? 'pill pill-primary' : 'pill'}
                        onClick={() => setAssetDraft((c) => ({ ...c, kind: 'etf_azionario', etfSubtype: 'azionario' }))}
                        style={{ flex: 1, padding: '7px 10px', fontSize: '0.78rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                      >
                        📈 ETF Azionario (conta come Azioni)
                      </button>
                      <button
                        type="button"
                        className={assetDraft.etfSubtype === 'obbligazionario' || assetDraft.kind === 'etf_obbligazionario' ? 'pill pill-primary' : 'pill'}
                        onClick={() => setAssetDraft((c) => ({ ...c, kind: 'etf_obbligazionario', etfSubtype: 'obbligazionario' }))}
                        style={{ flex: 1, padding: '7px 10px', fontSize: '0.78rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                      >
                        🏛️ ETF Obbligazionario (conta come Obbligazioni)
                      </button>
                    </div>
                    <span style={{ fontSize: '0.73rem', color: 'var(--muted)', marginTop: '4px', display: 'block' }}>
                      Gli ETF azionari concorrono al peso delle Azioni nel portafoglio, mentre gli ETF obbligazionari concorrono a quello delle Obbligazioni.
                    </span>
                  </div>
                )}
                {!['azioni', 'obbligazioni', 'etf', 'etf_azionario', 'etf_obbligazionario', 'liquidita', 'fondo', 'cripto', 'proprieta_mobili', 'proprieta_immobili', 'altro'].includes(assetDraft.kind) && (
                  <label className="form-field">
                    <span>Specifica Categoria</span>
                    <input
                      value={assetDraft.kind}
                      onChange={(event) => setAssetDraft((current) => ({ ...current, kind: event.target.value }))}
                      placeholder="Es. Opzioni, Crypto, Beni di lusso..."
                      required
                    />
                  </label>
                )}
                {editingAssetId ? (
                  <>
                    <label className="form-field">
                      <span>Quantità</span>
                      <AmountInput value={assetDraft.quantity} onChange={(event) => setAssetDraft((current) => ({ ...current, quantity: event.target.value }))} placeholder="0" step="any" />
                    </label>
                    <label className="form-field">
                      <span>Quotazione (€)</span>
                      <AmountInput value={assetDraft.unitValue} onChange={(event) => setAssetDraft((current) => ({ ...current, unitValue: event.target.value }))} placeholder="0,00" step="any" />
                    </label>
                  </>
                ) : null}
                <label className="form-field" style={{ gridColumn: 'span 2' }}>
                  <span>Ticker Quotazione Live (opzionale)</span>
                  <input value={assetDraft.ticker} onChange={(event) => setAssetDraft((current) => ({ ...current, ticker: event.target.value }))} placeholder="Es. AAPL, TSLA, BTC-USD, SWDA.MI" />
                  <span style={{ fontSize: '0.74rem', color: 'var(--muted)', marginTop: '2px', display: 'block' }}>Associa ticker di Yahoo Finance per sincronizzare il prezzo in tempo reale.</span>
                </label>
              </div>
              <label className="form-field form-field-wide">
                <span>Nota</span>
                <textarea rows={3} value={assetDraft.note} onChange={(event) => setAssetDraft((current) => ({ ...current, note: event.target.value }))} placeholder="Aggiungi dettagli o note sulla strategia di investimento" />
              </label>
              <div className="form-actions" style={{ marginTop: '0.5rem' }}>
                <button className="pill pill-primary" type="submit">
                  {editingAssetId ? 'Salva Modifiche' : 'Crea Strumento'}
                </button>
                <button className="pill" type="button" onClick={resetAssetEditor}>
                  Annulla
                </button>
                {editingAssetId && (
                  <button className="danger-button" type="button" onClick={deleteAsset}>
                    Elimina Strumento
                  </button>
                )}
              </div>
            </form>
          </div>
        )}
      </section>
    );
  };

  const handleSectionChange = (sectionId: SectionId) => {
    setActiveSection(sectionId);
    const sectionLabel = sections.find((section) => section.id === sectionId)?.label ?? sectionId;
    setStatusMessage(`Sezione aperta: ${sectionLabel}.`);
  };

  const handleExportExcel = async () => {
    const workbook = buildTransactionsWorkbook(transactions);
    const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const saved = await saveGeneratedFile(`registro-budget-transazioni-${getTodayIso()}.xlsx`, blob);
    if (!saved.success) {
      setStatusMessage(saved.error || saved.message || 'Esportazione Excel non riuscita.');
      return;
    }
    setStatusMessage(`Esportate ${transactions.length} transazioni in Excel.`);
  };

  const handleDownloadTemplate = async () => {
    const workbook = buildImportTemplateWorkbook();
    const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const saved = await saveGeneratedFile('template-import-transazioni.xlsx', blob);
    if (!saved.success) {
      setStatusMessage(saved.error || saved.message || 'Download del template non riuscito.');
      return;
    }
    setStatusMessage('Template Excel scaricato: compila il foglio Transazioni e reimportalo.');
  };
  const setPresetRange = (preset: 'questo-mese' | 'mese-scorso' | 'quest-anno' | 'ultimi-3-mesi' | 'tutto') => {
    const today = new Date();
    let start = '';
    let end = '';

    switch (preset) {
      case 'questo-mese': {
        start = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().slice(0, 10);
        end = new Date(today.getFullYear(), today.getMonth() + 1, 0).toISOString().slice(0, 10);
        break;
      }
      case 'mese-scorso': {
        start = new Date(today.getFullYear(), today.getMonth() - 1, 1).toISOString().slice(0, 10);
        end = new Date(today.getFullYear(), today.getMonth(), 0).toISOString().slice(0, 10);
        break;
      }
      case 'quest-anno': {
        start = `${today.getFullYear()}-01-01`;
        end = `${today.getFullYear()}-12-31`;
        break;
      }
      case 'ultimi-3-mesi': {
        start = new Date(today.getFullYear(), today.getMonth() - 2, 1).toISOString().slice(0, 10);
        end = today.toISOString().slice(0, 10);
        break;
      }
      case 'tutto': {
        if (transactions.length > 0) {
          const sortedTxDates = [...transactions].map(t => t.date).sort();
          start = sortedTxDates[0] || '2020-01-01';
        } else {
          start = '2020-01-01';
        }
        end = today.toISOString().slice(0, 10);
        break;
      }
    }

    if (start && end) {
      setReportRange({ start, end });
    }
  };

  const handleImportClick = () => {
    setShowImportModal(true);
  };

  const handleReportSliceClick = useCallback((categoryName: string, subcategoryName?: string) => {
    // 1. Go to Transactions section
    setActiveSection('transazioni');
    
    // 2. Filter by Report Range period
    if (reportRange.start) {
      setFilterStartDate(reportRange.start);
    } else {
      setFilterStartDate('');
    }
    if (reportRange.end) {
      setFilterEndDate(reportRange.end);
    } else {
      setFilterEndDate('');
    }

    // 3. Set Categoria
    setFilterCategory(categoryName);

    // 4. Set Sottocategoria (or clear if not specified)
    if (subcategoryName) {
      setFilterSubcategory(subcategoryName);
    } else {
      setFilterSubcategory('');
    }

    // 5. Only show expenses
    setFilterKind('expense');

    // 6. Reset other filters that might restrict view
    setFilterAccount('');
    setFilterMinAmount('');
    setFilterMaxAmount('');
    setSearchQuery('');
  }, [reportRange]);

  const handleConfirmImportData = (
    importedTransactions: ParsedTransaction[],
    importedAssetsList?: any[],
    importedAssetTxsList?: any[],
    destinationAccount?: string
  ) => {
    // 1. Merge standard transactions
    if (importedTransactions.length > 0) {
      setTransactions((currentTransactions) => {
        const map = new Map<string, Transaction>();

        currentTransactions.forEach((transaction) => {
          map.set(transaction.id, transaction);
        });

        importedTransactions.forEach((imported) => {
          const finalTx: Transaction = {
            id: imported.id,
            createdAt: imported.createdAt,
            date: imported.date,
            merchant: imported.merchant,
            category: imported.category,
            subcategory: imported.subcategory,
            account: destinationAccount || imported.account || 'Conto Principale',
            amount: roundMoney(imported.amount),
            kind: imported.kind,
            note: imported.note,
          };
          map.set(finalTx.id, finalTx);
        });

        const merged = Array.from(map.values()).sort((left, right) => right.createdAt - left.createdAt);
        setTransactionOrder((currentOrder) => {
          const nextIds = merged.map((transaction) => transaction.id);
          const preserved = currentOrder.filter((id) => nextIds.includes(id));
          const appended = nextIds.filter((id) => !preserved.includes(id));
          return [...preserved, ...appended];
        });
        return merged;
      });
    }

    // 2. Merge assets and re-link imported transactions to existing assets if name matches
    if (importedAssetsList && importedAssetsList.length > 0) {
      setAssets((currentAssets) => {
        const nextAssets = [...currentAssets];
        importedAssetsList.forEach((imported) => {
          const existingIndex = nextAssets.findIndex((a) => a.name.toLowerCase() === imported.name.toLowerCase());
          if (existingIndex !== -1) {
            const existingId = nextAssets[existingIndex].id;
            
            // Re-route imported transaction assetIds to the existing asset ID
            if (importedAssetTxsList) {
              importedAssetTxsList.forEach((tx) => {
                if (tx.assetId === imported.id) {
                  tx.assetId = existingId;
                }
              });
            }

            // Merge properties
            nextAssets[existingIndex] = {
              ...nextAssets[existingIndex],
              kind: imported.kind,
              institution: imported.institution || nextAssets[existingIndex].institution,
              quantity: imported.quantity !== 0 ? imported.quantity : nextAssets[existingIndex].quantity,
              unitValue: imported.unitValue !== 0 ? imported.unitValue : nextAssets[existingIndex].unitValue,
              ticker: imported.ticker || nextAssets[existingIndex].ticker,
              note: imported.note || nextAssets[existingIndex].note,
            };
          } else {
            nextAssets.push(imported);
          }
        });
        return nextAssets;
      });
    }

    // 3. Merge asset transactions avoiding duplicates
    if (importedAssetTxsList && importedAssetTxsList.length > 0) {
      setAssetTransactions((currentTxs) => {
        const nextTxs = [...currentTxs];
        importedAssetTxsList.forEach((importedTx) => {
          const isDuplicate = nextTxs.some((tx) => 
            tx.assetId === importedTx.assetId &&
            tx.date === importedTx.date &&
            tx.kind === importedTx.kind &&
            Math.abs(tx.quantity - importedTx.quantity) < 0.0001 &&
            Math.abs(tx.unitValue - importedTx.unitValue) < 0.0001
          );
          if (!isDuplicate) {
            nextTxs.push(importedTx);
          }
        });
        return nextTxs;
      });
    }

    // 4. Navigate to correct view & build status message
    const msgParts: string[] = [];
    if (importedTransactions.length > 0) {
      msgParts.push(`importate ${importedTransactions.length} transazioni`);
    }
    if (importedAssetsList && importedAssetsList.length > 0) {
      msgParts.push(`importati ${importedAssetsList.length} asset`);
    }
    if (importedAssetTxsList && importedAssetTxsList.length > 0) {
      msgParts.push(`importate ${importedAssetTxsList.length} operazioni asset`);
    }

    if (importedAssetsList && importedAssetsList.length > 0 && importedTransactions.length === 0) {
      setActiveSection('attivita');
    } else {
      setActiveSection('transazioni');
    }

    setStatusMessage(`${msgParts.join(', ')} con successo (salvato automaticamente).`);
    setShowImportModal(false);
  };

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    if (file.size > 50 * 1024 * 1024) {
      setStatusMessage('Il file selezionato supera la dimensione massima consentita di 50 MB.');
      setShowImportModal(false);
      return;
    }

    setShowImportModal(true);
  };

  const startNewBudgetCategory = () => {
    setEditingBudgetId(null);
    setBudgetDraft(defaultBudgetDraft());
    setActiveSection('budget');
    setStatusMessage('Nuovo budget pronto per l’inserimento.');
  };

  const openEditBudgetCategory = (category: BudgetCategory) => {
    setEditingBudgetId(category.id);
    setBudgetDraft({
      name: category.name,
      limit: category.limit.toString(),
      limitType: category.limitType || 'fixed',
      limitPercent: (category.limitPercent || 0).toString(),
      color: category.color,
      note: category.note,
      subcategories: category.subcategories.map((subcategory) => ({
        id: subcategory.id,
        name: subcategory.name,
        limit: subcategory.limit.toString(),
        limitType: subcategory.limitType || 'fixed',
        limitPercent: (subcategory.limitPercent || 0).toString(),
        note: subcategory.note,
      })),
    });
    setActiveSection('budget');
    setStatusMessage(`Budget aperto per la modifica: ${category.name}.`);
  };

  const resetBudgetEditor = () => {
    setEditingBudgetId(null);
    setBudgetDraft(defaultBudgetDraft());
    setStatusMessage('Editor budget svuotato.');
  };

  const updateBudgetDraft = (field: keyof Omit<BudgetCategoryDraft, 'subcategories'>, value: string) => {
    setBudgetDraft((currentDraft) => ({ ...currentDraft, [field]: value }));
  };

  const addBudgetSubcategoryDraft = () => {
    setBudgetDraft((currentDraft) => ({
      ...currentDraft,
      subcategories: [...currentDraft.subcategories, createBudgetSubcategoryDraft()],
    }));
  };

  const updateBudgetSubcategoryDraft = (
    subcategoryId: string,
    field: keyof Omit<BudgetSubcategoryDraft, 'id'>,
    value: string,
  ) => {
    setBudgetDraft((currentDraft) => ({
      ...currentDraft,
      subcategories: currentDraft.subcategories.map((subcategory) =>
        subcategory.id === subcategoryId ? { ...subcategory, [field]: value } : subcategory,
      ),
    }));
  };

  const removeBudgetSubcategoryDraft = (subcategoryId: string) => {
    setBudgetDraft((currentDraft) => ({
      ...currentDraft,
      subcategories: currentDraft.subcategories.filter((subcategory) => subcategory.id !== subcategoryId),
    }));
  };

  const handleSubmitBudgetCategory = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const limitType = budgetDraft.limitType || 'fixed';
    const limitPercentNum = budgetDraft.limitPercent.trim() === '' ? 0 : parseAmountInput(budgetDraft.limitPercent);
    const normalizedLimit = budgetDraft.limit.trim() === '' ? 0 : parseAmountInput(budgetDraft.limit);

    const normalizedSubcategories = budgetDraft.subcategories
      .map((subcategory) => {
        const subLimitType = subcategory.limitType || 'fixed';
        const subLimitPercentNum = subcategory.limitPercent.trim() === '' ? 0 : parseAmountInput(subcategory.limitPercent);
        const subNormalizedLimit = subcategory.limit.trim() === '' ? 0 : parseAmountInput(subcategory.limit);

        return {
          id: subcategory.id,
          name: subcategory.name.trim(),
          limit: subLimitType === 'percentage' ? 0 : (Number.isFinite(subNormalizedLimit) ? subNormalizedLimit : 0),
          limitType: subLimitType,
          limitPercent: subLimitType === 'percentage' ? (Number.isFinite(subLimitPercentNum) ? subLimitPercentNum : 0) : undefined,
          note: subcategory.note.trim(),
        };
      })
      .filter((subcategory) => subcategory.name.length > 0);

    const isCategoryInvalid =
      !budgetDraft.name.trim() ||
      (limitType === 'fixed' && !Number.isFinite(normalizedLimit)) ||
      (limitType === 'percentage' && (!Number.isFinite(limitPercentNum) || limitPercentNum < 0 || limitPercentNum > 100));

    const isSubcategoryInvalid = normalizedSubcategories.some((subcategory) => {
      const subLimitType = subcategory.limitType || 'fixed';
      if (subLimitType === 'fixed') {
        return !Number.isFinite(subcategory.limit) || subcategory.limit < 0;
      } else {
        return subcategory.limitPercent !== undefined && (!Number.isFinite(subcategory.limitPercent) || subcategory.limitPercent < 0 || subcategory.limitPercent > 100);
      }
    });

    if (isCategoryInvalid || isSubcategoryInvalid) {
      setStatusMessage('Inserisci un nome budget e valori validi.');
      return;
    }

    const previousCategory = editingBudgetId ? budgetCategories.find((category) => category.id === editingBudgetId) ?? null : null;
    const nextCategory: BudgetCategory = {
      id: editingBudgetId ?? `budget-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      name: budgetDraft.name.trim(),
      limit: limitType === 'percentage' ? 0 : normalizedLimit,
      limitType: limitType,
      limitPercent: limitType === 'percentage' ? limitPercentNum : undefined,
      color: budgetDraft.color,
      note: budgetDraft.note.trim(),
      subcategories: normalizedSubcategories,
    };

    setBudgetCategories((currentCategories) => {
      const existingIndex = currentCategories.findIndex((category) => category.id === nextCategory.id);

      if (existingIndex >= 0) {
        const nextCategories = [...currentCategories];
        nextCategories[existingIndex] = nextCategory;
        return nextCategories;
      }

      return [...currentCategories, nextCategory];
    });

    if (previousCategory && previousCategory.name !== nextCategory.name) {
      setTransactions((currentTransactions) =>
        currentTransactions.map((transaction) =>
          transaction.category === previousCategory.name ? { ...transaction, category: nextCategory.name } : transaction,
        ),
      );
    }

    setEditingBudgetId(null);
    setBudgetDraft(defaultBudgetDraft());
    setStatusMessage(previousCategory ? `Budget aggiornato: ${nextCategory.name}. (salvato automaticamente)` : `Budget aggiunto: ${nextCategory.name}. (salvato automaticamente)`);
  };

  const deleteBudgetCategory = () => {
    if (!editingBudgetId) {
      return;
    }

    const targetCategory = budgetCategories.find((category) => category.id === editingBudgetId);

    if (!targetCategory) {
      return;
    }

    askConfirmation({
      title: 'Elimina categoria di budget',
      subtitle: targetCategory.name,
      message: `Sei sicuro di voler eliminare la categoria di budget "${targetCategory.name}"? Le transazioni esistenti manterranno la categoria, ma la soglia limite impostata verrà rimossa.`,
      itemDetails: [
        { label: 'Categoria', value: targetCategory.name },
        { label: 'Limite mensile', value: formatEuro(targetCategory.limit) },
      ],
      confirmLabel: 'Elimina budget',
      onConfirm: () => {
        setBudgetCategories((currentCategories) => currentCategories.filter((category) => category.id !== editingBudgetId));
        resetBudgetEditor();
        setStatusMessage(`Budget eliminato: ${targetCategory.name}. (salvato automaticamente)`);
      },
    });
  };

  const startNewAsset = () => {
    setEditingAssetId(null);
    setAssetDraft(defaultAssetDraft());
    setSelectedAssetIdForDetails(null);
    setActiveSection('attivita');
    setStatusMessage('Nuovo asset pronto per l’inserimento.');
  };

  const openEditAsset = (asset: Asset) => {
    setEditingAssetId(asset.id);
    const inferredEtfSubtype = asset.etfSubtype || (isAssetBondEtf(asset) ? 'obbligazionario' : isAssetEquityEtf(asset) ? 'azionario' : '');
    setAssetDraft({
      name: asset.name,
      kind: asset.kind,
      institution: asset.institution,
      quantity: asset.quantity.toString(),
      unitValue: asset.unitValue.toString(),
      note: asset.note,
      ticker: asset.ticker || '',
      etfSubtype: inferredEtfSubtype,
    });
    setSelectedAssetIdForDetails(null);
    setActiveSection('attivita');
    setStatusMessage(`Asset aperto per la modifica: ${asset.name}.`);
  };

  const resetAssetEditor = () => {
    setEditingAssetId(null);
    setAssetDraft(defaultAssetDraft());
    setStatusMessage('Editor asset svuotato.');
  };

  const handleSubmitAsset = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    let quantity = 0;
    let unitValue = 0;

    if (editingAssetId) {
      quantity = parseAmountInput(assetDraft.quantity);
      unitValue = parseAmountInput(assetDraft.unitValue);
      if (!Number.isFinite(quantity) || quantity < 0 || !Number.isFinite(unitValue) || unitValue < 0) {
        setStatusMessage('Inserisci una quantità e quotazione valide.');
        return;
      }
    }

    if (!assetDraft.name.trim() || !assetDraft.institution.trim()) {
      setStatusMessage('Inserisci nome e istituzione validi.');
      return;
    }

    const finalEtfSubtype = assetDraft.etfSubtype || (assetDraft.kind === 'etf_obbligazionario' ? 'obbligazionario' : assetDraft.kind === 'etf_azionario' || assetDraft.kind === 'etf' ? 'azionario' : undefined);

    const nextAsset: Asset = {
      id: editingAssetId ?? `asset-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      name: assetDraft.name.trim(),
      kind: assetDraft.kind,
      institution: assetDraft.institution.trim(),
      quantity,
      unitValue,
      note: assetDraft.note.trim(),
      createdAt: assets.find((asset) => asset.id === editingAssetId)?.createdAt ?? Date.now(),
      ticker: assetDraft.ticker.trim() ? assetDraft.ticker.trim().toUpperCase() : undefined,
      etfSubtype: finalEtfSubtype as ('azionario' | 'obbligazionario' | undefined),
    };

    if (!editingAssetId) {
      // Creation of new asset starts with 0 qty/value. No initial transaction is added to keep history clean.
    }

    setAssets((currentAssets) => {
      const existingIndex = currentAssets.findIndex((asset) => asset.id === nextAsset.id);

      if (existingIndex >= 0) {
        const nextAssets = [...currentAssets];
        nextAssets[existingIndex] = nextAsset;
        return nextAssets.sort((left, right) => right.createdAt - left.createdAt);
      }

      return [nextAsset, ...currentAssets].sort((left, right) => right.createdAt - left.createdAt);
    });

    setEditingAssetId(null);
    setAssetDraft(defaultAssetDraft());
    setStatusMessage(editingAssetId ? `Asset aggiornato: ${nextAsset.name}. (salvato automaticamente)` : `Asset aggiunto: ${nextAsset.name}. (salvato automaticamente)`);
  };

  const deleteAsset = () => {
    if (!editingAssetId) {
      return;
    }

    const targetAsset = assets.find((asset) => asset.id === editingAssetId);
    if (!targetAsset) {
      return;
    }

    handleDeleteAssetDirect(editingAssetId);
    resetAssetEditor();
  };

  const renderPendingMovements = () => {
    if (pendingMovements.length === 0) return null;
    const count = pendingMovements.reduce((n, item) => n + item.dates.length, 0);
    return (
      <section
        className="panel"
        style={{ marginBottom: '18px', border: '1px solid var(--warning-border)', background: 'var(--warning-soft)', display: 'flex', flexDirection: 'column', gap: '10px' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <div>
            <strong style={{ fontSize: '0.95rem', color: 'var(--text)' }}>
              ⏰ {count === 1 ? "C'è 1 movimento scaduto da registrare" : `Ci sono ${count} movimenti scaduti da registrare`}
            </strong>
            <p style={{ margin: '2px 0 0 0', fontSize: '0.75rem', color: 'var(--muted)' }}>
              Ricorrenti, PAC e rate con inserimento automatico spento, e cashback maturati sulle spese del mese scorso.
            </p>
          </div>
          <button type="button" className="pill pill-primary" style={{ fontSize: '0.8rem' }} onClick={() => handleRegisterPending(pendingMovements)}>
            Registra tutti
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {pendingMovements.map((item) => (
            <div
              key={item.key}
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', padding: '8px 12px', borderRadius: '10px', background: 'var(--panel-card-bg)', border: '1px solid var(--border)' }}
            >
              <div style={{ minWidth: 0 }}>
                <strong style={{ fontSize: '0.84rem' }}>{item.name}</strong>
                <div style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                  {item.account} · {item.dates.length === 1 ? formatDisplayDate(item.dates[0]) : `${item.dates.length} scadenze dal ${formatDisplayDate(item.dates[0])} al ${formatDisplayDate(item.dates[item.dates.length - 1])}`}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '0.86rem', color: item.kind === 'income' ? 'var(--success)' : 'var(--danger)' }}>
                  {item.kind === 'income' ? '+' : '-'}{formatEuro(item.total)}
                </strong>
                <button type="button" className="pill" style={{ fontSize: '0.74rem', padding: '4px 10px' }} onClick={() => handleRegisterPending([item])}>
                  Registra
                </button>
                <button
                  type="button"
                  className="pill"
                  style={{ fontSize: '0.74rem', padding: '4px 10px', color: 'var(--muted)' }}
                  title="Segna come gestito senza creare transazioni (ad esempio se l'hai già inserito con importo diverso)"
                  onClick={() => handleSkipPending(item)}
                >
                  Salta
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  };

  const renderDashboard = () => (
    <>
      {renderPendingMovements()}
      <section className="hero">
        <div className="hero-rail">
          <div className="hero-rail-item">
            <span className="rail-label">Entrate del mese</span>
            <strong>{formatEuro(currentMonthIncomeTotal)}</strong>
          </div>
          <div className="hero-rail-item">
            <span className="rail-label">Spese del mese</span>
            <strong>{formatEuro(currentMonthExpenseTotal)}</strong>
            {budgetLimit > 0 && (
              <small style={{ display: 'block', marginTop: '6px', color: 'var(--muted)' }}>
                su {formatEuro(budgetLimit)} di budget
              </small>
            )}
          </div>
        </div>
      </section>

      <section className="metric-grid">
        {dashboardCards.map((card) => (
          <MetricCard key={card.label} {...card} />
        ))}
      </section>

      <section className="content-grid" style={{ gridTemplateColumns: '1fr' }}>
        <article className="panel large-panel" style={{ margin: 0 }}>
          <div className="panel-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '1.2rem' }}>📉</span>
                <p className="panel-title" style={{ margin: 0 }}>Trend di Spesa 6 Mensilità &amp; Variazione Mese su Mese</p>
              </div>
              <h4>Andamento Spesa Totale negli ultimi 6 Mesi</h4>
            </div>
            <button className="ghost-button" type="button" onClick={() => setActiveSection('report')}>
              Vedi il report completo
            </button>
          </div>

          <MonthlyTrendChart
            months={dashboardMonthlyTrend.months}
            maxVal={dashboardMonthlyTrend.maxVal}
            avgMonthly={dashboardMonthlyTrend.avgMonthly}
            peakTotal={dashboardMonthlyTrend.peakTotal}
            formatEuro={formatEuro}
          />
        </article>
      </section>

      <section className="content-grid" style={{ gridTemplateColumns: '1fr' }}>
        <article className="panel large-panel" style={{ margin: 0 }}>
          <div className="panel-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <p className="panel-title">Distribuzione Spese (Riepilogo)</p>
              <h4>Analisi a torta per categoria e sottocategoria</h4>
            </div>
            
            <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
              <label style={{ display: 'flex', flexDirection: 'column', fontSize: '0.75rem', color: 'var(--muted)' }}>
                <span>Inizio intervallo</span>
                <DateInput
                  value={reportRange.start}
                  style={{
                    background: 'var(--input-bg)',
                    border: '1px solid var(--border)',
                    borderRadius: '8px',
                    padding: '4px 8px',
                    color: 'var(--text)',
                    marginTop: '2px',
                    font: 'inherit',
                    fontSize: '0.8rem'
                  }}
                  onChange={(event) => setReportRange((current) => ({ ...current, start: event.target.value }))}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', fontSize: '0.75rem', color: 'var(--muted)' }}>
                <span>Fine intervallo</span>
                <DateInput
                  value={reportRange.end}
                  style={{
                    background: 'var(--input-bg)',
                    border: '1px solid var(--border)',
                    borderRadius: '8px',
                    padding: '4px 8px',
                    color: 'var(--text)',
                    marginTop: '2px',
                    font: 'inherit',
                    fontSize: '0.8rem'
                  }}
                  onChange={(event) => setReportRange((current) => ({ ...current, end: event.target.value }))}
                />
              </label>
            </div>
          </div>

          {reportCategoryBreakdown.length === 0 ? (
            <div style={{ display: 'grid', placeItems: 'center', height: '220px', color: 'var(--muted)', fontSize: '0.9rem' }}>
              Nessuna spesa registrata nell'intervallo selezionato.
            </div>
          ) : (
            <div className="pie-chart-container" style={{ display: 'flex', gap: '32px', alignItems: 'center', marginTop: '16px', flexWrap: 'wrap' }}>
              
              {/* SVG PIE CHART */}
              <div style={{ position: 'relative', width: '300px', height: '300px', flexShrink: 0 }}>
                <svg viewBox="0 0 240 240" style={{ width: '100%', height: '100%', overflow: 'visible' }}>
                  <g>
                    {(() => {
                      let currentAngle = 0;
                      return reportCategoryBreakdown.map((cat) => {
                        const angleSpan = (cat.spent / reportExpenseTotal) * 360;
                        const catStartAngle = currentAngle;
                        const catEndAngle = currentAngle + angleSpan;
                        currentAngle = catEndAngle;

                        const isCatHovered = activeCategory === cat.name || (hoveredSlice && hoveredSlice.name === cat.name && !hoveredSlice.isSub);
                        const scale = isCatHovered ? 1.05 : 1.0;
                        const slicePath = getDonutSlicePath(120, 120, 48 * scale, 75 * scale, catStartAngle, catEndAngle);

                        return (
                          <g key={`dash-cat-g-${cat.name}`}>
                            <path
                              d={slicePath}
                              fill={cat.color}
                              stroke="var(--bg)"
                              strokeWidth="1.5"
                              style={{ transition: 'all 0.2s ease', cursor: 'pointer' }}
                              onClick={() => handleReportSliceClick(cat.name)}
                              onMouseEnter={() => {
                                setHoveredSlice({
                                  name: cat.name,
                                  spent: cat.spent,
                                  percent: (cat.spent / reportExpenseTotal) * 100,
                                  color: cat.color,
                                  isSub: false,
                                });
                                setActiveCategory(cat.name);
                              }}
                              onMouseLeave={() => {
                                setHoveredSlice(null);
                                setActiveCategory(null);
                              }}
                            />
                            
                            {/* Subcategories */}
                            {(() => {
                              let subCurrentAngle = catStartAngle;
                              return cat.subcategories.map((sub, sIdx) => {
                                const subAngleSpan = (sub.spent / cat.spent) * angleSpan;
                                const subStartAngle = subCurrentAngle;
                                const subEndAngle = subCurrentAngle + subAngleSpan;
                                subCurrentAngle = subEndAngle;

                                const isSubHovered = hoveredSlice && hoveredSlice.name === sub.name && hoveredSlice.isSub;
                                const subScale = isSubHovered ? 1.05 : (isCatHovered ? 1.02 : 1.0);
                                const subSlicePath = getDonutSlicePath(120, 120, 78 * subScale, 102 * subScale, subStartAngle, subEndAngle);
                                
                                const subOpacity = Math.max(0.3, 0.85 - sIdx * 0.15);

                                return (
                                  <path
                                    key={`dash-sub-path-${cat.name}-${sub.name}`}
                                    d={subSlicePath}
                                    fill={cat.color}
                                    opacity={subOpacity}
                                    stroke="var(--bg)"
                                    strokeWidth="1"
                                    style={{ transition: 'all 0.2s ease', cursor: 'pointer' }}
                                    onClick={() => handleReportSliceClick(cat.name, sub.name)}
                                    onMouseEnter={() => {
                                      setHoveredSlice({
                                        name: sub.name,
                                        spent: sub.spent,
                                        percent: (sub.spent / reportExpenseTotal) * 100,
                                        color: cat.color,
                                        isSub: true,
                                      });
                                      setActiveCategory(cat.name);
                                    }}
                                    onMouseLeave={() => {
                                      setHoveredSlice(null);
                                      setActiveCategory(null);
                                    }}
                                  />
                                );
                              });
                            })()}
                          </g>
                        );
                      });
                    })()}
                  </g>
                </svg>

                {/* Center Hole Tooltip/Display */}
                <div style={{
                  position: 'absolute',
                  top: '50%',
                  left: '50%',
                  transform: 'translate(-50%, -50%)',
                  textAlign: 'center',
                  width: '110px',
                  pointerEvents: 'none',
                  zIndex: 2,
                }}>
                  {hoveredSlice ? (
                    <>
                      <div style={{
                        fontSize: '0.78rem',
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        color: hoveredSlice.isSub ? 'var(--muted)' : 'var(--text)',
                        fontWeight: hoveredSlice.isSub ? 400 : 600,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis'
                      }}>
                        {hoveredSlice.name}
                      </div>
                      <div style={{ fontSize: '1rem', fontWeight: 700, color: hoveredSlice.color, marginTop: '2px' }}>
                        {formatEuro(hoveredSlice.spent)}
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--muted)', marginTop: '1px' }}>
                        {formatNumber(hoveredSlice.percent, 1)}%
                      </div>
                    </>
                  ) : (
                    <>
                      <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: 'var(--muted)', letterSpacing: '0.05em' }}>
                        Spese
                      </div>
                      <div style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--text)', marginTop: '2px' }}>
                        {formatEuro(reportExpenseTotal)}
                      </div>
                      <div style={{ fontSize: '0.7rem', color: 'var(--muted)', marginTop: '1px' }}>
                        Selezionato
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* DETAILED LEGEND / EXPANDABLE LIST */}
              <div style={{ flex: 1, minWidth: '240px', maxHeight: '220px', overflowY: 'auto', paddingRight: '8px' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {reportCategoryBreakdown.map((cat) => {
                    const isCatActive = activeCategory === cat.name;
                    return (
                      <div
                        key={`dash-legend-${cat.name}`}
                        style={{
                          background: isCatActive ? 'var(--overlay-subtle)' : 'transparent',
                          borderRadius: '10px',
                          padding: '6px 10px',
                          transition: 'all 0.2s ease',
                          cursor: 'pointer',
                          border: isCatActive ? '1px solid var(--border)' : '1px solid transparent'
                        }}
                        onClick={() => handleReportSliceClick(cat.name)}
                        onMouseEnter={() => setActiveCategory(cat.name)}
                        onMouseLeave={() => setActiveCategory(null)}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <div style={{ width: '10px', height: '10px', borderRadius: '50%', background: cat.color }} />
                            <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text)' }}>{cat.name}</span>
                          </div>
                          <div style={{ textAlign: 'right' }}>
                            <strong style={{ fontSize: '0.85rem', color: 'var(--text)' }}>{formatEuro(cat.spent)}</strong>
                            <small style={{ fontSize: '0.7rem', color: 'var(--muted)', marginLeft: '6px' }}>
                              ({formatNumber(((cat.spent / reportExpenseTotal) * 100), 1)}%)
                            </small>
                          </div>
                        </div>

                        {/* Expandable subcategories */}
                        {isCatActive && cat.subcategories.length > 0 && (
                          <div style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '4px',
                            marginTop: '6px',
                            paddingLeft: '18px',
                            borderLeft: `1.5px solid ${cat.color}`,
                            paddingBottom: '2px'
                          }}>
                            {cat.subcategories.map((sub) => (
                              <div
                                key={`dash-legend-sub-${cat.name}-${sub.name}`}
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  fontSize: '0.75rem',
                                  color: 'var(--muted)',
                                  cursor: 'pointer'
                                }}
                                onClick={(e) => {
                                  e.stopPropagation(); // Avoid triggering parent Category's onClick
                                  handleReportSliceClick(cat.name, sub.name);
                                }}
                                onMouseEnter={() => {
                                  setHoveredSlice({
                                    name: sub.name,
                                    spent: sub.spent,
                                    percent: (sub.spent / reportExpenseTotal) * 100,
                                    color: cat.color,
                                    isSub: true,
                                  });
                                }}
                                onMouseLeave={() => {
                                  setHoveredSlice(null);
                                }}
                              >
                                <span>{sub.name}</span>
                                <div>
                                  <strong>{formatEuro(sub.spent)}</strong>
                                  <small style={{ fontSize: '0.65rem', marginLeft: '4px' }}>
                                    ({formatNumber(((sub.spent / cat.spent) * 100), 0)}%)
                                  </small>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

            </div>
          )}
        </article>
      </section>
    </>
  );

  const renderTransactions = () => {
    const hasActiveFilters = Boolean(
      filterStartDate ||
      filterEndDate ||
      filterCategory ||
      filterSubcategory ||
      filterAccount ||
      filterKind ||
      filterReimbursement ||
      filterTransactionIds ||
      filterMinAmount ||
      filterMaxAmount ||
      searchQuery.trim()
    );

    const handleApplyDatePreset = (preset: string) => {
      setActiveDatePreset(preset);
      const range = getPresetDateRange(preset);
      setFilterStartDate(range.start);
      setFilterEndDate(range.end);
    };

    const handleApplyAmountPreset = (preset: string) => {
      setFilterAmountPreset(preset);
      if (preset === 'under50') {
        setFilterMinAmount('');
        setFilterMaxAmount('50');
      } else if (preset === '50to200') {
        setFilterMinAmount('50');
        setFilterMaxAmount('200');
      } else if (preset === 'over200') {
        setFilterMinAmount('200');
        setFilterMaxAmount('');
      } else if (preset === 'over1000') {
        setFilterMinAmount('1000');
        setFilterMaxAmount('');
      } else {
        setFilterMinAmount('');
        setFilterMaxAmount('');
      }
    };

    const handleResetAllFilters = () => {
      setFilterStartDate('');
      setFilterEndDate('');
      setActiveDatePreset('all');
      setFilterCategory('');
      setFilterSubcategory('');
      setFilterAccount('');
      setFilterKind('');
      setFilterReimbursement('');
      setFilterTransactionIds(null);
      setFilterMinAmount('');
      setFilterMaxAmount('');
      setFilterAmountPreset('all');
      setSearchQuery('');
    };

    return (
      <section className="section-grid transactions-layout">
        <article className="panel large-panel">
          <div className="panel-header">
            <div>
              <p className="panel-title">Archivio transazioni</p>
              <h4>
                {filteredTransactions.length} movimenti trovati
                {filteredTransactions.length !== transactions.length && (
                  <span style={{ fontSize: '0.8rem', color: 'var(--muted)', fontWeight: 400, marginLeft: '8px' }}>
                    (su {transactions.length} totali)
                  </span>
                )}
              </h4>
            </div>
            <div className="section-actions">
              <button className="pill" type="button" onClick={toggleAllFilteredTransactions}>
                {allFilteredSelected ? 'Deseleziona filtrate' : 'Seleziona filtrate'}
              </button>
              <button className="pill pill-primary" type="button" onClick={startNewTransaction}>
                Nuova transazione
              </button>
            </div>
          </div>

          {/* Schede di Riepilogo e Somma Transazioni Filtrate */}
          <div className="tx-summary-grid">
            <div className="tx-summary-card">
              <div className="card-label">
                <span>Saldo Netto Filtrato</span>
                <span style={{ fontSize: '0.7rem', padding: '2px 6px', borderRadius: '4px', background: filteredSummary.netTotal >= 0 ? 'var(--success-soft)' : 'var(--danger-soft)', color: filteredSummary.netTotal >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                  {filteredSummary.netTotal >= 0 ? 'Surplus' : 'Deficit'}
                </span>
              </div>
              <div className={`card-value ${filteredSummary.netTotal >= 0 ? 'net-positive' : 'net-negative'}`}>
                {formatSignedEuro(filteredSummary.netTotal)}
              </div>
              <div className="card-subtext">
                {filteredSummary.totalCount} {filteredSummary.totalCount === 1 ? 'movimento analizzato' : 'movimenti analizzati'}
              </div>
            </div>

            <div className="tx-summary-card">
              <div className="card-label">
                <span>Totale Entrate</span>
                <span style={{ fontSize: '0.7rem', color: 'var(--success)', fontWeight: 600 }}>
                  {filteredSummary.incomeCount} {filteredSummary.incomeCount === 1 ? 'accredito' : 'accrediti'}
                </span>
              </div>
              <div className="card-value" style={{ color: 'var(--success)' }}>
                +{formatEuro(filteredSummary.totalIncome)}
              </div>
              <div className="card-subtext">
                {filteredSummary.totalCount > 0 ? `${formatNumber(((filteredSummary.incomeCount / filteredSummary.totalCount) * 100), 0)}% del totale movimenti` : '0%'}
              </div>
            </div>

            <div className="tx-summary-card">
              <div className="card-label">
                <span>Totale Uscite / Spese</span>
                <span style={{ fontSize: '0.7rem', color: 'var(--danger)', fontWeight: 600 }}>
                  {filteredSummary.expenseCount} {filteredSummary.expenseCount === 1 ? 'addebito' : 'addebiti'}
                </span>
              </div>
              <div className="card-value" style={{ color: 'var(--danger)' }}>
                -{formatEuro(filteredSummary.totalExpense)}
              </div>
              <div className="card-subtext">
                {filteredSummary.totalCount > 0 ? `${formatNumber(((filteredSummary.expenseCount / filteredSummary.totalCount) * 100), 0)}% del totale movimenti` : '0%'}
              </div>
            </div>

            <div className="tx-summary-card">
              <div className="card-label">
                <span>Media per Movimento</span>
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>
                  Volume lordo
                </span>
              </div>
              <div className="card-value" style={{ color: 'var(--text)' }}>
                {formatEuro(filteredSummary.avgTransaction)}
              </div>
              <div className="card-subtext">
                Volume tot: {formatEuro(filteredSummary.totalIncome + filteredSummary.totalExpense)}
              </div>
            </div>
          </div>

          {/* Scheda Gestione Rimborsi */}
          {reimbursementStats.totalTracked > 0 && (
            <div
              style={{
                marginTop: '16px',
                padding: '14px 18px',
                borderRadius: '14px',
                background: 'var(--panel-strong)',
                border: '1px solid var(--border)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span style={{ fontSize: '1.4rem' }}>🔄</span>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '0.9rem', color: 'var(--text)' }}>
                      Gestione Spese con Rimborso
                    </strong>
                    <span
                      style={{
                        fontSize: '0.7rem',
                        padding: '1px 8px',
                        borderRadius: '999px',
                        background: 'var(--info-soft)',
                        color: 'var(--info)',
                        fontWeight: 650,
                      }}
                    >
                      {reimbursementStats.totalTracked} {reimbursementStats.totalTracked === 1 ? 'spesa monitorata' : 'spese monitorate'}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.74rem', color: 'var(--muted)', marginTop: '2px' }}>
                    Monitora lo stato delle spese da rimborsare e le entrate collegate. Scadenze imminenti, ritardi e incassi vengono segnalati anche con una notifica di sistema.
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setFilterReimbursement((curr) => (curr === 'pending' ? '' : 'pending'))}
                  style={{
                    padding: '6px 14px',
                    borderRadius: '8px',
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: '1px solid',
                    backgroundColor: 'var(--warning-soft)',
                    borderColor: filterReimbursement === 'pending' ? 'var(--warning)' : 'var(--warning-border)',
                    color: 'var(--warning)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                  title="Filtra le spese ancora in attesa di rimborso totale o parziale"
                >
                  <span>⏳ Da rimborsare:</span>
                  <strong>{formatEuro(reimbursementStats.pendingAmount)}</strong>
                  <span style={{ opacity: 0.85, fontSize: '0.7rem' }}>
                    ({reimbursementStats.pendingCount + reimbursementStats.partialCount})
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setFilterReimbursement((curr) => (curr === 'reimbursed' ? '' : 'reimbursed'))}
                  style={{
                    padding: '6px 14px',
                    borderRadius: '8px',
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: '1px solid',
                    backgroundColor: 'var(--success-soft)',
                    borderColor: filterReimbursement === 'reimbursed' ? 'var(--success)' : 'var(--success-border)',
                    color: 'var(--success)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                  title="Filtra le spese che sono state completamente rimborsate"
                >
                  <span>✅ Rimborsate:</span>
                  <strong>{formatEuro(reimbursementStats.reimbursedAmount)}</strong>
                  <span style={{ opacity: 0.85, fontSize: '0.7rem' }}>
                    ({reimbursementStats.reimbursedCount})
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowReimbursementSchedule((prev) => !prev)}
                  style={{
                    padding: '6px 14px',
                    borderRadius: '8px',
                    fontSize: '0.78rem',
                    fontWeight: 650,
                    cursor: 'pointer',
                    border: '1px solid',
                    backgroundColor: showReimbursementSchedule ? 'var(--accent)' : 'var(--info-soft)',
                    borderColor: showReimbursementSchedule ? 'var(--accent)' : 'var(--info-border)',
                    color: showReimbursementSchedule ? 'var(--pill-primary-text)' : 'var(--info)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                  title="Apri lo Scadenzario Rimborsi con date previste, monitoraggio ritardi e solleciti"
                >
                  <span>📅 {showReimbursementSchedule ? 'Nascondi Scadenzario' : 'Scadenzario Rimborsi'}</span>
                </button>

                {filterReimbursement && (
                  <button
                    type="button"
                    onClick={() => setFilterReimbursement('')}
                    style={{
                      padding: '6px 10px',
                      borderRadius: '8px',
                      fontSize: '0.74rem',
                      color: 'var(--muted)',
                      border: '1px solid var(--border)',
                      background: 'transparent',
                      cursor: 'pointer',
                    }}
                  >
                    Rimuovi filtro rimborsi ✕
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Scadenzario Rimborsi Espanso */}
          {showReimbursementSchedule && (
            <div style={{ marginTop: '16px' }}>
              <ReimbursementSchedulePanel
                transactions={transactions}
                reimbursementMap={reimbursementMap}
                formatEuro={formatEuro}
                formatDisplayDate={formatDisplayDate}
                onStartReimbursement={handleStartReimbursementForExpense}
                onUpdateDueDate={handleUpdateReimbursementDueDate}
                onClose={() => setShowReimbursementSchedule(false)}
              />
            </div>
          )}

          {/* Barra Dinamica Somma Selezionate */}
          {selectedTransactions.length > 0 && (
            <div className="tx-selection-bar">
              <div className="tx-selection-stats">
                <span className="tx-selection-badge">
                  ✓ {selectedTransactions.length} selezionate
                </span>
                <div className="tx-selection-item">
                  <span style={{ color: 'var(--muted)' }}>Saldo Netto:</span>
                  <strong className={selectedSummary.netTotal >= 0 ? 'net-positive' : 'net-negative'}>
                    {formatSignedEuro(selectedSummary.netTotal)}
                  </strong>
                </div>
                <div className="tx-selection-item">
                  <span style={{ color: 'var(--muted)' }}>Entrate ({selectedSummary.incomeCount}):</span>
                  <strong style={{ color: 'var(--success)' }}>+{formatEuro(selectedSummary.totalIncome)}</strong>
                </div>
                <div className="tx-selection-item">
                  <span style={{ color: 'var(--muted)' }}>Uscite ({selectedSummary.expenseCount}):</span>
                  <strong style={{ color: 'var(--danger)' }}>-{formatEuro(selectedSummary.totalExpense)}</strong>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  className="pill"
                  type="button"
                  onClick={clearTransactionSelection}
                  style={{ fontSize: '0.75rem', padding: '6px 12px' }}
                >
                  Deseleziona
                </button>
                <button
                  className="pill"
                  type="button"
                  onClick={toggleAllFilteredTransactions}
                  style={{ fontSize: '0.75rem', padding: '6px 12px' }}
                >
                  {allFilteredSelected ? 'Deseleziona filtrate' : `Seleziona tutte (${filteredTransactions.length})`}
                </button>
              </div>
            </div>
          )}

          {/* Pannello dei filtri avanzati */}
          <div style={{
            background: 'var(--panel-strong)',
            border: '1px solid var(--border)',
            borderRadius: '16px',
            padding: '20px',
            marginBottom: '20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '16px'
          }}>
            {/* Riga superiore con Ricerca e Reset */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1, minWidth: '260px' }}>
                <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--accent)', textTransform: 'uppercase', letterSpacing: '0.05em', whiteSpace: 'nowrap' }}>
                  Filtri e Ricerca
                </span>
                <div style={{ position: 'relative', flex: 1, maxWidth: '400px' }}>
                  <input
                    type="text"
                    placeholder="Cerca beneficiario, categoria, note, conto..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '7px 28px 7px 12px',
                      borderRadius: '8px',
                      border: '1px solid var(--border)',
                      background: 'var(--input-bg)',
                      color: 'var(--text)',
                      fontSize: '0.82rem',
                      fontWeight: 500,
                    }}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      style={{
                        position: 'absolute',
                        right: '8px',
                        top: '50%',
                        transform: 'translateY(-50%)',
                        background: 'none',
                        border: 'none',
                        color: 'var(--muted)',
                        cursor: 'pointer',
                        fontSize: '0.85rem',
                        padding: 0
                      }}
                      title="Cancella ricerca"
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>
              {hasActiveFilters && (
                <button
                  className="text-button"
                  type="button"
                  onClick={handleResetAllFilters}
                  style={{ fontSize: '0.8rem', color: 'var(--danger)', background: 'none', border: 'none', padding: '4px 8px', fontWeight: 600, cursor: 'pointer' }}
                >
                  Resetta tutti i filtri ✕
                </button>
              )}
            </div>

            {/* Pulsanti Rapidi Periodo */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--muted)', fontWeight: 600, textTransform: 'uppercase' }}>
                Periodo Rapido
              </span>
              <div className="filter-preset-group">
                {[
                  { id: 'all', label: 'Tutto' },
                  { id: 'today', label: 'Oggi' },
                  { id: 'last7', label: 'Ultimi 7 gg' },
                  { id: 'last30', label: 'Ultimi 30 gg' },
                  { id: 'thisMonth', label: 'Questo mese' },
                  { id: 'lastMonth', label: 'Mese scorso' },
                  { id: 'thisYear', label: 'Questo anno' },
                  { id: 'lastYear', label: 'Anno scorso' },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`filter-preset-pill ${activeDatePreset === item.id && (!filterStartDate && !filterEndDate ? item.id === 'all' : true) ? 'active' : ''}`}
                    onClick={() => handleApplyDatePreset(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Pulsanti Rapidi Tipo */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--muted)', fontWeight: 600, textTransform: 'uppercase' }}>
                Tipo Movimento
              </span>
              <div className="filter-preset-group">
                {[
                  { id: '', label: 'Tutti i tipi' },
                  { id: 'expense', label: 'Solo Uscite (Spese)' },
                  { id: 'income', label: 'Solo Entrate' },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`filter-preset-pill ${filterKind === item.id ? 'active' : ''}`}
                    onClick={() => setFilterKind(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Pulsanti Rapidi Rimborsi */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--muted)', fontWeight: 600, textTransform: 'uppercase' }}>
                Filtro Stato Rimborsi
              </span>
              <div className="filter-preset-group">
                {[
                  { id: '', label: 'Tutti' },
                  { id: 'pending', label: `⏳ Da rimborsare (${reimbursementStats.pendingCount + reimbursementStats.partialCount})` },
                  { id: 'reimbursed', label: `✅ Rimborsate (${reimbursementStats.reimbursedCount})` },
                  { id: 'all_reimbursable', label: `Tutte le spese con rimborso (${reimbursementStats.totalTracked})` },
                  { id: 'refund_income', label: '🔄 Solo entrate da rimborsi' },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`filter-preset-pill ${filterReimbursement === item.id ? 'active' : ''}`}
                    onClick={() => setFilterReimbursement(item.id as any)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Griglia Parametri Dettagliati */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--text)', fontWeight: 600, textTransform: 'uppercase', opacity: 0.85 }}>Da Data</span>
                <DateInput
                  value={filterStartDate}
                  onChange={(e) => {
                    setFilterStartDate(e.target.value);
                    setActiveDatePreset('custom');
                  }}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '10px',
                    border: '1px solid var(--border)',
                    background: 'var(--input-bg)',
                    color: 'var(--text)',
                    fontSize: '0.85rem',
                    fontWeight: 500
                  }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--text)', fontWeight: 600, textTransform: 'uppercase', opacity: 0.85 }}>A Data</span>
                <DateInput
                  value={filterEndDate}
                  onChange={(e) => {
                    setFilterEndDate(e.target.value);
                    setActiveDatePreset('custom');
                  }}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '10px',
                    border: '1px solid var(--border)',
                    background: 'var(--input-bg)',
                    color: 'var(--text)',
                    fontSize: '0.85rem',
                    fontWeight: 500
                  }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--text)', fontWeight: 600, textTransform: 'uppercase', opacity: 0.85 }}>Conto</span>
                <select
                  value={filterAccount}
                  onChange={(e) => setFilterAccount(e.target.value)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '10px',
                    border: '1px solid var(--border)',
                    background: 'var(--input-bg)',
                    color: 'var(--text)',
                    fontSize: '0.85rem',
                    fontWeight: 500
                  }}
                >
                  <option value="" style={{ background: 'var(--input-bg)', color: 'var(--text)' }}>Tutti i conti ({transactions.length})</option>
                  {uniqueAccounts.map((account) => {
                    const count = transactions.filter((t) => t.account === account).length;
                    return (
                      <option key={account} value={account} style={{ background: 'var(--input-bg)', color: 'var(--text)' }}>
                        {account} ({count})
                      </option>
                    );
                  })}
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--text)', fontWeight: 600, textTransform: 'uppercase', opacity: 0.85 }}>Categoria</span>
                <select
                  value={filterCategory}
                  onChange={(e) => {
                    setFilterCategory(e.target.value);
                    setFilterSubcategory('');
                  }}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '10px',
                    border: '1px solid var(--border)',
                    background: 'var(--input-bg)',
                    color: 'var(--text)',
                    fontSize: '0.85rem',
                    fontWeight: 500
                  }}
                >
                  <option value="" style={{ background: 'var(--input-bg)', color: 'var(--text)' }}>Tutte le categorie</option>
                  {uniqueCategories.map((cat) => (
                    <option key={cat} value={cat} style={{ background: 'var(--input-bg)', color: 'var(--text)' }}>{cat}</option>
                  ))}
                </select>
              </label>

              {filterCategory && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <span style={{ fontSize: '0.72rem', color: 'var(--text)', fontWeight: 600, textTransform: 'uppercase', opacity: 0.85 }}>Sotto-Categoria</span>
                  <select
                    value={filterSubcategory}
                    onChange={(e) => setFilterSubcategory(e.target.value)}
                    style={{
                      padding: '8px 12px',
                      borderRadius: '10px',
                      border: '1px solid var(--border)',
                      background: 'var(--input-bg)',
                      color: 'var(--text)',
                      fontSize: '0.85rem',
                      fontWeight: 500
                    }}
                  >
                    <option value="" style={{ background: 'var(--input-bg)', color: 'var(--text)' }}>Tutte le sotto-categorie</option>
                    {uniqueSubcategories.map((sub) => (
                      <option key={sub} value={sub} style={{ background: 'var(--input-bg)', color: 'var(--text)' }}>{sub}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            {/* Riga Filtro Importo */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--text)', fontWeight: 600, textTransform: 'uppercase', opacity: 0.85 }}>Importo Minimo (€)</span>
                <AmountInput
                  placeholder="es. 10"
                  value={filterMinAmount}
                  onChange={(e) => {
                    setFilterMinAmount(e.target.value);
                    setFilterAmountPreset('custom');
                  }}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '10px',
                    border: '1px solid var(--border)',
                    background: 'var(--input-bg)',
                    color: 'var(--text)',
                    fontSize: '0.85rem',
                    fontWeight: 500
                  }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--text)', fontWeight: 600, textTransform: 'uppercase', opacity: 0.85 }}>Importo Massimo (€)</span>
                <AmountInput
                  placeholder="es. 1000"
                  value={filterMaxAmount}
                  onChange={(e) => {
                    setFilterMaxAmount(e.target.value);
                    setFilterAmountPreset('custom');
                  }}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '10px',
                    border: '1px solid var(--border)',
                    background: 'var(--input-bg)',
                    color: 'var(--text)',
                    fontSize: '0.85rem',
                    fontWeight: 500
                  }}
                />
              </label>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--muted)', fontWeight: 600, textTransform: 'uppercase' }}>Fasce Rapide</span>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {[
                    { id: 'all', label: 'Tutti' },
                    { id: 'under50', label: '< 50€' },
                    { id: '50to200', label: '50-200€' },
                    { id: 'over200', label: '> 200€' },
                    { id: 'over1000', label: '> 1.000€' },
                  ].map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`filter-preset-pill ${filterAmountPreset === p.id ? 'active' : ''}`}
                      onClick={() => handleApplyAmountPreset(p.id)}
                      style={{ fontSize: '0.72rem', padding: '5px 8px' }}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Sezione Ordinamento */}
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--accent)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Ordinamento
              </span>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase' }}>Ordina per</span>
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value)}
                    style={{
                      padding: '8px 12px',
                      borderRadius: '10px',
                      border: '1px solid var(--border)',
                      background: 'var(--input-bg)',
                      color: 'var(--text)',
                      fontSize: '0.85rem'
                    }}
                  >
                    <option value="date">Data</option>
                    <option value="amount">Importo</option>
                    <option value="category">Categoria</option>
                    <option value="merchant">Beneficiario/Descrizione</option>
                    <option value="account">Conto</option>
                    <option value="custom">Ordine personalizzato</option>
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase' }}>Direzione</span>
                  <select
                    value={sortOrder}
                    onChange={(e) => setSortOrder(e.target.value as 'asc' | 'desc')}
                    disabled={sortBy === 'custom'}
                    style={{
                      padding: '8px 12px',
                      borderRadius: '10px',
                      border: '1px solid var(--border)',
                      background: 'var(--input-bg)',
                      color: 'var(--text)',
                      fontSize: '0.85rem',
                      opacity: sortBy === 'custom' ? 0.5 : 1
                    }}
                  >
                    <option value="desc">Discendente (più recente / più grande)</option>
                    <option value="asc">Crescente (più vecchio / più piccolo)</option>
                  </select>
                </label>
              </div>
            </div>

            {/* Tag Filtri Attivi (Chips) */}
            {hasActiveFilters && (
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: '10px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--muted)', fontWeight: 600 }}>Filtri attivi:</span>
                {filterTransactionIds && (
                  <span className="filter-badge-chip">
                    Controllo dati: {filterTransactionIds.length} {filterTransactionIds.length === 1 ? 'transazione' : 'transazioni'}
                    <button type="button" onClick={() => setFilterTransactionIds(null)}>✕</button>
                  </span>
                )}
                {searchQuery && (
                  <span className="filter-badge-chip">
                    Cerca: "{searchQuery}"
                    <button type="button" onClick={() => setSearchQuery('')}>✕</button>
                  </span>
                )}
                {filterKind && (
                  <span className="filter-badge-chip">
                    Tipo: {filterKind === 'expense' ? 'Solo Uscite' : 'Solo Entrate'}
                    <button type="button" onClick={() => setFilterKind('')}>✕</button>
                  </span>
                )}
                {(filterStartDate || filterEndDate) && (
                  <span className="filter-badge-chip">
                    Periodo: {filterStartDate || '...'} → {filterEndDate || '...'}
                    <button type="button" onClick={() => { setFilterStartDate(''); setFilterEndDate(''); setActiveDatePreset('all'); }}>✕</button>
                  </span>
                )}
                {filterAccount && (
                  <span className="filter-badge-chip">
                    Conto: {filterAccount}
                    <button type="button" onClick={() => setFilterAccount('')}>✕</button>
                  </span>
                )}
                {filterCategory && (
                  <span className="filter-badge-chip">
                    Categoria: {filterCategory}
                    <button type="button" onClick={() => { setFilterCategory(''); setFilterSubcategory(''); }}>✕</button>
                  </span>
                )}
                {filterSubcategory && (
                  <span className="filter-badge-chip">
                    Sotto-categoria: {filterSubcategory}
                    <button type="button" onClick={() => setFilterSubcategory('')}>✕</button>
                  </span>
                )}
                {(filterMinAmount || filterMaxAmount) && (
                  <span className="filter-badge-chip">
                    Importo: {filterMinAmount ? `da ${filterMinAmount}€` : ''} {filterMaxAmount ? `a ${filterMaxAmount}€` : ''}
                    <button type="button" onClick={() => { setFilterMinAmount(''); setFilterMaxAmount(''); setFilterAmountPreset('all'); }}>✕</button>
                  </span>
                )}
              </div>
            )}
          </div>

          {selectedTransactions.length ? (
            <form className="bulk-editor" onSubmit={applyBulkUpdate}>
              <div className="bulk-editor-head">
                <div className="bulk-editor-header-left">
                  <div className="bulk-editor-badge">
                    <span>⚡ MODIFICA IN BLOCCO</span>
                  </div>
                  <span className="bulk-editor-sum-badge">
                    <strong>{selectedTransactions.length}</strong> {selectedTransactions.length === 1 ? 'transazione selezionata' : 'transazioni selezionate'}
                  </span>
                  <span className="bulk-editor-sum-badge">
                    Totale importi: <strong style={{ color: selectedTransactionsSum >= 0 ? 'var(--success)' : 'var(--danger)' }}>{formatEuro(selectedTransactionsSum)}</strong>
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  {selectedTransactionIds.length < filteredTransactions.length && (
                    <button
                      className="ghost-button"
                      type="button"
                      onClick={() => setSelectedTransactionIds(filteredTransactions.map((t) => t.id))}
                      style={{ padding: '6px 12px', fontSize: '0.78rem' }}
                    >
                      Seleziona tutte ({filteredTransactions.length})
                    </button>
                  )}
                  <button
                    className="ghost-button"
                    type="button"
                    onClick={clearTransactionSelection}
                    style={{ padding: '6px 12px', fontSize: '0.78rem' }}
                  >
                    Deseleziona tutto
                  </button>
                </div>
              </div>

              <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--muted)', lineHeight: '1.4' }}>
                Applica modifiche contemporanee a tutti i movimenti spuntati. I campi lasciati non compilati manterranno i valori originali di ciascuna transazione.
              </p>

              <div className="bulk-editor-grid">
                <label className="form-field">
                  <span>Nuova Data</span>
                  <DateInput
                    value={bulkDraft.date}
                    onChange={(event) => setBulkDraft((current) => ({ ...current, date: event.target.value }))}
                  />
                </label>

                <label className="form-field">
                  <span>Nuovo Conto</span>
                  <select
                    value={bulkDraft.account}
                    onChange={(event) => setBulkDraft((current) => ({ ...current, account: event.target.value }))}
                  >
                    <option value="">-- Mantieni conti originali --</option>
                    {accountOptions.map((acc) => (
                      <option key={acc} value={acc}>
                        {acc}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="form-field">
                  <span>Nuova Categoria</span>
                  <AutocompleteInput
                    value={bulkDraft.category}
                    onChange={(value) => setBulkDraft((current) => ({ ...current, category: value }))}
                    options={categoryOptions}
                    placeholder="Mantieni originale..."
                    ariaLabel="Nuova categoria"
                  />
                </label>

                <label className="form-field">
                  <span>Nuova Sottocategoria</span>
                  <AutocompleteInput
                    value={bulkDraft.subcategory}
                    onChange={(value) => setBulkDraft((current) => ({ ...current, subcategory: value }))}
                    options={subcategoryOptions}
                    placeholder="Mantieni originale..."
                    ariaLabel="Nuova sottocategoria"
                  />
                </label>

                <label className="form-field">
                  <span>Tipo Movimento</span>
                  <select
                    value={bulkDraft.kind}
                    onChange={(event) => setBulkDraft((current) => ({ ...current, kind: event.target.value as TransactionBulkDraft['kind'] }))}
                  >
                    <option value="">-- Mantieni tipo originale --</option>
                    <option value="expense">🔴 Uscita (Spesa)</option>
                    <option value="income">🟢 Entrata</option>
                  </select>
                </label>

                <label className="form-field">
                  <span>Nota o Dettagli</span>
                  <input
                    value={bulkDraft.note}
                    onChange={(event) => setBulkDraft((current) => ({ ...current, note: event.target.value }))}
                    placeholder="Mantieni nota originale..."
                  />
                </label>
              </div>

              <div className="bulk-editor-actions">
                <div className="bulk-editor-actions-left">
                  <button className="primary-button" type="submit">
                    ✓ Applica modifiche ({selectedTransactions.length})
                  </button>
                  <button
                    className="danger-button"
                    type="button"
                    onClick={bulkDeleteTransactions}
                  >
                    🗑️ Elimina selezionate ({selectedTransactions.length})
                  </button>
                </div>
                <button
                  className="ghost-button"
                  type="button"
                  onClick={clearTransactionSelection}
                  style={{ padding: '10px 16px', fontSize: '0.84rem' }}
                >
                  Annulla
                </button>
              </div>
            </form>
          ) : null}

          <div className="transaction-table transaction-table-scroll">
            <div className="transaction-row transaction-row-header">
              <span />
              <span>Stato</span>
              <span>Movimento</span>
              <span>Ordine</span>
            </div>
            {visibleTransactions.map((transaction) => {
              const reimbInfo = reimbursementMap.get(transaction.id);
              const linkedExpense = transaction.reimbursesTransactionId
                ? transactionsById.get(transaction.reimbursesTransactionId) || null
                : null;

              return (
                <div className={`transaction-row ${transaction.id === editingTransactionId ? 'is-active' : ''}`} key={transaction.id}>
                  <label className="transaction-select">
                    <input
                      type="checkbox"
                      checked={selectedTransactionIdsSet.has(transaction.id)}
                      onChange={() => toggleTransactionSelection(transaction.id)}
                      aria-label={`Seleziona ${transaction.merchant}`}
                    />
                  </label>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <strong>{transaction.merchant}</strong>
                      {reimbInfo && (
                        reimbInfo.status === 'reimbursed' ? (
                          <span
                            style={{
                              fontSize: '0.68rem',
                              padding: '2px 8px',
                              borderRadius: '999px',
                              fontWeight: 650,
                              background: 'var(--success-soft)',
                              color: 'var(--success)',
                              border: '1px solid var(--success-border)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '3px',
                            }}
                            title={`Spesa interamente saldata e rimborsata. Rimborsi collegati: ${reimbInfo.refunds.map((r) => `${r.merchant} (+${formatEuro(r.amount)}) del ${formatDisplayDate(r.date)}`).join(', ')}`}
                          >
                            ✓ Rimborsata
                          </span>
                        ) : reimbInfo.status === 'partial' ? (
                          <span
                            style={{
                              fontSize: '0.68rem',
                              padding: '2px 8px',
                              borderRadius: '999px',
                              fontWeight: 650,
                              background: 'var(--info-soft)',
                              color: 'var(--info)',
                              border: '1px solid var(--info-border)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '3px',
                            }}
                            title={`Ricevuti finora ${formatEuro(reimbInfo.totalReimbursed)} su ${formatEuro(Math.abs(transaction.amount))}. Restano: ${formatEuro(reimbInfo.remainingAmount)}`}
                          >
                            ⏳ Parz. rimborsata ({formatEuro(reimbInfo.remainingAmount)} rimanenti)
                          </span>
                        ) : (
                          <span
                            style={{
                              fontSize: '0.68rem',
                              padding: '2px 8px',
                              borderRadius: '999px',
                              fontWeight: 650,
                              background: 'var(--warning-soft)',
                              color: 'var(--warning)',
                              border: '1px solid var(--warning-border)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '3px',
                            }}
                            title="Spesa contrassegnata in attesa di rimborso"
                          >
                            ⏳ Da rimborsare
                          </span>
                        )
                      )}
                      {transaction.kind === 'income' && transaction.reimbursesTransactionId && (
                        <span
                          style={{
                            fontSize: '0.68rem',
                            padding: '2px 8px',
                            borderRadius: '999px',
                            fontWeight: 650,
                            background: 'var(--info-soft)',
                            color: 'var(--info)',
                            border: '1px solid var(--info-border)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '3px',
                          }}
                          title={linkedExpense ? `Questo accredito rimborsa la spesa: "${linkedExpense.merchant}" (${formatEuro(Math.abs(linkedExpense.amount))}) del ${formatDisplayDate(linkedExpense.date)}` : 'Rimborso spesa'}
                        >
                          🔄 Rimborso spesa
                        </span>
                      )}
                    </div>
                    <p>
                      {formatCategoryPath(transaction.category, transaction.subcategory)} · {transaction.account}
                    </p>
                    <small>
                      {formatDisplayDate(transaction.date)} · {transaction.note || 'Nessuna nota'}
                      {reimbInfo && reimbInfo.refunds.length > 0 && (
                        <span style={{ display: 'block', color: 'var(--muted)', fontSize: '0.7rem', marginTop: '2px' }}>
                          Rimborsi ricevuti: {reimbInfo.refunds.map((r) => `+${formatEuro(r.amount)} (${r.merchant} · ${formatDisplayDate(r.date)})`).join(', ')}
                        </span>
                      )}
                      {linkedExpense && (
                        <span style={{ display: 'block', color: 'var(--muted)', fontSize: '0.7rem', marginTop: '2px' }}>
                          Collagata a spesa: {linkedExpense.merchant} ({formatEuro(Math.abs(linkedExpense.amount))}) del {formatDisplayDate(linkedExpense.date)}
                        </span>
                      )}
                    </small>
                  </div>
                  <span>{formatKindLabel(transaction.kind, transaction.category, transaction.subcategory)}</span>
                  <strong
                    className={
                      isTransferCategory(transaction.category, transaction.subcategory)
                        ? 'amount'
                        : transaction.kind === 'income'
                        ? 'amount positive'
                        : 'amount negative'
                    }
                    style={isTransferCategory(transaction.category, transaction.subcategory) ? { color: 'var(--info)' } : undefined}
                  >
                    {isTransferCategory(transaction.category, transaction.subcategory)
                      ? `⇆ ${formatEuro(Math.abs(transaction.amount))}`
                      : formatSignedEuro(transaction.amount)}
                  </strong>
                  <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap' }}>
                    {reimbInfo && reimbInfo.status !== 'reimbursed' && (
                      <button
                        className="ghost-button"
                        style={{ fontSize: '0.72rem', padding: '4px 8px', color: 'var(--success)', borderColor: 'var(--success-border)', background: 'var(--success-soft)', whiteSpace: 'nowrap' }}
                        type="button"
                        onClick={() => handleStartReimbursementForExpense(transaction)}
                        title="Registra subito l'entrata per questo rimborso"
                      >
                        + Ricevi rimborso
                      </button>
                    )}
                    <button className="ghost-button" type="button" onClick={() => openEditTransaction(transaction)}>
                      Modifica
                    </button>
                    <button
                      className="ghost-button"
                      style={{ color: 'var(--danger)', borderColor: 'var(--danger-border)', background: 'var(--danger-soft)' }}
                      type="button"
                      onClick={() => handleDeleteSpecificTransaction(transaction.id, transaction.merchant)}
                    >
                      Elimina
                    </button>
                  </div>
                </div>
              );
            })}

            {filteredTransactions.length > visibleTransactions.length && (
              <div style={{ padding: '14px 16px', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '12px', background: 'var(--overlay-subtle)', borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="pill pill-primary"
                  onClick={() => setTransactionPageSize((prev) => prev + 100)}
                  style={{ fontSize: '0.82rem', padding: '8px 18px', cursor: 'pointer' }}
                >
                  Mostra altri 100 movimenti ({visibleTransactions.length} di {filteredTransactions.length})
                </button>
                <button
                  type="button"
                  className="pill"
                  onClick={() => setTransactionPageSize(filteredTransactions.length)}
                  style={{ fontSize: '0.82rem', padding: '8px 18px', cursor: 'pointer' }}
                >
                  Mostra tutti ({filteredTransactions.length})
                </button>
              </div>
            )}

            {!filteredTransactions.length ? (
              <div className="empty-state">
                <strong>Nessuna transazione corrisponde alla ricerca.</strong>
                <p>Prova a cambiare o resettare i filtri oppure importa un file Excel.</p>
              </div>
            ) : null}
          </div>

          {/* Riepilogo Totale a Piè di Tabella */}
          {filteredTransactions.length > 0 && (
            <div className="tx-table-footer-row">
              <div>
                <strong>Totale Vista ({filteredTransactions.length} movimenti)</strong>
                <div style={{ fontSize: '0.75rem', color: 'var(--muted)', marginTop: '2px' }}>
                  Entrate: <span style={{ color: 'var(--success)', fontWeight: 600 }}>+{formatEuro(filteredSummary.totalIncome)}</span> ({filteredSummary.incomeCount}) · Uscite: <span style={{ color: 'var(--danger)', fontWeight: 600 }}>-{formatEuro(filteredSummary.totalExpense)}</span> ({filteredSummary.expenseCount})
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '0.75rem', color: 'var(--muted)', textTransform: 'uppercase', fontWeight: 600 }}>
                  Saldo Complessivo Filtrato
                </div>
                <div style={{ fontSize: '1.2rem', fontWeight: 700, color: filteredSummary.netTotal >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                  {formatSignedEuro(filteredSummary.netTotal)}
                </div>
              </div>
            </div>
          )}
        </article>

        <TransactionEditor
          mode={editorMode}
          draft={draft}
          editingTransaction={editingTransaction}
          categoryOptions={categoryOptions}
          subcategoryOptions={subcategoryOptions}
          budgetCategories={budgetCategories}
          accountOptions={accountOptions}
          candidateExpenses={candidateExpensesForReimbursement}
          allTransactions={transactions}
          onChange={updateDraft}
          onSubmit={handleSubmitTransaction}
          onReset={resetEditor}
          onDelete={deleteTransaction}
        />
      </section>
    );
  };

  const renderBudget = () => (
    <section className="section-grid budget-layout">
      <article className="panel large-panel">
        <div className="panel-header">
          <div>
            <p className="panel-title">Allocazione budget</p>
            <h4>Categorie sotto controllo</h4>
          </div>
          <button className="ghost-button" type="button" onClick={() => setActiveSection('transazioni')}>
            Vai alle transazioni
          </button>
        </div>

        <div style={{ display: 'flex', gap: '8px', marginBottom: '16px', alignItems: 'center', flexWrap: 'wrap', borderBottom: '1px solid var(--border)', paddingBottom: '12px', paddingLeft: '16px', paddingRight: '16px', marginTop: '-4px' }}>
          <span style={{ fontSize: '0.78rem', color: 'var(--muted)', fontWeight: 600, marginRight: '4px' }}>Ordina per:</span>
          <button
            className={`pill ${budgetSortCriteria === 'name' ? 'pill-primary' : ''}`}
            style={{ fontSize: '0.75rem', padding: '6px 12px', borderRadius: '8px' }}
            type="button"
            onClick={() => {
              if (budgetSortCriteria === 'name') {
                setBudgetSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'));
              } else {
                setBudgetSortCriteria('name');
                setBudgetSortOrder('asc');
              }
            }}
          >
            Alfabetico {budgetSortCriteria === 'name' && (budgetSortOrder === 'asc' ? '↑' : '↓')}
          </button>
          <button
            className={`pill ${budgetSortCriteria === 'spent' ? 'pill-primary' : ''}`}
            style={{ fontSize: '0.75rem', padding: '6px 12px', borderRadius: '8px' }}
            type="button"
            onClick={() => {
              if (budgetSortCriteria === 'spent') {
                setBudgetSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'));
              } else {
                setBudgetSortCriteria('spent');
                setBudgetSortOrder('desc');
              }
            }}
          >
            Già speso {budgetSortCriteria === 'spent' && (budgetSortOrder === 'asc' ? '↑' : '↓')}
          </button>
          <button
            className={`pill ${budgetSortCriteria === 'limit' ? 'pill-primary' : ''}`}
            style={{ fontSize: '0.75rem', padding: '6px 12px', borderRadius: '8px' }}
            type="button"
            onClick={() => {
              if (budgetSortCriteria === 'limit') {
                setBudgetSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'));
              } else {
                setBudgetSortCriteria('limit');
                setBudgetSortOrder('desc');
              }
            }}
          >
            Budget allocato {budgetSortCriteria === 'limit' && (budgetSortOrder === 'asc' ? '↑' : '↓')}
          </button>
          <button
            className={`pill ${budgetSortCriteria === 'remaining' ? 'pill-primary' : ''}`}
            style={{ fontSize: '0.75rem', padding: '6px 12px', borderRadius: '8px' }}
            type="button"
            onClick={() => {
              if (budgetSortCriteria === 'remaining') {
                setBudgetSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'));
              } else {
                setBudgetSortCriteria('remaining');
                setBudgetSortOrder('asc');
              }
            }}
          >
            Disponibile {budgetSortCriteria === 'remaining' && (budgetSortOrder === 'asc' ? '↑' : '↓')}
          </button>
        </div>

        <div className="category-list">
          {sortedCategoryRows.map((category) => (
            <div className="category-row" key={category.id} style={{ borderLeft: `4px solid ${category.color || 'var(--accent)'}` }}>
              <div className="category-meta category-meta-stack">
                <div className="category-meta-main">
                  <div className="category-dot" style={{ background: category.color }} />
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <strong>{category.name}</strong>
                      {category.limitType === 'percentage' && (
                        <span style={{ fontSize: '0.65rem', background: 'var(--accent-soft)', color: 'var(--accent)', padding: '1px 6px', borderRadius: '4px' }}>
                          % Limit ({category.limitPercent}%)
                        </span>
                      )}
                    </div>
                    {category.note && <p>{category.note}</p>}
                    <div style={{ fontSize: '0.75rem', color: 'var(--muted)', marginTop: '4px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <span>Effettivo: <strong>{formatEuro(category.actualSpent)}</strong></span>
                      {category.expectedSpent > 0 && (
                        <span>• Previsto: <strong>{formatEuro(category.expectedSpent)}</strong></span>
                      )}
                    </div>
                  </div>
                </div>

                {category.subcategories.length ? (
                  <div className="subcategory-summary">
                    {category.subcategories.map((subcategory) => (
                      <div className="subcategory-pill" key={subcategory.id} style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '2px', padding: '6px 10px' }}>
                        <span style={{ fontWeight: 500 }}>{subcategory.name}</span>
                        <small style={{ fontSize: '0.72rem' }}>
                          {formatEuro(subcategory.spent)} / {formatEuro(subcategory.limit)} {subcategory.limitType === 'percentage' && `(${subcategory.limitPercent}%)`}
                        </small>
                        <span style={{ fontSize: '0.65rem', color: 'var(--muted)' }}>
                          Eff: {formatEuro(subcategory.actualSpent)} {subcategory.expectedSpent > 0 && ` • Prev: ${formatEuro(subcategory.expectedSpent)}`}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <small className="subcategory-empty">Nessuna sottocategoria impostata</small>
                )}
              </div>

              <div className="category-stats">
                <span>
                  {formatEuro(category.spent)} / {formatEuro(category.limit)}
                </span>
                <div className="progress slim">
                  <span style={{ width: `${category.ratio}%`, background: category.color }} />
                </div>
                <small>{formatEuro(category.remaining)} residui</small>
                <button className="ghost-button" type="button" onClick={() => openEditBudgetCategory(category)}>
                  Modifica
                </button>
              </div>
            </div>
          ))}
        </div>
      </article>

      <article className="panel editor-panel">
        <div className="panel-header">
          <div>
            <p className="panel-title">Editor budget</p>
            <h4>Categoria e sottocategorie</h4>
          </div>
          <button className="ghost-button" type="button" onClick={startNewBudgetCategory}>
            Nuovo budget
          </button>
        </div>

        <BudgetCategoryEditor
          mode={editingBudgetId ? 'edit' : 'create'}
          draft={budgetDraft}
          editingCategory={budgetCategories.find((category) => category.id === editingBudgetId) ?? null}
          onChange={updateBudgetDraft}
          onSubcategoryChange={updateBudgetSubcategoryDraft}
          onAddSubcategory={addBudgetSubcategoryDraft}
          onRemoveSubcategory={removeBudgetSubcategoryDraft}
          onSubmit={handleSubmitBudgetCategory}
          onReset={resetBudgetEditor}
          onDelete={deleteBudgetCategory}
          totalMonthIncome={totalMonthIncome}
        />

        <div className="mini-stat-list budget-stat-list">
          <div className="mini-stat-card">
            <span>Budget totale</span>
            <strong>{formatEuro(budgetLimit)}</strong>
          </div>
          <div className="mini-stat-card">
            <span>Budget utilizzato</span>
            <strong>{formatEuro(budgetSpent)}</strong>
          </div>
          <div className="mini-stat-card">
            <span>Margine residuo</span>
            <strong>{formatEuro(budgetRemaining)}</strong>
          </div>
          <div className="mini-stat-card">
            <span>Pressione media</span>
            <strong>{budgetUsage}%</strong>
          </div>
        </div>

        <p className="import-hint">Quando rinomini una categoria, le transazioni esistenti vengono aggiornate automaticamente.</p>
      </article>
    </section>
  );

  const renderUnifiedReportAndNetWorth = () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Header with Title and Net Worth Explanation Toggle */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <span style={{ fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--muted)', fontWeight: 700 }}>
            Quadro Finanziario & Analisi
          </span>
          <h2 style={{ margin: '2px 0 0', fontSize: '1.45rem', fontWeight: 700 }}>Report, Patrimonio & Proiezioni</h2>
        </div>
        <button
          type="button"
          className="ghost-button"
          onClick={() => setShowNetWorthExplanation((prev) => !prev)}
          style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '0.82rem', padding: '8px 16px', borderRadius: '12px', cursor: 'pointer' }}
        >
          <span style={{ fontSize: '1rem' }}>💡</span>
          <span>{showNetWorthExplanation ? 'Nascondi logica di calcolo' : 'Come viene calcolato il Patrimonio?'}</span>
        </button>
      </div>

      {showNetWorthExplanation && (
        <div style={{
          background: 'var(--panel-card-bg)',
          border: '1px solid var(--accent-border)',
          borderRadius: '22px',
          padding: '22px',
          boxShadow: 'var(--shadow)',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
          animation: 'fadeIn 0.2s ease-out'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <strong style={{ color: 'var(--accent)', fontSize: '0.94rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
              📊 Formule e Fonti Dati del Patrimonio Netto
            </strong>
            <button
              type="button"
              className="ghost-button"
              onClick={() => setShowNetWorthExplanation(false)}
              style={{ padding: '4px 10px', fontSize: '0.75rem' }}
            >
              Chiudi ✕
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px' }}>
            <div style={{ background: 'var(--overlay-subtle)', padding: '14px', borderRadius: '14px', border: '1px solid var(--border)' }}>
              <p style={{ margin: '0 0 6px', fontWeight: 650, color: 'var(--text)', fontSize: '0.85rem' }}>
                1. Patrimonio Netto Complessivo
              </p>
              <div style={{ fontFamily: 'monospace', fontSize: '0.8rem', background: 'var(--input-bg)', padding: '6px 10px', borderRadius: '8px', marginBottom: '8px', color: 'var(--accent)' }}>
                Patrimonio Netto = Attività Totali - Passività
              </div>
              <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--muted)', lineHeight: '1.4' }}>
                Somma di <strong>Liquidità Netta</strong> su tutti i conti ({formatEuro(cashAvailable)}) e <strong>Controvalore Investimenti</strong> ({formatEuro(assetMarketValue)}).
              </p>
            </div>

            <div style={{ background: 'var(--overlay-subtle)', padding: '14px', borderRadius: '14px', border: '1px solid var(--border)' }}>
              <p style={{ margin: '0 0 6px', fontWeight: 650, color: 'var(--text)', fontSize: '0.85rem' }}>
                2. Liquidità Disponibile (Cassa Conti)
              </p>
              <div style={{ fontFamily: 'monospace', fontSize: '0.8rem', background: 'var(--input-bg)', padding: '6px 10px', borderRadius: '8px', marginBottom: '8px', color: 'var(--info)' }}>
                Liquidità = Cassa Iniziale + Entrate - Uscite
              </div>
              <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--muted)', lineHeight: '1.4' }}>
                Calcolata partendo dal Capitale Iniziale impostato in Impostazioni ({formatEuro(openingCash)}), sommando le entrate e sottraendo uscite e acquisti titoli dalla data di inizio ({openingDate}).
              </p>
            </div>

            <div style={{ background: 'var(--overlay-subtle)', padding: '14px', borderRadius: '14px', border: '1px solid var(--border)' }}>
              <p style={{ margin: '0 0 6px', fontWeight: 650, color: 'var(--text)', fontSize: '0.85rem' }}>
                3. Attività e Valutazione Investimenti
              </p>
              <div style={{ fontFamily: 'monospace', fontSize: '0.8rem', background: 'var(--input-bg)', padding: '6px 10px', borderRadius: '8px', marginBottom: '8px', color: 'var(--success)' }}>
                Valore Titolo = Quantità Detenuta × Prezzo di Mercato
              </div>
              <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--muted)', lineHeight: '1.4' }}>
                La quantità attuale considera tutti gli acquisti e vendite. Il prezzo è ricavato dalle quotazioni Ticker Yahoo Finance in tempo reale o dall'ultimo prezzo unitario inserito.
              </p>
            </div>

            <div style={{ background: 'var(--overlay-subtle)', padding: '14px', borderRadius: '14px', border: '1px solid var(--border)' }}>
              <p style={{ margin: '0 0 6px', fontWeight: 650, color: 'var(--text)', fontSize: '0.85rem' }}>
                4. Passività e Fondo Emergenza
              </p>
              <div style={{ fontFamily: 'monospace', fontSize: '0.8rem', background: 'var(--input-bg)', padding: '6px 10px', borderRadius: '8px', marginBottom: '8px', color: 'var(--warning)' }}>
                Autonomia (Mesi) = Patrimonio / Spesa Media Mensile
              </div>
              <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--muted)', lineHeight: '1.4' }}>
                Le passività ({formatEuro(totalLiabilitiesVal)}) sommano gli eventuali saldi negativi dei conti. L'autonomia indica per quanti mesi saresti coperto con le sole riserve al ritmo di spesa medio storico.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Top Overview KPI Cards */}
      <section className="metric-grid">
        <div className="metric-card">
          <p className="metric-label">Patrimonio Netto Complessivo</p>
          <h3>{formatEuro(currentNetWorth)}</h3>
          <span className="metric-delta">Liquidità ({formatEuro(cashAvailable)}) + Titoli ({formatEuro(assetMarketValue)})</span>
        </div>

        <div className="metric-card" style={{ borderLeftColor: 'var(--accent)' }}>
          <p className="metric-label">Attività Totali</p>
          <h3>{formatEuro(totalAssetsVal)}</h3>
          <span className="metric-delta">{assets.length} posizioni attive in portafoglio</span>
        </div>

        <div className="metric-card" style={{ borderLeftColor: 'var(--danger)' }}>
          <p className="metric-label">Passività / Debiti</p>
          <h3>{formatEuro(totalLiabilitiesVal)}</h3>
          <span className="metric-delta">{totalLiabilitiesVal === 0 ? 'Nessun debito pendente' : 'Esposizione debitoria'}</span>
        </div>

        <div className="metric-card" style={{ borderLeftColor: 'var(--warning)' }}>
          <p className="metric-label">Fondo Emergenza & Autonomia</p>
          <h3>{emergencyAutonomyMonths} {emergencyAutonomyMonths === 1 ? 'mese' : 'mesi'}</h3>
          <span className="metric-delta">Autonomia con le spese mensili medie</span>
        </div>
      </section>

      {/* Harmonious Tab Switcher */}
      <div style={{ display: 'flex', gap: '8px', borderBottom: '1px solid var(--border)', paddingBottom: '12px', flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => setUnifiedReportTab('patrimonio')}
          style={{
            padding: '8px 18px',
            borderRadius: '8px',
            fontSize: '0.85rem',
            fontWeight: 650,
            cursor: 'pointer',
            border: 'none',
            backgroundColor: unifiedReportTab === 'patrimonio' ? 'var(--accent)' : 'transparent',
            color: unifiedReportTab === 'patrimonio' ? 'var(--pill-primary-text)' : 'var(--muted)',
            transition: 'all 0.15s ease'
          }}
        >
          📈 Patrimonio & Evoluzione
        </button>

        <button
          type="button"
          onClick={() => setUnifiedReportTab('flussi')}
          style={{
            padding: '8px 18px',
            borderRadius: '8px',
            fontSize: '0.85rem',
            fontWeight: 650,
            cursor: 'pointer',
            border: 'none',
            backgroundColor: unifiedReportTab === 'flussi' ? 'var(--accent)' : 'transparent',
            color: unifiedReportTab === 'flussi' ? 'var(--pill-primary-text)' : 'var(--muted)',
            transition: 'all 0.15s ease'
          }}
        >
          📊 Flussi, Spese & Trend
        </button>

        <button
          type="button"
          onClick={() => setUnifiedReportTab('allocation')}
          style={{
            padding: '8px 18px',
            borderRadius: '8px',
            fontSize: '0.85rem',
            fontWeight: 650,
            cursor: 'pointer',
            border: 'none',
            backgroundColor: unifiedReportTab === 'allocation' ? 'var(--accent)' : 'transparent',
            color: unifiedReportTab === 'allocation' ? 'var(--pill-primary-text)' : 'var(--muted)',
            transition: 'all 0.15s ease'
          }}
        >
          ⚖️ Asset Allocation
        </button>
      </div>

      {/* Dynamic Tab Content */}
      {unifiedReportTab === 'patrimonio' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <NetWorthHistoryChart
            transactions={transactions}
            assetTransactions={assetTransactions}
            assets={assets}
            accountInitialCapitals={accountInitialCapitals}
            storedOpeningCash={storedOpeningCash}
            openingDate={openingDate}
            formatEuro={formatEuro}
          />

          {/* BILANCIO DEI CONTI */}
          <article className="panel large-panel" style={{ margin: 0 }}>
            <div className="panel-header">
              <div>
                <p className="panel-title">Bilancio dei Conti</p>
                <h4>Conto, liquidità, entrate, uscite e asset nel tempo</h4>
              </div>
            </div>

            <p className="import-hint" style={{ marginTop: '2px', marginBottom: '14px' }}>
              Dati calcolati su tutto lo storico del conto, dal <strong>{formatDisplayDate(openingDate)}</strong> all'ultima transazione inserita.
            </p>

            <div className="account-balances-container" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {reportAccountsBalances.length === 0 ? (
                <div style={{ display: 'grid', placeItems: 'center', height: '100px', color: 'var(--muted)', fontSize: '0.9rem' }}>
                  Nessun conto associato a transazioni.
                </div>
              ) : (
                reportAccountsBalances.map((acc) => (
                  <div className="account-balance-card" key={acc.name} style={{
                    padding: '16px',
                    borderRadius: '18px',
                    background: 'var(--panel-card-bg)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px'
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong style={{ fontSize: '0.95rem', color: 'var(--text)' }}>{acc.name}</strong>
                      <span style={{
                        fontSize: '0.7rem',
                        padding: '3px 8px',
                        borderRadius: '8px',
                        background: 'var(--accent-soft)',
                        color: 'var(--accent)',
                        fontWeight: 600
                      }}>
                        CONTO ATTIVO
                      </span>
                    </div>
                    
                    <div style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))',
                      gap: '12px'
                    }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <span style={{ fontSize: '0.725rem', color: 'var(--muted)' }}>Cap. Iniziale</span>
                        <strong style={{ fontSize: '0.95rem', color: 'var(--text)' }}>{formatEuro(acc.initialCapital)}</strong>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <span style={{ fontSize: '0.725rem', color: 'var(--muted)' }}>Totale Entrate</span>
                        <strong style={{ fontSize: '0.95rem', color: 'var(--success)' }}>+{formatEuro(acc.rangeIncomes)}</strong>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <span style={{ fontSize: '0.725rem', color: 'var(--muted)' }}>Totale Uscite</span>
                        <strong style={{ fontSize: '0.95rem', color: 'var(--danger)' }}>-{formatEuro(acc.rangeExpenses)}</strong>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <span style={{ fontSize: '0.725rem', color: 'var(--muted)' }}>Liquidità</span>
                        <strong style={{ fontSize: '0.95rem', color: 'var(--info)' }}>{formatEuro(acc.liquidity)}</strong>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <span style={{ fontSize: '0.725rem', color: 'var(--muted)' }}>Asset</span>
                        <strong style={{ fontSize: '0.95rem', color: 'var(--chart-3)' }}>{formatEuro(acc.assetsValue)}</strong>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <span style={{ fontSize: '0.725rem', color: 'var(--muted)', fontWeight: 600 }}>Bilancio Totale</span>
                        <strong style={{ fontSize: '1rem', color: 'var(--text)' }}>{formatEuro(acc.totalBalance)}</strong>
                      </div>
                    </div>
                    
                    {acc.totalBalance !== 0 && (
                      <div style={{ marginTop: '2px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.675rem', color: 'var(--muted)', marginBottom: '4px' }}>
                          <span>Liquidità: {acc.totalBalance > 0 ? formatNumber(((Math.max(0, acc.liquidity) / acc.totalBalance) * 100), 0) : '0'}%</span>
                          <span>Asset: {acc.totalBalance > 0 ? formatNumber(((Math.max(0, acc.assetsValue) / acc.totalBalance) * 100), 0) : '0'}%</span>
                        </div>
                        <div style={{ height: '4px', borderRadius: '2px', background: 'var(--overlay-subtle)', display: 'flex', overflow: 'hidden' }}>
                          <div style={{ width: `${acc.totalBalance > 0 ? (Math.max(0, acc.liquidity) / acc.totalBalance) * 100 : 0}%`, background: 'var(--info)' }} />
                          <div style={{ width: `${acc.totalBalance > 0 ? (Math.max(0, acc.assetsValue) / acc.totalBalance) * 100 : 0}%`, background: 'var(--chart-3)' }} />
                        </div>
                      </div>
                    )}

                    {(() => {
                      const meta = accounts.find((a) => accountKey(a.name) === accountKey(acc.name));
                      const isOpen = reconcileTarget === acc.name;
                      const computedToday = liquidityTodayFor(acc.name);
                      const real = isOpen ? parseAmountInputStrict(reconcileRealBalance) : null;
                      const preview = real !== null ? reconciliationAdjustment(computedToday, real) : null;
                      return (
                        <div style={{ borderTop: '1px solid var(--border)', paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                              {meta?.lastReconciledDate
                                ? `Ultima riconciliazione: ${formatDisplayDate(meta.lastReconciledDate)}${typeof meta.lastReconciledBalance === 'number' ? ` (${formatEuro(meta.lastReconciledBalance)})` : ''}`
                                : 'Mai riconciliato con il saldo reale'}
                            </span>
                            {!isOpen && (
                              <button
                                type="button"
                                className="pill"
                                style={{ fontSize: '0.74rem', padding: '5px 12px' }}
                                onClick={() => {
                                  setReconcileTarget(acc.name);
                                  setReconcileRealBalance('');
                                }}
                              >
                                Riconcilia saldo
                              </button>
                            )}
                          </div>
                          {isOpen && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 12px', borderRadius: '12px', background: 'var(--overlay-subtle)' }}>
                              <label className="form-field" style={{ margin: 0 }}>
                                <span>Saldo reale di oggi (come da app della banca)</span>
                                <AmountInput
                                  inputMode="decimal"
                                  value={reconcileRealBalance}
                                  onChange={(event) => setReconcileRealBalance(event.target.value)}
                                  placeholder="0,00"
                                  autoFocus
                                />
                              </label>
                              <div style={{ fontSize: '0.78rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                                Saldo calcolato dall'app a oggi: <strong style={{ color: 'var(--text)' }}>{formatEuro(computedToday)}</strong>
                                {computedToday !== acc.liquidity && (
                                  <> (esclusi movimenti futuri: {formatEuro(acc.liquidity - computedToday)})</>
                                )}
                                {preview && (
                                  <>
                                    <br />
                                    {preview.kind ? (
                                      <>
                                        Differenza: <strong style={{ color: preview.difference > 0 ? 'var(--success)' : 'var(--danger)' }}>{formatSignedEuro(preview.difference)}</strong>
                                        {' '}→ verrà registrata un'{preview.kind === 'income' ? 'entrata' : 'uscita'} di rettifica di {formatEuro(preview.amount)} in «Rettifiche».
                                        Prima di confermare conviene cercare movimenti dimenticati o doppi.
                                      </>
                                    ) : (
                                      <strong style={{ color: 'var(--success)' }}>I saldi coincidono: nessuna rettifica necessaria.</strong>
                                    )}
                                  </>
                                )}
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                                <button type="button" className="pill" style={{ fontSize: '0.74rem' }} onClick={() => setReconcileTarget(null)}>
                                  Annulla
                                </button>
                                <button
                                  type="button"
                                  className="pill pill-primary"
                                  style={{ fontSize: '0.74rem' }}
                                  disabled={!preview}
                                  onClick={() => handleConfirmReconciliation(acc.name)}
                                >
                                  {preview?.kind ? 'Registra rettifica' : 'Conferma saldo'}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                ))
              )}
            </div>
          </article>
        </div>
      )}

      {unifiedReportTab === 'flussi' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
          {/* 1. CONTROLLO PERIODO UNIFICATO, INDICE RAPIDO & KPI FLUSSI */}
          <article className="panel large-panel" style={{ margin: 0 }}>
            <div className="panel-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
              <div>
                <p className="panel-title">Centro Analisi Flussi, Spese &amp; Trend</p>
                <h4>Sintesi finanziaria, distribuzione categorie, mappa flussi 50/30/20 e storico a 6 mesi</h4>
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--muted)', fontWeight: 600, marginRight: '4px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Vai a:
                </span>
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => document.getElementById('unified-section-mensile')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  style={{ fontSize: '0.76rem', padding: '5px 10px', borderRadius: '8px' }}
                >
                  📊 Mensile &amp; Categorie
                </button>
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => document.getElementById('unified-section-sankey')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  style={{ fontSize: '0.76rem', padding: '5px 10px', borderRadius: '8px' }}
                >
                  🌊 Flussi Sankey &amp; 50/30/20
                </button>
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => document.getElementById('unified-section-trend')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  style={{ fontSize: '0.76rem', padding: '5px 10px', borderRadius: '8px' }}
                >
                  📉 Trend 6 Mesi &amp; MoM
                </button>
              </div>
            </div>

            {/* Barra Filtro Periodo Unificata */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-end',
                flexWrap: 'wrap',
                gap: '16px',
                padding: '14px 16px',
                borderRadius: '14px',
                background: 'var(--overlay-subtle)',
                border: '1px solid var(--border)',
                marginBottom: '20px',
              }}
            >
              <div className="report-range" style={{ margin: 0, flex: '1 1 320px' }}>
                <label className="form-field" style={{ margin: 0 }}>
                  <span>Inizio intervallo</span>
                  <DateInput
                    value={reportRange.start}
                    onChange={(event) => setReportRange((current) => ({ ...current, start: event.target.value }))}
                  />
                </label>
                <label className="form-field" style={{ margin: 0 }}>
                  <span>Fine intervallo</span>
                  <DateInput
                    value={reportRange.end}
                    onChange={(event) => setReportRange((current) => ({ ...current, end: event.target.value }))}
                  />
                </label>
              </div>

              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: '0.76rem', color: 'var(--muted)', fontWeight: 600, marginRight: '4px' }}>Intervalli rapidi:</span>
                <button className="pill" type="button" onClick={() => setPresetRange('questo-mese')} style={{ fontSize: '0.76rem', padding: '6px 11px' }}>Questo mese</button>
                <button className="pill" type="button" onClick={() => setPresetRange('mese-scorso')} style={{ fontSize: '0.76rem', padding: '6px 11px' }}>Mese scorso</button>
                <button className="pill" type="button" onClick={() => setPresetRange('ultimi-3-mesi')} style={{ fontSize: '0.76rem', padding: '6px 11px' }}>Ultimi 3 mesi</button>
                <button className="pill" type="button" onClick={() => setPresetRange('quest-anno')} style={{ fontSize: '0.76rem', padding: '6px 11px' }}>Quest'anno</button>
                <button className="pill" type="button" onClick={() => setPresetRange('tutto')} style={{ fontSize: '0.76rem', padding: '6px 11px' }}>Tutto</button>
              </div>
            </div>

            <div className="metric-grid metric-grid-report">
              <MetricCard label="Entrate totali" value={formatEuro(reportIncomeTotal)} delta="Entrate riconosciute nell'intervallo selezionato" />
              <MetricCard label="Uscite totali" value={formatEuro(reportExpenseTotal)} delta="Somma delle spese registrate nell'intervallo" />
              <MetricCard
                label="Flusso netto"
                value={formatEuro(reportNetFlow)}
                delta="Saldo generato dalle transazioni filtrate"
                subValue={
                  <span style={{ color: 'var(--muted)', fontSize: '0.73rem' }}>
                    Mese prec: <strong style={{ color: previousMonthNetFlow >= 0 ? 'var(--success)' : 'var(--danger)' }}>{formatSignedEuro(previousMonthNetFlow)}</strong>
                  </span>
                }
              />
              <MetricCard label="Risparmio mensile" value={formatEuro(Math.max(reportNetFlow, 0))} delta="Parte positiva del flusso netto filtrato" />
              <MetricCard label="Transazioni" value={String(reportTransactions.length)} delta="Voci presenti nell'intervallo scelto" />
            </div>
          </article>

          {/* 2. CONFRONTO MENSILE & DISTRIBUZIONE SPESE PER CATEGORIA (AFFIANCATI IN MODO ARMONICO) */}
          <div
            id="unified-section-mensile"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 460px), 1fr))',
              gap: '20px',
              alignItems: 'stretch',
            }}
          >
            {/* Confronto Mensile Anno in Corso */}
            <article className="panel large-panel" style={{ margin: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div>
                <div className="panel-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div>
                    <p className="panel-title">Andamento Annuale</p>
                    <h4>Confronto Mensile Entrate vs Uscite ({currentYear})</h4>
                  </div>
                  <div style={{ display: 'flex', gap: '14px', fontSize: '0.8rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span style={{ display: 'inline-block', width: '10px', height: '10px', borderRadius: '3px', background: 'linear-gradient(180deg, var(--success), var(--success-strong))' }} />
                      <span>Entrate</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span style={{ display: 'inline-block', width: '10px', height: '10px', borderRadius: '3px', background: 'linear-gradient(180deg, var(--danger), var(--danger-strong))' }} />
                      <span>Uscite</span>
                    </div>
                  </div>
                </div>
                <p style={{ margin: '0 0 16px 0', fontSize: '0.78rem', color: 'var(--muted)' }}>
                  Evoluzione mese per mese dei flussi di cassa nell'anno solare {currentYear}.
                </p>
              </div>

              <div className="bar-chart bar-chart-wide" aria-label="Monthly comparison report chart" style={{ gridTemplateColumns: `repeat(${currentYearMonthlyData.length}, minmax(0, 1fr))`, minHeight: '270px', marginTop: 'auto' }}>
                {(() => {
                  const maxVal = Math.max(...currentYearMonthlyData.map((p) => Math.max(p.income, p.expenses)), 1);
                  return currentYearMonthlyData.map((point) => (
                    <div className="bar-column" key={point.label} style={{ gap: '6px' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px', fontSize: '0.72rem', lineHeight: 1.1, minHeight: '32px', justifyContent: 'end' }}>
                        <span style={{ color: 'var(--success)', fontWeight: 600 }}>{formatEuroCompact(point.income)}</span>
                        <span style={{ color: 'var(--danger)', fontWeight: 600 }}>{formatEuroCompact(point.expenses)}</span>
                      </div>
                      <div className="bar-track" style={{ display: 'flex', gap: '5px', alignItems: 'flex-end', justifyContent: 'center', padding: '5px' }}>
                        <span
                          title={`Entrate: ${formatEuro(point.income)}`}
                          style={{
                            height: `${Math.max((point.income / maxVal) * 100, 4)}%`,
                            background: 'linear-gradient(180deg, var(--success), var(--success-strong))',
                            boxShadow: '0 8px 16px var(--success-border)',
                            borderRadius: '6px',
                            width: '100%'
                          }}
                        />
                        <span
                          title={`Uscite: ${formatEuro(point.expenses)}`}
                          style={{
                            height: `${Math.max((point.expenses / maxVal) * 100, 4)}%`,
                            background: 'linear-gradient(180deg, var(--danger), var(--danger-strong))',
                            boxShadow: '0 8px 16px var(--danger-border)',
                            borderRadius: '6px',
                            width: '100%'
                          }}
                        />
                      </div>
                      <span className="bar-label" style={{ fontWeight: 500, color: 'var(--text)' }}>{point.label}</span>
                    </div>
                  ));
                })()}
              </div>
            </article>

            {/* Distribuzione Spese Categorie e Sottocategorie */}
            <article className="panel large-panel" style={{ margin: 0 }}>
              <div className="panel-header">
                <div>
                  <p className="panel-title">Distribuzione Spese</p>
                  <h4>Analisi per categoria e sottocategoria</h4>
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--muted)', background: 'var(--overlay-subtle)', padding: '4px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                  Totale spese: <strong style={{ color: 'var(--text)' }}>{formatEuro(reportExpenseTotal)}</strong>
                </div>
              </div>

              {reportCategoryBreakdown.length === 0 ? (
                <div style={{ display: 'grid', placeItems: 'center', height: '240px', color: 'var(--muted)', fontSize: '0.9rem' }}>
                  Nessuna spesa registrata nell'intervallo selezionato.
                </div>
              ) : (
                <div className="pie-chart-container" style={{ display: 'flex', gap: 'clamp(16px, 2vw, 28px)', alignItems: 'center', justifyContent: 'center', marginTop: '12px', flexWrap: 'wrap' }}>
                  {/* SVG PIE CHART */}
                  <div style={{ position: 'relative', width: 'min(260px, 100%)', aspectRatio: '1 / 1', flexShrink: 0 }}>
                    <svg viewBox="0 0 240 240" style={{ width: '100%', height: '100%', overflow: 'visible' }}>
                      <g>
                        {(() => {
                          let currentAngle = 0;
                          return reportCategoryBreakdown.map((cat) => {
                            const angleSpan = (cat.spent / reportExpenseTotal) * 360;
                            const catStartAngle = currentAngle;
                            const catEndAngle = currentAngle + angleSpan;
                            currentAngle = catEndAngle;

                            const isCatHovered = activeCategory === cat.name || (hoveredSlice && hoveredSlice.name === cat.name && !hoveredSlice.isSub);
                            const scale = isCatHovered ? 1.05 : 1.0;
                            const slicePath = getDonutSlicePath(120, 120, 48 * scale, 75 * scale, catStartAngle, catEndAngle);

                            return (
                              <g key={`cat-g-${cat.name}`}>
                                <path
                                  d={slicePath}
                                  fill={cat.color}
                                  stroke="var(--bg)"
                                  strokeWidth="1.5"
                                  style={{ transition: 'all 0.2s ease', cursor: 'pointer' }}
                                  onClick={() => handleReportSliceClick(cat.name)}
                                  onMouseEnter={() => {
                                    setHoveredSlice({
                                      name: cat.name,
                                      spent: cat.spent,
                                      percent: (cat.spent / reportExpenseTotal) * 100,
                                      color: cat.color,
                                      isSub: false,
                                    });
                                    setActiveCategory(cat.name);
                                  }}
                                  onMouseLeave={() => {
                                    setHoveredSlice(null);
                                    setActiveCategory(null);
                                  }}
                                />

                                {/* Subcategories inside this category slice */}
                                {(() => {
                                  let subCurrentAngle = catStartAngle;
                                  return cat.subcategories.map((sub, sIdx) => {
                                    const subAngleSpan = (sub.spent / cat.spent) * angleSpan;
                                    const subStartAngle = subCurrentAngle;
                                    const subEndAngle = subCurrentAngle + subAngleSpan;
                                    subCurrentAngle = subEndAngle;

                                    const isSubHovered = hoveredSlice && hoveredSlice.name === sub.name && hoveredSlice.isSub;
                                    const subScale = isSubHovered ? 1.05 : (isCatHovered ? 1.02 : 1.0);
                                    const subSlicePath = getDonutSlicePath(120, 120, 78 * subScale, 102 * subScale, subStartAngle, subEndAngle);

                                    const subOpacity = Math.max(0.3, 0.85 - sIdx * 0.15);

                                    return (
                                      <path
                                        key={`sub-path-${cat.name}-${sub.name}`}
                                        d={subSlicePath}
                                        fill={cat.color}
                                        opacity={subOpacity}
                                        stroke="var(--bg)"
                                        strokeWidth="1"
                                        style={{ transition: 'all 0.2s ease', cursor: 'pointer' }}
                                        onClick={() => handleReportSliceClick(cat.name, sub.name)}
                                        onMouseEnter={() => {
                                          setHoveredSlice({
                                            name: sub.name,
                                            spent: sub.spent,
                                            percent: (sub.spent / reportExpenseTotal) * 100,
                                            color: cat.color,
                                            isSub: true,
                                          });
                                          setActiveCategory(cat.name);
                                        }}
                                        onMouseLeave={() => {
                                          setHoveredSlice(null);
                                          setActiveCategory(null);
                                        }}
                                      />
                                    );
                                  });
                                })()}
                              </g>
                            );
                          });
                        })()}
                      </g>
                    </svg>

                    {/* Center Hole Tooltip/Display */}
                    <div style={{
                      position: 'absolute',
                      top: '50%',
                      left: '50%',
                      transform: 'translate(-50%, -50%)',
                      textAlign: 'center',
                      width: '110px',
                      pointerEvents: 'none',
                      zIndex: 2,
                    }}>
                      {hoveredSlice ? (
                        <>
                          <div style={{
                            fontSize: '0.78rem',
                            textTransform: 'uppercase',
                            letterSpacing: '0.05em',
                            color: hoveredSlice.isSub ? 'var(--muted)' : 'var(--text)',
                            fontWeight: hoveredSlice.isSub ? 400 : 600,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis'
                          }}>
                            {hoveredSlice.name}
                          </div>
                          <div style={{ fontSize: '1rem', fontWeight: 700, color: hoveredSlice.color, marginTop: '2px' }}>
                            {formatEuro(hoveredSlice.spent)}
                          </div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--muted)', marginTop: '1px' }}>
                            {formatNumber(hoveredSlice.percent, 1)}%
                          </div>
                        </>
                      ) : (
                        <>
                          <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: 'var(--muted)', letterSpacing: '0.05em' }}>
                            Spese
                          </div>
                          <div style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--text)', marginTop: '2px' }}>
                            {formatEuro(reportExpenseTotal)}
                          </div>
                          <div style={{ fontSize: '0.7rem', color: 'var(--muted)', marginTop: '1px' }}>
                            Selezionato
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* DETAILED LEGEND / EXPANDABLE LIST */}
                  <div style={{ flex: 1, minWidth: '220px', maxHeight: '290px', overflowY: 'auto', paddingRight: '6px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      {reportCategoryBreakdown.map((cat) => {
                        const isCatActive = activeCategory === cat.name;
                        return (
                          <div
                            key={`legend-${cat.name}`}
                            style={{
                              background: isCatActive ? 'var(--overlay-subtle)' : 'transparent',
                              borderRadius: '10px',
                              padding: '6px 10px',
                              transition: 'all 0.2s ease',
                              cursor: 'pointer',
                              border: isCatActive ? '1px solid var(--border)' : '1px solid transparent'
                            }}
                            onClick={() => handleReportSliceClick(cat.name)}
                            onMouseEnter={() => setActiveCategory(cat.name)}
                            onMouseLeave={() => setActiveCategory(null)}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <div style={{ width: '10px', height: '10px', borderRadius: '50%', background: cat.color }} />
                                <span style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text)' }}>{cat.name}</span>
                              </div>
                              <div style={{ textAlign: 'right' }}>
                                <strong style={{ fontSize: '0.84rem', color: 'var(--text)' }}>{formatEuro(cat.spent)}</strong>
                                <small style={{ fontSize: '0.7rem', color: 'var(--muted)', marginLeft: '6px' }}>
                                  ({formatNumber(((cat.spent / reportExpenseTotal) * 100), 1)}%)
                                </small>
                              </div>
                            </div>

                            {/* Expandable subcategories */}
                            {isCatActive && cat.subcategories.length > 0 && (
                              <div style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '4px',
                                marginTop: '6px',
                                paddingLeft: '18px',
                                borderLeft: `1.5px solid ${cat.color}`,
                                paddingBottom: '2px'
                              }}>
                                {cat.subcategories.map((sub) => (
                                  <div
                                    key={`legend-sub-${cat.name}-${sub.name}`}
                                    style={{
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      fontSize: '0.75rem',
                                      color: 'var(--muted)',
                                      cursor: 'pointer'
                                    }}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleReportSliceClick(cat.name, sub.name);
                                    }}
                                    onMouseEnter={() => {
                                      setHoveredSlice({
                                        name: sub.name,
                                        spent: sub.spent,
                                        percent: (sub.spent / reportExpenseTotal) * 100,
                                        color: cat.color,
                                        isSub: true,
                                      });
                                    }}
                                    onMouseLeave={() => {
                                      setHoveredSlice(null);
                                    }}
                                  >
                                    <span>{sub.name}</span>
                                    <div>
                                      <strong>{formatEuro(sub.spent)}</strong>
                                      <small style={{ fontSize: '0.65rem', marginLeft: '4px' }}>
                                        ({formatNumber(((sub.spent / cat.spent) * 100), 0)}%)
                                      </small>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </article>
          </div>

          {/* 3. DIAGRAMMA DEI FLUSSI FINANZIARI (SANKEY) & REGOLA 50/30/20 */}
          <article id="unified-section-sankey" className="panel large-panel" style={{ margin: 0 }}>
            <div className="panel-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '1.15rem' }}>🌊</span>
                  <p className="panel-title" style={{ margin: 0 }}>Diagramma dei Flussi Finanziari (Sankey) &amp; Regola 50/30/20</p>
                </div>
                <h4 style={{ margin: '4px 0 0 0' }}>Mappa Visiva Entrate ➔ Macro-Aree (Necessità, Svago, Risparmio) ➔ Categorie Spesa</h4>
              </div>
              <span style={{ fontSize: '0.75rem', color: 'var(--muted)', background: 'var(--overlay-subtle)', padding: '5px 12px', borderRadius: '999px', border: '1px solid var(--border)' }}>
                Periodo attivo: <strong style={{ color: 'var(--text)' }}>{formatDisplayDate(reportRange.start)}</strong> – <strong style={{ color: 'var(--text)' }}>{formatDisplayDate(reportRange.end)}</strong>
              </span>
            </div>

            <SankeyChart transactions={reportTransactions} budgetCategories={budgetCategories} formatEuro={formatEuro} />
          </article>

          {/* 4. TREND DI SPESA 6 MESI & CONFRONTO VARIAZIONI MESE SU MESE */}
          <div id="unified-section-trend">
            <CategoryTrendReport
              transactions={transactions}
              formatEuro={formatEuro}
              formatSignedEuro={formatSignedEuro}
            />
          </div>
        </div>
      )}

      {unifiedReportTab === 'allocation' && (
        <AssetAllocationPanel
          assets={assets}
          assetTransactions={assetTransactions}
          tickerData={tickerData}
          getAssetCurrentQuantity={getAssetCurrentQuantity}
          cashAvailable={cashAvailable}
          formatEuro={formatEuro}
          onUpdateAsset={(updated) => {
            setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
            setStatusMessage(`Asset ${updated.name} aggiornato con successo.`);
          }}
        />
      )}
    </div>
  );

  const renderRecurringAndPAC = () => {
    const allCategories = Array.from(new Set([
      ...budgetCategories.map((c) => c.name),
      'Spesa alimentare', 'Trasporti', 'Ristoranti', 'Abbonamenti', 'Salute', 'Utenze', 'Casa', 'Tempo libero', 'Entrate', 'Altro'
    ]));

    const filteredMovements = upcomingMovementsList.filter((mv) => {
      if (scadenziarioTypeFilter !== 'all' && mv.kind !== scadenziarioTypeFilter) return false;
      if (scadenziarioAccountFilter !== 'all' && mv.account && mv.account !== scadenziarioAccountFilter) return false;
      if (scadenziarioSearch.trim()) {
        const q = scadenziarioSearch.trim().toLowerCase();
        const matchName = mv.name.toLowerCase().includes(q);
        const matchCat = mv.categoryOrAsset.toLowerCase().includes(q);
        const matchSub = (mv.subcategory || '').toLowerCase().includes(q);
        const matchAcc = (mv.account || '').toLowerCase().includes(q);
        const matchNote = (mv.note || '').toLowerCase().includes(q);
        if (!matchName && !matchCat && !matchSub && !matchAcc && !matchNote) return false;
      }
      return true;
    });

    const expensesCount = upcomingMovementsList.filter((m) => m.kind === 'expense').length;
    const incomesCount = upcomingMovementsList.filter((m) => m.kind === 'income').length;
    const pacsCount = upcomingMovementsList.filter((m) => m.kind === 'pac').length;
    const mortgagesCount = upcomingMovementsList.filter((m) => m.kind === 'mortgage').length;

    const dueIn7DaysMovements = upcomingMovementsList.filter((m) => m.daysRemaining >= 0 && m.daysRemaining <= 7);
    const dueIn7DaysExpenses = dueIn7DaysMovements
      .filter((m) => m.kind === 'expense' || m.kind === 'pac' || m.kind === 'mortgage')
      .reduce((s, m) => s + m.amount, 0);
    const dueIn7DaysIncomes = dueIn7DaysMovements
      .filter((m) => m.kind === 'income')
      .reduce((s, m) => s + m.amount, 0);

    const horizonLabel =
      scadenziarioHorizon === '30d'
        ? 'nei prossimi 30 giorni'
        : scadenziarioHorizon === '60d'
        ? 'nei prossimi 60 giorni'
        : scadenziarioHorizon === '90d'
        ? 'nei prossimi 90 giorni'
        : 'entro fine mese corrente';

    // Riepilogo mutui per la scheda dedicata
    const mortgagesTodayIso = getTodayIso();
    const activeMortgages = mortgages.filter((m) => m.isActive);
    let totalMonthlyInstallments = 0;
    let totalRemainingPrincipal = 0;
    let totalInterestAllMortgages = 0;
    let nextInstallment: { date: string; amount: number; name: string } | null = null;
    for (const m of activeMortgages) {
      const sim = simulateMortgageTimeline(mortgageToTimelineInput(m));
      totalMonthlyInstallments += sim.currentMonthlyPayment;
      totalRemainingPrincipal += sim.remainingAt(mortgagesTodayIso);
      totalInterestAllMortgages += sim.totalInterest;
      const nx = sim.rows.find((r) => r.date >= mortgagesTodayIso);
      if (nx && (!nextInstallment || nx.date < nextInstallment.date)) {
        nextInstallment = { date: nx.date, amount: nx.payment, name: m.name };
      }
    }

    // Anteprima live del mutuo in fase di inserimento/modifica
    const draftPrincipal = parseAmountInput(mortgageDraft.principal);
    const draftYears = parseAmountInput(mortgageDraft.years);
    const draftRate = parseAmountInput(mortgageDraft.annualRatePercent);
    const draftSim =
      !isNaN(draftPrincipal) && draftPrincipal > 0 && !isNaN(draftYears) && draftYears > 0 && !isNaN(draftRate) && draftRate >= 0
        ? simulateMortgageTimeline({
            principal: draftPrincipal,
            years: draftYears,
            annualRatePercent: draftRate,
            type: mortgageDraft.type,
            startDate: mortgageDraft.startDate || getTodayIso(),
            installmentDay: parseAmountInput(mortgageDraft.installmentDay) || 1,
            extraMonthlyPayment: parseAmountInput(mortgageDraft.extraMonthlyPayment) || 0,
            renegotiations: editingMortgageId
              ? (mortgages.find((m) => m.id === editingMortgageId)?.renegotiations || []).map((r) => ({
                  date: r.date,
                  annualRatePercent: r.newAnnualRatePercent,
                  remainingYears: r.newRemainingYears,
                }))
              : [],
          })
        : null;

    // Anteprima rinegoziazione (mutuo selezionato + nuove condizioni in bozza)
    const renegTarget = renegotiationForId ? mortgages.find((m) => m.id === renegotiationForId) || null : null;
    const renegTargetCurrentSim = renegTarget ? simulateMortgageTimeline(mortgageToTimelineInput(renegTarget)) : null;
    const renegRate = parseAmountInput(renegotiationDraft.newAnnualRatePercent);
    const renegYears = parseAmountInput(renegotiationDraft.newRemainingYears);
    const renegSim =
      renegTarget && renegotiationDraft.date && !isNaN(renegRate) && renegRate >= 0 && !isNaN(renegYears) && renegYears > 0
        ? simulateMortgageTimeline({
            principal: renegTarget.principal,
            years: renegTarget.years,
            annualRatePercent: renegTarget.annualRatePercent,
            type: renegTarget.type,
            startDate: renegTarget.startDate,
            installmentDay: renegTarget.installmentDay,
            extraMonthlyPayment: renegTarget.extraMonthlyPayment,
            renegotiations: [
              ...(renegTarget.renegotiations || []).map((r) => ({
                date: r.date,
                annualRatePercent: r.newAnnualRatePercent,
                remainingYears: r.newRemainingYears,
              })),
              { date: renegotiationDraft.date, annualRatePercent: renegRate, remainingYears: renegYears },
            ],
          })
        : null;

    return (
      <div className="recurring-and-pac-view" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
        {/* Navigation Tabs - No Subscriptions tab */}
        <div style={{ display: 'flex', gap: '8px', borderBottom: '1px solid var(--border)', paddingBottom: '12px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setRecurringViewMode('scadenziario')}
            style={{
              padding: '8px 18px',
              borderRadius: '8px',
              fontSize: '0.85rem',
              fontWeight: 650,
              cursor: 'pointer',
              border: 'none',
              backgroundColor: recurringViewMode === 'scadenziario' ? 'var(--accent)' : 'transparent',
              color: recurringViewMode === 'scadenziario' ? 'var(--pill-primary-text)' : 'var(--muted)',
            }}
          >
            📅 Scadenziario & Previsioni ({upcomingMovementsList.length})
          </button>

          <button
            type="button"
            onClick={() => setRecurringViewMode('recurring')}
            style={{
              padding: '8px 18px',
              borderRadius: '8px',
              fontSize: '0.85rem',
              fontWeight: 650,
              cursor: 'pointer',
              border: 'none',
              backgroundColor: recurringViewMode === 'recurring' ? 'var(--accent)' : 'transparent',
              color: recurringViewMode === 'recurring' ? 'var(--pill-primary-text)' : 'var(--muted)',
            }}
          >
            🔁 Movimenti Ricorrenti ({recurringTransactions.length})
          </button>

          <button
            type="button"
            onClick={() => setRecurringViewMode('pac')}
            style={{
              padding: '8px 18px',
              borderRadius: '8px',
              fontSize: '0.85rem',
              fontWeight: 650,
              cursor: 'pointer',
              border: 'none',
              backgroundColor: recurringViewMode === 'pac' ? 'var(--accent)' : 'transparent',
              color: recurringViewMode === 'pac' ? 'var(--pill-primary-text)' : 'var(--muted)',
            }}
          >
            📈 Piani di Accumulo (PAC) ({pianiAccumulo.length})
          </button>

          <button
            type="button"
            onClick={() => setRecurringViewMode('mortgages')}
            style={{
              padding: '8px 18px',
              borderRadius: '8px',
              fontSize: '0.85rem',
              fontWeight: 650,
              cursor: 'pointer',
              border: 'none',
              backgroundColor: recurringViewMode === 'mortgages' ? 'var(--accent)' : 'transparent',
              color: recurringViewMode === 'mortgages' ? 'var(--pill-primary-text)' : 'var(--muted)',
            }}
          >
            🏠 Mutui & Rinegoziazioni ({mortgages.length})
          </button>

          <button
            type="button"
            onClick={() => setRecurringViewMode('cashback')}
            style={{
              padding: '8px 18px',
              borderRadius: '8px',
              fontSize: '0.85rem',
              fontWeight: 650,
              cursor: 'pointer',
              border: 'none',
              backgroundColor: recurringViewMode === 'cashback' ? 'var(--accent)' : 'transparent',
              color: recurringViewMode === 'cashback' ? 'var(--pill-primary-text)' : 'var(--muted)',
            }}
          >
            💳 Cashback & Saveback ({cashbackRules.length})
          </button>
        </div>

        {/* Tab 1: Scadenziario & Previsioni - Consultative only, no transaction insertion */}
        {recurringViewMode === 'scadenziario' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            {/* Header with Horizon Selection */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '1rem',
                padding: '16px 20px',
                borderRadius: '14px',
                background: 'var(--panel-card-bg)',
                border: '1px solid var(--border)',
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '1.1rem' }}>📅</span>
                  <strong style={{ fontSize: '1.05rem', color: 'var(--text)' }}>
                    Scadenziario & Previsioni di Cassa
                  </strong>
                </div>
                <p style={{ margin: '4px 0 0 0', fontSize: '0.8rem', color: 'var(--muted)' }}>
                  Monitoraggio e pianificazione delle scadenze {horizonLabel} ({upcomingMovementsList.length} movimenti previsti).
                </p>
              </div>

              {/* Horizon Selector */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'var(--overlay-subtle)', padding: '4px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--muted)', fontWeight: 600, padding: '0 6px' }}>Orizzonte:</span>
                <button
                  type="button"
                  onClick={() => setScadenziarioHorizon('month')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '7px',
                    fontSize: '0.75rem',
                    fontWeight: 650,
                    cursor: 'pointer',
                    border: 'none',
                    backgroundColor: scadenziarioHorizon === 'month' ? 'var(--accent)' : 'transparent',
                    color: scadenziarioHorizon === 'month' ? 'var(--pill-primary-text)' : 'var(--muted)',
                  }}
                >
                  Questo Mese
                </button>
                <button
                  type="button"
                  onClick={() => setScadenziarioHorizon('30d')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '7px',
                    fontSize: '0.75rem',
                    fontWeight: 650,
                    cursor: 'pointer',
                    border: 'none',
                    backgroundColor: scadenziarioHorizon === '30d' ? 'var(--accent)' : 'transparent',
                    color: scadenziarioHorizon === '30d' ? 'var(--pill-primary-text)' : 'var(--muted)',
                  }}
                >
                  30 Giorni
                </button>
                <button
                  type="button"
                  onClick={() => setScadenziarioHorizon('60d')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '7px',
                    fontSize: '0.75rem',
                    fontWeight: 650,
                    cursor: 'pointer',
                    border: 'none',
                    backgroundColor: scadenziarioHorizon === '60d' ? 'var(--accent)' : 'transparent',
                    color: scadenziarioHorizon === '60d' ? 'var(--pill-primary-text)' : 'var(--muted)',
                  }}
                >
                  60 Giorni
                </button>
                <button
                  type="button"
                  onClick={() => setScadenziarioHorizon('90d')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '7px',
                    fontSize: '0.75rem',
                    fontWeight: 650,
                    cursor: 'pointer',
                    border: 'none',
                    backgroundColor: scadenziarioHorizon === '90d' ? 'var(--accent)' : 'transparent',
                    color: scadenziarioHorizon === '90d' ? 'var(--pill-primary-text)' : 'var(--muted)',
                  }}
                >
                  90 Giorni
                </button>
              </div>
            </div>

            {/* 5 Executive Metric Cards */}
            <section className="metric-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
              <div className="metric-card" style={{ borderLeftColor: 'var(--danger)' }}>
                <p className="metric-label">Uscite in Scadenza</p>
                <h3>{formatEuro(projectedRemainingRecurringExpenses)}</h3>
                <span className="metric-delta">{expensesCount + mortgagesCount} addebiti attesi</span>
              </div>
              <div className="metric-card">
                <p className="metric-label">Entrate Attese</p>
                <h3>{formatEuro(projectedRemainingRecurringIncomes)}</h3>
                <span className="metric-delta">{incomesCount} accrediti attesi</span>
              </div>
              <div className="metric-card" style={{ borderLeftColor: 'var(--warning)' }}>
                <p className="metric-label">PAC Programmati</p>
                <h3>{formatEuro(projectedRemainingPACs)}</h3>
                <span className="metric-delta">{pacsCount} quote di investimento</span>
              </div>
              <div className="metric-card" style={{ borderLeftColor: (projectedRemainingRecurringIncomes - projectedRemainingRecurringExpenses - projectedRemainingPACs) >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                <p className="metric-label">Flusso Netto Atteso</p>
                <h3 style={{ color: (projectedRemainingRecurringIncomes - projectedRemainingRecurringExpenses - projectedRemainingPACs) >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                  {(projectedRemainingRecurringIncomes - projectedRemainingRecurringExpenses - projectedRemainingPACs) >= 0 ? '+' : ''}
                  {formatEuro(projectedRemainingRecurringIncomes - projectedRemainingRecurringExpenses - projectedRemainingPACs)}
                </h3>
                <span className="metric-delta">Delta liquidità del periodo</span>
              </div>
              <div className="metric-card" style={{ borderLeftColor: 'var(--accent)' }}>
                <p className="metric-label">Previsione Saldo Liquido</p>
                <h3>{formatEuro(projectedEndBalance)}</h3>
                <span className="metric-delta">Attuale: {formatEuro(cashAvailable)}</span>
              </div>
            </section>

            {/* Liquidity Health Indicator & Urgency */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1rem' }}>
              <div
                style={{
                  padding: '12px 16px',
                  borderRadius: '12px',
                  background: minProjectedBalance < 0 ? 'var(--danger-soft)' : 'var(--success-soft)',
                  border: `1px solid ${minProjectedBalance < 0 ? 'var(--danger-border)' : 'var(--success-border)'}`,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                }}
              >
                <span style={{ fontSize: '1.4rem' }}>{minProjectedBalance < 0 ? '⚠️' : '🛡️'}</span>
                <div>
                  <strong style={{ fontSize: '0.85rem', color: minProjectedBalance < 0 ? 'var(--danger)' : 'var(--success)', display: 'block' }}>
                    {minProjectedBalance < 0 ? 'Attenzione: Rischio Scoperto di Cassa' : 'Sicurezza Liquidità Ottimale'}
                  </strong>
                  <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                    {minProjectedBalance < 0
                      ? `Il saldo scenderebbe a ${formatEuro(minProjectedBalance)} il ${formatDisplayDate(minProjectedBalanceDate)}. Valuta un differimento o un rabbocco.`
                      : `Il saldo liquido rimarrà sempre positivo durante l'intero periodo (minimo stimato: ${formatEuro(minProjectedBalance)} il ${formatDisplayDate(minProjectedBalanceDate)}).`}
                  </span>
                </div>
              </div>

              <div
                style={{
                  padding: '12px 16px',
                  borderRadius: '12px',
                  background: 'var(--info-soft)',
                  border: '1px solid var(--info-border)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                }}
              >
                <span style={{ fontSize: '1.4rem' }}>⚡</span>
                <div>
                  <strong style={{ fontSize: '0.85rem', color: 'var(--info)', display: 'block' }}>
                    In scadenza entro 7 giorni: {dueIn7DaysMovements.length} moviment{dueIn7DaysMovements.length === 1 ? 'o' : 'i'}
                  </strong>
                  <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                    Uscite/PAC: <strong style={{ color: 'var(--danger)' }}>-{formatEuro(dueIn7DaysExpenses)}</strong> · Entrate: <strong style={{ color: 'var(--success)' }}>+{formatEuro(dueIn7DaysIncomes)}</strong>
                  </span>
                </div>
              </div>
            </div>

            {/* Filter Toolbar */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '10px',
                padding: '12px 16px',
                borderRadius: '12px',
                background: 'var(--panel-card-bg)',
                border: '1px solid var(--border)',
              }}
            >
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setScadenziarioTypeFilter('all')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '6px',
                    fontSize: '0.75rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: '1px solid',
                    borderColor: scadenziarioTypeFilter === 'all' ? 'var(--accent)' : 'var(--border)',
                    background: scadenziarioTypeFilter === 'all' ? 'var(--accent)' : 'transparent',
                    color: scadenziarioTypeFilter === 'all' ? 'var(--pill-primary-text)' : 'var(--muted)',
                  }}
                >
                  Tutti ({upcomingMovementsList.length})
                </button>
                <button
                  type="button"
                  onClick={() => setScadenziarioTypeFilter('expense')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '6px',
                    fontSize: '0.75rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: '1px solid',
                    borderColor: scadenziarioTypeFilter === 'expense' ? 'var(--danger)' : 'var(--border)',
                    background: scadenziarioTypeFilter === 'expense' ? 'var(--danger-soft)' : 'transparent',
                    color: scadenziarioTypeFilter === 'expense' ? 'var(--danger)' : 'var(--muted)',
                  }}
                >
                  Uscite ({expensesCount})
                </button>
                <button
                  type="button"
                  onClick={() => setScadenziarioTypeFilter('income')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '6px',
                    fontSize: '0.75rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: '1px solid',
                    borderColor: scadenziarioTypeFilter === 'income' ? 'var(--success)' : 'var(--border)',
                    background: scadenziarioTypeFilter === 'income' ? 'var(--success-soft)' : 'transparent',
                    color: scadenziarioTypeFilter === 'income' ? 'var(--success)' : 'var(--muted)',
                  }}
                >
                  Entrate ({incomesCount})
                </button>
                <button
                  type="button"
                  onClick={() => setScadenziarioTypeFilter('pac')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '6px',
                    fontSize: '0.75rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: '1px solid',
                    borderColor: scadenziarioTypeFilter === 'pac' ? 'var(--info)' : 'var(--border)',
                    background: scadenziarioTypeFilter === 'pac' ? 'var(--info-soft)' : 'transparent',
                    color: scadenziarioTypeFilter === 'pac' ? 'var(--info)' : 'var(--muted)',
                  }}
                >
                  PAC ({pacsCount})
                </button>
                <button
                  type="button"
                  onClick={() => setScadenziarioTypeFilter('mortgage')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '6px',
                    fontSize: '0.75rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: '1px solid',
                    borderColor: scadenziarioTypeFilter === 'mortgage' ? 'var(--warning)' : 'var(--border)',
                    background: scadenziarioTypeFilter === 'mortgage' ? 'var(--warning-soft)' : 'transparent',
                    color: scadenziarioTypeFilter === 'mortgage' ? 'var(--warning)' : 'var(--muted)',
                  }}
                >
                  🏠 Mutui ({mortgagesCount})
                </button>
              </div>

              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                <select
                  value={scadenziarioAccountFilter}
                  onChange={(e) => setScadenziarioAccountFilter(e.target.value)}
                  style={{
                    padding: '6px 10px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    background: 'var(--input-bg)',
                    color: 'var(--text)',
                    fontSize: '0.78rem',
                  }}
                >
                  <option value="all">Tutti i conti</option>
                  {accountOptions.map((acc) => (
                    <option key={acc} value={acc}>{acc}</option>
                  ))}
                </select>

                <div style={{ display: 'flex', alignItems: 'center', position: 'relative' }}>
                  <input
                    type="text"
                    placeholder="Cerca per nome, categoria..."
                    value={scadenziarioSearch}
                    onChange={(e) => setScadenziarioSearch(e.target.value)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: '8px',
                      border: '1px solid var(--border)',
                      background: 'var(--input-bg)',
                      color: 'var(--text)',
                      fontSize: '0.78rem',
                      width: 'clamp(150px, 20vw, 220px)',
                    }}
                  />
                  {scadenziarioSearch && (
                    <button
                      type="button"
                      onClick={() => setScadenziarioSearch('')}
                      style={{
                        position: 'absolute',
                        right: '6px',
                        background: 'none',
                        border: 'none',
                        color: 'var(--muted)',
                        cursor: 'pointer',
                        fontSize: '0.75rem',
                      }}
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Scadenziario Agenda Table - Strictly read-only/consultative, no insert transactions */}
            <article className="panel" style={{ width: '100%' }}>
              <div className="panel-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <p className="panel-title">Cronologia delle Scadenze</p>
                  <h4>{filteredMovements.length} movimenti pianificati nel periodo selezionato</h4>
                </div>
              </div>

              {filteredMovements.length === 0 ? (
                <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--muted)', fontSize: '0.9rem' }}>
                  <p style={{ margin: 0, fontWeight: 550 }}>Nessun movimento programmato con i filtri attuali.</p>
                  <p style={{ margin: '6px 0 0 0', fontSize: '0.8rem' }}>
                    Puoi ampliare l'orizzonte a 30, 60 o 90 giorni oppure gestire le ricorrenze nelle schede dedicate.
                  </p>
                </div>
              ) : (
                <div className="transaction-table" style={{ maxHeight: '460px', overflowY: 'auto' }}>
                  <table style={{ width: '100%' }}>
                    <thead>
                      <tr>
                        <th>Data Scadenza</th>
                        <th>Elemento & Frequenza</th>
                        <th>Tipo</th>
                        <th>Categoria / Target</th>
                        <th>Conto Riferimento</th>
                        <th style={{ textAlign: 'right' }}>Importo</th>
                        <th style={{ textAlign: 'right' }}>Saldo Stimato Dopo</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredMovements.map((mv) => {
                        const countdownBadge =
                          mv.daysRemaining === 0 ? (
                            <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '2px 6px', borderRadius: '4px', background: 'var(--danger-soft)', color: 'var(--danger)' }}>
                              Oggi
                            </span>
                          ) : mv.daysRemaining === 1 ? (
                            <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '2px 6px', borderRadius: '4px', background: 'var(--warning-soft)', color: 'var(--warning)' }}>
                              Domani
                            </span>
                          ) : mv.daysRemaining <= 7 ? (
                            <span style={{ fontSize: '0.68rem', fontWeight: 600, padding: '2px 6px', borderRadius: '4px', background: 'var(--info-soft)', color: 'var(--info)' }}>
                              Tra {mv.daysRemaining} gg
                            </span>
                          ) : (
                            <span style={{ fontSize: '0.68rem', padding: '2px 6px', borderRadius: '4px', background: 'var(--overlay-subtle)', color: 'var(--muted)' }}>
                              Tra {mv.daysRemaining} gg
                            </span>
                          );

                        const balanceColor =
                          (mv.projectedBalanceAfter ?? 0) < 0
                            ? 'var(--danger)'
                            : (mv.projectedBalanceAfter ?? 0) < 1000
                            ? 'var(--warning)'
                            : 'var(--success)';

                        return (
                          <tr key={mv.id}>
                            <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <span>{formatDisplayDate(mv.dateStr)}</span>
                                {countdownBadge}
                              </div>
                            </td>
                            <td>
                              <div>
                                <strong style={{ fontSize: '0.88rem', color: 'var(--text)', display: 'block' }}>
                                  {mv.name}
                                </strong>
                                <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                                  {mv.frequencyLabel} {mv.subcategory ? `· ${mv.subcategory}` : ''} {mv.note ? `· ${mv.note}` : ''}
                                </span>
                              </div>
                            </td>
                            <td>
                              <span
                                className={`badge ${mv.kind === 'income' ? 'badge-income' : mv.kind === 'expense' ? 'badge-expense' : mv.kind === 'mortgage' ? 'badge-expense' : 'badge-pac'}`}
                                style={{
                                  padding: '2px 8px',
                                  borderRadius: '12px',
                                  fontSize: '0.72rem',
                                  fontWeight: 600,
                                  backgroundColor:
                                    mv.kind === 'income'
                                      ? 'var(--success-soft)'
                                      : mv.kind === 'expense'
                                      ? 'var(--danger-soft)'
                                      : mv.kind === 'mortgage'
                                      ? 'var(--warning-soft)'
                                      : 'var(--info-soft)',
                                  color: mv.kind === 'income' ? 'var(--success)' : mv.kind === 'expense' ? 'var(--danger)' : mv.kind === 'mortgage' ? 'var(--warning)' : 'var(--info)',
                                }}
                              >
                                {mv.kind === 'income' ? 'Entrata' : mv.kind === 'expense' ? 'Uscita' : mv.kind === 'mortgage' ? 'Mutuo' : 'PAC'}
                              </span>
                            </td>
                            <td>
                              <span style={{ fontSize: '0.82rem' }}>{mv.categoryOrAsset}</span>
                            </td>
                            <td>
                              <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                                {mv.account || 'Conto predefinito'}
                              </span>
                            </td>
                            <td
                              style={{
                                textAlign: 'right',
                                fontWeight: 700,
                                fontFamily: 'var(--font-mono)',
                                color: mv.kind === 'income' ? 'var(--success)' : mv.kind === 'expense' ? 'var(--danger)' : mv.kind === 'mortgage' ? 'var(--warning)' : 'var(--info)',
                              }}
                            >
                              {mv.kind === 'income' ? '+' : '-'}{formatEuro(mv.amount)}
                            </td>
                            <td
                              style={{
                                textAlign: 'right',
                                fontWeight: 700,
                                fontFamily: 'var(--font-mono)',
                                fontSize: '0.88rem',
                                color: balanceColor,
                              }}
                            >
                              {formatEuro(mv.projectedBalanceAfter ?? 0)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border)', background: 'var(--overlay-subtle)', borderRadius: '0 0 12px 12px' }}>
                <span style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>
                  💡 Questa sezione visualizza le scadenze e proietta l'evoluzione del saldo liquido. Per configurare nuove uscite ricorrenti, PAC o mutui, passa alle schede "Movimenti Ricorrenti", "Piani di Accumulo (PAC)" e "Mutui & Rinegoziazioni".
                </span>
              </div>
            </article>
          </div>
        )}

        {/* Panel 1: Recurring Transactions */}
        {recurringViewMode === 'recurring' && (
          <div className="responsive-split-grid">
            <article className="panel">
              <div className="panel-header">
                <div>
                  <p className="panel-title">{editingRecurringId ? 'Modifica Transazione Ricorrente' : 'Aggiungi Transazione Ricorrente'}</p>
                  <h4>{editingRecurringId ? 'Aggiorna i dettagli della pianificazione' : 'Pianifica un\'entrata o un\'uscita periodica'}</h4>
                </div>
              </div>
              
              <form className="transaction-form" onSubmit={handleAddRecurringTransaction}>
                <div className="form-grid">
                  <label className="form-field">
                    <span>Esercente / Descrizione</span>
                    <input
                      type="text"
                      value={recurringDraft.merchant}
                      onChange={(e) => setRecurringDraft(prev => ({ ...prev, merchant: e.target.value }))}
                      placeholder="Es. Stipendio, Affitto casa, Netflix"
                      required
                    />
                  </label>
                  <label className="form-field">
                    <span>Importo (€)</span>
                    <AmountInput
                      step="any"
                      value={recurringDraft.amount}
                      onChange={(e) => setRecurringDraft(prev => ({ ...prev, amount: e.target.value }))}
                      placeholder="0.00"
                      required
                    />
                  </label>
                  <label className="form-field">
                    <span>Tipo</span>
                    <select
                      value={recurringDraft.kind}
                      onChange={(e) => setRecurringDraft(prev => ({ ...prev, kind: e.target.value as TransactionKind, category: e.target.value === 'income' ? 'Entrate' : prev.category }))}
                    >
                      <option value="expense">Uscita (Spesa)</option>
                      <option value="income">Entrata (Ricavo)</option>
                    </select>
                  </label>
                  <label className="form-field">
                    <span>Categoria</span>
                    <select
                      value={recurringDraft.category}
                      onChange={(e) => setRecurringDraft(prev => ({ ...prev, category: e.target.value }))}
                    >
                      <option value="">Scegli una categoria...</option>
                      {allCategories.map(cat => (
                        <option key={cat} value={cat}>{cat}</option>
                      ))}
                    </select>
                  </label>
                  <label className="form-field">
                    <span>Sottocategoria</span>
                    <input
                      type="text"
                      value={recurringDraft.subcategory}
                      onChange={(e) => setRecurringDraft(prev => ({ ...prev, subcategory: e.target.value }))}
                      placeholder="Es. Streaming, Spesa mensile"
                    />
                  </label>
                  <label className="form-field">
                    <span>Conto / Metodo</span>
                    <input
                      type="text"
                      value={recurringDraft.account}
                      onChange={(e) => setRecurringDraft(prev => ({ ...prev, account: e.target.value }))}
                      placeholder="Es. Conto principale, Carta di Credito"
                    />
                  </label>
                  <label className="form-field">
                    <span>Frequenza</span>
                    <select
                      value={recurringDraft.frequency}
                      onChange={(e) => setRecurringDraft(prev => ({ ...prev, frequency: e.target.value as RecurringFrequency }))}
                    >
                      <option value="monthly">Mensile (Giorno del mese)</option>
                      <option value="weekly">Settimanale (Giorno della settimana)</option>
                      <option value="custom_days">Intervallo personalizzato (Giorni)</option>
                    </select>
                  </label>

                  {recurringDraft.frequency === 'monthly' && (
                    <label className="form-field">
                      <span>Giorno del Mese</span>
                      <select
                        value={recurringDraft.dayOfMonth}
                        onChange={(e) => setRecurringDraft(prev => ({ ...prev, dayOfMonth: e.target.value }))}
                      >
                        {Array.from({ length: 31 }, (_, i) => i + 1).map(day => (
                          <option key={day} value={day}>{day}°</option>
                        ))}
                      </select>
                    </label>
                  )}

                  {recurringDraft.frequency === 'weekly' && (
                    <label className="form-field">
                      <span>Giorno della Settimana</span>
                      <select
                        value={recurringDraft.dayOfWeek}
                        onChange={(e) => setRecurringDraft(prev => ({ ...prev, dayOfWeek: e.target.value }))}
                      >
                        <option value="1">Lunedì</option>
                        <option value="2">Martedì</option>
                        <option value="3">Mercoledì</option>
                        <option value="4">Giovedì</option>
                        <option value="5">Venerdì</option>
                        <option value="6">Sabato</option>
                        <option value="0">Domenica</option>
                      </select>
                    </label>
                  )}

                  {recurringDraft.frequency === 'custom_days' && (
                    <label className="form-field">
                      <span>Ogni quanti giorni</span>
                      <AmountInput
                        min={1}
                        value={recurringDraft.intervalDays}
                        onChange={(e) => setRecurringDraft(prev => ({ ...prev, intervalDays: e.target.value }))}
                        placeholder="15"
                        required
                      />
                    </label>
                  )}

                  <label className="form-field">
                    <span>Data d'Inizio</span>
                    <DateInput
                      value={recurringDraft.startDate}
                      onChange={(e) => setRecurringDraft(prev => ({ ...prev, startDate: e.target.value }))}
                      required
                    />
                  </label>
                </div>

                <label className="form-field form-field-wide">
                  <span>Nota aggiuntiva</span>
                  <input
                    type="text"
                    value={recurringDraft.note}
                    onChange={(e) => setRecurringDraft(prev => ({ ...prev, note: e.target.value }))}
                    placeholder="Nota o memo"
                  />
                </label>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', userSelect: 'none', margin: '4px 0' }}>
                  <input
                    type="checkbox"
                    id="auto-post-checkbox"
                    checked={recurringDraft.autoPost}
                    onChange={(e) => setRecurringDraft(prev => ({ ...prev, autoPost: e.target.checked }))}
                    style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                  />
                  <label htmlFor="auto-post-checkbox" style={{ fontSize: '0.82rem', fontWeight: 500, color: 'var(--text)', cursor: 'pointer' }}>
                    Registra automaticamente come transazione reale alla data stabilita (Auto-Post ⚡)
                  </label>
                </div>

                <div className="form-actions" style={{ marginTop: '0.5rem' }}>
                  <button className="pill pill-primary" type="submit">
                    {editingRecurringId ? 'Aggiorna ricorrente' : 'Aggiungi ricorrente'}
                  </button>
                  {editingRecurringId && (
                    <button
                      className="pill"
                      type="button"
                      onClick={handleCancelEditRecurringTransaction}
                    >
                      Annulla modifica
                    </button>
                  )}
                </div>
              </form>
            </article>

            {/* List of active recurring transactions */}
            <article className="panel">
              <div className="panel-header">
                <div>
                  <p className="panel-title">Lista Transazioni Ricorrenti</p>
                  <h4>{recurringTransactions.length} pianificate in memoria</h4>
                </div>
              </div>
              {recurringTransactions.length === 0 ? (
                <p style={{ padding: '1rem', color: 'var(--muted)', fontSize: '0.9rem', textAlign: 'center' }}>
                  Nessuna transazione ricorrente impostata. Compila il modulo sopra per iniziare.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', maxHeight: '350px', overflowY: 'auto', padding: '0.5rem' }}>
                  {recurringTransactions.map((tx) => (
                    <div
                      key={tx.id}
                      style={{
                        padding: '1rem',
                        border: '1px solid var(--border)',
                        borderRadius: '12px',
                        backgroundColor: 'var(--overlay-subtle)',
                        opacity: tx.isActive ? 1 : 0.6,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '1rem'
                      }}
                    >
                      <div style={{ flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' }}>
                          <span style={{
                            width: '8px',
                            height: '8px',
                            borderRadius: '50%',
                            backgroundColor: tx.kind === 'income' ? 'var(--success)' : 'var(--danger)'
                          }} />
                          <strong style={{ fontSize: '0.95rem' }}>{tx.merchant}</strong>
                          <span style={{ fontSize: '0.75rem', color: 'var(--muted)', background: 'var(--overlay-medium)', padding: '2px 6px', borderRadius: '4px' }}>
                            {tx.frequency === 'monthly' ? `Ogni il ${tx.dayOfMonth}° del mese` : tx.frequency === 'weekly' ? 'Ogni settimana' : `Ogni ${tx.intervalDays} giorni`}
                          </span>
                          {tx.autoPost && (
                            <span style={{ fontSize: '0.7rem', color: 'var(--success)', background: 'var(--success-soft)', padding: '2px 6px', borderRadius: '4px', fontWeight: 600 }}>
                              Auto-Registra ⚡
                            </span>
                          )}
                        </div>
                        <p style={{ fontSize: '0.8rem', color: 'var(--muted)', margin: 0 }}>
                          Cat: {tx.category} · Inizio: {formatDisplayDate(tx.startDate)} {tx.note && `· ${tx.note}`}
                        </p>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{
                          fontFamily: 'var(--font-mono)',
                          fontWeight: 700,
                          fontSize: '1rem',
                          color: tx.kind === 'income' ? 'var(--success)' : 'var(--danger)',
                          marginRight: '4px'
                        }}>
                          {tx.kind === 'income' ? '+' : '-'}{formatEuro(tx.amount)}
                        </span>
                        
                        <button
                          className="pill"
                          type="button"
                          onClick={() => handleToggleRecurringTransaction(tx.id)}
                          style={{
                            padding: '4px 8px',
                            fontSize: '0.7rem',
                            background: tx.isActive ? 'var(--success-soft)' : 'var(--overlay-medium)',
                            color: tx.isActive ? 'var(--success)' : 'var(--muted)',
                          }}
                        >
                          {tx.isActive ? 'Attivo' : 'Pausa'}
                        </button>

                        <button
                          className="pill"
                          type="button"
                          onClick={() => handleEditRecurringTransaction(tx)}
                          style={{
                            padding: '4px 8px',
                            fontSize: '0.7rem',
                            background: editingRecurringId === tx.id ? 'var(--accent)' : 'var(--info-soft)',
                            color: editingRecurringId === tx.id ? 'var(--pill-primary-text)' : 'var(--info)',
                            fontWeight: editingRecurringId === tx.id ? 700 : 500
                          }}
                        >
                          Modifica
                        </button>

                        <button
                          className="pill"
                          type="button"
                          onClick={() => handleDeleteRecurringTransaction(tx.id)}
                          style={{
                            padding: '4px 8px',
                            fontSize: '0.7rem',
                            background: 'var(--danger-soft)',
                            color: 'var(--danger)'
                          }}
                        >
                          Elimina
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </article>
          </div>
        )}

        {/* Panel 2: Piani di Accumulo (PAC) */}
        {recurringViewMode === 'pac' && (
          <div className="responsive-split-grid">
            <article className="panel">
              <div className="panel-header">
                <div>
                  <p className="panel-title">{editingPacId ? 'Modifica Piano di Accumulo (PAC)' : 'Aggiungi Piano di Accumulo (PAC)'}</p>
                  <h4>Investi una somma fissa mensile in un asset</h4>
                </div>
              </div>
              
              {assets.length === 0 ? (
                <div style={{ padding: '1.5rem', textAlign: 'center', border: '1px dashed var(--border)', borderRadius: '12px', color: 'var(--muted)' }}>
                  <p style={{ marginBottom: '1rem', fontSize: '0.9rem' }}>Nessun asset inserito nel portafoglio.</p>
                  <button className="pill pill-primary" type="button" onClick={() => setActiveSection('attivita')}>
                    Crea prima un Asset
                  </button>
                </div>
              ) : (
                <form className="transaction-form" onSubmit={handleAddPAC}>
                  <div className="form-grid">
                    <label className="form-field">
                      <span>Nome del PAC</span>
                      <input
                        type="text"
                        value={pacDraft.name}
                        onChange={(e) => setPacDraft(prev => ({ ...prev, name: e.target.value }))}
                        placeholder="Es. PAC MSCI World, Risparmio Apple"
                        required
                      />
                    </label>
                    <label className="form-field">
                      <span>Versamento (€/mese)</span>
                      <AmountInput
                        step="any"
                        value={pacDraft.amount}
                        onChange={(e) => setPacDraft(prev => ({ ...prev, amount: e.target.value }))}
                        placeholder="0.00"
                        required
                      />
                    </label>
                    <label className="form-field" style={{ gridColumn: 'span 2' }}>
                      <span>Asset di Destinazione</span>
                      <select
                        value={pacDraft.assetId}
                        onChange={(e) => setPacDraft(prev => ({ ...prev, assetId: e.target.value }))}
                        required
                      >
                        <option value="">Scegli un asset...</option>
                        {assets.map(asset => (
                          <option key={asset.id} value={asset.id}>
                            {asset.name} ({asset.kind.toUpperCase()} - {asset.institution})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="form-field">
                      <span>Conto di Addebito</span>
                      <select
                        value={pacDraft.account}
                        onChange={(e) => setPacDraft(prev => ({ ...prev, account: e.target.value }))}
                      >
                        <option value="">-- Conto dell'Asset / Predefinito --</option>
                        {accountOptions.map((acc) => (
                          <option key={acc} value={acc}>{acc}</option>
                        ))}
                      </select>
                    </label>
                    <label className="form-field">
                      <span>Giorno del Mese</span>
                      <select
                        value={pacDraft.dayOfMonth}
                        onChange={(e) => setPacDraft(prev => ({ ...prev, dayOfMonth: e.target.value }))}
                      >
                        {Array.from({ length: 31 }, (_, i) => i + 1).map(day => (
                          <option key={day} value={day}>{day}° del mese</option>
                        ))}
                      </select>
                    </label>
                    <label className="form-field" style={{ gridColumn: 'span 2' }}>
                      <span>Data d'Inizio</span>
                      <DateInput
                        value={pacDraft.startDate}
                        onChange={(e) => setPacDraft(prev => ({ ...prev, startDate: e.target.value }))}
                        required
                      />
                    </label>
                  </div>

                  <div style={{
                    marginTop: '1rem',
                    padding: '0.85rem',
                    borderRadius: '10px',
                    background: 'var(--info-soft)',
                    border: '1px solid var(--info-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.6rem'
                  }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.85rem' }}>
                      <input
                        type="checkbox"
                        checked={pacDraft.autoPost}
                        onChange={(e) => setPacDraft(prev => ({ ...prev, autoPost: e.target.checked }))}
                        style={{ accentColor: 'var(--accent)' }}
                      />
                      <span style={{ fontWeight: 600, color: 'var(--text)' }}>
                        Inserimento automatico alla data prevista
                      </span>
                    </label>
                    <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--muted)', paddingLeft: '24px' }}>
                      All'avvio dell'app o al raggiungimento del giorno del mese, registra in automatico la spesa e l'investimento.
                    </p>

                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.85rem' }}>
                      <input
                        type="checkbox"
                        checked={pacDraft.createAssetTransaction}
                        onChange={(e) => setPacDraft(prev => ({ ...prev, createAssetTransaction: e.target.checked }))}
                        style={{ accentColor: 'var(--accent)' }}
                      />
                      <span style={{ fontWeight: 600, color: 'var(--text)' }}>
                        Registra acquisto quote nell'Asset
                      </span>
                    </label>
                  </div>

                  <div className="form-actions" style={{ marginTop: '1rem' }}>
                    <button className="pill pill-primary" type="submit">
                      {editingPacId ? 'Aggiorna PAC' : 'Attiva PAC'}
                    </button>
                    {editingPacId && (
                      <button className="pill" type="button" onClick={handleCancelEditPAC}>
                        Annulla
                      </button>
                    )}
                  </div>
                </form>
              )}
            </article>

            {/* List of active PACs */}
            <article className="panel">
              <div className="panel-header">
                <div>
                  <p className="panel-title">Lista Piani di Accumulo (PAC)</p>
                  <h4>{pianiAccumulo.length} configurati ({pianiAccumulo.filter(p => p.isActive).length} attivi)</h4>
                </div>
              </div>
              {pianiAccumulo.length === 0 ? (
                <p style={{ padding: '1rem', color: 'var(--muted)', fontSize: '0.9rem', textAlign: 'center' }}>
                  Nessun piano di accumulo impostato. Compila il modulo sopra per iniziare.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', maxHeight: 'clamp(320px, calc(100vh - 320px), 680px)', overflowY: 'auto', padding: '0.5rem' }}>
                  {pianiAccumulo.map((pac) => {
                    const targetAsset = assets.find((a) => a.id === pac.assetId);
                    const debitAccount = pac.account || (targetAsset ? targetAsset.institution : '') || 'Conto principale';
                    const isAuto = pac.autoPost !== false;

                    return (
                      <div
                        key={pac.id}
                        style={{
                          padding: '1rem',
                          border: '1px solid var(--border)',
                          borderRadius: '12px',
                          backgroundColor: 'var(--overlay-subtle)',
                          opacity: pac.isActive ? 1 : 0.65,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.75rem'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
                          <div style={{ flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px', flexWrap: 'wrap' }}>
                              <span style={{
                                width: '8px',
                                height: '8px',
                                borderRadius: '50%',
                                backgroundColor: 'var(--info)'
                              }} />
                              <strong style={{ fontSize: '1rem' }}>{pac.name}</strong>
                              <span style={{ fontSize: '0.75rem', color: 'var(--muted)', background: 'var(--overlay-medium)', padding: '2px 8px', borderRadius: '6px' }}>
                                Ogni {pac.dayOfMonth}° del mese
                              </span>
                              <span
                                onClick={() => handleTogglePACAutoPost(pac.id)}
                                title="Clicca per attivare/disattivare l'inserimento automatico alla data"
                                style={{
                                  fontSize: '0.7rem',
                                  padding: '2px 8px',
                                  borderRadius: '6px',
                                  cursor: 'pointer',
                                  fontWeight: 600,
                                  backgroundColor: isAuto ? 'var(--info-soft)' : 'var(--overlay-medium)',
                                  color: isAuto ? 'var(--info)' : 'var(--muted)',
                                  border: isAuto ? '1px solid var(--info-border)' : '1px solid var(--border)',
                                }}
                              >
                                {isAuto ? '⚡ Auto-inserimento: ON' : '⏸ Auto-inserimento: OFF'}
                              </span>
                            </div>
                            <p style={{ fontSize: '0.8rem', color: 'var(--muted)', margin: 0 }}>
                              Asset: <strong style={{ color: 'var(--text)' }}>{targetAsset ? targetAsset.name : 'Sconosciuto'}</strong> · Conto addebito: <strong>{debitAccount}</strong> · Inizio: {formatDisplayDate(pac.startDate)}
                            </p>
                            {pac.lastPostedDate && (
                              <p style={{ fontSize: '0.75rem', color: 'var(--success)', margin: '4px 0 0 0' }}>
                                ✓ Ultima rata registrata: {formatDisplayDate(pac.lastPostedDate)}
                              </p>
                            )}
                          </div>

                          <div style={{ textAlign: 'right' }}>
                            <span style={{
                              fontFamily: 'var(--font-mono)',
                              fontWeight: 700,
                              fontSize: '1.1rem',
                              color: 'var(--info)',
                              display: 'block'
                            }}>
                              {formatEuro(pac.amount)}
                            </span>
                            <span style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>al mese</span>
                          </div>
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px', paddingTop: '6px', borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
                          <button
                            className="pill"
                            type="button"
                            onClick={() => handlePostPACManual(pac)}
                            title="Inserisci subito la rata per oggi"
                            style={{
                              padding: '4px 10px',
                              fontSize: '0.75rem',
                              background: 'var(--info-soft)',
                              color: 'var(--info)',
                              border: '1px solid var(--info-border)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px'
                            }}
                          >
                            <span>⚡</span> Registra Rata Oggi
                          </button>

                          <button
                            className="pill"
                            type="button"
                            onClick={() => handleTogglePAC(pac.id)}
                            style={{
                              padding: '4px 10px',
                              fontSize: '0.75rem',
                              background: pac.isActive ? 'var(--success-soft)' : 'var(--overlay-medium)',
                              color: pac.isActive ? 'var(--success)' : 'var(--muted)',
                            }}
                          >
                            {pac.isActive ? 'Attivo' : 'In Pausa'}
                          </button>

                          <button
                            className="pill"
                            type="button"
                            onClick={() => handleEditPAC(pac)}
                            style={{
                              padding: '4px 10px',
                              fontSize: '0.75rem',
                              background: 'var(--overlay-medium)',
                              color: 'var(--text)',
                            }}
                          >
                            Modifica
                          </button>

                          <button
                            className="pill"
                            type="button"
                            onClick={() => handleDeletePAC(pac.id)}
                            style={{
                              padding: '4px 10px',
                              fontSize: '0.75rem',
                              background: 'var(--danger-soft)',
                              color: 'var(--danger)'
                            }}
                          >
                            Rimuovi
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </article>
          </div>
        )}

        {/* Tab 4: Mutui & Rinegoziazioni */}
        {recurringViewMode === 'mortgages' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            {/* Riepilogo mutui attivi */}
            <section className="metric-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
              <div className="metric-card" style={{ borderLeftColor: 'var(--warning)' }}>
                <p className="metric-label">Rate Mensili Complessive</p>
                <h3>{formatEuro(totalMonthlyInstallments)}</h3>
                <span className="metric-delta">{activeMortgages.length === 1 ? '1 mutuo attivo' : `${activeMortgages.length} mutui attivi`}</span>
              </div>
              <div className="metric-card" style={{ borderLeftColor: 'var(--danger)' }}>
                <p className="metric-label">Capitale Residuo Totale</p>
                <h3>{formatEuro(totalRemainingPrincipal)}</h3>
                <span className="metric-delta">a oggi sui mutui attivi</span>
              </div>
              <div className="metric-card" style={{ borderLeftColor: 'var(--info)' }}>
                <p className="metric-label">Interessi Totali Stimati</p>
                <h3>{formatEuro(totalInterestAllMortgages)}</h3>
                <span className="metric-delta">su tutta la durata dei piani</span>
              </div>
              <div className="metric-card" style={{ borderLeftColor: 'var(--accent)' }}>
                <p className="metric-label">Prossima Rata in Scadenza</p>
                <h3>{nextInstallment ? formatEuro(nextInstallment.amount) : '—'}</h3>
                <span className="metric-delta">{nextInstallment ? `${formatDisplayDate(nextInstallment.date)} · ${nextInstallment.name}` : 'Nessuna scadenza imminente'}</span>
              </div>
            </section>

            <div className="responsive-split-grid">
              {/* Form: inserimento / modifica mutuo */}
              <article className="panel">
                <div className="panel-header">
                  <div>
                    <p className="panel-title">{editingMortgageId ? 'Modifica Mutuo' : 'Aggiungi Mutuo'}</p>
                    <h4>{editingMortgageId ? 'Aggiorna i dati del mutuo e del piano' : 'Inserisci un nuovo mutuo con il suo piano di ammortamento'}</h4>
                  </div>
                </div>

                <form className="transaction-form" onSubmit={handleAddMortgage}>
                  <div className="form-grid">
                    <label className="form-field" style={{ gridColumn: 'span 2' }}>
                      <span>Nome Mutuo</span>
                      <input
                        type="text"
                        value={mortgageDraft.name}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, name: e.target.value }))}
                        placeholder="Es. Mutuo Casa Milano"
                        required
                      />
                    </label>
                    <label className="form-field">
                      <span>Banca / Istituto di Credito</span>
                      <input
                        type="text"
                        value={mortgageDraft.bank}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, bank: e.target.value }))}
                        placeholder="Es. Intesa Sanpaolo"
                      />
                    </label>
                    <label className="form-field">
                      <span>Capitale Erogato (€)</span>
                      <AmountInput
                        step="any"
                        min={0}
                        value={mortgageDraft.principal}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, principal: e.target.value }))}
                        placeholder="0.00"
                        required
                      />
                    </label>
                    <label className="form-field">
                      <span>Data Erogazione / Inizio Piano</span>
                      <DateInput
                        value={mortgageDraft.startDate}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, startDate: e.target.value }))}
                        required
                      />
                    </label>
                    <label className="form-field">
                      <span>Giorno della Rata</span>
                      <select
                        value={mortgageDraft.installmentDay}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, installmentDay: e.target.value }))}
                      >
                        {Array.from({ length: 31 }, (_, i) => i + 1).map(day => (
                          <option key={day} value={day}>{day}° del mese</option>
                        ))}
                      </select>
                    </label>
                    <label className="form-field">
                      <span>Durata (anni)</span>
                      <AmountInput
                        min={1}
                        value={mortgageDraft.years}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, years: e.target.value }))}
                        placeholder="25"
                        required
                      />
                    </label>
                    <label className="form-field">
                      <span>Tasso Annuo TAN (%)</span>
                      <AmountInput
                        step="any"
                        min={0}
                        value={mortgageDraft.annualRatePercent}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, annualRatePercent: e.target.value }))}
                        placeholder="3.50"
                        required
                      />
                    </label>
                    <label className="form-field">
                      <span>Tipo di Ammortamento</span>
                      <select
                        value={mortgageDraft.type}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, type: e.target.value as AmortizationType }))}
                      >
                        <option value="french">Francese (rata costante)</option>
                        <option value="italian">Italiano (quota capitale costante)</option>
                      </select>
                    </label>
                    <label className="form-field">
                      <span>Conto di Addebito</span>
                      <select
                        value={mortgageDraft.account}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, account: e.target.value }))}
                      >
                        <option value="">-- Conto predefinito --</option>
                        {accountOptions.map((acc) => (
                          <option key={acc} value={acc}>{acc}</option>
                        ))}
                      </select>
                    </label>
                    <label className="form-field">
                      <span>Categoria</span>
                      <select
                        value={mortgageDraft.category}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, category: e.target.value }))}
                      >
                        {allCategories.map(cat => (
                          <option key={cat} value={cat}>{cat}</option>
                        ))}
                      </select>
                    </label>
                    <label className="form-field">
                      <span>Sottocategoria</span>
                      <input
                        type="text"
                        value={mortgageDraft.subcategory}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, subcategory: e.target.value }))}
                        placeholder="Es. Rata mutuo"
                      />
                    </label>
                    <label className="form-field">
                      <span>Versamento Extra Mensile (€)</span>
                      <AmountInput
                        step="any"
                        min={0}
                        value={mortgageDraft.extraMonthlyPayment}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, extraMonthlyPayment: e.target.value }))}
                        placeholder="0,00 (opzionale)"
                      />
                    </label>
                    <label className="form-field">
                      <span>Spese Iniziali (€)</span>
                      <AmountInput
                        step="any"
                        min={0}
                        value={mortgageDraft.initialCosts}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, initialCosts: e.target.value }))}
                        placeholder="0,00 (opzionale)"
                      />
                    </label>
                    <label className="form-field" style={{ gridColumn: 'span 2' }}>
                      <span>Note</span>
                      <textarea
                        rows={2}
                        value={mortgageDraft.notes}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, notes: e.target.value }))}
                        placeholder="Es. Tasso fisso, spese di istruttoria, clausole particolari..."
                      />
                    </label>
                  </div>

                  {/* Inserimento automatico delle rate */}
                  <div style={{
                    marginTop: '1rem',
                    padding: '0.85rem',
                    borderRadius: '10px',
                    background: 'var(--info-soft)',
                    border: '1px solid var(--info-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.6rem'
                  }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.85rem' }}>
                      <input
                        type="checkbox"
                        checked={mortgageDraft.autoPost}
                        onChange={(e) => setMortgageDraft(prev => ({ ...prev, autoPost: e.target.checked }))}
                        style={{ accentColor: 'var(--accent)' }}
                      />
                      <span style={{ fontWeight: 600, color: 'var(--text)' }}>
                        Inserimento automatico delle rate alla scadenza
                      </span>
                    </label>
                    <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--muted)', paddingLeft: '24px' }}>
                      All'avvio dell'app le rate scadute vengono registrate automaticamente con quota capitale e interessi.
                    </p>
                  </div>

                  {/* Anteprima live del piano */}
                  {draftSim && (
                    <div style={{
                      marginTop: '1rem',
                      padding: '0.85rem',
                      borderRadius: '10px',
                      background: 'var(--panel-card-bg)',
                      border: '1px solid var(--border)'
                    }}>
                      <p style={{ margin: '0 0 0.6rem 0', fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--muted)' }}>
                        📊 Anteprima Piano di Ammortamento
                      </p>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '0.6rem' }}>
                        <div>
                          <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>Rata mensile</span>
                          <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.95rem', color: 'var(--warning)' }}>{formatEuro(draftSim.currentMonthlyPayment)}</div>
                        </div>
                        <div>
                          <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>Capitale residuo</span>
                          <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.95rem', color: 'var(--text)' }}>{formatEuro(draftSim.remainingAt(mortgagesTodayIso))}</div>
                        </div>
                        <div>
                          <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>Interessi totali</span>
                          <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.95rem', color: 'var(--text)' }}>{formatEuro(draftSim.totalInterest)}</div>
                        </div>
                        <div>
                          <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>Estinzione</span>
                          <div style={{ fontWeight: 700, fontSize: '0.95rem', color: 'var(--text)' }}>{draftSim.payoffDate ? formatDisplayDate(draftSim.payoffDate) : '—'}</div>
                        </div>
                        <div>
                          <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>Durata effettiva</span>
                          <div style={{ fontWeight: 700, fontSize: '0.95rem', color: 'var(--text)' }}>
                            {draftSim.rows.length > 0 ? `${Math.floor(draftSim.rows.length / 12)} anni ${draftSim.rows.length % 12} mesi` : '—'}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="form-actions" style={{ marginTop: '1rem' }}>
                    <button className="pill pill-primary" type="submit">
                      {editingMortgageId ? 'Aggiorna Mutuo' : 'Aggiungi Mutuo'}
                    </button>
                    {editingMortgageId && (
                      <button className="pill" type="button" onClick={handleCancelEditMortgage}>
                        Annulla
                      </button>
                    )}
                  </div>
                </form>
              </article>

              {/* Lista mutui con rinegoziazioni */}
              <article className="panel">
                <div className="panel-header">
                  <div>
                    <p className="panel-title">Lista Mutui &amp; Rinegoziazioni</p>
                    <h4>{mortgages.length === 1 ? '1 mutuo' : `${mortgages.length} mutui`} ({activeMortgages.length === 1 ? '1 attivo' : `${activeMortgages.length} attivi`}) · {mortgages.reduce((acc, m) => acc + (m.renegotiations?.length || 0), 0)} rinegoziazioni</h4>
                  </div>
                </div>

                {mortgages.length === 0 ? (
                  <p style={{ padding: '1rem', color: 'var(--muted)', fontSize: '0.9rem', textAlign: 'center' }}>
                    Nessun mutuo inserito. Compila il modulo a sinistra per aggiungere il tuo primo mutuo: le rate saranno proiettate nello scadenziario e registrabili automaticamente.
                  </p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', maxHeight: 'clamp(360px, calc(100vh - 320px), 760px)', overflowY: 'auto', padding: '0.5rem' }}>
                    {mortgages.map((m) => {
                      const sim = simulateMortgageTimeline(mortgageToTimelineInput(m));
                      const remainingToday = sim.remainingAt(mortgagesTodayIso);
                      const nextRow = sim.rows.find((r) => r.date >= mortgagesTodayIso);
                      const renegCount = (m.renegotiations || []).length;
                      const isAuto = m.autoPost !== false;
                      const isExpanded = expandedMortgageId === m.id;
                      const upcomingRows = sim.rows.filter((r) => r.date >= mortgagesTodayIso).slice(0, 12);
                      const isRenegTarget = renegotiationForId === m.id;

                      const renegNewPayment = isRenegTarget && renegSim && renegotiationDraft.date
                        ? ((renegSim.rows.find((r) => r.date >= renegotiationDraft.date) || renegSim.rows[renegSim.rows.length - 1])?.payment ?? 0)
                        : 0;
                      const renegNewPaymentDelta = isRenegTarget && renegSim && renegTargetCurrentSim
                        ? renegNewPayment - renegTargetCurrentSim.currentMonthlyPayment
                        : 0;
                      const renegInterestDelta = isRenegTarget && renegSim && renegTargetCurrentSim
                        ? renegSim.totalInterest - renegTargetCurrentSim.totalInterest
                        : 0;

                      return (
                        <div
                          key={m.id}
                          style={{
                            padding: '1rem',
                            border: '1px solid var(--border)',
                            borderRadius: '12px',
                            backgroundColor: 'var(--overlay-subtle)',
                            opacity: m.isActive ? 1 : 0.65,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '0.75rem'
                          }}
                        >
                          {/* Intestazione card (clicca per espandere) */}
                          <div
                            role="button"
                            tabIndex={0}
                            onClick={() => setExpandedMortgageId(isExpanded ? null : m.id)}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpandedMortgageId(isExpanded ? null : m.id); } }}
                            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', cursor: 'pointer' }}
                          >
                            <div style={{ flex: 1 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px', flexWrap: 'wrap' }}>
                                <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: m.isActive ? 'var(--warning)' : 'var(--muted)' }} />
                                <strong style={{ fontSize: '1rem' }}>{m.name}</strong>
                                <span style={{ fontSize: '0.75rem', color: 'var(--muted)', background: 'var(--overlay-medium)', padding: '2px 8px', borderRadius: '6px' }}>
                                  {m.type === 'italian' ? 'Ammortamento Italiano' : 'Ammortamento Francese'}
                                </span>
                                {renegCount > 0 && (
                                  <span style={{ fontSize: '0.72rem', color: 'var(--info)', background: 'var(--info-soft)', border: '1px solid var(--info-border)', padding: '2px 8px', borderRadius: '6px', fontWeight: 600 }}>
                                    🔄 {renegCount} rinegoziazione{renegCount === 1 ? '' : 'i'}
                                  </span>
                                )}
                                <span
                                  role="button"
                                  tabIndex={0}
                                  onClick={(e) => { e.stopPropagation(); handleToggleMortgageAutoPost(m.id); }}
                                  onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); handleToggleMortgageAutoPost(m.id); } }}
                                  title="Clicca per attivare/disattivare l'inserimento automatico delle rate"
                                  style={{
                                    fontSize: '0.7rem',
                                    padding: '2px 8px',
                                    borderRadius: '6px',
                                    cursor: 'pointer',
                                    fontWeight: 600,
                                    backgroundColor: isAuto ? 'var(--warning-soft)' : 'var(--overlay-medium)',
                                    color: isAuto ? 'var(--warning)' : 'var(--muted)',
                                    border: isAuto ? '1px solid var(--warning-border)' : '1px solid var(--border)',
                                  }}
                                >
                                  {isAuto ? '⚡ Auto-rate: ON' : '⏸ Auto-rate: OFF'}
                                </span>
                              </div>
                              <p style={{ fontSize: '0.8rem', color: 'var(--muted)', margin: 0 }}>
                                {m.bank ? `${m.bank} · ` : ''}{formatNumber(m.annualRatePercent, 2)}% TAN · {m.years} anni · rata il {m.installmentDay}° · Conto: <strong style={{ color: 'var(--text)' }}>{m.account || 'Predefinito'}</strong>
                              </p>
                              {m.lastPostedDate && (
                                <p style={{ fontSize: '0.75rem', color: 'var(--success)', margin: '4px 0 0 0' }}>
                                  ✓ Ultima rata registrata: {formatDisplayDate(m.lastPostedDate)}
                                </p>
                              )}
                            </div>

                            <div style={{ textAlign: 'right', flexShrink: 0 }}>
                              <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '1.1rem', color: 'var(--warning)', display: 'block' }}>
                                {formatEuro(sim.currentMonthlyPayment)}
                              </span>
                              <span style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>
                                rata attuale {isExpanded ? '▾' : '▸'}
                              </span>
                            </div>
                          </div>

                          {/* Figure rapide */}
                          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                            <div style={{ flex: 1, minWidth: '110px', padding: '8px 10px', borderRadius: '8px', background: 'var(--panel-card-bg)', border: '1px solid var(--border)' }}>
                              <span style={{ fontSize: '0.66rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Capitale residuo</span>
                              <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.92rem', color: 'var(--text)', marginTop: '2px' }}>{formatEuro(remainingToday)}</div>
                            </div>
                            <div style={{ flex: 1, minWidth: '110px', padding: '8px 10px', borderRadius: '8px', background: 'var(--panel-card-bg)', border: '1px solid var(--border)' }}>
                              <span style={{ fontSize: '0.66rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Interessi totali</span>
                              <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.92rem', color: 'var(--text)', marginTop: '2px' }}>{formatEuro(sim.totalInterest)}</div>
                            </div>
                            <div style={{ flex: 1, minWidth: '110px', padding: '8px 10px', borderRadius: '8px', background: 'var(--panel-card-bg)', border: '1px solid var(--border)' }}>
                              <span style={{ fontSize: '0.66rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Estinzione</span>
                              <div style={{ fontWeight: 700, fontSize: '0.92rem', color: 'var(--text)', marginTop: '2px' }}>{sim.payoffDate ? formatDisplayDate(sim.payoffDate) : '—'}</div>
                            </div>
                          </div>

                          {/* Azioni */}
                          <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px', paddingTop: '6px', borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
                            {m.isActive && nextRow && (
                              <button
                                className="pill"
                                type="button"
                                onClick={() => handlePostMortgageInstallmentManual(m)}
                                title="Registra oggi la rata in scadenza più vicina"
                                style={{ padding: '4px 10px', fontSize: '0.75rem', background: 'var(--warning-soft)', color: 'var(--warning)', border: '1px solid var(--warning-border)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              >
                                ⚡ Registra Rata {formatEuro(nextRow.payment)}
                              </button>
                            )}
                            {m.isActive && (
                              <button
                                className="pill"
                                type="button"
                                onClick={() => handleStartRenegotiation(m)}
                                style={{ padding: '4px 10px', fontSize: '0.75rem', background: 'var(--info-soft)', color: 'var(--info)', border: '1px solid var(--info-border)' }}
                              >
                                🔄 Rinegozia
                              </button>
                            )}
                            <button
                              className="pill"
                              type="button"
                              onClick={() => handleToggleMortgage(m.id)}
                              style={{ padding: '4px 10px', fontSize: '0.75rem', background: m.isActive ? 'var(--success-soft)' : 'var(--overlay-medium)', color: m.isActive ? 'var(--success)' : 'var(--muted)' }}
                            >
                              {m.isActive ? 'Attivo' : 'In Pausa'}
                            </button>
                            <button
                              className="pill"
                              type="button"
                              onClick={() => handleEditMortgage(m)}
                              style={{
                                padding: '4px 10px',
                                fontSize: '0.75rem',
                                background: editingMortgageId === m.id ? 'var(--accent)' : 'var(--overlay-medium)',
                                color: editingMortgageId === m.id ? 'var(--pill-primary-text)' : 'var(--text)',
                                fontWeight: editingMortgageId === m.id ? 700 : 500
                              }}
                            >
                              Modifica
                            </button>
                            <button
                              className="pill"
                              type="button"
                              onClick={() => handleDeleteMortgage(m.id)}
                              style={{ padding: '4px 10px', fontSize: '0.75rem', background: 'var(--danger-soft)', color: 'var(--danger)' }}
                            >
                              Elimina
                            </button>
                          </div>

                          {/* Dettagli espansi */}
                          {isExpanded && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', paddingTop: '0.75rem', borderTop: '1px solid var(--border)' }}>
                              {/* Dati contratto */}
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.6rem' }}>
                                <div style={{ padding: '8px 10px', borderRadius: '8px', background: 'var(--panel-card-bg)', border: '1px solid var(--border)' }}>
                                  <span style={{ fontSize: '0.66rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Capitale iniziale</span>
                                  <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.92rem', marginTop: '2px' }}>{formatEuro(m.principal)}</div>
                                </div>
                                <div style={{ padding: '8px 10px', borderRadius: '8px', background: 'var(--panel-card-bg)', border: '1px solid var(--border)' }}>
                                  <span style={{ fontSize: '0.66rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Erogazione</span>
                                  <div style={{ fontWeight: 700, fontSize: '0.92rem', marginTop: '2px' }}>{formatDisplayDate(m.startDate)}</div>
                                </div>
                                <div style={{ padding: '8px 10px', borderRadius: '8px', background: 'var(--panel-card-bg)', border: '1px solid var(--border)' }}>
                                  <span style={{ fontSize: '0.66rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Rata extra mensile</span>
                                  <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.92rem', marginTop: '2px' }}>{m.extraMonthlyPayment ? formatEuro(m.extraMonthlyPayment) : '—'}</div>
                                </div>
                                <div style={{ padding: '8px 10px', borderRadius: '8px', background: 'var(--panel-card-bg)', border: '1px solid var(--border)' }}>
                                  <span style={{ fontSize: '0.66rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Spese iniziali</span>
                                  <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.92rem', marginTop: '2px' }}>{m.initialCosts ? formatEuro(m.initialCosts) : '—'}</div>
                                </div>
                                <div style={{ padding: '8px 10px', borderRadius: '8px', background: 'var(--panel-card-bg)', border: '1px solid var(--border)' }}>
                                  <span style={{ fontSize: '0.66rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Categoria</span>
                                  <div style={{ fontWeight: 600, fontSize: '0.92rem', marginTop: '2px' }}>{m.category}{m.subcategory ? ` · ${m.subcategory}` : ''}</div>
                                </div>
                                {m.notes && (
                                  <div style={{ padding: '8px 10px', borderRadius: '8px', background: 'var(--panel-card-bg)', border: '1px solid var(--border)', gridColumn: 'span 2' }}>
                                    <span style={{ fontSize: '0.66rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Note</span>
                                    <div style={{ fontWeight: 500, fontSize: '0.85rem', marginTop: '2px' }}>{m.notes}</div>
                                  </div>
                                )}
                              </div>

                              {/* Rinegoziazioni applicate */}
                              {renegCount > 0 && (
                                <div>
                                  <p style={{ margin: '0 0 0.5rem 0', fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--muted)' }}>
                                    🔄 Rinegoziazioni applicate ({renegCount})
                                  </p>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                    {(m.renegotiations || []).map((r) => (
                                      <div
                                        key={r.id}
                                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', padding: '0.6rem 0.8rem', borderRadius: '8px', background: 'var(--info-soft)', border: '1px solid var(--info-border)', flexWrap: 'wrap' }}
                                      >
                                        <div style={{ flex: 1, minWidth: '200px' }}>
                                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                            <strong style={{ fontSize: '0.85rem' }}>{formatDisplayDate(r.date)}</strong>
                                            <span style={{ fontSize: '0.72rem', color: 'var(--info)', fontWeight: 600 }}>Nuovo TAN {formatNumber(r.newAnnualRatePercent, 2)}%</span>
                                            <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>· Durata residua: {r.newRemainingYears} anni</span>
                                            {r.costs > 0 && <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>· Spese: {formatEuro(r.costs)}</span>}
                                          </div>
                                          {r.notes && <p style={{ margin: '3px 0 0 0', fontSize: '0.75rem', color: 'var(--muted)' }}>{r.notes}</p>}
                                        </div>
                                        <button
                                          className="pill"
                                          type="button"
                                          onClick={() => handleDeleteRenegotiation(m.id, r.id)}
                                          title="Rimuovi questa rinegoziazione"
                                          style={{ padding: '3px 8px', fontSize: '0.7rem', background: 'var(--danger-soft)', color: 'var(--danger)', flexShrink: 0 }}
                                        >
                                          ✕
                                        </button>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {/* Form rinegoziazione */}
                              {isRenegTarget && (
                                <form
                                  onSubmit={handleApplyRenegotiation}
                                  style={{ padding: '1rem', borderRadius: '10px', background: 'var(--info-soft)', border: '1px solid var(--info-border)', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}
                                >
                                  <div>
                                    <p className="panel-title" style={{ marginBottom: '2px' }}>🔄 Nuova Rinegoziazione — {m.name}</p>
                                    <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--muted)' }}>
                                      Dal giorno scelto il piano viene ricalcolato sul capitale residuo con le nuove condizioni.
                                    </p>
                                  </div>

                                  <div className="form-grid">
                                    <label className="form-field">
                                      <span>Data Applicazione</span>
                                      <DateInput
                                        value={renegotiationDraft.date}
                                        onChange={(e) => setRenegotiationDraft(prev => ({ ...prev, date: e.target.value }))}
                                        required
                                      />
                                    </label>
                                    <label className="form-field">
                                      <span>Nuovo TAN Annuo (%)</span>
                                      <AmountInput
                                        step="any"
                                        min={0}
                                        value={renegotiationDraft.newAnnualRatePercent}
                                        onChange={(e) => setRenegotiationDraft(prev => ({ ...prev, newAnnualRatePercent: e.target.value }))}
                                        placeholder="Es. 2.90"
                                        required
                                      />
                                    </label>
                                    <label className="form-field">
                                      <span>Nuova Durata Residua (anni)</span>
                                      <AmountInput
                                        min={1}
                                        value={renegotiationDraft.newRemainingYears}
                                        onChange={(e) => setRenegotiationDraft(prev => ({ ...prev, newRemainingYears: e.target.value }))}
                                        placeholder="Es. 20"
                                        required
                                      />
                                    </label>
                                    <label className="form-field">
                                      <span>Spese Sostenute (€)</span>
                                      <AmountInput
                                        step="any"
                                        min={0}
                                        value={renegotiationDraft.costs}
                                        onChange={(e) => setRenegotiationDraft(prev => ({ ...prev, costs: e.target.value }))}
                                        placeholder="0,00 (opzionale)"
                                      />
                                    </label>
                                    <label className="form-field" style={{ gridColumn: 'span 2' }}>
                                      <span>Note</span>
                                      <input
                                        type="text"
                                        value={renegotiationDraft.notes}
                                        onChange={(e) => setRenegotiationDraft(prev => ({ ...prev, notes: e.target.value }))}
                                        placeholder="Es. Surroga, spread ridotto, penale sostenuta..."
                                      />
                                    </label>
                                  </div>

                                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.85rem' }}>
                                    <input
                                      type="checkbox"
                                      checked={renegotiationDraft.recordCosts}
                                      onChange={(e) => setRenegotiationDraft(prev => ({ ...prev, recordCosts: e.target.checked }))}
                                      style={{ accentColor: 'var(--accent)' }}
                                    />
                                    <span style={{ fontWeight: 600, color: 'var(--text)' }}>Registra le spese come transazione di uscita</span>
                                  </label>

                                  {/* Anteprima confronto condizioni */}
                                  {renegSim && renegTargetCurrentSim && (
                                    <div style={{ padding: '0.85rem', borderRadius: '8px', background: 'var(--panel-card-bg)', border: '1px solid var(--border)' }}>
                                      <p style={{ margin: '0 0 0.5rem 0', fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--muted)' }}>
                                        📊 Confronto Condizioni
                                      </p>
                                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.6rem' }}>
                                        <div>
                                          <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>Capitale residuo alla data</span>
                                          <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.92rem', color: 'var(--text)', marginTop: '2px' }}>
                                            {formatEuro(renegTargetCurrentSim.remainingAt(renegotiationDraft.date || mortgagesTodayIso))}
                                          </div>
                                        </div>
                                        <div>
                                          <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>Rata attuale</span>
                                          <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.92rem', color: 'var(--muted)', marginTop: '2px' }}>
                                            {formatEuro(renegTargetCurrentSim.currentMonthlyPayment)}
                                          </div>
                                        </div>
                                        <div>
                                          <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>Nuova rata</span>
                                          <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.92rem', color: 'var(--info)', marginTop: '2px' }}>
                                            {formatEuro(renegNewPayment)}
                                          </div>
                                          {renegNewPaymentDelta !== 0 && (
                                            <span style={{ fontSize: '0.68rem', fontWeight: 700, color: renegNewPaymentDelta < 0 ? 'var(--success)' : 'var(--danger)' }}>
                                              {renegNewPaymentDelta > 0 ? '+' : ''}{formatEuro(renegNewPaymentDelta)} /mese
                                            </span>
                                          )}
                                        </div>
                                        <div>
                                          <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>Estinzione</span>
                                          <div style={{ fontWeight: 700, fontSize: '0.92rem', color: 'var(--text)', marginTop: '2px' }}>
                                            {renegSim.payoffDate ? formatDisplayDate(renegSim.payoffDate) : '—'}
                                          </div>
                                          {renegTargetCurrentSim.payoffDate && renegSim.payoffDate && renegSim.payoffDate !== renegTargetCurrentSim.payoffDate && (
                                            <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>
                                              prima: {formatDisplayDate(renegTargetCurrentSim.payoffDate)}
                                            </span>
                                          )}
                                        </div>
                                        <div>
                                          <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>Interessi totali</span>
                                          <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.92rem', color: 'var(--text)', marginTop: '2px' }}>
                                            {formatEuro(renegSim.totalInterest)}
                                          </div>
                                          {renegInterestDelta !== 0 && (
                                            <span style={{ fontSize: '0.68rem', fontWeight: 700, color: renegInterestDelta < 0 ? 'var(--success)' : 'var(--danger)' }}>
                                              {renegInterestDelta > 0 ? '+' : ''}{formatEuro(renegInterestDelta)}
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    </div>
                                  )}

                                  <div className="form-actions">
                                    <button className="pill pill-primary" type="submit">Applica Rinegoziazione</button>
                                    <button className="pill" type="button" onClick={handleCancelRenegotiation}>Annulla</button>
                                  </div>
                                </form>
                              )}

                              {/* Rate in arrivo */}
                              {upcomingRows.length > 0 && (
                                <div>
                                  <p style={{ margin: '0 0 0.5rem 0', fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--muted)' }}>
                                    📅 Prossime {upcomingRows.length} rate
                                  </p>
                                  <div className="transaction-table" style={{ maxHeight: '240px', overflowY: 'auto' }}>
                                    <table style={{ width: '100%' }}>
                                      <thead>
                                        <tr>
                                          <th>Data</th>
                                          <th style={{ textAlign: 'right' }}>Rata</th>
                                          <th style={{ textAlign: 'right' }}>Capitale</th>
                                          <th style={{ textAlign: 'right' }}>Interessi</th>
                                          <th style={{ textAlign: 'right' }}>Residuo</th>
                                          <th>Fase</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {upcomingRows.map((row) => (
                                          <tr key={row.date}>
                                            <td style={{ fontSize: '0.78rem' }}>{formatDisplayDate(row.date)}</td>
                                            <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: '0.78rem', fontWeight: 600 }}>{formatEuro(row.payment)}</td>
                                            <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: '0.78rem', color: 'var(--muted)' }}>{formatEuro(row.principal)}</td>
                                            <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: '0.78rem', color: 'var(--muted)' }}>{formatEuro(row.interest)}</td>
                                            <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>{formatEuro(row.remaining)}</td>
                                            <td>
                                              {row.phase > 0 ? (
                                                <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '1px 6px', borderRadius: '4px', background: 'var(--info-soft)', color: 'var(--info)', border: '1px solid var(--info-border)' }}>
                                                  🔄 Rineg.
                                                </span>
                                              ) : (
                                                <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>Originario</span>
                                              )}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </article>
            </div>
          </div>
        )}

        {/* Tab 5: Cashback & Saveback Manager */}
        {recurringViewMode === 'cashback' && (
          <CashbackManager
            cashbackRules={cashbackRules}
            transactions={transactions}
            assets={assets}
            accountOptions={accountOptions}
            formatEuro={formatEuro}
            formatDisplayDate={formatDisplayDate}
            onAddRule={handleAddCashbackRule}
            onUpdateRule={handleUpdateCashbackRule}
            onDeleteRule={handleDeleteCashbackRule}
            onToggleRule={handleToggleCashbackRule}
            onExecuteCashback={handleExecuteCashback}
          />
        )}
      </div>
    );
  };

  const renderSettings = () => (
    <section className="section-grid settings-layout">
      <article className="panel large-panel">
        <div className="panel-header">
          <div>
            <p className="panel-title">Personalizzazione & Privacy</p>
            <h4>Aspetto grafico, tema e sicurezza</h4>
          </div>
        </div>

        {/* Privacy & Oscuramento Cifre */}
        <div style={{ marginTop: '16px' }}>
          <p className="panel-title" style={{ marginBottom: '10px', fontSize: '0.72rem' }}>Privacy & Protezione Cifre</p>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--overlay-subtle)', padding: '12px 14px', borderRadius: '14px', border: '1px solid var(--border)', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                {hideNumbers ? <EyeOff size={16} color="var(--danger)" /> : <Eye size={16} color="var(--accent)" />}
                Oscuramento dati finanziari
              </span>
              <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>Nascondi tutti i saldi, transazioni e dettagli patrimoniali per lavorare in sicurezza in pubblico</span>
            </div>

            <button
              type="button"
              onClick={() => {
                const nextVal = !hideNumbers;
                setHideNumbers(nextVal);
                setStatusMessage(nextVal ? 'Modalità privacy attivata: cifre oscurate.' : 'Modalità privacy disattivata: cifre visibili.');
              }}
              style={{
                padding: '6px 14px',
                borderRadius: '8px',
                fontSize: '0.78rem',
                fontWeight: 600,
                background: hideNumbers ? 'var(--danger)' : 'var(--accent)',
                color: 'var(--pill-primary-text)',
                transition: 'all 0.15s ease',
                border: '0',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              {hideNumbers ? <EyeOff size={14} /> : <Eye size={14} />}
              <span>{hideNumbers ? 'Disattiva oscuramento' : 'Attiva oscuramento'}</span>
            </button>
          </div>
        </div>

        {/* Notifiche & Avvisi di Sistema (macOS) */}
        <div style={{ marginTop: '20px', paddingTop: '16px', borderTop: '1px solid var(--border)' }}>
          <p className="panel-title" style={{ marginBottom: '10px', fontSize: '0.72rem' }}>Centro Notifiche &amp; Avvisi (macOS)</p>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--overlay-subtle)', padding: '12px 14px', borderRadius: '14px', border: '1px solid var(--border)', flexWrap: 'wrap', gap: '10px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <BellRing size={16} color="var(--info)" />
                Notifiche di Sistema su Mac
              </span>
              <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                Ricevi avvisi per superamento budget (80%/100%), scadenze ricorrenti e obiettivi finanziari
              </span>
            </div>

            <button
              type="button"
              onClick={() => setShowNotificationModal(true)}
              style={{
                padding: '7px 14px',
                borderRadius: '8px',
                fontSize: '0.78rem',
                fontWeight: 600,
                background: 'linear-gradient(135deg, var(--info), var(--chart-6))',
                color: 'var(--on-solid)',
                border: '0',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                boxShadow: '0 2px 8px var(--info-border)',
              }}
            >
              <Bell size={14} />
              <span>Gestisci Notifiche &amp; Test</span>
            </button>
          </div>
        </div>

        <div style={{ marginTop: '20px', paddingTop: '16px', borderTop: '1px solid var(--border)' }}>
          <p className="panel-title" style={{ marginBottom: '10px', fontSize: '0.72rem' }}>Tema dell'applicazione</p>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--overlay-subtle)', padding: '10px 14px', borderRadius: '14px', border: '1px solid var(--border)', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
              <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text)' }}>Personalizzazione visiva</span>
              <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>Seleziona la modalità chiara o scura</span>
            </div>
            
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', background: 'var(--input-bg)', padding: '3px', borderRadius: '10px', border: '1px solid var(--border)' }}>
              <button
                type="button"
                onClick={() => {
                  setTheme('light');
                  setStatusMessage('Tema chiaro attivato.');
                }}
                style={{
                  padding: '5px 12px',
                  borderRadius: '7px',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  background: theme === 'light' ? 'var(--accent)' : 'transparent',
                  color: theme === 'light' ? 'var(--pill-primary-text)' : 'var(--muted)',
                  transition: 'all 0.15s ease',
                  border: '0',
                  cursor: 'pointer'
                }}
              >
                Chiaro
              </button>
              <button
                type="button"
                onClick={() => {
                  setTheme('dark');
                  setStatusMessage('Tema scuro attivato.');
                }}
                style={{
                  padding: '5px 12px',
                  borderRadius: '7px',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  background: theme === 'dark' ? 'var(--accent)' : 'transparent',
                  color: theme === 'dark' ? 'var(--pill-primary-text)' : 'var(--muted)',
                  transition: 'all 0.15s ease',
                  border: '0',
                  cursor: 'pointer'
                }}
              >
                Scuro
              </button>
            </div>
          </div>
        </div>

        {/* Secondary Color Customization */}
        <div style={{ marginTop: '20px', paddingTop: '16px', borderTop: '1px solid var(--border)' }}>
          <p className="panel-title" style={{ marginBottom: '10px', fontSize: '0.72rem' }}>Colore Secondario (Palette Completa)</p>
          <div style={{ background: 'var(--overlay-subtle)', padding: '14px', borderRadius: '14px', border: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
              <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text)' }}>Personalizza l'accento dei conti e dei grafici</span>
              {accentColor && (
                <button
                  type="button"
                  onClick={() => {
                    setAccentColor('');
                    setStatusMessage('Colore secondario ripristinato ai valori predefiniti.');
                  }}
                  style={{
                    fontSize: '0.72rem',
                    background: 'var(--overlay-medium)',
                    color: 'var(--text)',
                    padding: '4px 10px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    cursor: 'pointer'
                  }}
                >
                  Ripristina predefinito
                </button>
              )}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginBottom: '12px' }}>
              {[
                { name: 'Smeraldo', value: '#10b981' },
                { name: 'Teal/Menta', value: '#14b8a6' },
                { name: 'Cielo', value: '#0ea5e9' },
                { name: 'Indaco', value: '#6366f1' },
                { name: 'Viola', value: '#a855f7' },
                { name: 'Rosa', value: '#ec4899' },
                { name: 'Arancio', value: '#f97316' },
                { name: 'Ambra', value: '#f59e0b' },
              ].map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() => {
                    setAccentColor(preset.value);
                    setStatusMessage(`Colore secondario impostato a ${preset.name} (${preset.value}).`);
                  }}
                  style={{
                    width: '32px',
                    height: '32px',
                    borderRadius: '50%',
                    background: preset.value,
                    border: accentColor === preset.value ? '3px solid var(--text)' : '1px solid var(--scrim)',
                    boxShadow: accentColor === preset.value ? '0 0 10px var(--scrim)' : 'none',
                    cursor: 'pointer',
                    transition: 'transform 0.15s ease',
                  }}
                  title={preset.name}
                />
              ))}

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginLeft: 'auto', background: 'var(--input-bg)', padding: '4px 10px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--muted)', fontWeight: 500 }}>Personalizzato:</span>
                <input
                  type="color"
                  value={accentColor || (theme === 'light' ? '#0f766e' : '#5eead4')}
                  onChange={(e) => {
                    setAccentColor(e.target.value);
                    setStatusMessage(`Colore secondario personalizzato impostato a ${e.target.value}.`);
                  }}
                  style={{
                    width: '24px',
                    height: '24px',
                    border: 'none',
                    borderRadius: '4px',
                    background: 'none',
                    cursor: 'pointer',
                    padding: 0,
                  }}
                  title="Scegli un colore personalizzato dalla palette completa"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Background Patterns & Watermarks */}
        <div style={{ marginTop: '20px', paddingTop: '16px', borderTop: '1px solid var(--border)' }}>
          <p className="panel-title" style={{ marginBottom: '10px', fontSize: '0.72rem' }}>Personalizzazione dello Sfondo (Filigrane)</p>
          <div style={{ background: 'var(--overlay-subtle)', padding: '14px', borderRadius: '14px', border: '1px solid var(--border)' }}>
            <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text)', display: 'block', marginBottom: '4px' }}>Scegli un effetto per lo sfondo</span>
            <span style={{ fontSize: '0.72rem', color: 'var(--muted)', display: 'block', marginBottom: '12px' }}>Aggiunge texture eleganti per personalizzare il cruscotto</span>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(100px, 1fr))', gap: '8px' }}>
              {[
                { id: 'none', label: 'Nessuno', desc: 'Pulito' },
                { id: 'stars', label: '✨ Stelline', desc: 'Notte magica' },
                { id: 'grid', label: '🌐 Griglia', desc: 'Developer style' },
                { id: 'waves', label: '〰️ Onde', desc: 'Filigrana banconota' },
                { id: 'dots', label: '░ Puntini', desc: 'Matrice retro' },
              ].map((effect) => (
                <button
                  key={effect.id}
                  type="button"
                  onClick={() => {
                    setBgEffect(effect.id as any);
                    setStatusMessage(`Effetto sfondo impostato a: ${effect.label}.`);
                  }}
                  style={{
                    padding: '8px 4px',
                    borderRadius: '10px',
                    border: bgEffect === effect.id ? '2px solid var(--accent)' : '1px solid var(--border)',
                    background: bgEffect === effect.id ? 'var(--overlay-medium)' : 'var(--input-bg)',
                    color: bgEffect === effect.id ? 'var(--text)' : 'var(--muted)',
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  <strong style={{ fontSize: '0.8rem', fontWeight: 650 }}>{effect.label}</strong>
                  <span style={{ fontSize: '0.62rem', color: 'var(--muted)', opacity: 0.8 }}>{effect.desc}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </article>

      {/* GitHub Auto-Updates Panel */}
      <article className="panel large-panel">
        <div className="panel-header">
          <div>
            <p className="panel-title">Aggiornamenti & Versioni</p>
            <h4>Aggiornamenti Automatici da GitHub</h4>
          </div>
          <span
            style={{
              fontSize: '0.75rem',
              fontWeight: 700,
              padding: '4px 10px',
              borderRadius: '100px',
              background: 'var(--info-soft)',
              color: 'var(--info)',
              border: '1px solid var(--info-border)',
            }}
          >
            Versione attuale: v{APP_VERSION}
          </span>
        </div>

        <p className="import-hint" style={{ marginBottom: '1.2rem' }}>
          L'applicazione può verificare in autonomia la presenza di nuove release su GitHub ad ogni apertura.
          Quando è disponibile un aggiornamento, viene sempre richiesta la tua esplicita autorizzazione prima di procedere con il download e l'installazione.
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Toggle Controllo Automatico ad ogni apertura */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              background: 'var(--overlay-subtle)',
              padding: '14px',
              borderRadius: '14px',
              border: '1px solid var(--border)',
              flexWrap: 'wrap',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', maxWidth: '480px' }}>
              <span style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text)' }}>
                🔄 Controlla automaticamente su GitHub ad ogni apertura
              </span>
              <span style={{ fontSize: '0.75rem', color: 'var(--muted)', lineHeight: '1.4' }}>
                All'avvio dell'app verrà interrogata l'API GitHub Releases. Se è disponibile una versione più recente, apparirà la finestra con il changelog e la richiesta di consenso.
              </span>
            </div>

            <button
              type="button"
              onClick={() => {
                const nextVal = !autoCheckUpdates;
                setAutoCheckUpdates(nextVal);
                setStatusMessage(
                  nextVal
                    ? 'Controllo automatico aggiornamenti abilitato: verificherà ad ogni avvio.'
                    : 'Controllo automatico aggiornamenti disabilitato.'
                );
              }}
              style={{
                padding: '7px 16px',
                borderRadius: '8px',
                fontSize: '0.8rem',
                fontWeight: 600,
                background: autoCheckUpdates ? 'var(--success)' : 'var(--overlay-medium)',
                color: 'var(--on-solid)',
                border: '0',
                cursor: 'pointer',
                transition: 'all 0.15s ease',
              }}
            >
              {autoCheckUpdates ? 'Attivo ad ogni avvio ✓' : 'Disattivato'}
            </button>
          </div>

          {/* Configurazione Repository GitHub & Visibilità */}
          <div
            style={{
              background: 'var(--overlay-subtle)',
              padding: '16px',
              borderRadius: '14px',
              border: '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <div>
              <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text)', display: 'block', marginBottom: '4px' }}>
                Repository GitHub da monitorare
              </span>
              <span style={{ fontSize: '0.74rem', color: 'var(--muted)', display: 'block', marginBottom: '10px', lineHeight: 1.45 }}>
                L'app rileva automaticamente qualsiasi versione caricata manualmente nelle Release <strong>pubbliche</strong> di GitHub (anche se marcata come <em>Pre-release</em>, o se la nuova versione è indicata nel titolo della release o nel nome del file ZIP/DMG). Le bozze (<em>draft</em>) vengono ignorate.
              </span>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="text"
                  value={githubRepo}
                  onChange={(e) => setGithubRepo(e.target.value)}
                  onBlur={() => setGithubRepo((prev) => normalizeGithubRepo(prev))}
                  placeholder="es. Ale410-cpu/App-Budgeting-2"
                  style={{
                    flex: 1,
                    minWidth: '220px',
                    padding: '8px 12px',
                    borderRadius: '10px',
                    border: '1px solid var(--border)',
                    background: 'var(--input-bg)',
                    color: 'var(--text)',
                    fontSize: '0.85rem',
                    fontFamily: 'monospace',
                  }}
                />
                <button
                  type="button"
                  className="pill"
                  onClick={() => {
                    setGithubRepo('Ale410-cpu/App-Budgeting-2');
                    setStatusMessage('Repository GitHub reimpostato al valore predefinito (Ale410-cpu/App-Budgeting-2).');
                  }}
                  style={{ padding: '8px 14px', fontSize: '0.78rem' }}
                >
                  Reimposta predefinito
                </button>
              </div>
            </div>

            {/* Release pubbliche: nessuna autenticazione richiesta */}
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '12px' }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text)', display: 'block', marginBottom: '4px' }}>
                🔓 Solo release pubbliche
              </span>
              <span style={{ fontSize: '0.73rem', color: 'var(--muted)', display: 'block', lineHeight: 1.45 }}>
                • L'app controlla gli aggiornamenti <strong>senza token e senza autenticazione</strong>: per questo la repository indicata deve essere <strong>pubblica</strong> (Settings → Change visibility → Public).<br />
                • Vengono prese in considerazione solo le release <strong>pubblicate</strong>: le bozze (<code>draft</code>) sono ignorate, perché non sono visibili al pubblico.<br />
                • Nessuna credenziale viene richiesta o conservata: niente Portachiavi, niente password di login all'avvio.
              </span>
            </div>
          </div>

          {/* Pulsanti Azione e Feedback Manuale */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              flexWrap: 'wrap',
              paddingTop: '6px',
            }}
          >
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="pill pill-primary"
                onClick={() => performCheckForUpdates(true)}
                disabled={isCheckingUpdateManual}
                style={{
                  padding: '9px 18px',
                  fontSize: '0.84rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  cursor: isCheckingUpdateManual ? 'wait' : 'pointer',
                  opacity: isCheckingUpdateManual ? 0.7 : 1,
                }}
              >
                {isCheckingUpdateManual ? 'Verifica in corso...' : '🔍 Controlla aggiornamenti adesso'}
              </button>

              <button
                type="button"
                className="pill"
                onClick={handleOpenReleaseUrl}
                style={{ padding: '9px 16px', fontSize: '0.84rem', cursor: 'pointer' }}
              >
                Apri pagina GitHub Releases ↗
              </button>

              <button
                type="button"
                className="pill pill-primary"
                onClick={() => setShowNotificationModal(true)}
                style={{
                  padding: '9px 16px',
                  fontSize: '0.84rem',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <Bell size={16} aria-hidden="true" />
                <span>Centro Notifiche</span>
              </button>
            </div>

            {dismissedVersion && (
              <button
                type="button"
                onClick={() => {
                  setDismissedVersion(null);
                  try {
                    localStorage.removeItem('budget_dismissed_update_version');
                  } catch {}
                  setStatusMessage('Notifiche ripristinate per tutte le versioni.');
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--muted)',
                  fontSize: '0.75rem',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
              >
                Ripristina avvisi versione saltata (v{dismissedVersion})
              </button>
            )}
          </div>

          {/* Risultato della verifica manuale */}
          {manualCheckFeedback && (
            <div
              style={{
                marginTop: '4px',
                padding: '10px 14px',
                borderRadius: '10px',
                background: manualCheckFeedback.includes('Nuovo')
                  ? 'var(--info-soft)'
                  : 'var(--overlay-subtle)',
                border: manualCheckFeedback.includes('Nuovo')
                  ? '1px solid var(--info-border)'
                  : '1px solid var(--border)',
                color: manualCheckFeedback.includes('Nuovo') ? 'var(--info)' : 'var(--text)',
                fontSize: '0.82rem',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <span>{manualCheckFeedback.includes('Nuovo') ? '✨' : 'ℹ️'}</span>
              <span>{manualCheckFeedback}</span>
            </div>
          )}
        </div>
      </article>

      {/* Sincronizzazione File Dati macOS / iCloud Drive */}
      <article className="panel large-panel">
        <div className="panel-header" style={{ flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <p className="panel-title">{dataPanelTitle}</p>
            <h4>Posizione principale scelta e sincronizzazione sul tuo {deviceLabel}</h4>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {dataFileInfo?.isICloud && (
              <span
                style={{
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  padding: '4px 10px',
                  borderRadius: '999px',
                  background: 'var(--info-soft)',
                  color: 'var(--info)',
                  border: '1px solid var(--info-border)',
                }}
              >
                ☁️ iCloud Drive Attivo
              </span>
            )}
            <span
              style={{
                fontSize: '0.74rem',
                fontWeight: 700,
                padding: '4px 10px',
                borderRadius: '999px',
                background: 'var(--success-soft)',
                color: 'var(--success)',
                border: '1px solid var(--success-border)',
              }}
            >
              {dataFileInfo?.isCustomPrimary ? '📌 Posizione Principale Fissata ✓' : '📌 Posizione Principale Attiva'}
            </span>
          </div>
        </div>
        <p className="import-hint" style={{ marginBottom: '1.2rem' }}>
          {dataPanelHint}
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div
            style={{
              background: 'var(--overlay-subtle)',
              padding: '16px',
              borderRadius: '16px',
              border: '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span
                  style={{
                    width: '10px',
                    height: '10px',
                    borderRadius: '50%',
                    backgroundColor: 'var(--success)',
                    display: 'inline-block',
                    boxShadow: '0 0 8px var(--success)',
                  }}
                />
                <span style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--text)' }}>
                  File Scelto & Posizione Principale:
                </span>
              </div>
              {dataFileInfo?.lastModified ? (
                <span style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>
                  Ultimo salvataggio: {new Date(dataFileInfo.lastModified).toLocaleString('it-IT')}
                </span>
              ) : null}
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: '10px',
              }}
            >
              <div
                style={{
                  background: 'var(--input-bg)',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                }}
              >
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>
                  📄 File Scelto
                </span>
                <strong style={{ fontSize: '0.92rem', color: 'var(--accent)', fontFamily: 'monospace', wordBreak: 'break-all' }}>
                  {dataFileInfo?.fileName || 'user-data.json'}
                </strong>
              </div>

              <div
                style={{
                  background: 'var(--input-bg)',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                }}
              >
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>
                  📍 Posizione Scelta (Principale)
                </span>
                <strong style={{ fontSize: '0.86rem', color: 'var(--text)', wordBreak: 'break-word' }}>
                  {dataFileInfo?.displayLocation || '📄 Documenti Mac / BudgetingMacApp / user-data.json'}
                </strong>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--muted)', fontWeight: 600 }}>
                Percorso completo del file principale:
              </span>
              <code
                style={{
                  fontSize: '0.78rem',
                  fontFamily: 'monospace',
                  background: 'var(--input-bg)',
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: '1px solid var(--border)',
                  color: 'var(--accent)',
                  wordBreak: 'break-all',
                }}
              >
                {dataFileInfo?.filePath || '~/Documents/BudgetingMacApp/user-data.json'}
              </code>
            </div>

            <div style={{ display: 'flex', gap: '16px', fontSize: '0.75rem', color: 'var(--muted)', marginTop: '2px', flexWrap: 'wrap' }}>
              <span>
                Stato posizione:{' '}
                <strong style={{ color: 'var(--success)' }}>
                  {dataFileInfo?.isCustomPrimary
                    ? 'Posizione principale bloccata (non cambia mai in automatico) ✓'
                    : dataFileInfo?.exists
                      ? 'Presente e sincronizzato ✓'
                      : 'Pronto al salvataggio automatico ✓'}
                </strong>
              </span>
              {dataFileInfo && dataFileInfo.size > 0 && (
                <span>Dimensione: {formatNumber((dataFileInfo.size / 1024), 1)} KB</span>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            {window.budgetApp ? (
              <>
                <button
                  type="button"
                  className="pill pill-primary"
                  onClick={() => handleChooseSaveDataLocation(true)}
                  style={{ padding: '9px 16px', fontSize: '0.83rem', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                >
                  {isIOSPlatform
                    ? '📁 Scegli la cartella per user-data.json (anche iCloud Drive)…'
                    : '📍 Scegli posizione dove salvare user-data.json (anche iCloud)…'}
                </button>
                <button
                  type="button"
                  className="pill pill-primary"
                  onClick={handleUseICloudDataLocation}
                  style={{ padding: '9px 16px', fontSize: '0.83rem', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                >
                  {isIOSPlatform ? '☁️ Collega iCloud Drive' : '☁️ Salva e imposta su iCloud Drive'}
                </button>
                <button
                  type="button"
                  className="pill"
                  onClick={handleSelectDataFile}
                  style={{ padding: '9px 16px', fontSize: '0.83rem', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                >
                  🔗 Scegli file user-data.json esistente...
                </button>
                <button
                  type="button"
                  className="pill"
                  onClick={handleLinkPrimaryFile}
                  style={{ padding: '9px 16px', fontSize: '0.83rem', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                  title="Collega un file user-data.json già presente (per esempio su iCloud Drive) per condividere gli stessi dati con Mac e iPhone"
                >
                  🔗 Collega file esistente (iCloud Drive)
                </button>
                <button
                  type="button"
                  className="pill"
                  onClick={handleReloadPrimaryFile}
                  style={{ padding: '9px 16px', fontSize: '0.83rem', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                  title="Rilegge subito il file su iCloud Drive (utile dopo aver modificato i dati sull'altra piattaforma)"
                >
                  🔄 Ricarica da iCloud
                </button>
                <button
                  type="button"
                  className="pill"
                  onClick={handleOpenDataFolder}
                  style={{ padding: '9px 16px', fontSize: '0.83rem', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                >
                  {isIOSPlatform ? '📁 Apri la cartella dati nell\'app File' : '📁 Mostra file nel Finder'}
                </button>
                {isIOSPlatform && dataFileInfo?.isCustomPrimary && (
                  <button
                    type="button"
                    className="pill"
                    onClick={handleUnlinkPrimaryFile}
                    style={{ padding: '9px 16px', fontSize: '0.83rem', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                  >
                    🔓 Scollega la cartella
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="pill pill-primary"
                  onClick={handleImportUserDataJsonClick}
                  style={{ padding: '10px 16px', fontSize: '0.84rem', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                >
                  📂 Scegli file user-data.json (da iCloud Drive / File)
                </button>
                <button
                  type="button"
                  className="pill pill-primary"
                  onClick={handleExportUserDataJson}
                  style={{ padding: '10px 16px', fontSize: '0.84rem', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                >
                  ☁️ Salva / Aggiorna sullo stesso file ({dataFileInfo?.fileName || 'user-data.json'})
                </button>
              </>
            )}
            <button
              type="button"
              className="pill"
              onClick={handleExportUserDataJson}
              style={{ padding: '9px 16px', fontSize: '0.82rem', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
            >
              <Download size={16} aria-hidden="true" />
              <span>Esporta copia user-data.json</span>
            </button>
            <button
              type="button"
              className="pill"
              onClick={() => {
                refreshDataFileInfo();
                if (window.budgetApp && typeof window.budgetApp.loadData === 'function') {
                  window.budgetApp.loadData().then((fileData) => {
                    if (fileData) {
                      applyFullUserData(fileData, dataFileInfo?.displayLocation || 'file user-data.json principale');
                    }
                  });
                } else {
                  loadFromPersistentIdb<any>(FULL_DATA_SNAPSHOT_STORAGE_KEY).then((snap) => {
                    if (snap) {
                      applyFullUserData(snap, dataFileInfo?.displayLocation || dataFileInfo?.fileName || 'user-data.json');
                    }
                  });
                }
              }}
              style={{ padding: '9px 16px', fontSize: '0.82rem', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
            >
              🔄 Ricarica dati dal file
            </button>
          </div>
        </div>
      </article>

      <article className="panel large-panel">
        <div className="panel-header">
          <div>
            <p className="panel-title">Controllo dati</p>
            <h4>
              {activeHealthIssues.length === 0
                ? 'Nessun problema trovato nei tuoi dati'
                : `${activeHealthIssues.length} ${activeHealthIssues.length === 1 ? 'cosa da verificare' : 'cose da verificare'}`}
            </h4>
          </div>
        </div>
        <p className="import-hint" style={{ marginBottom: '1rem' }}>
          L'app ricontrolla i dati all'apertura e poi una volta al giorno: transazioni prima della data di apertura,
          asset con quote negative, possibili doppioni, rate del mutuo non registrate, cashback accreditato due volte
          nello stesso mese e conti in negativo (carte escluse).
          {dataHealthLastRun ? ` Ultimo controllo: ${new Date(dataHealthLastRun).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })}.` : ''}
        </p>
        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.85rem', marginBottom: '14px', cursor: 'pointer' }}>
          <input type="checkbox" checked={dataHealthNotify} onChange={(e) => setDataHealthNotify(e.target.checked)} />
          Mandami una notifica quando trova qualcosa di nuovo
        </label>
        {activeHealthIssues.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {activeHealthIssues.map((issue) => (
              <div
                key={issue.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  flexWrap: 'wrap',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: '1px solid var(--warning-border)',
                  background: 'var(--panel-card-bg)',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: '1 1 260px' }}>
                  <strong style={{ fontSize: '0.86rem' }}>⚠️ {issue.title}</strong>
                  <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>{issue.detail}</span>
                </div>
                <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                  <button type="button" className="pill pill-primary" onClick={() => openHealthIssue(issue)} style={{ padding: '6px 12px', fontSize: '0.8rem' }}>
                    {issue.link.type === 'transactions'
                      ? 'Vedi transazioni'
                      : issue.link.type === 'account'
                        ? 'Vedi movimenti del conto'
                        : issue.link.type === 'assets'
                          ? 'Vai al patrimonio'
                          : 'Vai ai mutui'}
                  </button>
                  <button
                    type="button"
                    className="pill"
                    onClick={() => setIgnoredHealthIssues((prev) => [...prev, issue.id])}
                    title="Non segnalarlo più (riapparirà se cambiano le transazioni coinvolte)"
                    style={{ padding: '6px 12px', fontSize: '0.8rem' }}
                  >
                    Ignora
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {ignoredHealthIssueList.length > 0 && (
          <div style={{ marginTop: '12px' }}>
            <button
              type="button"
              onClick={() => setShowIgnoredHealthIssues((v) => !v)}
              style={{ background: 'none', border: 'none', padding: 0, color: 'var(--muted)', fontSize: '0.8rem', cursor: 'pointer', textDecoration: 'underline' }}
            >
              {showIgnoredHealthIssues ? 'Nascondi' : 'Mostra'} {ignoredHealthIssueList.length} {ignoredHealthIssueList.length === 1 ? 'segnalazione ignorata' : 'segnalazioni ignorate'}
            </button>
            {showIgnoredHealthIssues && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '8px' }}>
                {ignoredHealthIssueList.map((issue) => (
                  <div key={issue.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', fontSize: '0.8rem', color: 'var(--muted)' }}>
                    <span>{issue.title}</span>
                    <button
                      type="button"
                      className="pill"
                      onClick={() => setIgnoredHealthIssues((prev) => prev.filter((id) => id !== issue.id))}
                      style={{ padding: '4px 10px', fontSize: '0.76rem' }}
                    >
                      Ripristina
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </article>

      <article className="panel large-panel">
        <div className="panel-header">
          <div>
            <p className="panel-title">Backup automatici</p>
            <h4>Una copia dei dati al giorno, per tornare indietro in caso di errori</h4>
          </div>
        </div>
        {backupsSupported ? (
          <>
            <p className="import-hint" style={{ marginBottom: '1rem' }}>
              Al primo salvataggio di ogni giorno l'app crea una copia completa dei dati
              {isIOSPlatform ? ' nella cartella Backup dell\'app (visibile nell\'app File)' : ' in Documenti / BudgetingMacApp / Backup'}.
              Vengono conservate le ultime 30 copie. Prima di ogni ripristino i dati attuali vengono salvati in un backup a parte.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '14px' }}>
              <button type="button" className="pill pill-primary" onClick={handleCreateBackupNow} disabled={backupBusy}>
                <Save size={16} aria-hidden="true" />
                <span>Crea backup ora</span>
              </button>
              <button type="button" className="pill" onClick={handleOpenBackupFolder}>
                {isIOSPlatform ? '📁 Apri la cartella Backup nell\'app File' : '📁 Apri cartella Backup'}
              </button>
            </div>
            {backupList.length === 0 ? (
              <p style={{ color: 'var(--muted)', fontSize: '0.85rem', margin: 0 }}>
                Nessun backup ancora presente: il primo verrà creato al prossimo salvataggio.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {backupList.map((backup) => (
                  <div
                    key={backup.name}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                      padding: '8px 12px',
                      borderRadius: '10px',
                      border: '1px solid var(--border)',
                      background: 'var(--panel-card-bg)',
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <strong style={{ fontSize: '0.86rem' }}>{describeBackupName(backup.name)}</strong>
                      <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                        {formatNumber(backup.size / 1024, 0)} KB
                      </span>
                    </div>
                    <button
                      type="button"
                      className="pill"
                      onClick={() => handleRestoreBackup(backup)}
                      disabled={backupBusy}
                      style={{ padding: '6px 12px', fontSize: '0.8rem' }}
                    >
                      Ripristina
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <p className="import-hint" style={{ margin: 0 }}>
            I backup automatici sono disponibili nell'app per Mac e iOS. Dal browser usa "Esporta copia user-data.json".
          </p>
        )}
      </article>

      <article className="panel large-panel">
        <div className="panel-header">
          <div>
            <p className="panel-title">Conti e capitale iniziale</p>
            <h4>Gestisci i conti, il loro tipo e il saldo alla data di avvio</h4>
          </div>
        </div>
        <p className="import-hint" style={{ marginBottom: '1.2rem' }}>
          Imposta il capitale iniziale al giorno in cui decidi di iniziare a usare questo registro.
          Le transazioni registrate prima di questa data verranno escluse dal calcolo dei saldi attuali.
        </p>
        <div className="editor-form">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '16px', marginBottom: '20px' }}>
            <label className="form-field" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <span style={{ fontSize: '0.78rem', color: 'var(--muted)', fontWeight: 600 }}>Data del Capitale Iniziale</span>
              <DateInput
                value={openingDate}
                onChange={(event) => {
                  const val = event.target.value || '2026-01-01';
                  setOpeningDate(val);
                  setStatusMessage(`Data del capitale iniziale aggiornata a ${formatDisplayDate(val)}.`);
                }}
                style={{ width: '100%', padding: '8px 12px', borderRadius: '10px', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
            </label>
          </div>

          <div style={{ marginTop: '20px', paddingTop: '16px', borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <AccountsManager
              accounts={accounts}
              usage={accountUsage}
              openingDateLabel={formatDisplayDate(openingDate)}
              formatEuro={formatEuro}
              onAdd={handleAddAccount}
              onUpdate={handleUpdateAccount}
              onRename={handleRenameAccount}
              onMerge={handleMergeAccount}
              onDelete={handleDeleteAccount}
            />
            {accounts.length === 0 && (
                <div style={{ marginTop: '12px', maxWidth: '300px', margin: '0', textAlign: 'left' }}>
                  <label className="form-field" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>Cassa iniziale (verrà assegnata al primo conto rilevato dai movimenti) (€)</span>
                    <AmountInput
                      step="any"
                      value={storedOpeningCash}
                      onChange={(event) => {
                        const val = parseAmountInput(event.target.value) || 0;
                        setStoredOpeningCash(val);
                        setStatusMessage(`Cassa iniziale di fallback aggiornata a ${formatEuro(val)}.`);
                      }}
                      style={{ padding: '8px 12px', borderRadius: '10px', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)' }}
                    />
                  </label>
                </div>
            )}
          </div>
        </div>
      </article>

      <article className="panel">
        <div className="panel-header">
          <div>
            <p className="panel-title">Azioni rapide</p>
            <h4>Operazioni utili</h4>
          </div>
        </div>

        <div className="form-actions settings-actions">
          <button className="pill" type="button" onClick={handleDownloadTemplate}>
            Scarica template Excel
          </button>
          <button className="pill" type="button" onClick={handleImportClick} title="Importa file Excel (.xlsx), Apple Numbers (.numbers), PDF o CSV">
            <Upload size={16} aria-hidden="true" />
            <span>Importa dati (Excel, Numbers, PDF)</span>
          </button>
          <button className="pill" type="button" onClick={handleExportExcel}>
            Esporta Excel
          </button>
        </div>
      </article>
    </section>
  );

  const renderConfirmModal = () => {
    if (!confirmModal.isOpen) return null;

    return (
      <div
        className="confirm-modal-overlay"
        onClick={() => {
          if (confirmModal.onCancel) confirmModal.onCancel();
          else setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        }}
      >
        <div
          className="confirm-modal-card"
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
        >
          <div className="confirm-modal-header">
            <div className="confirm-modal-icon-badge">
              ⚠️
            </div>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 700 }}>
                {confirmModal.confirmVariant === 'danger' ? 'Conferma Eliminazione' : 'Conferma'}
              </span>
              <h3 style={{ fontSize: '1.25rem', fontWeight: 700, margin: '4px 0 0', color: 'var(--text)' }}>
                {confirmModal.title}
              </h3>
              {confirmModal.subtitle && (
                <p style={{ margin: '4px 0 0', fontSize: '0.86rem', color: 'var(--accent)', fontWeight: 600 }}>
                  {confirmModal.subtitle}
                </p>
              )}
            </div>
          </div>

          <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--muted)', lineHeight: '1.5' }}>
            {confirmModal.message}
          </p>

          {confirmModal.itemDetails && confirmModal.itemDetails.length > 0 && (
            <div className="confirm-modal-details-list">
              {confirmModal.itemDetails.map((detail, idx) => (
                <div key={idx} className="confirm-modal-details-row">
                  <span>{detail.label}:</span>
                  <strong>{detail.value}</strong>
                </div>
              ))}
            </div>
          )}

          <div className="confirm-modal-actions">
            <button
              type="button"
              className="ghost-button"
              onClick={() => {
                if (confirmModal.onCancel) confirmModal.onCancel();
                else setConfirmModal((prev) => ({ ...prev, isOpen: false }));
              }}
              style={{ padding: '10px 18px', fontSize: '0.88rem' }}
            >
              Annulla
            </button>
            <button
              type="button"
              className="danger-button"
              onClick={confirmModal.onConfirm}
              style={{
                padding: '10px 20px',
                fontSize: '0.88rem',
                background: 'var(--danger)',
                borderColor: 'var(--danger)',
                color: 'var(--on-solid)',
                fontWeight: 700,
              }}
              autoFocus
            >
              {confirmModal.confirmLabel || 'Elimina definitivamente'}
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderActiveSection = () => {
    switch (activeSection) {
      case 'dashboard':
        return renderDashboard();
      case 'transazioni':
        return renderTransactions();
      case 'budget':
        return renderBudget();
      case 'report':
      case 'patrimonio':
        return renderUnifiedReportAndNetWorth();
      case 'attivita':
        return renderAssets();
      case 'ricorrenti':
        return renderRecurringAndPAC();
      case 'simulazioni':
        return (
          <SimulationsPage
            currentNetWorth={currentNetWorth}
            formatEuro={formatEuro}
          />
        );
      case 'impostazioni':
        return renderSettings();
      default:
        return renderDashboard();
    }
  };

  const renderBackgroundPattern = () => {
    if (bgEffect === 'none') return null;

    const isDark = theme === 'dark';
    const borderStroke = isDark ? 'var(--border-strong)' : 'var(--border)';

    if (bgEffect === 'grid') {
      return (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 0,
            backgroundImage: `linear-gradient(${borderStroke} 1.2px, transparent 1.2px), linear-gradient(90deg, ${borderStroke} 1.2px, transparent 1.2px)`,
            backgroundSize: '64px 64px',
            opacity: 0.85,
          }}
        />
      );
    }

    if (bgEffect === 'dots') {
      return (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 0,
            backgroundImage: `radial-gradient(${borderStroke} 2.5px, transparent 2.5px)`,
            backgroundSize: '32px 32px',
            opacity: 0.9,
          }}
        />
      );
    }

    if (bgEffect === 'waves') {
      return (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 0,
            opacity: 0.85,
          }}
        >
          <svg width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <pattern id="waves-pattern" width="160" height="52" patternUnits="userSpaceOnUse">
                <path
                  d="M0 26 Q 40 5, 80 26 T 160 26"
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="1.8"
                  opacity={isDark ? 0.22 : 0.16}
                />
                <path
                  d="M0 38 Q 40 17, 80 38 T 160 38"
                  fill="none"
                  stroke="var(--border)"
                  strokeWidth="1.2"
                  opacity={isDark ? 0.28 : 0.2}
                />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#waves-pattern)" />
          </svg>
        </div>
      );
    }

    if (bgEffect === 'stars') {
      return (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 0,
            opacity: 0.9,
          }}
        >
          <svg width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <pattern id="stars-pattern" width="240" height="240" patternUnits="userSpaceOnUse">
                {/* Stella grande a scintillio (giallo oro) */}
                <path
                  d="M 40 20 Q 40 40 20 40 Q 40 40 40 60 Q 40 40 60 40 Q 40 40 40 20 Z"
                  fill="var(--warning)"
                  opacity="0.48"
                />
                
                {/* Stella media a scintillio */}
                <path
                  d="M 180 68 Q 180 80 168 80 Q 180 80 180 92 Q 180 80 192 80 Q 180 80 180 68 Z"
                  fill="var(--warning)"
                  opacity="0.44"
                />

                {/* Stella media 2 a scintillio */}
                <path
                  d="M 100 148 Q 100 160 88 160 Q 100 160 100 172 Q 100 160 112 160 Q 100 160 100 148 Z"
                  fill="var(--warning)"
                  opacity="0.44"
                />

                {/* Stella piccola a scintillio */}
                <path
                  d="M 210 182 Q 210 190 202 190 Q 210 190 210 198 Q 210 190 218 190 Q 210 190 210 182 Z"
                  fill="var(--warning)"
                  opacity="0.4"
                />

                {/* Costellazione / Cerchietti lucenti dorati */}
                <circle cx="120" cy="50" r="3.5" fill="var(--warning)" opacity="0.38" />
                <circle cx="60" cy="200" r="2.8" fill="var(--warning)" opacity="0.34" />
                <circle cx="150" cy="220" r="2.2" fill="var(--warning)" opacity="0.42" />
                <circle cx="220" cy="30" r="1.8" fill="var(--warning)" opacity="0.3" />

                {/* Saturno */}
                <g transform="translate(145, 125) rotate(-18)">
                  {/* Retro dell'anello */}
                  <ellipse cx="0" cy="0" rx="20" ry="5" fill="none" stroke="var(--warning)" strokeWidth="2" opacity="0.3" />
                  {/* Corpo del pianeta */}
                  <circle cx="0" cy="0" r="10" fill="var(--warning)" opacity="0.5" />
                  {/* Fronte dell'anello */}
                  <path d="M -20 0 A 20 5 0 0 0 20 0" fill="none" stroke="var(--warning)" strokeWidth="2" opacity="0.5" />
                </g>
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#stars-pattern)" />
          </svg>
        </div>
      );
    }

    return null;
  };

  return (
    <div className="app-shell" style={{ position: 'relative' }}>
      {renderBackgroundPattern()}
      <aside className="sidebar" style={{ zIndex: 1 }} hidden={isMobile}>
        <div className="brand" style={{ position: 'relative' }}>
          <img className="brand-mark" src={customLogo || 'icon.png'} alt="" aria-hidden="true" />
          <div style={{ flex: 1, minWidth: 0 }}>
            <p className="eyebrow">Registro budget</p>
            <h1>Cruscotto finanziario</h1>
          </div>
        </div>

        <nav className="nav-list" aria-label="Primary">
          {sections.map((section) => (
            <button
              key={section.id}
              className={`nav-item ${activeSection === section.id ? 'active' : ''}`}
              onClick={() => handleSectionChange(section.id)}
              type="button"
            >
              {section.label}
            </button>
          ))}
        </nav>

        <div
          style={{
            marginTop: 'auto',
            paddingTop: '14px',
            borderTop: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <button
            type="button"
            onClick={() => {
              const nextVal = !hideNumbers;
              setHideNumbers(nextVal);
              setStatusMessage(nextVal ? 'Modalità privacy attivata: cifre oscurate.' : 'Modalità privacy disattivata: cifre visibili.');
            }}
            title={hideNumbers ? 'Mostra tutti gli importi' : 'Oscura i numeri (Privacy)'}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '10px 14px',
              borderRadius: '12px',
              background: hideNumbers ? 'var(--danger-soft)' : 'var(--overlay-subtle)',
              border: hideNumbers ? '1px solid var(--danger-border)' : '1px solid var(--border)',
              color: hideNumbers ? 'var(--danger)' : 'var(--text)',
              cursor: 'pointer',
              fontSize: '0.82rem',
              fontWeight: 600,
              transition: 'all 0.2s ease',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {hideNumbers ? <EyeOff size={16} color="var(--danger)" /> : <Eye size={16} color="var(--muted)" />}
              <span>{hideNumbers ? 'Cifre oscurate' : 'Oscura numeri'}</span>
            </div>
            <span
              style={{
                fontSize: '0.68rem',
                padding: '2px 6px',
                borderRadius: '6px',
                fontWeight: 700,
                background: hideNumbers ? 'var(--danger-soft)' : 'var(--overlay-medium)',
                color: hideNumbers ? 'var(--danger-text)' : 'var(--muted)',
              }}
            >
              {hideNumbers ? 'ON' : 'OFF'}
            </span>
          </button>
        </div>
      </aside>

      {isMobile && (
        <>
          <nav className="mobile-tabbar" aria-label="Navigazione principale">
            {MOBILE_PRIMARY_SECTIONS.map((id) => {
              const Icon = SECTION_ICONS[id];
              const label = sections.find((section) => section.id === id)?.label ?? id;
              return (
                <button
                  key={id}
                  type="button"
                  className={`mobile-tab ${activeSection === id ? 'active' : ''}`}
                  onClick={() => { setMobileMoreOpen(false); handleSectionChange(id); window.scrollTo({ top: 0 }); }}
                >
                  <Icon size={22} />
                  <span>{label}</span>
                </button>
              );
            })}
            <button
              type="button"
              className={`mobile-tab ${mobileMoreOpen || !MOBILE_PRIMARY_SECTIONS.includes(activeSection) ? 'active' : ''}`}
              onClick={() => setMobileMoreOpen((open) => !open)}
            >
              <MoreHorizontal size={22} />
              <span>Altro</span>
            </button>
          </nav>

          {mobileMoreOpen && (
            <div className="mobile-sheet-backdrop" onClick={() => setMobileMoreOpen(false)}>
              <div className="mobile-sheet" role="dialog" aria-label="Altre sezioni" onClick={(event) => event.stopPropagation()}>
                <div className="mobile-sheet-handle" />
                {sections.filter((section) => !MOBILE_PRIMARY_SECTIONS.includes(section.id)).map((section) => {
                  const Icon = SECTION_ICONS[section.id];
                  return (
                    <button
                      key={section.id}
                      type="button"
                      className={`mobile-sheet-item ${activeSection === section.id ? 'active' : ''}`}
                      onClick={() => { setMobileMoreOpen(false); handleSectionChange(section.id); window.scrollTo({ top: 0 }); }}
                    >
                      <Icon size={20} />
                      <span>{section.label}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  className="mobile-sheet-item"
                  onClick={() => {
                    const nextVal = !hideNumbers;
                    setHideNumbers(nextVal);
                    setStatusMessage(nextVal ? 'Modalità privacy attivata: cifre oscurate.' : 'Modalità privacy disattivata: cifre visibili.');
                  }}
                >
                  {hideNumbers ? <EyeOff size={20} /> : <Eye size={20} />}
                  <span>{hideNumbers ? 'Mostra cifre' : 'Oscura numeri'}</span>
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            className="mobile-fab"
            aria-label="Nuova transazione"
            onClick={() => {
              setMobileMoreOpen(false);
              startNewTransaction();
              setTimeout(() => document.querySelector('.transaction-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
            }}
          >
            <Plus size={26} />
          </button>
        </>
      )}

      <main className="workspace" style={{ zIndex: 1, position: 'relative' }}>
        <header className="topbar">
          <div>
            <p className="eyebrow">Luglio 2026</p>
            <h2>{activeSectionConfig.title}</h2>
            <p className="topbar-copy">{activeSectionConfig.description}</p>
          </div>
          <div className="topbar-actions">
            <input
              className="search"
              placeholder="Cerca transazioni, esercenti, categorie"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
            <button
              className="pill"
              type="button"
              onClick={() => {
                const nextVal = !hideNumbers;
                setHideNumbers(nextVal);
                setStatusMessage(nextVal ? 'Modalità privacy attivata: cifre oscurate.' : 'Modalità privacy disattivata: cifre visibili.');
              }}
              title={hideNumbers ? 'Mostra tutti gli importi' : 'Oscura tutti gli importi per la privacy'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                cursor: 'pointer',
                background: hideNumbers ? 'var(--danger-soft)' : 'var(--input-bg)',
                color: hideNumbers ? 'var(--danger)' : 'var(--text)',
                border: hideNumbers ? '1px solid var(--danger-border)' : '1px solid var(--border)',
                fontWeight: 600,
                fontSize: '0.82rem',
                padding: '7px 14px',
                borderRadius: '10px',
                transition: 'all 0.2s ease',
              }}
            >
              {hideNumbers ? <EyeOff size={16} /> : <Eye size={16} />}
              <span>{hideNumbers ? 'Cifre oscurate' : 'Oscura cifre'}</span>
            </button>
            <button
              className="pill"
              type="button"
              onClick={() => setShowNotificationModal(true)}
              title="Centro Notifiche: ricevi avvisi su scadenze e budget (macOS)"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                cursor: 'pointer',
                background: 'linear-gradient(135deg, var(--accent-soft-strong), var(--accent-soft))',
                color: 'var(--chart-3)',
                border: '1px solid var(--chart-3)',
                fontWeight: 600,
                fontSize: '0.82rem',
                padding: '7px 14px',
                borderRadius: '10px',
                transition: 'all 0.2s ease',
              }}
            >
              <Bell size={16} />
              <span>Notifiche</span>
            </button>
            {activeSection === 'dashboard' && (
              <button className="pill pill-primary" type="button" onClick={handleImportClick} title="Importa file Excel (.xlsx), Apple Numbers (.numbers), PDF estratti conto o CSV">
                <Upload size={16} aria-hidden="true" />
                <span>Importa dati</span>
              </button>
            )}
            {activeSection === 'impostazioni' && (
              <>
                <button className="pill" type="button" onClick={handleImportUserDataJsonClick} title="Importa il file user-data.json salvato per ripristinare all'istante l'intera applicazione">
                  <Upload size={16} aria-hidden="true" />
                  <span>Importa user-data.json</span>
                </button>
                <button className="pill" type="button" onClick={handleExportUserDataJson} title="Scarica una copia completa di backup di tutti i dati registrati">
                  <Save size={16} aria-hidden="true" />
                  <span>Salva user-data.json</span>
                </button>
                <button className="pill" type="button" onClick={handleImportClick} title="Importa file Excel (.xlsx), Apple Numbers (.numbers), PDF estratti conto o CSV">
                  Importa Excel/PDF
                </button>
                <button className="pill pill-primary" type="button" onClick={handleExportExcel}>
                  Esporta Excel
                </button>
              </>
            )}
            {activeSection === 'transazioni' && (
              <>
                <button className="pill" type="button" onClick={handleImportClick} title="Importa movimenti da file Excel, Numbers, PDF bancari o CSV">
                  📥 Importa file
                </button>
                <button
                  className="pill"
                  type="button"
                  onClick={() => setShowReceiptModal(true)}
                  title="Scansiona uno scontrino: l'app riconosce esercente, data e totale e precompila la transazione"
                >
                  <ScanLine size={16} aria-hidden="true" />
                  <span>Scansiona scontrino</span>
                </button>
                <button className="pill pill-primary" type="button" onClick={startNewTransaction}>
                  Nuova transazione
                </button>
              </>
            )}
          </div>
        </header>

        <section className="status-banner" aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <span className="status-badge">Azioni</span>
          <p style={{ flex: 1, minWidth: '180px' }}>{statusMessage}</p>
          <SaveStatusIndicator status={saveState.status} at={saveState.at} version={APP_VERSION} />
        </section>

        <SaveProblemBanner
          status={saveState.status}
          message={saveState.message}
          blockKind={saveBlock?.kind}
          onRetrySave={handleRetrySave}
          onRetryLoad={window.budgetApp ? handleRetryLoadData : undefined}
          onForceResume={handleForceResumeSave}
          onOpenBackups={() => handleSectionChange('impostazioni')}
        />

        <input
          ref={importInputRef}
          className="hidden-file-input"
          type="file"
          accept=".xlsx,.xls,.xlsm,.csv,.tsv,.txt,.numbers,.pdf,application/pdf,application/vnd.apple.numbers,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
          onChange={handleImportFile}
        />
        <input
          ref={userDataJsonInputRef}
          className="hidden-file-input"
          type="file"
          accept=".json,application/json"
          onChange={handleImportUserDataJsonFile}
        />

        <ImportDataModal
          isOpen={showImportModal}
          onClose={() => setShowImportModal(false)}
          onConfirmImport={handleConfirmImportData}
          existingAccounts={uniqueAccounts}
        />
        <ReceiptScanModal
          isOpen={showReceiptModal}
          onClose={() => setShowReceiptModal(false)}
          onConfirm={handleConfirmReceipt}
          accountOptions={accountOptions}
          categoryOptions={categoryOptions}
        />
        {renderConfirmModal()}
        <UpdateModal
          isOpen={showUpdateModal}
          updateInfo={updateInfo}
          status={updateStatus}
          progress={updateProgress}
          errorMessage={updateErrorMessage}
          successMessage={updateSuccessMessage}
          onConfirmInstall={handleConfirmInstallUpdate}
          onRemindLater={handleRemindLater}
          onSkipVersion={handleSkipVersion}
          onOpenReleaseUrl={handleOpenReleaseUrl}
        />
        <NotificationModal
          isOpen={showNotificationModal}
          onClose={() => setShowNotificationModal(false)}
          theme={theme}
        />

        {/* Floating macOS-Style In-App Notification Toast Banner */}
        {activeToast && (
          <div
            style={{
              position: 'fixed',
              top: '20px',
              right: '24px',
              zIndex: 100000,
              width: '380px',
              maxWidth: 'calc(100vw - 48px)',
              background: 'var(--panel-strong)',
              backdropFilter: 'blur(16px)',
              WebkitBackdropFilter: 'blur(16px)',
              border: '1px solid var(--border-strong)',
              borderRadius: '16px',
              boxShadow: 'var(--shadow-lg), 0 0 0 1px var(--border)',
              padding: '14px 16px',
              display: 'flex',
              alignItems: 'flex-start',
              gap: '12px',
              animation: 'slideInRight 0.25s cubic-bezier(0.16, 1, 0.3, 1)',
              cursor: 'pointer',
              color: 'var(--text)',
            }}
            onClick={() => {
              setShowNotificationModal(true);
              setActiveToast(null);
            }}
            role="alert"
          >
            <div
              style={{
                width: '38px',
                height: '38px',
                borderRadius: '10px',
                background: 'linear-gradient(135deg, var(--info), var(--chart-6))',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--on-solid)',
                flexShrink: 0,
                boxShadow: '0 4px 10px var(--info-border)',
              }}
            >
              <Bell size={20} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '2px' }}>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--info)' }}>
                  Registro Budget
                </span>
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>
                  Adesso
                </span>
              </div>
              <div style={{ fontWeight: 700, fontSize: '0.88rem', lineHeight: 1.3, marginBottom: '3px', color: 'var(--text)' }}>
                {activeToast.title}
              </div>
              <div style={{ fontSize: '0.78rem', lineHeight: 1.4, color: 'var(--muted)' }}>
                {activeToast.body}
              </div>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActiveToast(null);
              }}
              aria-label="Chiudi notifica"
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--muted)',
                cursor: 'pointer',
                padding: '4px',
                borderRadius: '6px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <X size={15} />
            </button>
          </div>
        )}
        {renderActiveSection()}
      </main>
    </div>
  );
}

export default App;

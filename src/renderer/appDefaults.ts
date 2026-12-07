import { ArrowLeftRight, BarChart3, Calculator, LayoutDashboard, PieChart, Repeat, Settings, Wallet } from 'lucide-react';
import { type CashbackRule } from './components/CashbackManager';
import { type Asset, type AssetDraft, type AssetTransaction, type BudgetCategory, type BudgetCategoryDraft, type BudgetSubcategoryDraft, type SectionConfig, type SectionId, type Subscription, type Transaction, type TransactionDraft } from './types';
import { type AmortizationType } from './utils/financeSim';
import { getTodayIso } from './utils/recurringSchedule';

export const defaultCashbackRules: CashbackRule[] = [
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

export const defaultSubscriptions: Subscription[] = [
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

export const sections: SectionConfig[] = [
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

export const MOBILE_PRIMARY_SECTIONS: SectionId[] = ['dashboard', 'transazioni', 'budget', 'report'];

export const SECTION_ICONS: Record<SectionId, typeof LayoutDashboard> = {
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

export const initialBudgetCategories: BudgetCategory[] = [];

export const initialAssets: Asset[] = [];

export const initialAssetTransactions: AssetTransaction[] = [];

export const initialTransactions: Transaction[] = [];

export function createTransactionId() {
  return `tx-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

export function createEmptyMortgageDraft() {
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

export function createEmptyRenegotiationDraft() {
  return {
    date: getTodayIso(),
    newAnnualRatePercent: '',
    newRemainingYears: '',
    costs: '',
    recordCosts: true,
    notes: '',
  };
}

export function defaultDraft(): TransactionDraft {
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

export function defaultBudgetDraft(): BudgetCategoryDraft {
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

export function createBudgetSubcategoryDraft(): BudgetSubcategoryDraft {
  return {
    id: `subcat-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    name: '',
    limit: '',
    limitType: 'fixed',
    limitPercent: '',
    note: '',
  };
}

export function defaultAssetDraft(): AssetDraft {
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

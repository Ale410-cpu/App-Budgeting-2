import { type AmortizationType } from './utils/financeSim';

export type TransactionKind = 'expense' | 'income';

export type Transaction = {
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

export type TransactionDraft = {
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

export type ReimbursementStatus = 'pending' | 'partial' | 'reimbursed';

export type ReimbursementInfo = {
  totalReimbursed: number;
  remainingAmount: number;
  status: ReimbursementStatus;
  refunds: Transaction[];
};

export type TransactionBulkDraft = {
  date: string;
  category: string;
  subcategory: string;
  account: string;
  kind: TransactionKind | '';
  note: string;
};

export type BudgetSubcategory = {
  id: string;
  name: string;
  limit: number;
  limitType?: 'fixed' | 'percentage';
  limitPercent?: number;
  note: string;
};

export type BudgetCategory = {
  id: string;
  name: string;
  limit: number;
  limitType?: 'fixed' | 'percentage';
  limitPercent?: number;
  color: string;
  note: string;
  subcategories: BudgetSubcategory[];
};

export type BudgetSubcategoryDraft = {
  id: string;
  name: string;
  limit: string;
  limitType: 'fixed' | 'percentage';
  limitPercent: string;
  note: string;
};

export type BudgetCategoryDraft = {
  name: string;
  limit: string;
  limitType: 'fixed' | 'percentage';
  limitPercent: string;
  color: string;
  note: string;
  subcategories: BudgetSubcategoryDraft[];
};

export type AssetKind = string;

export type Asset = {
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

export type AssetDraft = {
  name: string;
  kind: AssetKind;
  institution: string;
  quantity: string;
  unitValue: string;
  note: string;
  ticker: string;
  etfSubtype: 'azionario' | 'obbligazionario' | '';
};

export type AssetTransactionKind = 'buy' | 'sell';

export type AssetTransaction = {
  id: string;
  assetId: string;
  date: string; // YYYY-MM-DD
  kind: AssetTransactionKind;
  quantity: number;
  unitValue: number;
  note: string;
  createdAt: number;
};

export type AssetTransactionDraft = {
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

export type PortfolioPoint = {
  label: string;
  value: number;
};

export type RecurringFrequency = 'weekly' | 'monthly' | 'custom_days';

export type RecurringTransaction = {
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

export type PAC = {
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

export type MortgageRenegotiation = {
  id: string;
  date: string; // YYYY-MM-DD data di applicazione della rinegoziazione
  newAnnualRatePercent: number;
  newRemainingYears: number;
  costs: number; // spese sostenute per la rinegoziazione
  notes: string;
  createdAt: number;
};

export type Mortgage = {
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

export type SectionId = 'dashboard' | 'transazioni' | 'budget' | 'report' | 'patrimonio' | 'attivita' | 'ricorrenti' | 'simulazioni' | 'impostazioni';

export type SectionConfig = {
  id: SectionId;
  label: string;
  title: string;
  description: string;
};

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error' | 'blocked';

/** Perché il salvataggio automatico è sospeso. */
export type SaveBlock = {
  /** `newer-schema`: file scritto da una versione più recente; `load-error`: file non leggibile; `locked`: file cifrato non ancora sbloccato. */
  kind: 'newer-schema' | 'load-error' | 'locked';
  message: string;
};

/** Movimento scaduto da registrare a mano: date da inserire e data fino a cui considerarlo gestito. */
export type ManualPostEntry = { dates: string[]; advanceTo: string };

export type PendingMovement = {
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

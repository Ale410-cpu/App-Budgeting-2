/**
 * Giroconti: un'unica operazione "da conto A a conto B" salvata come due
 * transazioni collegate dallo stesso `transferId` (uscita su A, entrata su B).
 * Le due righe si modificano e si cancellano sempre insieme.
 */

import { isTransferCategory } from './cashback';

export const TRANSFER_CATEGORY = 'Trasferimenti';
export const TRANSFER_SUBCATEGORY = 'Giroconto';

export type TransferLeg = {
  id: string;
  createdAt: number;
  date: string;
  merchant: string;
  category: string;
  subcategory: string;
  account: string;
  amount: number;
  kind: 'expense' | 'income';
  note: string;
  transferId: string;
};

export function createTransferId(): string {
  return `trf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Crea (o ricrea, riusando id esistenti) le due righe di un giroconto. */
export function buildTransferPair(input: {
  transferId: string;
  outId: string;
  inId: string;
  createdAt: number;
  date: string;
  fromAccount: string;
  toAccount: string;
  amount: number;
  description?: string;
  note?: string;
}): [TransferLeg, TransferLeg] {
  const amount = Math.abs(input.amount);
  const description = (input.description || '').trim();
  const common = {
    date: input.date,
    category: TRANSFER_CATEGORY,
    subcategory: TRANSFER_SUBCATEGORY,
    note: (input.note || '').trim(),
    transferId: input.transferId,
  };
  return [
    {
      ...common,
      id: input.outId,
      createdAt: input.createdAt,
      merchant: description || `Giroconto verso ${input.toAccount}`,
      account: input.fromAccount,
      amount: -amount,
      kind: 'expense',
    },
    {
      ...common,
      id: input.inId,
      createdAt: input.createdAt + 1,
      merchant: description || `Giroconto da ${input.fromAccount}`,
      account: input.toAccount,
      amount,
      kind: 'income',
    },
  ];
}

/** Descrizione scelta dall'utente (vuota se è quella generata in automatico). */
export function transferDescription(outLeg: { merchant: string }): string {
  return outLeg.merchant.startsWith('Giroconto verso ') ? '' : outLeg.merchant;
}

/** Le due righe di un giroconto a partire da una qualsiasi delle due. */
export function findTransferLegs<T extends { id: string; kind: 'expense' | 'income'; transferId?: string }>(
  transactions: T[],
  transactionId: string
): { out?: T; in?: T } {
  const tx = transactions.find((t) => t.id === transactionId);
  if (!tx?.transferId) return {};
  const legs = transactions.filter((t) => t.transferId === tx.transferId);
  return { out: legs.find((t) => t.kind === 'expense'), in: legs.find((t) => t.kind === 'income') };
}

/** Aggiunge agli id indicati le righe gemelle dei giroconti, così si eliminano insieme. */
export function expandWithTransferLegs<T extends { id: string; transferId?: string }>(
  transactions: T[],
  ids: string[]
): string[] {
  const idSet = new Set(ids);
  const transferIds = new Set(
    transactions.filter((t) => idSet.has(t.id) && t.transferId).map((t) => t.transferId as string)
  );
  if (transferIds.size === 0) return ids;
  transactions.forEach((t) => {
    if (t.transferId && transferIds.has(t.transferId)) idSet.add(t.id);
  });
  return Array.from(idSet);
}

/** Vero se la riga è un giroconto: collegata (`transferId`) o con categoria di trasferimento. */
export function isTransferTransaction(tx: { transferId?: string; category?: string; subcategory?: string }): boolean {
  return Boolean(tx.transferId) || isTransferCategory(tx.category, tx.subcategory);
}

export type TransactionSummary = {
  totalIncome: number;
  totalExpense: number;
  netTotal: number;
  incomeCount: number;
  expenseCount: number;
  /** Giroconti, tenuti fuori da entrate, uscite e saldo netto. */
  transferIn: number;
  transferOut: number;
  transferCount: number;
  totalCount: number;
  /** Media su entrate e uscite reali (giroconti esclusi). */
  avgTransaction: number;
};

/**
 * Riepiloga un elenco di movimenti tenendo i giroconti a parte: spostare soldi
 * tra i propri conti non è né un'entrata né una spesa.
 */
export function summarizeTransactions(
  list: ReadonlyArray<{ amount: number; kind: string; transferId?: string; category?: string; subcategory?: string }>
): TransactionSummary {
  let totalIncome = 0;
  let totalExpense = 0;
  let incomeCount = 0;
  let expenseCount = 0;
  let transferIn = 0;
  let transferOut = 0;
  let transferCount = 0;

  list.forEach((tx) => {
    const value = Math.abs(tx.amount);
    const isIncome = tx.kind === 'income' || tx.amount > 0;
    if (isTransferTransaction(tx)) {
      transferCount++;
      if (isIncome) transferIn += value;
      else transferOut += value;
      return;
    }
    if (isIncome) {
      totalIncome += value;
      incomeCount++;
    } else {
      totalExpense += value;
      expenseCount++;
    }
  });

  const realCount = incomeCount + expenseCount;
  return {
    totalIncome,
    totalExpense,
    netTotal: totalIncome - totalExpense,
    incomeCount,
    expenseCount,
    transferIn,
    transferOut,
    transferCount,
    totalCount: list.length,
    avgTransaction: realCount > 0 ? (totalIncome + totalExpense) / realCount : 0,
  };
}

/**
 * Saldi dei conti mostrati nel report, separati dalla UI per poterli testare.
 *
 * Liquidità = capitale iniziale + entrate - uscite dalla data di apertura in poi
 * (tutto lo storico, indipendente dal periodo del report).
 * Asset = quantità attuale × prezzo di mercato (o valore unitario se manca il prezzo).
 *
 * Le somme degli importi passano dai centesimi interi (vedi `money.ts`).
 */

import { fromCents, roundMoney, sumMoneyBy, toCents } from './money';

export type BalanceTransaction = {
  date: string;
  account?: string;
  amount: number;
  kind: 'expense' | 'income';
};

export type BalanceAsset = {
  id: string;
  institution: string;
  quantity: number;
  unitValue: number;
  ticker?: string;
};

export type BalanceAssetTransaction = {
  assetId: string;
  kind: 'buy' | 'sell';
  quantity: number;
};

export type AccountBalance = {
  name: string;
  initialCapital: number;
  rangeIncomes: number;
  rangeExpenses: number;
  liquidity: number;
  assetsValue: number;
  totalBalance: number;
};

/** Quantità attuale di un asset: dai movimenti se ce ne sono, altrimenti la quantità salvata. */
export function currentAssetQuantity(asset: BalanceAsset, assetTransactions: BalanceAssetTransaction[]): number {
  const txs = assetTransactions.filter((tx) => tx.assetId === asset.id);
  if (txs.length === 0) return asset.quantity;
  return txs.reduce((s, tx) => (tx.kind === 'buy' ? s + tx.quantity : s - tx.quantity), 0);
}

export function computeAccountBalances(input: {
  accountNames: string[];
  initialCapitals: Record<string, number>;
  transactions: BalanceTransaction[];
  assets: BalanceAsset[];
  assetTransactions: BalanceAssetTransaction[];
  tickerPrices: Record<string, { price?: number } | undefined>;
  openingDate: string;
}): AccountBalance[] {
  const { accountNames, initialCapitals, transactions, assets, assetTransactions, tickerPrices, openingDate } = input;
  return accountNames.map((accountName) => {
    const initialCapital = initialCapitals[accountName] || 0;

    const activeTxs = transactions.filter((tx) => tx.account === accountName && tx.date >= openingDate);
    const rangeIncomes = sumMoneyBy(activeTxs.filter((tx) => tx.kind === 'income'), (tx) => tx.amount);
    const rangeExpenses = sumMoneyBy(activeTxs.filter((tx) => tx.kind === 'expense'), (tx) => Math.abs(tx.amount));
    const liquidity = fromCents(toCents(initialCapital) + toCents(rangeIncomes) - toCents(rangeExpenses));

    const key = accountName.trim().toLowerCase();
    const assetsValue = assets
      .filter((asset) => asset.institution.trim().toLowerCase() === key)
      .reduce((sum, asset) => {
        const quote = asset.ticker ? tickerPrices[asset.ticker.toUpperCase()] : undefined;
        const price = quote && typeof quote.price === 'number' ? quote.price : asset.unitValue;
        return sum + currentAssetQuantity(asset, assetTransactions) * price;
      }, 0);

    return {
      name: accountName,
      initialCapital,
      rangeIncomes,
      rangeExpenses,
      liquidity,
      assetsValue,
      totalBalance: roundMoney(liquidity + assetsValue),
    };
  });
}

/**
 * Liquidità di un conto a una data (inclusa): serve per confrontarla con il
 * saldo reale mostrato dalla banca, che non conosce i movimenti futuri.
 */
export function liquidityAt(input: {
  accountName: string;
  initialCapital: number;
  transactions: BalanceTransaction[];
  openingDate: string;
  date: string;
}): number {
  const { accountName, initialCapital, transactions, openingDate, date } = input;
  const cents = transactions
    .filter((tx) => tx.account === accountName && tx.date >= openingDate && tx.date <= date)
    .reduce((sum, tx) => (tx.kind === 'income' ? sum + toCents(tx.amount) : sum - toCents(Math.abs(tx.amount))), toCents(initialCapital));
  return fromCents(cents);
}

export type ReconciliationAdjustment = {
  /** Saldo reale − saldo calcolato, arrotondato al centesimo. */
  difference: number;
  /** null se i due saldi coincidono. */
  kind: 'income' | 'expense' | null;
  /** Importo (positivo) della transazione di rettifica. */
  amount: number;
};

/** Rettifica necessaria per allineare il saldo calcolato a quello reale. */
export function reconciliationAdjustment(computed: number, real: number): ReconciliationAdjustment {
  const difference = fromCents(toCents(real) - toCents(computed));
  if (difference === 0) return { difference: 0, kind: null, amount: 0 };
  return { difference, kind: difference > 0 ? 'income' : 'expense', amount: Math.abs(difference) };
}

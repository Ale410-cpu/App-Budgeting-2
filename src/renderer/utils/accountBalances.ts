/**
 * Saldi dei conti mostrati nel report, separati dalla UI per poterli testare.
 *
 * Liquidità = capitale iniziale + entrate - uscite dalla data di apertura in poi
 * (tutto lo storico, indipendente dal periodo del report).
 * Asset = quantità attuale × prezzo di mercato (o valore unitario se manca il prezzo).
 */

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
    const rangeIncomes = activeTxs.filter((tx) => tx.kind === 'income').reduce((sum, tx) => sum + tx.amount, 0);
    const rangeExpenses = activeTxs.filter((tx) => tx.kind === 'expense').reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
    const liquidity = initialCapital + rangeIncomes - rangeExpenses;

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
      totalBalance: liquidity + assetsValue,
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
  return transactions
    .filter((tx) => tx.account === accountName && tx.date >= openingDate && tx.date <= date)
    .reduce((sum, tx) => (tx.kind === 'income' ? sum + tx.amount : sum - Math.abs(tx.amount)), initialCapital);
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
  const difference = Math.round((real - computed) * 100) / 100;
  if (difference === 0) return { difference: 0, kind: null, amount: 0 };
  return { difference, kind: difference > 0 ? 'income' : 'expense', amount: Math.abs(difference) };
}

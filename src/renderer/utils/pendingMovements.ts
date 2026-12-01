/**
 * Movimenti programmati (ricorrenti, PAC, rate mutuo) arrivati a scadenza ma
 * non registrati in automatico. Per non proporre doppioni si scartano le date
 * per cui esiste già una transazione equivalente inserita a mano.
 */

export type MatchableTransaction = {
  date: string;
  account?: string;
  amount: number;
  kind: 'expense' | 'income';
};

function dayDiff(a: string, b: string): number {
  const ta = Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10));
  const tb = Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10));
  return Math.abs(ta - tb) / 86400000;
}

/**
 * Vero se c'è già una transazione con stesso conto, tipo e importo (±1 cent)
 * entro `toleranceDays` giorni dalla data prevista.
 */
export function hasMatchingTransaction(
  transactions: MatchableTransaction[],
  expected: { date: string; account: string; amount: number; kind: 'expense' | 'income' },
  toleranceDays = 5
): boolean {
  const account = expected.account.trim().toLowerCase();
  const amount = Math.abs(expected.amount);
  return transactions.some(
    (tx) =>
      tx.kind === expected.kind &&
      (tx.account || '').trim().toLowerCase() === account &&
      Math.abs(Math.abs(tx.amount) - amount) < 0.011 &&
      dayDiff(tx.date, expected.date) <= toleranceDays
  );
}

/** Date scadute ancora da registrare, senza quelle già presenti nel registro. */
export function unmatchedDueDates(
  dueDates: string[],
  transactions: MatchableTransaction[],
  template: { account: string; amount: number; kind: 'expense' | 'income' }
): string[] {
  return dueDates.filter((date) => !hasMatchingTransaction(transactions, { ...template, date }));
}

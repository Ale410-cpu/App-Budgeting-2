/**
 * Controllo dati: cerca nei dati reali le situazioni in cui i numeri
 * probabilmente non tornano. Non modifica niente: produce solo un elenco di
 * segnalazioni, ognuna con un id stabile (per ignorarla o per non notificarla
 * due volte) e un collegamento a cosa guardare.
 */

import { accountKey } from './accounts';

export type HealthIssueKind =
  | 'before-opening'
  | 'negative-asset'
  | 'duplicate'
  | 'mortgage-unposted'
  | 'cashback-twice'
  | 'negative-liquidity';

export type HealthIssueLink =
  | { type: 'transactions'; ids: string[] }
  | { type: 'account'; name: string }
  | { type: 'assets' }
  | { type: 'mortgages' };

export type HealthIssue = {
  /** Cambia se cambiano le transazioni coinvolte, così un problema nuovo riemerge. */
  id: string;
  kind: HealthIssueKind;
  title: string;
  detail: string;
  link: HealthIssueLink;
};

export type HealthTransaction = {
  id: string;
  date: string;
  merchant: string;
  account: string;
  amount: number;
  kind: 'expense' | 'income';
  subcategory?: string;
};

export type HealthInput = {
  openingDate: string;
  transactions: HealthTransaction[];
  assets: Array<{ id: string; name: string }>;
  assetTransactions: Array<{ assetId: string; date: string; kind: 'buy' | 'sell'; quantity: number; createdAt?: number }>;
  /** Rate già scadute e non registrate, per ogni mutuo attivo. */
  mortgages: Array<{ id: string; name: string; unpostedDates: string[] }>;
  accounts: Array<{ name: string; liquidity: number; type?: string; archived?: boolean }>;
  formatEuro?: (value: number) => string;
  formatDate?: (iso: string) => string;
};

const EPSILON = 0.005;
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

/** 2026-03-05 -> 05/03/2026 */
const plainDate = (iso: string) => iso.split('-').reverse().join('/');

/** Hash breve e stabile (FNV-1a) per comporre id leggibili anche con molti elementi. */
function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function idsKey(ids: string[]): string {
  return shortHash([...ids].sort().join('|'));
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function runDataHealthChecks(input: HealthInput): HealthIssue[] {
  const euro = input.formatEuro || ((v: number) => `${v.toFixed(2)} €`);
  const date = input.formatDate || plainDate;
  const issues: HealthIssue[] = [];

  // 1. Transazioni prima della data di apertura: i saldi dei conti le ignorano.
  const beforeOpening = input.transactions.filter((tx) => tx.date && tx.date < input.openingDate);
  if (beforeOpening.length > 0) {
    const ids = beforeOpening.map((tx) => tx.id);
    issues.push({
      id: `before-opening:${idsKey(ids)}`,
      kind: 'before-opening',
      title: `${plural(beforeOpening.length, 'transazione', 'transazioni')} prima della data di apertura`,
      detail: `Sono datate prima del ${date(input.openingDate)} e non vengono contate nella liquidità dei conti. Sposta la data di apertura o correggi le date.`,
      link: { type: 'transactions', ids },
    });
  }

  // 2. Asset che vanno in negativo: vendute più quote di quelle comprate.
  for (const asset of input.assets) {
    const txs = input.assetTransactions
      .filter((tx) => tx.assetId === asset.id)
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0));
    if (txs.length === 0) continue;
    let qty = 0;
    let firstNegativeDate: string | null = null;
    let minQty = 0;
    for (const tx of txs) {
      qty += tx.kind === 'buy' ? tx.quantity : -tx.quantity;
      if (qty < -1e-6) {
        if (!firstNegativeDate) firstNegativeDate = tx.date;
        minQty = Math.min(minQty, qty);
      }
    }
    if (firstNegativeDate) {
      issues.push({
        id: `negative-asset:${asset.id}`,
        kind: 'negative-asset',
        title: `${asset.name}: vendute più quote di quelle comprate`,
        detail: `Dal ${date(firstNegativeDate)} la quantità scende fino a ${Number(minQty.toFixed(6))}. Manca probabilmente un acquisto, o una vendita è stata registrata due volte.`,
        link: { type: 'assets' },
      });
    }
  }

  // 3. Possibili doppioni: stessa data, importo, conto, esercente e tipo.
  const groups = new Map<string, HealthTransaction[]>();
  for (const tx of input.transactions) {
    const key = [
      tx.date,
      tx.kind,
      Math.round(Math.abs(tx.amount) * 100),
      accountKey(tx.account),
      tx.merchant.trim().toLowerCase(),
    ].join('|');
    const list = groups.get(key);
    if (list) list.push(tx);
    else groups.set(key, [tx]);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const first = list[0];
    const ids = list.map((tx) => tx.id);
    issues.push({
      id: `duplicate:${idsKey(ids)}`,
      kind: 'duplicate',
      title: `Possibile doppione: ${first.merchant || 'senza descrizione'}`,
      detail: `${list.length} movimenti identici da ${euro(Math.abs(first.amount))} il ${date(first.date)} su "${first.account}".`,
      link: { type: 'transactions', ids },
    });
  }

  // 4. Rate del mutuo scadute ma non registrate.
  for (const m of input.mortgages) {
    if (m.unpostedDates.length === 0) continue;
    const dates = m.unpostedDates.slice().sort();
    issues.push({
      id: `mortgage-unposted:${m.id}:${dates[dates.length - 1]}`,
      kind: 'mortgage-unposted',
      title: `Mutuo "${m.name}": ${dates.length === 1 ? '1 rata scaduta non registrata' : `${dates.length} rate scadute non registrate`}`,
      detail:
        dates.length === 1
          ? `La rata del ${date(dates[0])} non è tra le transazioni.`
          : `Rate dal ${date(dates[0])} al ${date(dates[dates.length - 1])} non ancora tra le transazioni. Attiva l'inserimento automatico o registrale a mano.`,
      link: { type: 'mortgages' },
    });
  }

  // 5. Cashback accreditato più volte nello stesso mese per la stessa regola.
  const cashbackGroups = new Map<string, HealthTransaction[]>();
  for (const tx of input.transactions) {
    if (tx.kind !== 'income' || (tx.subcategory || '').trim().toLowerCase() !== 'cashback') continue;
    const match = /^cashback(?: maturato)?:\s*(.+)$/i.exec(tx.merchant.trim());
    if (!match) continue;
    const key = `${match[1].trim().toLowerCase()}|${tx.date.slice(0, 7)}`;
    const list = cashbackGroups.get(key);
    if (list) list.push(tx);
    else cashbackGroups.set(key, [tx]);
  }
  for (const [key, list] of cashbackGroups) {
    if (list.length < 2) continue;
    const ruleName = /^cashback(?: maturato)?:\s*(.+)$/i.exec(list[0].merchant.trim())![1].trim();
    const month = key.split('|')[1];
    const ids = list.map((tx) => tx.id);
    const total = list.reduce((s, tx) => s + Math.abs(tx.amount), 0);
    issues.push({
      id: `cashback-twice:${idsKey(ids)}`,
      kind: 'cashback-twice',
      title: `Cashback "${ruleName}" accreditato ${list.length} volte nello stesso mese`,
      detail: `${list.length} accrediti a ${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)} per un totale di ${euro(total)}. Di solito la regola ne prevede uno al mese.`,
      link: { type: 'transactions', ids },
    });
  }

  // 6. Liquidità negativa su conti che non sono carte di credito.
  for (const acc of input.accounts) {
    if (acc.archived || acc.type === 'carta') continue;
    if (acc.liquidity >= -EPSILON) continue;
    issues.push({
      id: `negative-liquidity:${accountKey(acc.name)}`,
      kind: 'negative-liquidity',
      title: `"${acc.name}" ha liquidità negativa`,
      detail: `Il saldo calcolato è ${euro(acc.liquidity)}. Controlla il capitale iniziale del conto o se manca qualche entrata. Se è una carta di credito, cambia il tipo del conto in "Carta".`,
      link: { type: 'account', name: acc.name },
    });
  }

  return issues;
}

/** Segnalazioni ancora da notificare: né ignorate né già notificate. */
export function issuesToNotify(issues: HealthIssue[], ignored: Set<string>, notified: Set<string>): HealthIssue[] {
  return issues.filter((issue) => !ignored.has(issue.id) && !notified.has(issue.id));
}

/**
 * Registro dei conti.
 *
 * Transazioni, ricorrenti, PAC, mutui, abbonamenti e regole cashback
 * continuano a salvare il *nome* del conto (cosi' il file dati resta
 * compatibile con le versioni precedenti, con l'export Excel e con l'import).
 * Il registro e' pero' l'unica fonte di verita': ogni riferimento viene
 * ricondotto al nome canonico del conto ignorando maiuscole e spazi, e
 * rinomine e unioni vengono propagate a tutti i riferimenti.
 */

export type AccountType = 'corrente' | 'risparmio' | 'carta' | 'investimenti' | 'contanti' | 'altro';

export type Account = {
  id: string;
  name: string;
  type: AccountType;
  initialCapital: number;
  archived?: boolean;
  createdAt: number;
  /** Ultima riconciliazione con il saldo reale (YYYY-MM-DD) e saldo confermato quel giorno. */
  lastReconciledDate?: string;
  lastReconciledBalance?: number;
};

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  corrente: 'Conto corrente',
  risparmio: 'Conto deposito / risparmio',
  carta: 'Carta',
  investimenti: 'Broker / investimenti',
  contanti: 'Contanti',
  altro: 'Altro',
};

const ACCOUNT_TYPES = Object.keys(ACCOUNT_TYPE_LABELS) as AccountType[];

/** Chiave di confronto: senza differenze di maiuscole e di spazi. */
export function accountKey(name: string | undefined | null): string {
  return (name || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('it');
}

/** Nome pulito da mostrare e salvare (spazi superflui rimossi). */
export function cleanAccountName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

export function createAccountId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `acc-${crypto.randomUUID()}`;
  }
  return `acc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Tipo proposto in base al nome, solo come punto di partenza modificabile. */
export function guessAccountType(name: string): AccountType {
  const key = accountKey(name);
  if (/contant|cash|portafoglio/.test(key)) return 'contanti';
  if (/carta|card|amex|american express|paypal|satispay/.test(key)) return 'carta';
  if (/trade republic|directa|degiro|fineco|scalable|broker|etoro|crypto|binance|coinbase/.test(key)) return 'investimenti';
  if (/deposito|risparmio|savings/.test(key)) return 'risparmio';
  return 'corrente';
}

/** Converte un valore letto da file/localStorage in un registro valido (scarta voci rotte e doppioni). */
export function sanitizeAccounts(raw: unknown): Account[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: Account[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<Account>;
    const name = typeof candidate.name === 'string' ? cleanAccountName(candidate.name) : '';
    const key = accountKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push({
      id: typeof candidate.id === 'string' && candidate.id ? candidate.id : createAccountId(),
      name,
      type: ACCOUNT_TYPES.includes(candidate.type as AccountType) ? (candidate.type as AccountType) : guessAccountType(name),
      initialCapital: typeof candidate.initialCapital === 'number' && Number.isFinite(candidate.initialCapital) ? candidate.initialCapital : 0,
      archived: Boolean(candidate.archived),
      createdAt: typeof candidate.createdAt === 'number' ? candidate.createdAt : Date.now(),
      ...(typeof candidate.lastReconciledDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(candidate.lastReconciledDate)
        ? {
            lastReconciledDate: candidate.lastReconciledDate,
            lastReconciledBalance:
              typeof candidate.lastReconciledBalance === 'number' && Number.isFinite(candidate.lastReconciledBalance)
                ? candidate.lastReconciledBalance
                : undefined,
          }
        : {}),
    });
  }
  return result;
}

/**
 * Aggiunge al registro i conti citati in `references` che ancora non esistono.
 * Per ogni conto nuovo usa la grafia piu' frequente. Ritorna lo stesso array
 * se non c'e' niente da aggiungere.
 */
export function registerMissingAccounts(
  accounts: Account[],
  references: Array<string | undefined | null>,
  initialCapitalForFirstNew = 0
): Account[] {
  const known = new Set(accounts.map((account) => accountKey(account.name)));
  const spellings = new Map<string, Map<string, number>>();
  for (const ref of references) {
    const key = accountKey(ref);
    if (!key || known.has(key)) continue;
    const name = cleanAccountName(ref as string);
    const counts = spellings.get(key) || new Map<string, number>();
    counts.set(name, (counts.get(name) || 0) + 1);
    spellings.set(key, counts);
  }
  if (spellings.size === 0) return accounts;

  const now = Date.now();
  const added: Account[] = Array.from(spellings.values())
    // a parità di frequenza vince la prima grafia incontrata (l'ordinamento è stabile)
    .map((counts) => [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0])
    .sort((a, b) => a.localeCompare(b, 'it', { sensitivity: 'base' }))
    .map((name, index) => ({
      id: createAccountId(),
      name,
      type: guessAccountType(name),
      initialCapital: index === 0 ? initialCapitalForFirstNew : 0,
      archived: false,
      createdAt: now,
    }));
  return [...accounts, ...added];
}

/**
 * Applica una mappa "nome -> capitale iniziale" (formato delle versioni
 * precedenti) al registro: aggiorna i conti esistenti e crea quelli mancanti.
 */
export function applyLegacyInitialCapitals(accounts: Account[], capitals: Record<string, unknown>): Account[] {
  let next = [...accounts];
  for (const [rawName, rawValue] of Object.entries(capitals || {})) {
    const value = typeof rawValue === 'number' && Number.isFinite(rawValue) ? rawValue : 0;
    const key = accountKey(rawName);
    if (!key) continue;
    const index = next.findIndex((account) => accountKey(account.name) === key);
    if (index >= 0) {
      if (next[index].initialCapital !== value) {
        next[index] = { ...next[index], initialCapital: value };
      }
    } else {
      const name = cleanAccountName(rawName);
      next = [...next, { id: createAccountId(), name, type: guessAccountType(name), initialCapital: value, archived: false, createdAt: Date.now() }];
    }
  }
  return next;
}

/** Mappa chiave -> nome canonico, per riscrivere i riferimenti. */
export function canonicalNameMap(accounts: Account[]): Map<string, string> {
  return new Map(accounts.map((account) => [accountKey(account.name), account.name]));
}

/**
 * Riscrive il campo conto di ogni elemento al nome canonico.
 * Ritorna lo stesso array (stesso riferimento) se nulla cambia, cosi' React
 * non rilancia salvataggi inutili.
 */
export function normalizeAccountField<T>(
  items: T[],
  getName: (item: T) => string | undefined,
  setName: (item: T, name: string) => T,
  canonical: Map<string, string>
): T[] {
  let changed = false;
  const next = items.map((item) => {
    const current = getName(item);
    if (!current) return item;
    const target = canonical.get(accountKey(current));
    if (!target || target === current) return item;
    changed = true;
    return setName(item, target);
  });
  return changed ? next : items;
}

/** Sostituisce un conto con un altro in tutti i riferimenti (per rinomine e unioni). */
export function replaceAccountField<T>(
  items: T[],
  getName: (item: T) => string | undefined,
  setName: (item: T, name: string) => T,
  fromName: string,
  toName: string
): T[] {
  const fromKey = accountKey(fromName);
  let changed = false;
  const next = items.map((item) => {
    if (accountKey(getName(item)) !== fromKey) return item;
    changed = true;
    return setName(item, toName);
  });
  return changed ? next : items;
}

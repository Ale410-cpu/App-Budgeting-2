/**
 * Versione dello schema del file dati e migrazioni.
 *
 * Ogni file `user-data.json` scritto dall'app contiene `schemaVersion`. Quando
 * l'app legge un file (all'avvio, da iCloud Drive, da un backup o da un
 * import), lo porta alla versione corrente passando da `migrateUserData`, che
 * applica in ordine i passaggi v0 → v1 → … . Così i campi aggiunti nelle
 * versioni nuove non dipendono da controlli sparsi nel codice.
 *
 * Per cambiare lo schema:
 *   1. incrementa `CURRENT_SCHEMA_VERSION`;
 *   2. aggiungi a `MIGRATIONS` la funzione che porta i dati dalla versione
 *      precedente alla nuova (pura: non modifica l'input);
 *   3. aggiungi un test in `tests/dataSchema.test.ts`.
 *
 * Un file con versione *più alta* di quella dell'app è stato scritto da una
 * versione più recente (per esempio sull'altro dispositivo): non viene
 * toccato, e l'app sospende il salvataggio automatico per non cancellare i
 * campi che non conosce.
 */

import { roundMoney } from './money';

export const CURRENT_SCHEMA_VERSION = 1;

export type UserDataPayload = Record<string, unknown>;

export type MigrationResult = {
  data: UserDataPayload;
  /** Versione letta dal file (0 se il file non la indicava). */
  fromVersion: number;
  /** Versione dei dati restituiti. */
  toVersion: number;
  /** Descrizione leggibile delle correzioni applicate. */
  changes: string[];
  /** Il file è stato scritto da una versione dell'app più recente. */
  newerThanApp: boolean;
};

type Migration = (data: UserDataPayload, changes: string[]) => UserDataPayload;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Versione dichiarata dal file (0 per i file scritti prima del versioning). */
export function readSchemaVersion(data: unknown): number {
  if (!isRecord(data)) return 0;
  const raw = data.schemaVersion;
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : 0;
}

/** Converte un valore in importo arrotondato al centesimo (null se non numerico). */
function coerceAmount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return roundMoney(value);
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.replace(',', '.'));
    if (Number.isFinite(parsed)) return roundMoney(parsed);
  }
  return null;
}

let generatedIdCounter = 0;
function generateId(prefix: string): string {
  generatedIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${generatedIdCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Arrotonda al centesimo il campo `field` di ogni elemento di una lista. */
function roundListAmounts(list: unknown, field: string): { list: unknown; fixed: number } {
  if (!Array.isArray(list)) return { list, fixed: 0 };
  let fixed = 0;
  const next = list.map((item) => {
    if (!isRecord(item)) return item;
    const amount = coerceAmount(item[field]);
    if (amount === null || amount === item[field]) return item;
    fixed += 1;
    return { ...item, [field]: amount };
  });
  return { list: next, fixed };
}

/**
 * v0 → v1: normalizza le transazioni e arrotonda gli importi al centesimo.
 *
 * Non elimina mai dati dell'utente: scarta solo le voci che non sono oggetti
 * (per esempio `null` finiti nella lista per un bug) e completa i campi
 * mancanti con valori neutri.
 */
function migrateV0toV1(data: UserDataPayload, changes: string[]): UserDataPayload {
  const next: UserDataPayload = { ...data };

  if (Array.isArray(data.transactions)) {
    let dropped = 0;
    let missingIds = 0;
    let fixedAmounts = 0;
    let fixedSigns = 0;
    const seenIds = new Set<string>();

    const transactions = data.transactions
      .filter((tx) => {
        if (isRecord(tx)) return true;
        dropped += 1;
        return false;
      })
      .map((raw) => {
        const tx = { ...(raw as Record<string, unknown>) };

        if (typeof tx.id !== 'string' || !tx.id.trim() || seenIds.has(tx.id)) {
          tx.id = generateId('tx');
          missingIds += 1;
        }
        seenIds.add(tx.id as string);

        tx.kind = tx.kind === 'income' || tx.kind === 'expense'
          ? tx.kind
          : typeof tx.amount === 'number' && tx.amount > 0 ? 'income' : 'expense';

        let normalized = coerceAmount(tx.amount) ?? 0;
        // Convenzione dell'app: le uscite si salvano negative (vedi la stessa
        // correzione in App.tsx). Il segno delle entrate non si tocca.
        if (tx.kind === 'expense' && normalized > 0) {
          normalized = -normalized;
          fixedSigns += 1;
        }
        if (normalized !== tx.amount) fixedAmounts += 1;
        tx.amount = normalized;

        for (const field of ['date', 'merchant', 'category', 'subcategory', 'account', 'note']) {
          if (typeof tx[field] !== 'string') tx[field] = '';
        }
        if (typeof tx.createdAt !== 'number' || !Number.isFinite(tx.createdAt)) {
          const parsedDate = typeof tx.date === 'string' ? Date.parse(tx.date) : NaN;
          tx.createdAt = Number.isFinite(parsedDate) ? parsedDate : 0;
        }
        tx.needsReimbursement = Boolean(tx.needsReimbursement);
        if (typeof tx.reimbursesTransactionId !== 'string') delete tx.reimbursesTransactionId;
        if (typeof tx.transferId !== 'string') delete tx.transferId;
        return tx;
      });

    next.transactions = transactions;
    if (dropped) changes.push(`${dropped} voci non valide rimosse dalle transazioni`);
    if (missingIds) changes.push(`${missingIds} transazioni senza identificativo univoco corrette`);
    if (fixedAmounts) changes.push(`${fixedAmounts} importi arrotondati al centesimo o corretti`);
    if (fixedSigns) changes.push(`${fixedSigns} segni di importo allineati al tipo (entrata/uscita)`);
  }

  for (const [key, field, label] of [
    ['recurringTransactions', 'amount', 'ricorrenti'],
    ['pianiAccumulo', 'amount', 'PAC'],
    ['subscriptions', 'amount', 'abbonamenti'],
  ] as const) {
    const { list, fixed } = roundListAmounts(data[key], field);
    if (fixed) {
      next[key] = list;
      changes.push(`${fixed} importi di ${label} arrotondati al centesimo`);
    }
  }

  if (typeof data.openingCash === 'number') {
    const rounded = roundMoney(data.openingCash);
    if (rounded !== data.openingCash) {
      next.openingCash = rounded;
      changes.push('liquidità iniziale arrotondata al centesimo');
    }
  }

  return next;
}

/** MIGRATIONS[n] porta i dati dalla versione n alla versione n + 1. */
const MIGRATIONS: Migration[] = [migrateV0toV1];

if (MIGRATIONS.length !== CURRENT_SCHEMA_VERSION) {
  throw new Error('dataSchema: ogni versione dello schema deve avere la sua migrazione.');
}

/** Porta un payload letto da file alla versione corrente dello schema. */
export function migrateUserData(raw: unknown): MigrationResult {
  if (!isRecord(raw)) {
    return { data: {}, fromVersion: 0, toVersion: 0, changes: [], newerThanApp: false };
  }

  const fromVersion = readSchemaVersion(raw);
  if (fromVersion > CURRENT_SCHEMA_VERSION) {
    return { data: raw, fromVersion, toVersion: fromVersion, changes: [], newerThanApp: true };
  }

  const changes: string[] = [];
  let data: UserDataPayload = raw;
  for (let version = fromVersion; version < CURRENT_SCHEMA_VERSION; version += 1) {
    data = MIGRATIONS[version](data, changes);
  }
  if (data !== raw || data.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    data = { ...data, schemaVersion: CURRENT_SCHEMA_VERSION };
  }

  return { data, fromVersion, toVersion: CURRENT_SCHEMA_VERSION, changes, newerThanApp: false };
}

/** Il payload contiene dati dell'utente (e non solo impostazioni)? */
export function payloadHasUserData(data: unknown): boolean {
  if (!isRecord(data)) return false;
  return ['transactions', 'assets', 'recurringTransactions', 'pianiAccumulo', 'mortgages', 'subscriptions'].some(
    (key) => Array.isArray(data[key]) && (data[key] as unknown[]).length > 0
  );
}

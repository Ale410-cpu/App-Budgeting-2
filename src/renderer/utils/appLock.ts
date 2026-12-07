/**
 * Blocco dell'app con una password.
 *
 * Il file `user-data.json` resta sempre in chiaro: la password impedisce solo
 * all'app di mostrare i dati finché non la si inserisce. Se la si dimentica i
 * dati non si perdono: basta togliere il campo `appLock` dal file (o aprirlo
 * con un editor di testo) per tornare ad accedere.
 *
 * Nel file si salva solo un verificatore della password, mai la password:
 * PBKDF2-SHA256 con sale casuale di 16 byte e 600.000 iterazioni, così chi
 * legge il file non ricava facilmente una password magari usata altrove.
 * Il verificatore sta nel file dati, quindi il blocco segue il file su Mac e
 * iPhone tramite iCloud Drive.
 */

export const APP_LOCK_VERSION = 1;
export const APP_LOCK_ITERATIONS = 600_000;
export const MIN_PASSWORD_LENGTH = 8;

export type AppLockConfig = {
  version: number;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  /** Sale, in base64. */
  salt: string;
  /** Verificatore della password (32 byte), in base64. */
  verifier: string;
  createdAt: string;
};

/** WebCrypto è disponibile solo in un contesto sicuro (file://, https, schema dell'app iOS). */
export function isAppLockSupported(): boolean {
  return typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.subtle?.importKey === 'function';
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveVerifier(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password.normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, baseKey, 256);
  return new Uint8Array(bits);
}

/** Crea il verificatore per una nuova password. */
export async function createAppLock(password: string, iterations: number = APP_LOCK_ITERATIONS): Promise<AppLockConfig> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const verifier = await deriveVerifier(password, salt, iterations);
  return {
    version: APP_LOCK_VERSION,
    kdf: 'PBKDF2-SHA256',
    iterations,
    salt: toBase64(salt),
    verifier: toBase64(verifier),
    createdAt: new Date().toISOString(),
  };
}

/** La password è quella del blocco? */
export async function verifyAppLockPassword(config: AppLockConfig, password: string): Promise<boolean> {
  if (!password) return false;
  let expected: Uint8Array;
  try {
    expected = fromBase64(config.verifier);
  } catch {
    return false;
  }
  const actual = await deriveVerifier(password, fromBase64(config.salt), config.iterations);
  if (actual.length !== expected.length) return false;
  // Confronto a tempo costante.
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

/**
 * Legge il campo `appLock` del file dati. Un valore mancante o non valido
 * vale "nessun blocco": il blocco non deve mai rendere i dati inaccessibili.
 */
export function parseAppLock(value: unknown): AppLockConfig | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.kdf !== 'PBKDF2-SHA256') return null;
  if (typeof v.salt !== 'string' || typeof v.verifier !== 'string') return null;
  const iterations = Number(v.iterations);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10_000_000) return null;
  try {
    if (fromBase64(v.salt).length < 8 || fromBase64(v.verifier).length !== 32) return null;
  } catch {
    return null;
  }
  return {
    version: typeof v.version === 'number' ? v.version : APP_LOCK_VERSION,
    kdf: 'PBKDF2-SHA256',
    iterations,
    salt: v.salt,
    verifier: v.verifier,
    createdAt: typeof v.createdAt === 'string' ? v.createdAt : '',
  };
}

/** Motivo per cui una nuova password non va bene, oppure null. */
export function validateNewPassword(password: string, confirmation: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `La password deve avere almeno ${MIN_PASSWORD_LENGTH} caratteri.`;
  }
  if (password !== confirmation) return 'Le due password non coincidono.';
  return null;
}

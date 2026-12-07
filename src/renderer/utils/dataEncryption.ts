/**
 * Lettura dei file dati cifrati dalle versioni precedenti dell'app.
 *
 * L'app non cifra più il file: ora lo lascia in chiaro e lo protegge con un
 * blocco a password (vedi appLock.ts), così una password persa non fa perdere
 * i dati. Questo modulo resta per aprire i file e i backup cifrati prima del
 * cambio: dopo l'apertura vengono salvati di nuovo in chiaro.
 *
 * Schema delle versioni precedenti:
 * Il file `user-data.json` cifrato resta un JSON valido (una "busta"), così
 * le copie di riserva, i backup automatici, la quarantena dei file illeggibili
 * e la sincronizzazione con iCloud Drive continuano a funzionare senza sapere
 * nulla della cifratura. Tutto avviene nel renderer con WebCrypto, quindi la
 * stessa implementazione vale per Mac (Electron), iPhone (WKWebView) e web.
 *
 * Schema:
 * - dalla password si ricava una chiave con PBKDF2-SHA256 (600.000 iterazioni,
 *   sale casuale di 16 byte, salvato nella busta);
 * - i dati si cifrano con AES-GCM a 256 bit, con un IV casuale di 12 byte
 *   nuovo a ogni salvataggio. GCM autentica il contenuto: un file modificato o
 *   una password sbagliata fanno fallire la decifratura invece di produrre
 *   dati corrotti;
 * - la chiave resta solo in memoria e non è esportabile: la password non viene
 *   mai scritta da nessuna parte. Se la si dimentica, i dati non si recuperano.
 */

export const ENCRYPTED_FORMAT = 'budget-app-encrypted';
export const ENCRYPTION_VERSION = 1;
export const PBKDF2_ITERATIONS = 600_000;
export const MIN_PASSWORD_LENGTH = 8;

export type EncryptedEnvelope = {
  format: typeof ENCRYPTED_FORMAT;
  version: number;
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string };
  cipher: { name: 'AES-GCM'; iv: string };
  /** Dati cifrati (JSON del payload completo), in base64. */
  data: string;
  encryptedAt: string;
};

/** Chiave pronta all'uso, con il sale da cui è stata ricavata. */
export type EncryptionKey = {
  key: CryptoKey;
  salt: string;
  iterations: number;
};

/** Errore di decifratura: password sbagliata oppure file alterato. */
export class WrongPasswordError extends Error {
  constructor() {
    super('Password errata, oppure il file è stato modificato o è danneggiato.');
    this.name = 'WrongPasswordError';
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!isRecord(value) || value.format !== ENCRYPTED_FORMAT) return false;
  const kdf = value.kdf;
  const cipher = value.cipher;
  return (
    typeof value.version === 'number' &&
    typeof value.data === 'string' &&
    isRecord(kdf) &&
    typeof kdf.salt === 'string' &&
    typeof kdf.iterations === 'number' &&
    isRecord(cipher) &&
    typeof cipher.iv === 'string'
  );
}

/** WebCrypto è disponibile solo in un contesto sicuro (file://, https, schema dell'app iOS). */
export function isEncryptionSupported(): boolean {
  return typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.subtle?.importKey === 'function';
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Il formato e la versione sono autenticati insieme ai dati. */
const additionalData = (version: number) => new TextEncoder().encode(`${ENCRYPTED_FORMAT}:${version}`);

/**
 * Ricava la chiave dalla password. Senza `salt` ne genera uno nuovo
 * (attivazione della cifratura o cambio password).
 */
export async function deriveEncryptionKey(
  password: string,
  salt?: string,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<EncryptionKey> {
  const saltBytes = salt ? fromBase64(salt) : crypto.getRandomValues(new Uint8Array(16));
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password.normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  return { key, salt: salt ?? toBase64(saltBytes), iterations };
}

export async function encryptPayload(payload: unknown, encryptionKey: EncryptionKey): Promise<EncryptedEnvelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: additionalData(ENCRYPTION_VERSION) },
    encryptionKey.key,
    plaintext,
  );
  return {
    format: ENCRYPTED_FORMAT,
    version: ENCRYPTION_VERSION,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: encryptionKey.iterations, salt: encryptionKey.salt },
    cipher: { name: 'AES-GCM', iv: toBase64(iv) },
    data: toBase64(new Uint8Array(ciphertext)),
    encryptedAt: new Date().toISOString(),
  };
}

/** La busta è stata cifrata con questa chiave (stesso sale e stesse iterazioni)? */
export function envelopeMatchesKey(envelope: EncryptedEnvelope, encryptionKey: EncryptionKey | null): boolean {
  return Boolean(
    encryptionKey &&
      envelope.kdf.salt === encryptionKey.salt &&
      envelope.kdf.iterations === encryptionKey.iterations,
  );
}

export async function decryptWithKey(envelope: EncryptedEnvelope, encryptionKey: EncryptionKey): Promise<unknown> {
  if (envelope.version > ENCRYPTION_VERSION) {
    throw new Error('Il file è stato cifrato da una versione più recente dell\'app: aggiornala per aprirlo.');
  }
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(envelope.cipher.iv), additionalData: additionalData(envelope.version) },
      encryptionKey.key,
      fromBase64(envelope.data),
    );
  } catch {
    throw new WrongPasswordError();
  }
  return JSON.parse(new TextDecoder().decode(plaintext));
}

/** Decifra con la password: restituisce i dati e la chiave, da riusare per i salvataggi successivi. */
export async function decryptWithPassword(
  envelope: EncryptedEnvelope,
  password: string,
): Promise<{ payload: unknown; encryptionKey: EncryptionKey }> {
  const encryptionKey = await deriveEncryptionKey(password, envelope.kdf.salt, envelope.kdf.iterations);
  const payload = await decryptWithKey(envelope, encryptionKey);
  return { payload, encryptionKey };
}

/** Motivo per cui una nuova password non va bene, oppure null. */
export function validateNewPassword(password: string, confirmation: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `La password deve avere almeno ${MIN_PASSWORD_LENGTH} caratteri.`;
  }
  if (password !== confirmation) return 'Le due password non coincidono.';
  return null;
}

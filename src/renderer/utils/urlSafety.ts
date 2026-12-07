// === Hardening: validazione URL per il flusso di auto-aggiornamento ===
// I metadati di aggiornamento arrivano dal JSON delle release GitHub e la
// repository è configurabile dall'utente: i link di download sono dati
// remoti e non vanno mai fidati ciecamente.
export const ALLOWED_UPDATE_HOSTS = ['github.com', 'api.github.com', 'codeload.github.com'];

/** True solo per URL HTTPS verso host GitHub (download aggiornamenti). */
export function isAllowedUpdateUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return (
      ALLOWED_UPDATE_HOSTS.includes(host) ||
      host.endsWith('.github.com') ||
      host.endsWith('.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

/** True solo per URL http(s) (link generici aperti nel browser). */
export function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export const ACCENT_COLOR_REGEX = /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/;
export const DATA_IMAGE_PREFIX_REGEX = /^data:image\/(png|jpe?g|gif|webp|svg\+xml|bmp);base64,/i;
export const MAX_CUSTOM_LOGO_LENGTH = 2 * 1024 * 1024;

/**
 * Pulisce le stringhe dei metadati (_fileMeta) provenienti da file
 * user-data.json importati o sincronizzati: rimuove caratteri di controllo
 * e limita la lunghezza prima di salvare/visualizzare.
 */
export function sanitizeMetaString(value: unknown, fallback: string, maxLength = 300): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, maxLength);
  return cleaned || fallback;
}

/**
 * Parsing unificato degli importi inseriti dall'utente.
 *
 * L'app è in italiano: l'utente scrive naturalmente `1.234,56` (punto come
 * separatore delle migliaia e virgola come separatore decimale), ma anche
 * `1234.56` (separatore decimale inglese) o `1234,56`.
 *
 * `parseAmountInput` accetta tutte queste forme e restituisce un numero.
 * Regole:
 *  - spazi (inclusi i spazi non breaking) e simboli di valuta vengono ignorati;
 *  - se sono presenti sia la virgola sia il punto, l'ultimo separatore incontrato
 *    è quello decimale, gli altri sono separatori delle migliaia;
 *  - se compare un solo tipo di separatore più di una volta, è un separatore
 *    delle migliaia e viene rimosso;
 *  - un singolo separatore viene interpretato come decimale (quindi `12,50`
 *    diventa 12.5 e `12.50` diventa 12.5).
 */

/** Rimuove caratteri non numerici e normalizza i separatori. */
export function parseAmountInput(value: string | number | null | undefined): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (value === null || value === undefined) return 0;

  let raw = String(value)
    .replace(/[\s\u00a0\u202f]/g, '')
    .replace(/[€$£¥]/g, '')
    .trim();

  if (!raw) return 0;

  const negative = raw.startsWith('-');
  if (negative || raw.startsWith('+')) raw = raw.slice(1);

  const commaCount = (raw.match(/,/g) || []).length;
  const dotCount = (raw.match(/\./g) || []).length;

  if (commaCount > 0 && dotCount > 0) {
    // L'ultimo separatore è quello decimale, gli altri sono migliaia.
    const decimalSep = raw.lastIndexOf(',') > raw.lastIndexOf('.') ? ',' : '.';
    const thousandsSep = decimalSep === ',' ? '.' : ',';
    raw = raw.split(thousandsSep).join('');
    if (decimalSep === ',') raw = raw.replace(',', '.');
  } else if (commaCount > 1) {
    raw = raw.split(',').join('');
  } else if (dotCount > 1) {
    raw = raw.split('.').join('');
  } else if (commaCount === 1) {
    raw = raw.replace(',', '.');
  } else if (dotCount === 1) {
    // Un solo punto: se è seguito da esattamente 3 cifre e la parte intera
    // ha 1-3 cifre non nulle, in ambito italiano è un separatore delle migliaia
    // (es. "1.234" -> 1234). Altrimenti è un separatore decimale.
    const thousandsMatch = /^(\d{1,3})\.(\d{3})$/.exec(raw);
    if (thousandsMatch && !thousandsMatch[1].startsWith('0')) {
      raw = `${thousandsMatch[1]}${thousandsMatch[2]}`;
    }
  }

  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 0;
  return negative ? -parsed : parsed;
}

/**
 * Versione "saggia" che restituisce `null` quando il valore non è numerico.
 * Utile per validare senza convertire silenziosamente in 0.
 */
export function parseAmountInputStrict(value: string | number | null | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value === null || value === undefined) return null;
  const raw = String(value).replace(/[\s\u00a0\u202f]/g, '').replace(/[€$£¥]/g, '').trim();
  if (!raw) return null;
  const parsed = parseAmountInput(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Tiene solo i caratteri ammessi in un campo importo (cifre, punto, virgola,
 * segno meno) evitando che l'utente inserisca lettere.
 */
export function sanitizeAmountInput(value: string): string {
  // Si conservano al massimo un punto e una virgola (evita "1.2.3" e "1,2,3").
  let seenDot = false;
  let seenComma = false;
  let cleaned = '';
  for (const char of value) {
    if (char === '.') {
      if (seenDot) continue;
      seenDot = true;
      cleaned += char;
      continue;
    }
    if (char === ',') {
      if (seenComma) continue;
      seenComma = true;
      cleaned += char;
      continue;
    }
    if (/[\d\-]/.test(char)) cleaned += char;
  }
  // Un solo segno meno, solo all'inizio.
  const negative = /^\s*-/.test(value);
  cleaned = cleaned.replace(/-/g, '');
  return negative ? `-${cleaned}` : cleaned;
}

/** Formatta un numero usando la virgola decimale (formato italiano). */
export function formatAmountInput(value: number | null | undefined, maxDecimals = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  // Senza separatore delle migliaia: il valore resta leggibile e il parsing
  // non deve confondere "1.234" con 1,234 €.
  return String(Number(value.toFixed(maxDecimals))).replace('.', ',');
}

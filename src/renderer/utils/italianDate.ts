/**
 * Conversioni data ⇄ formato italiano gg/mm/aaaa.
 *
 * Internamente l'app usa sempre stringhe ISO `YYYY-MM-DD`; l'utente invece
 * scrive e legge le date nel formato italiano.
 */

/** Converte una data ISO (`YYYY-MM-DD`) nel formato italiano `gg/mm/aaaa`. */
export function isoToItalianDate(isoDate: string | null | undefined): string {
  if (!isoDate) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate).trim());
  if (!match) return String(isoDate);
  const [, year, month, day] = match;
  return `${day}/${month}/${year}`;
}

/**
 * Converte una data in formato italiano (`gg/mm/aaaa`, `g/m/aa`, `gg-mm-aaaa`)
 * nella stringa ISO `YYYY-MM-DD`. Restituisce `null` se la data non è valida.
 */
export function italianDateToIso(text: string | null | undefined): string | null {
  if (!text) return null;
  const trimmed = String(text).trim();
  if (!trimmed) return null;

  const match = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/.exec(trimmed);
  if (!match) return null;

  const day = Number(match[1]);
  const month = Number(match[2]);
  let year = Number(match[3]);
  if (year < 100) year += year >= 70 ? 1900 : 2000;

  if (month < 1 || month > 12) return null;
  if (day < 1 || day > 31) return null;

  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Data odierna in formato ISO locale (senza slittamenti di fuso orario). */
export function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

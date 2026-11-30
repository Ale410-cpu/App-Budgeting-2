/**
 * Utility per la formattazione dei numeri in stile italiano.
 *
 * L'app usa la notazione italiana: separatore decimale la virgola e
 * separatore delle migliaia il punto (es. 1.234,56 €).
 */

const numberFormatters = new Map<number, Intl.NumberFormat>();

function getFormatter(decimals: number): Intl.NumberFormat {
  let formatter = numberFormatters.get(decimals);
  if (!formatter) {
    formatter = new Intl.NumberFormat('it-IT', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    numberFormatters.set(decimals, formatter);
  }
  return formatter;
}

/** Formatta un numero con separatore decimale italiano (12,50). */
export function formatNumber(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return '0';
  return getFormatter(decimals).format(value);
}

/** Formatta una percentuale in stile italiano (es. 3,50%). */
export function formatPercent(value: number, decimals = 2): string {
  return `${formatNumber(value, decimals)}%`;
}

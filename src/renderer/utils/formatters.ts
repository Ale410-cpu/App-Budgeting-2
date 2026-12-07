import { HIDE_NUMBERS_STORAGE_KEY, loadStoredValue } from '../storage/localCache';
import { type AssetKind, type TransactionKind } from '../types';
import { isTransferCategory } from './cashback';

/** Messaggio leggibile da un errore qualsiasi. */
export function describeError(err: unknown, fallback = 'errore sconosciuto'): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

// Cached instances of Intl formatters for extreme speed and memory efficiency
export const euroFormatter = new Intl.NumberFormat('it-IT', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const compactFormatter = new Intl.NumberFormat('it-IT', {
  maximumFractionDigits: 1,
});

// Formato gg/mm/aaaa (stile italiano) per tutte le date mostrate.
export const displayDateFormat = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

export const longDateFormat = new Intl.DateTimeFormat('it-IT', {
  weekday: 'long',
  day: '2-digit',
  month: 'long',
  year: 'numeric',
});

export const portfolioDateFormat = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit',
  month: 'short',
});

export let globalHideNumbers = loadStoredValue<boolean>(HIDE_NUMBERS_STORAGE_KEY, false);

export function setGlobalHideNumbers(val: boolean) {
  globalHideNumbers = val;
}

export function formatEuro(amount: number) {
  if (globalHideNumbers) return '€ •••••';
  const absolute = euroFormatter.format(Math.abs(amount));
  return `${amount < 0 ? '-' : ''}€${absolute}`;
}

export function formatEuroCompact(amount: number) {
  if (globalHideNumbers) return '€ •••••';
  const isNegative = amount < 0;
  const absVal = Math.abs(amount);
  if (absVal === 0) return '€0';
  if (absVal >= 1000000) {
    return `${isNegative ? '-' : ''}€${compactFormatter.format(absVal / 1000000)}M`;
  }
  if (absVal >= 1000) {
    return `${isNegative ? '-' : ''}€${compactFormatter.format(absVal / 1000)}k`;
  }
  return `${isNegative ? '-' : ''}€${Math.round(absVal)}`;
}

export function adjustColorBrightness(hex: string, percent: number) {
  let cleanHex = hex.replace('#', '');
  if (cleanHex.length === 3) {
    cleanHex = cleanHex.split('').map((char) => char + char).join('');
  }
  const num = parseInt(cleanHex, 16);
  if (Number.isNaN(num)) return hex;
  
  let r = (num >> 16) + percent;
  let g = ((num >> 8) & 0x00ff) + percent;
  let b = (num & 0x0000ff) + percent;
  
  r = Math.min(255, Math.max(0, r));
  g = Math.min(255, Math.max(0, g));
  b = Math.min(255, Math.max(0, b));
  
  const hexStr = ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
  return `#${hexStr}`;
}

export function formatTickerCurrency(amount: number, currencyCode?: string) {
  if (globalHideNumbers) return '•••••';
  const code = currencyCode ? currencyCode.trim().toUpperCase() : 'EUR';
  const absolute = euroFormatter.format(Math.abs(amount));
  const sign = amount < 0 ? '-' : '';

  if (code === 'EUR') {
    return `${sign}€${absolute}`;
  } else if (code === 'USD') {
    return `${sign}${absolute} USD`;
  } else {
    return `${sign}${absolute} ${code}`;
  }
}

export function formatSignedEuro(amount: number) {
  if (globalHideNumbers) return `${amount >= 0 ? '+' : '-'}€ •••••`;
  return `${amount >= 0 ? '+' : '-'}€${euroFormatter.format(Math.abs(amount))}`;
}

export function getDonutSlicePath(
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startAngle: number,
  endAngle: number
): string {
  let diff = endAngle - startAngle;
  if (diff >= 360) {
    endAngle = startAngle + 359.99;
    diff = 359.99;
  }
  if (diff <= 0) return '';

  const startRad = ((startAngle - 90) * Math.PI) / 180;
  const endRad = ((endAngle - 90) * Math.PI) / 180;

  const x1_out = cx + outerRadius * Math.cos(startRad);
  const y1_out = cy + outerRadius * Math.sin(startRad);
  const x2_out = cx + outerRadius * Math.cos(endRad);
  const y2_out = cy + outerRadius * Math.sin(endRad);

  const x1_in = cx + innerRadius * Math.cos(startRad);
  const y1_in = cy + innerRadius * Math.sin(startRad);
  const x2_in = cx + innerRadius * Math.cos(endRad);
  const y2_in = cy + innerRadius * Math.sin(endRad);

  const largeArcFlag = diff > 180 ? 1 : 0;

  return [
    `M ${x1_out} ${y1_out}`,
    `A ${outerRadius} ${outerRadius} 0 ${largeArcFlag} 1 ${x2_out} ${y2_out}`,
    `L ${x2_in} ${y2_in}`,
    `A ${innerRadius} ${innerRadius} 0 ${largeArcFlag} 0 ${x1_in} ${y1_in}`,
    'Z',
  ].join(' ');
}

/** "backup-2026-12-01-153000-prima-del-ripristino.json" -> "01/12/2026 15:30 · prima del ripristino" */
export function describeBackupName(name: string) {
  const match = name.match(/^backup-(\d{4})-(\d{2})-(\d{2})(?:-(\d{2})(\d{2})\d{2})?(?:-([a-z0-9-]+))?\.json$/);
  if (!match) return name;
  const [, y, m, d, hh, mm, reason] = match;
  let label = `${d}/${m}/${y}`;
  if (hh && mm) label += ` ${hh}:${mm}`;
  if (reason) label += ` · ${reason.replace(/-/g, ' ')}`;
  else label += ' · automatico';
  return label;
}

export function formatDisplayDate(dateValue: string) {
  const date = new Date(`${dateValue}T12:00:00`);

  if (Number.isNaN(date.getTime())) {
    return dateValue;
  }

  const today = new Date();
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const differenceInDays = Math.round((startOfToday - startOfTarget) / 86400000);

  if (differenceInDays === 0) {
    return 'Oggi';
  }

  if (differenceInDays === 1) {
    return 'Ieri';
  }

  return displayDateFormat.format(date);
}

export function formatLongDate(dateValue: string) {
  const date = new Date(`${dateValue}T12:00:00`);

  if (Number.isNaN(date.getTime())) {
    return dateValue;
  }

  return longDateFormat.format(date);
}

export { isTransferCategory };

export function formatKindLabel(kind: TransactionKind, category?: string, subcategory?: string) {
  if (isTransferCategory(category, subcategory)) {
    return 'Trasferimento';
  }
  return kind === 'income' ? 'Entrata' : 'Uscita';
}

export function formatCategoryPath(category: string, subcategory: string) {
  return subcategory.trim() ? `${category} · ${subcategory}` : category;
}

export function formatAssetKindLabel(kind: AssetKind, etfSubtype?: string) {
  if (kind === 'etf_azionario' || etfSubtype === 'azionario') return 'ETF Azionario';
  if (kind === 'etf_obbligazionario' || etfSubtype === 'obbligazionario') return 'ETF Obbligazionario';
  const labels: Record<string, string> = {
    azioni: 'Azioni',
    obbligazioni: 'Obbligazioni',
    etf: 'ETF',
    etf_azionario: 'ETF Azionario',
    etf_obbligazionario: 'ETF Obbligazionario',
    liquidita: 'Liquidità',
    fondo: 'Fondo',
    proprieta_mobili: 'Proprietà Mobili',
    proprieta_immobili: 'Proprietà Immobili',
    cripto: 'Criptovalute',
    altro: 'Altro',
  };

  return labels[kind] || kind;
}

export function formatPortfolioLabel(timestamp: number) {
  const date = new Date(timestamp);

  if (Number.isNaN(date.getTime())) {
    return 'Avvio';
  }

  return portfolioDateFormat.format(date);
}

export function formatDateToItalian(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    const year = parts[0]; // full year, e.g. "2026"
    const month = parts[1];
    const day = parts[2];
    return `${day}/${month}/${year}`;
  }
  return dateStr;
}

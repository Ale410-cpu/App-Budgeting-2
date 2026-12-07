import { type Mortgage, type PAC, type RecurringTransaction } from '../types';
import { simulateMortgageTimeline } from './financeSim';

export function getTodayIso() {
  // Data locale (non UTC): evita il classico off-by-one di notte.
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function getDueDatesForRecurring(tx: RecurringTransaction, todayStr: string): string[] {
  const dueDates: string[] = [];
  const startRef = tx.lastPostedDate || tx.startDate;
  
  if (startRef > todayStr) return [];

  // Helper to parse date
  const parseDate = (dStr: string) => {
    const parts = dStr.split('-');
    return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  };

  const formatDate = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const startRefDate = parseDate(startRef);
  const todayDate = parseDate(todayStr);

  if (tx.frequency === 'monthly') {
    // Generate potential monthly dates from startRef's month/year to today's month/year
    const startYear = startRefDate.getFullYear();
    const startMonth = startRefDate.getMonth();
    const endYear = todayDate.getFullYear();
    const endMonth = todayDate.getMonth();

    const dom = tx.dayOfMonth || 1;

    let currentYear = startYear;
    let currentMonth = startMonth;

    while (currentYear < endYear || (currentYear === endYear && currentMonth <= endMonth)) {
      // Find date for dom in currentYear & currentMonth
      const daysInM = new Date(currentYear, currentMonth + 1, 0).getDate();
      const actualDom = Math.min(dom, daysInM);
      const occurrenceDate = new Date(currentYear, currentMonth, actualDom);
      const occurrenceStr = formatDate(occurrenceDate);

      // Verify bounds
      if (occurrenceStr >= tx.startDate && occurrenceStr <= todayStr) {
        if (!tx.lastPostedDate || occurrenceStr > tx.lastPostedDate) {
          dueDates.push(occurrenceStr);
        }
      }

      currentMonth++;
      if (currentMonth > 11) {
        currentMonth = 0;
        currentYear++;
      }
    }
  } else if (tx.frequency === 'weekly') {
    const targetDow = tx.dayOfWeek !== undefined ? tx.dayOfWeek : 1; // 0 Sunday, 1 Monday...
    // Step from startRefDate to todayDate
    const current = new Date(startRefDate);
    const limitDays = 365;
    let count = 0;
    while (current <= todayDate && count < limitDays) {
      const occurrenceStr = formatDate(current);
      if (current.getDay() === targetDow) {
        if (occurrenceStr >= tx.startDate && occurrenceStr <= todayStr) {
          if (!tx.lastPostedDate || occurrenceStr > tx.lastPostedDate) {
            dueDates.push(occurrenceStr);
          }
        }
      }
      current.setDate(current.getDate() + 1);
      count++;
    }
  } else if (tx.frequency === 'custom_days') {
    const interval = tx.intervalDays || 15;
    const current = parseDate(tx.startDate);
    
    let count = 0;
    while (count < 100) {
      current.setDate(current.getDate() + interval);
      const occurrenceStr = formatDate(current);
      if (occurrenceStr > todayStr) break;

      if (occurrenceStr >= tx.startDate && occurrenceStr <= todayStr) {
        if (!tx.lastPostedDate || occurrenceStr > tx.lastPostedDate) {
          dueDates.push(occurrenceStr);
        }
      }
      count++;
    }
  }

  const uniqueSorted = Array.from(new Set(dueDates)).sort();
  return uniqueSorted.slice(0, 10);
}

export function getDueDatesForPAC(pac: PAC, todayStr: string): string[] {
  const dueDates: string[] = [];
  const startRef = pac.lastPostedDate || pac.startDate;
  
  if (startRef > todayStr) return [];

  const parseDate = (dStr: string) => {
    const parts = dStr.split('-');
    return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  };

  const formatDate = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const startRefDate = parseDate(startRef);
  const todayDate = parseDate(todayStr);

  const startYear = startRefDate.getFullYear();
  const startMonth = startRefDate.getMonth();
  const endYear = todayDate.getFullYear();
  const endMonth = todayDate.getMonth();

  const dom = pac.dayOfMonth || 1;

  let currentYear = startYear;
  let currentMonth = startMonth;

  while (currentYear < endYear || (currentYear === endYear && currentMonth <= endMonth)) {
    const daysInM = new Date(currentYear, currentMonth + 1, 0).getDate();
    const actualDom = Math.min(dom, daysInM);
    const occurrenceDate = new Date(currentYear, currentMonth, actualDom);
    const occurrenceStr = formatDate(occurrenceDate);

    if (occurrenceStr >= pac.startDate && occurrenceStr <= todayStr) {
      if (!pac.lastPostedDate || occurrenceStr > pac.lastPostedDate) {
        dueDates.push(occurrenceStr);
      }
    }

    currentMonth++;
    if (currentMonth > 11) {
      currentMonth = 0;
      currentYear++;
    }
  }

  const uniqueSorted = Array.from(new Set(dueDates)).sort();
  return uniqueSorted.slice(0, 12);
}

/** Trasforma un mutuo salvato nell'input della simulazione della timeline (mutuo + rinegoziazioni come fasi). */
export function mortgageToTimelineInput(m: Mortgage) {
  return {
    principal: m.principal,
    years: m.years,
    annualRatePercent: m.annualRatePercent,
    type: m.type,
    startDate: m.startDate,
    installmentDay: m.installmentDay,
    extraMonthlyPayment: m.extraMonthlyPayment,
    renegotiations: (m.renegotiations || [])
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt)
      .map((r) => ({
        date: r.date,
        annualRatePercent: r.newAnnualRatePercent,
        remainingYears: r.newRemainingYears,
      })),
  };
}

/** Date delle rate di un mutuo ancora da registrare (dall'ultimo posting fino a oggi). */
export function getDueDatesForMortgage(m: Mortgage, todayStr: string): string[] {
  if (!m.isActive) return [];
  const sim = simulateMortgageTimeline(mortgageToTimelineInput(m));
  const startRef = m.lastPostedDate || m.startDate;
  return sim.rows
    .filter((r) => r.date > startRef && r.date <= todayStr)
    .map((r) => r.date)
    .slice(0, 12);
}

export function getMonthStartIso() {
  const today = new Date();
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  return monthStart.toISOString().slice(0, 10);
}

export function getPresetDateRange(preset: string): { start: string; end: string } {
  const today = new Date();
  const format = (d: Date) => {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  };

  switch (preset) {
    case 'today': {
      const t = format(today);
      return { start: t, end: t };
    }
    case 'last7': {
      const past = new Date(today);
      past.setDate(past.getDate() - 6);
      return { start: format(past), end: format(today) };
    }
    case 'last30': {
      const past = new Date(today);
      past.setDate(past.getDate() - 29);
      return { start: format(past), end: format(today) };
    }
    case 'thisMonth': {
      const first = new Date(today.getFullYear(), today.getMonth(), 1);
      const last = new Date(today.getFullYear(), today.getMonth() + 1, 0);
      return { start: format(first), end: format(last) };
    }
    case 'lastMonth': {
      const first = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const last = new Date(today.getFullYear(), today.getMonth(), 0);
      return { start: format(first), end: format(last) };
    }
    case 'thisYear': {
      const first = new Date(today.getFullYear(), 0, 1);
      const last = new Date(today.getFullYear(), 11, 31);
      return { start: format(first), end: format(last) };
    }
    case 'lastYear': {
      const first = new Date(today.getFullYear() - 1, 0, 1);
      const last = new Date(today.getFullYear() - 1, 11, 31);
      return { start: format(first), end: format(last) };
    }
    case 'all':
    default:
      return { start: '', end: '' };
  }
}

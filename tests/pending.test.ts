import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasMatchingTransaction, unmatchedDueDates } from '../src/renderer/utils/pendingMovements';
import { cashbackSettlement, estimateCashbackCredit, shiftMonth } from '../src/renderer/utils/cashback';

const rent = { account: 'Conto', amount: 800, kind: 'expense' as const };
const existing = [{ date: '2026-10-03', account: ' conto ', amount: -800, kind: 'expense' as const }];

test('una scadenza già inserita a mano (±5 giorni) non viene riproposta', () => {
  assert.equal(hasMatchingTransaction(existing, { ...rent, date: '2026-10-01' }), true);
  assert.equal(hasMatchingTransaction(existing, { ...rent, date: '2026-10-09' }), false);
  assert.equal(hasMatchingTransaction(existing, { ...rent, amount: 801, date: '2026-10-01' }), false);
  assert.equal(hasMatchingTransaction(existing, { ...rent, kind: 'income', date: '2026-10-01' }), false);
  assert.deepEqual(unmatchedDueDates(['2026-10-01', '2026-11-01'], existing, rent), ['2026-11-01']);
});

test('shiftMonth attraversa gli anni', () => {
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
});

const rule = { account: 'Revolut', percentage: 1, investmentDayOfMonth: 2, isActive: true };
const spending = [
  { date: '2026-08-10', account: 'Revolut', amount: -300, kind: 'expense' as const },
  { date: '2026-09-10', account: 'Revolut', amount: -600, kind: 'expense' as const },
  { date: '2026-10-10', account: 'Revolut', amount: -900, kind: 'expense' as const },
  { date: '2026-11-10', account: 'Revolut', amount: -1000, kind: 'expense' as const },
  { date: '2026-12-01', account: 'Revolut', amount: -50, kind: 'expense' as const },
];

test('cashback: l\'accredito di dicembre usa le spese di novembre', () => {
  const s = cashbackSettlement(rule, spending, new Date(2026, 11, 5));
  assert.equal(s.accrualMonth, '2026-11');
  assert.equal(s.accrual.qualifyingSpent, 1000);
  assert.equal(s.accrual.accrued, 10);
  assert.equal(s.isDue, true);
  assert.equal(s.dueDate, '2026-12-02');
});

test('cashback: non è dovuto prima del giorno di accredito', () => {
  assert.equal(cashbackSettlement(rule, spending, new Date(2026, 11, 1)).isDue, false);
});

test('cashback: una sola registrazione al mese', () => {
  const s = cashbackSettlement({ ...rule, lastInvestedDate: '2026-12-02' }, spending, new Date(2026, 11, 20));
  assert.equal(s.alreadyExecuted, true);
  assert.equal(s.isDue, false);
  // il mese dopo torna dovuto
  assert.equal(cashbackSettlement({ ...rule, lastInvestedDate: '2026-12-02' }, spending, new Date(2027, 0, 3)).isDue, true);
});

test('cashback: regola in pausa mai dovuta', () => {
  assert.equal(cashbackSettlement({ ...rule, isActive: false }, spending, new Date(2026, 11, 5)).isDue, false);
});

test('stima: mese corrente e prossimo dalle spese reali, mesi futuri dalla media', () => {
  const today = new Date(2026, 11, 5);
  assert.equal(estimateCashbackCredit(rule, spending, '2026-12', today), 10); // spese di novembre
  assert.equal(estimateCashbackCredit(rule, spending, '2027-01', today), 0.5); // dicembre finora
  // febbraio: media di settembre, ottobre, novembre = (6 + 9 + 10) / 3
  assert.ok(Math.abs(estimateCashbackCredit(rule, spending, '2027-02', today) - 25 / 3) < 1e-9);
});

test('stima: senza storico è zero (niente più 15 € inventati)', () => {
  assert.equal(estimateCashbackCredit(rule, [], '2027-03', new Date(2026, 11, 5)), 0);
});

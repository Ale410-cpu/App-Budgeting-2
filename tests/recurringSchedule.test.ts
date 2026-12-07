import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getDueDatesForPAC, getDueDatesForRecurring } from '../src/renderer/utils/recurringSchedule';
import type { PAC, RecurringTransaction } from '../src/renderer/types';

const base: RecurringTransaction = {
  id: 'r1',
  merchant: 'Affitto',
  amount: 800,
  kind: 'expense',
  category: 'Casa',
  subcategory: '',
  account: 'Conto',
  frequency: 'monthly',
  dayOfMonth: 5,
  startDate: '2026-01-01',
  note: '',
  isActive: true,
  createdAt: 0,
};

test('mensile: una scadenza per mese fino a oggi compreso', () => {
  assert.deepEqual(getDueDatesForRecurring(base, '2026-03-05'), ['2026-01-05', '2026-02-05', '2026-03-05']);
  assert.deepEqual(getDueDatesForRecurring(base, '2026-03-04'), ['2026-01-05', '2026-02-05']);
});

test('mensile: il giorno 31 diventa l\'ultimo giorno dei mesi più corti', () => {
  const tx = { ...base, dayOfMonth: 31 };
  assert.deepEqual(getDueDatesForRecurring(tx, '2026-04-30'), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
});

test('mensile: dopo lastPostedDate si propongono solo le scadenze successive', () => {
  const tx = { ...base, lastPostedDate: '2026-02-05' };
  assert.deepEqual(getDueDatesForRecurring(tx, '2026-04-10'), ['2026-03-05', '2026-04-05']);
});

test('mensile: nessuna scadenza prima della data di inizio', () => {
  assert.deepEqual(getDueDatesForRecurring({ ...base, startDate: '2026-01-10' }, '2026-02-01'), []);
  assert.deepEqual(getDueDatesForRecurring({ ...base, startDate: '2027-01-01' }, '2026-06-01'), []);
});

test('mensile: al massimo 10 scadenze arretrate', () => {
  const dates = getDueDatesForRecurring({ ...base, startDate: '2020-01-01' }, '2026-06-30');
  assert.equal(dates.length, 10);
  assert.equal(dates[0], '2020-01-05');
});

test('settimanale: tutti i lunedì nell\'intervallo', () => {
  const tx = { ...base, frequency: 'weekly' as const, dayOfWeek: 1, startDate: '2026-11-01' };
  assert.deepEqual(getDueDatesForRecurring(tx, '2026-11-20'), ['2026-11-02', '2026-11-09', '2026-11-16']);
});

test('ogni N giorni: la prima scadenza è N giorni dopo l\'inizio', () => {
  const tx = { ...base, frequency: 'custom_days' as const, intervalDays: 10, startDate: '2026-11-01' };
  assert.deepEqual(getDueDatesForRecurring(tx, '2026-11-25'), ['2026-11-11', '2026-11-21']);
  assert.deepEqual(getDueDatesForRecurring({ ...tx, lastPostedDate: '2026-11-11' }, '2026-11-25'), ['2026-11-21']);
});

const pac: PAC = {
  id: 'p1',
  name: 'PAC ETF',
  assetId: 'a1',
  amount: 200,
  dayOfMonth: 15,
  startDate: '2026-09-01',
  isActive: true,
  createdAt: 0,
};

test('PAC: una rata al mese nel giorno indicato', () => {
  assert.deepEqual(getDueDatesForPAC(pac, '2026-11-20'), ['2026-09-15', '2026-10-15', '2026-11-15']);
  assert.deepEqual(getDueDatesForPAC({ ...pac, lastPostedDate: '2026-10-15' }, '2026-11-20'), ['2026-11-15']);
});

test('PAC: al massimo 12 rate arretrate', () => {
  assert.equal(getDueDatesForPAC({ ...pac, startDate: '2020-01-01' }, '2026-11-20').length, 12);
});

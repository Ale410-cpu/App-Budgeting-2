import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeCashbackAccrual, isTransferCategory, nextCashbackDate } from '../src/renderer/utils/cashback';

const txs = [
  { date: '2026-11-03', account: 'Revolut', amount: -100, kind: 'expense' as const, category: 'Spesa' },
  { date: '2026-11-10', account: ' revolut ', amount: -400, kind: 'expense' as const, category: 'Svago' },
  { date: '2026-11-12', account: 'Revolut', amount: -1000, kind: 'expense' as const, category: 'Trasferimenti' },
  { date: '2026-11-15', account: 'Revolut', amount: 2000, kind: 'income' as const, category: 'Stipendio' },
  { date: '2026-10-30', account: 'Revolut', amount: -700, kind: 'expense' as const, category: 'Spesa' },
  { date: '2026-11-20', account: 'Conto principale', amount: -900, kind: 'expense' as const, category: 'Spesa' },
];

test('cashback = percentuale delle sole spese del mese sul conto, giroconti esclusi', () => {
  const r = computeCashbackAccrual({ account: 'Revolut', percentage: 1 }, txs, '2026-11');
  assert.equal(r.qualifyingSpent, 500);
  assert.equal(r.accrued, 5);
  assert.equal(r.capReached, false);
  assert.equal(r.matchingCount, 2);
});

test('il tetto mensile limita il cashback', () => {
  const r = computeCashbackAccrual({ account: 'Revolut', percentage: 2, monthlyCap: 8 }, txs, '2026-11');
  assert.equal(r.accrued, 8);
  assert.equal(r.capReached, true);
});

test('tetto 0 o assente = nessun limite', () => {
  const r = computeCashbackAccrual({ account: 'Revolut', percentage: 2, monthlyCap: 0 }, txs, '2026-11');
  assert.equal(r.accrued, 10);
  assert.equal(r.capReached, false);
});

test('nessuna spesa = nessun cashback', () => {
  const r = computeCashbackAccrual({ account: 'Revolut', percentage: 1 }, txs, '2026-12');
  assert.deepEqual(r, { qualifyingSpent: 0, accrued: 0, capReached: false, matchingCount: 0 });
});

test('riconosce i giroconti da categoria o sottocategoria', () => {
  assert.equal(isTransferCategory('Giroconto'), true);
  assert.equal(isTransferCategory('Casa', 'Transfer to savings'), true);
  assert.equal(isTransferCategory('Spesa', 'Supermercato'), false);
  assert.equal(isTransferCategory(), false);
});

test('prossima data: questo mese se il giorno non è passato', () => {
  assert.deepEqual(nextCashbackDate(15, new Date(2026, 10, 10), false), { iso: '2026-11-15', daysRemaining: 5 });
  assert.deepEqual(nextCashbackDate(10, new Date(2026, 10, 10), false), { iso: '2026-11-10', daysRemaining: 0 });
});

test('prossima data: mese successivo se il giorno è passato o se già eseguita', () => {
  assert.equal(nextCashbackDate(5, new Date(2026, 10, 10), false).iso, '2026-12-05');
  assert.equal(nextCashbackDate(15, new Date(2026, 10, 10), true).iso, '2026-12-15');
  assert.equal(nextCashbackDate(2, new Date(2026, 11, 20), false).iso, '2027-01-02');
});

test('prossima data: giorno 31 nei mesi corti diventa l\'ultimo del mese', () => {
  assert.equal(nextCashbackDate(31, new Date(2026, 1, 10), false).iso, '2026-02-28');
  assert.equal(nextCashbackDate(31, new Date(2026, 0, 31), true).iso, '2026-02-28');
  assert.equal(nextCashbackDate(31, new Date(2026, 3, 30), false).iso, '2026-04-30');
});

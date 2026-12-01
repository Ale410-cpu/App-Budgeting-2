import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liquidityAt, reconciliationAdjustment } from '../src/renderer/utils/accountBalances';

const txs = [
  { date: '2026-11-01', account: 'Conto', amount: 1500, kind: 'income' as const },
  { date: '2026-11-10', account: 'Conto', amount: -200, kind: 'expense' as const },
  { date: '2026-12-15', account: 'Conto', amount: -100, kind: 'expense' as const }, // futura
];

test('liquidità a una data: esclude i movimenti successivi', () => {
  const base = { accountName: 'Conto', initialCapital: 300, transactions: txs, openingDate: '2026-01-01' };
  assert.equal(liquidityAt({ ...base, date: '2026-11-30' }), 1600);
  assert.equal(liquidityAt({ ...base, date: '2026-12-31' }), 1500);
  assert.equal(liquidityAt({ ...base, date: '2026-10-01' }), 300);
});

test('rettifica: entrata se il saldo reale è più alto, uscita se è più basso', () => {
  assert.deepEqual(reconciliationAdjustment(1600, 1650.5), { difference: 50.5, kind: 'income', amount: 50.5 });
  assert.deepEqual(reconciliationAdjustment(1600, 1580), { difference: -20, kind: 'expense', amount: 20 });
});

test('rettifica: nessuna se i saldi coincidono al centesimo', () => {
  assert.deepEqual(reconciliationAdjustment(0.1 + 0.2, 0.3), { difference: 0, kind: null, amount: 0 });
});

test('rettifica: funziona anche con saldi negativi', () => {
  assert.deepEqual(reconciliationAdjustment(-50, -120.25), { difference: -70.25, kind: 'expense', amount: 70.25 });
});

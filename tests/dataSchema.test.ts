import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CURRENT_SCHEMA_VERSION, migrateUserData, readSchemaVersion } from '../src/renderer/utils/dataSchema';
import { moneyEquals, roundMoney, sumMoney, sumMoneyBy, toCents } from '../src/renderer/utils/money';

test('importi: somme senza errori di virgola mobile', () => {
  assert.equal(0.1 + 0.2 === 0.3, false);
  assert.equal(sumMoney([0.1, 0.2]), 0.3);
  const tenCents = Array.from({ length: 1000 }, () => 0.1);
  assert.equal(sumMoney(tenCents), 100);
  assert.equal(sumMoneyBy([{ a: 19.99 }, { a: 0.01 }, { a: -5.5 }], (x) => x.a), 14.5);
});

test('importi: arrotondamento al centesimo simmetrico', () => {
  assert.equal(roundMoney(1.005), 1.01);
  assert.equal(roundMoney(-1.005), -1.01);
  assert.equal(roundMoney(512.34567), 512.35);
  assert.equal(roundMoney(-0.001), 0);
  assert.equal(Object.is(roundMoney(-0.001), -0), false);
  assert.equal(toCents(Number.NaN), 0);
  assert.equal(moneyEquals(0.1 + 0.2, 0.3), true);
});

test('schema: un file senza versione è v0 e viene portato alla versione corrente', () => {
  const result = migrateUserData({ transactions: [] });
  assert.equal(readSchemaVersion({ transactions: [] }), 0);
  assert.equal(result.fromVersion, 0);
  assert.equal(result.toVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(result.data.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(result.newerThanApp, false);
});

test('schema v1: normalizza le transazioni senza perdere dati', () => {
  const input = {
    transactions: [
      { id: 'a', date: '2026-11-01', merchant: 'Bar', category: 'Cibo', account: 'Conto', amount: 3.456, kind: 'expense', note: '', createdAt: 1 },
      { id: 'a', date: '2026-11-02', merchant: 'Doppio', category: 'Cibo', account: 'Conto', amount: -10, kind: 'expense' },
      { date: '2026-11-03', merchant: 'Stipendio', category: 'Lavoro', account: 'Conto', amount: '1500,5', kind: 'income' },
      null,
    ],
    recurringTransactions: [{ id: 'r', amount: 9.999 }],
    openingCash: 100.004,
  };
  const before = JSON.stringify(input);
  const { data, changes } = migrateUserData(input);
  const txs = data.transactions as Array<Record<string, unknown>>;

  assert.equal(JSON.stringify(input), before, 'l\'input non deve essere modificato');
  assert.equal(txs.length, 3);
  assert.equal(txs[0].amount, -3.46, 'uscita salvata positiva → negativa e arrotondata');
  assert.equal(txs[0].id, 'a');
  assert.notEqual(txs[1].id, 'a', 'id duplicato sostituito');
  assert.equal(txs[1].amount, -10);
  assert.equal(txs[1].subcategory, '');
  assert.equal(typeof txs[1].createdAt, 'number');
  assert.equal(typeof txs[2].id, 'string');
  assert.equal(txs[2].amount, 1500.5);
  assert.equal(txs[2].needsReimbursement, false);
  assert.equal((data.recurringTransactions as Array<Record<string, unknown>>)[0].amount, 10);
  assert.equal(data.openingCash, 100);
  assert.ok(changes.length > 0);
});

test('schema: le entrate negative non vengono cambiate di segno', () => {
  const { data } = migrateUserData({ transactions: [{ id: 'x', amount: -20, kind: 'income' }] });
  assert.equal((data.transactions as Array<Record<string, unknown>>)[0].amount, -20);
});

test('schema: un file già alla versione corrente resta invariato', () => {
  const input = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    transactions: [{ id: 'z', amount: 1.234, kind: 'income' }],
  };
  const { data, changes } = migrateUserData(input);
  assert.equal(data, input);
  assert.deepEqual(changes, []);
});

test('schema: un file di una versione più recente non viene toccato', () => {
  const input = { schemaVersion: CURRENT_SCHEMA_VERSION + 1, transactions: [{ id: 'n', amount: 1.234, futureField: true }] };
  const result = migrateUserData(input);
  assert.equal(result.newerThanApp, true);
  assert.equal(result.data, input);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateUserData } from '../src/renderer/utils/dataValidation';

test('un file già corretto passa senza correzioni', () => {
  const tx = {
    id: 't1', createdAt: 1, date: '2026-11-03', merchant: 'Bar', category: 'Cibo', subcategory: '',
    account: 'Conto', amount: -3.5, kind: 'expense', note: '',
  };
  const { data, repairs } = validateUserData({ transactions: [tx], openingCash: 100 });
  assert.deepEqual(repairs, []);
  assert.equal(data.transactions?.[0].amount, -3.5);
  assert.equal(data.openingCash, 100);
});

test('importi come testo, date con orario e kind sconosciuto vengono corretti', () => {
  const { data, repairs } = validateUserData({
    transactions: [
      { id: 't1', date: '2026-11-03T10:00:00.000Z', amount: '12,345', kind: 'boh', merchant: 7 },
    ],
  });
  const tx = data.transactions![0];
  assert.equal(tx.amount, 12.35);
  assert.equal(tx.date, '2026-11-03');
  assert.equal(tx.kind, 'expense');
  assert.equal(tx.merchant, '7');
  assert.equal(tx.note, '');
  assert.ok(repairs.length > 0);
});

test('le voci non oggetto vengono scartate, quelle senza id ricevono un id unico', () => {
  const { data } = validateUserData({
    assets: [null, { name: 'ETF', quantity: '3', unitValue: 100 }, { id: 'a', name: 'B' }, { id: 'a', name: 'C' }],
  });
  assert.equal(data.assets?.length, 3);
  assert.equal(data.assets?.[0].quantity, 3);
  const ids = new Set(data.assets?.map((a) => a.id));
  assert.equal(ids.size, 3);
});

test('i campi sconosciuti restano nel record', () => {
  const { data } = validateUserData({ transactions: [{ id: 't', amount: 1, kind: 'income', futureField: 'x' }] });
  assert.equal((data.transactions![0] as Record<string, unknown>).futureField, 'x');
});

test('liste annidate: sottocategorie di budget e rinegoziazioni del mutuo', () => {
  const { data } = validateUserData({
    budgetCategories: [{ id: 'b', name: 'Casa', limit: '500', subcategories: [{ name: 'Luce', limit: '50,5' }, 3] }],
    mortgages: [{ id: 'm', principal: '150000', renegotiations: [{ date: '2026-01-01', newAnnualRatePercent: '2,5' }] }],
  });
  assert.equal(data.budgetCategories?.[0].limit, 500);
  assert.equal(data.budgetCategories?.[0].subcategories.length, 1);
  assert.equal(data.budgetCategories?.[0].subcategories[0].limit, 50.5);
  assert.equal(data.mortgages?.[0].principal, 150000);
  assert.equal(data.mortgages?.[0].type, 'french');
  assert.equal(data.mortgages?.[0].renegotiations[0].newAnnualRatePercent, 2.5);
});

test('le liste assenti restano assenti (non si azzerano i dati in memoria)', () => {
  const { data } = validateUserData({ theme: 'dark' });
  assert.equal(data.transactions, undefined);
  assert.equal(data.assets, undefined);
  assert.equal(data.rest.theme, 'dark');
});

test('date: formato italiano convertito, data sconosciuta lasciata com\'è, data mancante presa da createdAt', () => {
  const createdAt = new Date(2026, 2, 14, 12).getTime();
  const { data, repairs } = validateUserData({
    transactions: [
      { id: 'a', date: '03/11/2026', amount: 1, kind: 'income' },
      { id: 'b', date: 'ieri sera', amount: 1, kind: 'income' },
      { id: 'c', createdAt, amount: 1, kind: 'income' },
    ],
  });
  assert.equal(data.transactions?.[0].date, '2026-11-03');
  assert.equal(data.transactions?.[1].date, 'ieri sera');
  assert.equal(data.transactions?.[2].date, '2026-03-14');
  assert.ok(repairs.some((r) => r.includes('non riconosciuta')));
});

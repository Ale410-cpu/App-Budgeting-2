import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAccountBalances, currentAssetQuantity } from '../src/renderer/utils/accountBalances';

const base = {
  accountNames: ['Conto principale', 'Trade Republic'],
  initialCapitals: { 'Conto principale': 1000, 'Trade Republic': 500 },
  transactions: [],
  assets: [],
  assetTransactions: [],
  tickerPrices: {},
  openingDate: '2026-01-01',
};

test('liquidità = capitale iniziale + entrate − uscite', () => {
  const [main] = computeAccountBalances({
    ...base,
    transactions: [
      { date: '2026-02-01', account: 'Conto principale', amount: 2000, kind: 'income' },
      { date: '2026-02-03', account: 'Conto principale', amount: -300, kind: 'expense' },
      { date: '2026-02-04', account: 'Conto principale', amount: 200, kind: 'expense' }, // segno positivo: conta come uscita
    ],
  });
  assert.equal(main.rangeIncomes, 2000);
  assert.equal(main.rangeExpenses, 500);
  assert.equal(main.liquidity, 2500);
  assert.equal(main.totalBalance, 2500);
});

test('esclude transazioni prima della data di apertura e di altri conti', () => {
  const [main, tr] = computeAccountBalances({
    ...base,
    transactions: [
      { date: '2025-12-31', account: 'Conto principale', amount: 999, kind: 'income' },
      { date: '2026-01-01', account: 'Conto principale', amount: 10, kind: 'income' },
      { date: '2026-03-01', account: 'Trade Republic', amount: -50, kind: 'expense' },
    ],
  });
  assert.equal(main.liquidity, 1010);
  assert.equal(tr.liquidity, 450);
});

test('include tutto lo storico, anche le transazioni future', () => {
  const [main] = computeAccountBalances({
    ...base,
    transactions: [{ date: '2099-01-01', account: 'Conto principale', amount: 5, kind: 'income' }],
  });
  assert.equal(main.liquidity, 1005);
});

test('conto senza capitale iniziale parte da zero e può andare in negativo', () => {
  const [acc] = computeAccountBalances({
    ...base,
    accountNames: ['Carta'],
    transactions: [{ date: '2026-05-01', account: 'Carta', amount: -80, kind: 'expense' }],
  });
  assert.equal(acc.initialCapital, 0);
  assert.equal(acc.liquidity, -80);
});

test('asset: prezzo di mercato se disponibile, altrimenti valore unitario', () => {
  const [, tr] = computeAccountBalances({
    ...base,
    assets: [
      { id: 'a1', institution: ' trade republic ', quantity: 10, unitValue: 50, ticker: 'vwce' },
      { id: 'a2', institution: 'Trade Republic', quantity: 2, unitValue: 100 },
      { id: 'a3', institution: 'Altro broker', quantity: 1, unitValue: 1000 },
    ],
    tickerPrices: { VWCE: { price: 120 } },
  });
  assert.equal(tr.assetsValue, 10 * 120 + 2 * 100);
  assert.equal(tr.totalBalance, 500 + 1400);
});

test('quantità asset: dai movimenti se presenti, altrimenti quella salvata', () => {
  const asset = { id: 'a1', institution: 'X', quantity: 99, unitValue: 1 };
  assert.equal(currentAssetQuantity(asset, []), 99);
  assert.equal(
    currentAssetQuantity(asset, [
      { assetId: 'a1', kind: 'buy', quantity: 10 },
      { assetId: 'a1', kind: 'sell', quantity: 3 },
      { assetId: 'altro', kind: 'buy', quantity: 1000 },
    ]),
    7
  );
});

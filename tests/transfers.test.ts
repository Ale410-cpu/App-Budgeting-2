import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTransferPair, expandWithTransferLegs, findTransferLegs, transferDescription } from '../src/renderer/utils/transfers';
import { computeAccountBalances } from '../src/renderer/utils/accountBalances';
import { computeCashbackAccrual } from '../src/renderer/utils/cashback';

const pair = buildTransferPair({
  transferId: 't1', outId: 'a', inId: 'b', createdAt: 100, date: '2026-11-05',
  fromAccount: 'Conto principale', toAccount: 'Revolut', amount: -250,
});

test('giroconto: uscita sul conto di partenza ed entrata su quello di arrivo, collegate', () => {
  const [out, inn] = pair;
  assert.equal(out.account, 'Conto principale');
  assert.equal(out.kind, 'expense');
  assert.equal(out.amount, -250);
  assert.equal(inn.account, 'Revolut');
  assert.equal(inn.kind, 'income');
  assert.equal(inn.amount, 250);
  assert.equal(out.transferId, inn.transferId);
  assert.equal(out.merchant, 'Giroconto verso Revolut');
  assert.equal(transferDescription(out), '');
});

test('giroconto: sposta liquidità senza cambiare il totale', () => {
  const balances = computeAccountBalances({
    accountNames: ['Conto principale', 'Revolut'],
    initialCapitals: { 'Conto principale': 1000 },
    transactions: pair,
    assets: [], assetTransactions: [], tickerPrices: {}, openingDate: '2026-01-01',
  });
  assert.equal(balances[0].liquidity, 750);
  assert.equal(balances[1].liquidity, 250);
  assert.equal(balances[0].liquidity + balances[1].liquidity, 1000);
});

test('giroconto: non genera cashback sul conto di partenza', () => {
  assert.equal(computeCashbackAccrual({ account: 'Conto principale', percentage: 1 }, pair, '2026-11').accrued, 0);
});

test('giroconto: descrizione personalizzata su entrambe le righe', () => {
  const [out, inn] = buildTransferPair({ transferId: 't', outId: 'x', inId: 'y', createdAt: 1, date: '2026-01-01', fromAccount: 'A', toAccount: 'B', amount: 10, description: 'Fondo emergenza' });
  assert.equal(out.merchant, 'Fondo emergenza');
  assert.equal(inn.merchant, 'Fondo emergenza');
  assert.equal(transferDescription(out), 'Fondo emergenza');
});

test('trova le due righe da una qualsiasi ed elimina sempre entrambe', () => {
  const all = [...pair, { id: 'c', kind: 'expense' as const }];
  assert.equal(findTransferLegs(all, 'b').out?.id, 'a');
  assert.equal(findTransferLegs(all, 'a').in?.id, 'b');
  assert.deepEqual(findTransferLegs(all, 'c'), {});
  assert.deepEqual(expandWithTransferLegs(all, ['b']).sort(), ['a', 'b']);
  assert.deepEqual(expandWithTransferLegs(all, ['c']), ['c']);
});

test('riepilogo: i giroconti restano fuori da entrate, uscite e saldo netto', async () => {
  const { summarizeTransactions } = await import('../src/renderer/utils/transfers');
  const summary = summarizeTransactions([
    ...pair,
    { amount: 1500, kind: 'income', category: 'Stipendio' },
    { amount: -40, kind: 'expense', category: 'Spesa' },
    { amount: -100, kind: 'expense', category: 'Trasferimenti' },
  ]);
  assert.equal(summary.totalIncome, 1500);
  assert.equal(summary.totalExpense, 40);
  assert.equal(summary.netTotal, 1460);
  assert.equal(summary.incomeCount, 1);
  assert.equal(summary.expenseCount, 1);
  assert.equal(summary.transferCount, 3);
  assert.equal(summary.transferIn, 250);
  assert.equal(summary.transferOut, 350);
  assert.equal(summary.totalCount, 5);
  assert.equal(summary.avgTransaction, 770);
});

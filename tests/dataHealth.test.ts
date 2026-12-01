import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDataHealthChecks, issuesToNotify, type HealthInput } from '../src/renderer/utils/dataHealth';

const tx = (id: string, date: string, merchant: string, amount: number, kind: 'expense' | 'income' = 'expense', account = 'Conto principale', subcategory = '') =>
  ({ id, date, merchant, amount, kind, account, subcategory });

const empty: HealthInput = {
  openingDate: '2026-01-01',
  transactions: [],
  assets: [],
  assetTransactions: [],
  mortgages: [],
  accounts: [],
};

const kinds = (input: Partial<HealthInput>) => runDataHealthChecks({ ...empty, ...input }).map((i) => i.kind);

test('dati puliti: nessuna segnalazione', () => {
  assert.deepEqual(
    kinds({
      transactions: [tx('a', '2026-02-01', 'Bar', -3), tx('b', '2026-02-01', 'Bar', -4)],
      accounts: [{ name: 'Conto principale', liquidity: 100 }],
    }),
    []
  );
});

test('transazioni prima della data di apertura', () => {
  const [issue] = runDataHealthChecks({ ...empty, transactions: [tx('a', '2025-12-31', 'X', -1), tx('b', '2026-01-01', 'Y', -1)] });
  assert.equal(issue.kind, 'before-opening');
  assert.deepEqual(issue.link, { type: 'transactions', ids: ['a'] });
});

test('asset in negativo, anche se poi la quantità torna positiva', () => {
  const issues = runDataHealthChecks({
    ...empty,
    assets: [{ id: 'etf', name: 'VWCE' }, { id: 'ok', name: 'BTC' }],
    assetTransactions: [
      { assetId: 'etf', date: '2026-01-10', kind: 'buy', quantity: 5 },
      { assetId: 'etf', date: '2026-02-10', kind: 'sell', quantity: 8 },
      { assetId: 'etf', date: '2026-03-10', kind: 'buy', quantity: 10 },
      { assetId: 'ok', date: '2026-01-10', kind: 'buy', quantity: 1 },
      { assetId: 'ok', date: '2026-02-10', kind: 'sell', quantity: 1 },
    ],
  });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, 'negative-asset');
  assert.match(issues[0].title, /VWCE/);
});

test('doppioni: stessi dati anche con maiuscole e segni diversi', () => {
  const issues = runDataHealthChecks({
    ...empty,
    transactions: [
      tx('a', '2026-03-01', 'Esselunga', -54.3),
      tx('b', '2026-03-01', ' esselunga ', 54.3, 'expense', 'conto principale'),
      tx('c', '2026-03-02', 'Esselunga', -54.3),
      tx('d', '2026-03-01', 'Esselunga', 54.3, 'income'),
    ],
  });
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0].link, { type: 'transactions', ids: ['a', 'b'] });
});

test('rate del mutuo non registrate', () => {
  const [issue] = runDataHealthChecks({
    ...empty,
    mortgages: [
      { id: 'm1', name: 'Casa', unpostedDates: ['2026-11-01', '2026-10-01'] },
      { id: 'm2', name: 'In regola', unpostedDates: [] },
    ],
  });
  assert.equal(issue.kind, 'mortgage-unposted');
  assert.equal(issue.id, 'mortgage-unposted:m1:2026-11-01');
  assert.match(issue.title, /2 rate scadute non registrate/);
  assert.match(issue.detail, /dal 01\/10\/2026 al 01\/11\/2026/);
});

test('cashback due volte nello stesso mese, non in mesi diversi', () => {
  const issues = runDataHealthChecks({
    ...empty,
    transactions: [
      tx('a', '2026-11-02', 'Cashback: Revolut', 5, 'income', 'Revolut', 'Cashback'),
      tx('b', '2026-11-20', 'Cashback: Revolut', 5, 'income', 'Revolut', 'Cashback'),
      tx('c', '2026-12-02', 'Cashback: Revolut', 5, 'income', 'Revolut', 'Cashback'),
      tx('d', '2026-11-02', 'Cashback maturato: TR Saveback', 3, 'income', 'TR', 'Cashback'),
    ],
  });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, 'cashback-twice');
  assert.deepEqual(issues[0].link, { type: 'transactions', ids: ['a', 'b'] });
});

test('liquidità negativa: segnalata tranne per carte e conti archiviati', () => {
  const issues = runDataHealthChecks({
    ...empty,
    accounts: [
      { name: 'Conto principale', liquidity: -10, type: 'corrente' },
      { name: 'Amex', liquidity: -500, type: 'carta' },
      { name: 'Vecchio', liquidity: -1, type: 'corrente', archived: true },
      { name: 'Quasi zero', liquidity: -0.001, type: 'corrente' },
    ],
  });
  assert.deepEqual(issues.map((i) => i.link), [{ type: 'account', name: 'Conto principale' }]);
});

test('l\'id cambia se cambiano le transazioni coinvolte', () => {
  const one = runDataHealthChecks({ ...empty, transactions: [tx('a', '2025-01-01', 'X', -1)] })[0].id;
  const same = runDataHealthChecks({ ...empty, transactions: [tx('a', '2025-01-01', 'X', -1)] })[0].id;
  const more = runDataHealthChecks({ ...empty, transactions: [tx('a', '2025-01-01', 'X', -1), tx('b', '2025-01-02', 'Y', -1)] })[0].id;
  assert.equal(one, same);
  assert.notEqual(one, more);
});

test('da notificare: esclude ignorate e già notificate', () => {
  const issues = runDataHealthChecks({
    ...empty,
    accounts: [
      { name: 'A', liquidity: -1 },
      { name: 'B', liquidity: -1 },
      { name: 'C', liquidity: -1 },
    ],
  });
  const result = issuesToNotify(issues, new Set([issues[0].id]), new Set([issues[1].id]));
  assert.deepEqual(result.map((i) => i.link), [{ type: 'account', name: 'C' }]);
});

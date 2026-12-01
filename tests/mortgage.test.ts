import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frenchMonthlyPayment, simulateMortgage, simulateMortgageTimeline } from '../src/renderer/utils/financeSim';

const close = (actual: number, expected: number, tolerance = 0.01) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} non è vicino a ${expected}`);

test('rata francese: formula standard e tasso zero', () => {
  close(frenchMonthlyPayment(100000, 0.0025, 240), 100000 * 0.0025 / (1 - Math.pow(1.0025, -240)));
  close(frenchMonthlyPayment(120000, 0, 240), 500);
  assert.equal(frenchMonthlyPayment(0, 0.01, 120), 0);
});

test('francese: rata costante, capitale restituito per intero', () => {
  const r = simulateMortgage({ principal: 200000, years: 25, annualRatePercent: 3.5, type: 'french' });
  assert.equal(r.schedule.length, 300);
  close(r.totalPrincipal, 200000);
  close(r.schedule[r.schedule.length - 1].remaining, 0);
  for (const row of r.schedule) close(row.payment, r.monthlyPayment);
  close(r.totalPaid, r.totalPrincipal + r.totalInterest);
  // tasso effettivo annuo: (1+i)^12 = 1.035
  const monthlyRate = Math.pow(1.035, 1 / 12) - 1;
  close(r.schedule[0].interest, 200000 * monthlyRate);
});

test('italiano: quota capitale costante, rata decrescente', () => {
  const r = simulateMortgage({ principal: 120000, years: 10, annualRatePercent: 4, type: 'italian' });
  assert.equal(r.schedule.length, 120);
  for (const row of r.schedule) close(row.principal, 1000);
  assert.ok(r.schedule[0].payment > r.schedule[119].payment);
  close(r.totalPrincipal, 120000);
});

test('versamento extra: estinzione anticipata e meno interessi', () => {
  const base = simulateMortgage({ principal: 150000, years: 20, annualRatePercent: 3, type: 'french' });
  const extra = simulateMortgage({ principal: 150000, years: 20, annualRatePercent: 3, type: 'french', extraMonthlyPayment: 300 });
  assert.ok(extra.schedule.length < base.schedule.length);
  assert.ok(extra.totalInterest < base.totalInterest);
  close(extra.totalPrincipal, 150000);
});

test('timeline: prima rata il mese dopo l\'erogazione, giorno adattato ai mesi corti', () => {
  const t = simulateMortgageTimeline({ principal: 100000, years: 20, annualRatePercent: 3, type: 'french', startDate: '2026-01-15', installmentDay: 31 });
  assert.equal(t.rows.length, 240);
  assert.equal(t.rows[0].date, '2026-02-28');
  assert.equal(t.rows[1].date, '2026-03-31');
  assert.equal(t.rows[2].date, '2026-04-30');
  assert.equal(t.payoffDate, t.rows[239].date);
  close(t.totalPrincipal, 100000);
});

test('timeline senza rinegoziazioni coincide con la simulazione semplice', () => {
  const sim = simulateMortgage({ principal: 180000, years: 30, annualRatePercent: 2.8, type: 'french' });
  const t = simulateMortgageTimeline({ principal: 180000, years: 30, annualRatePercent: 2.8, type: 'french', startDate: '2026-01-01', installmentDay: 1 });
  close(t.initialMonthlyPayment, sim.monthlyPayment);
  close(t.totalInterest, sim.totalInterest, 0.1);
});

test('rinegoziazione: dalla data in poi nuova rata sul capitale residuo', () => {
  const t = simulateMortgageTimeline({
    principal: 100000,
    years: 20,
    annualRatePercent: 4,
    type: 'french',
    startDate: '2026-01-10',
    installmentDay: 10,
    renegotiations: [{ date: '2028-01-01', annualRatePercent: 2, remainingYears: 10 }],
  });
  const before = t.rows.filter((r) => r.date < '2028-01-01');
  const after = t.rows.filter((r) => r.date >= '2028-01-01');
  assert.ok(before.every((r) => r.phase === 0));
  assert.ok(after.every((r) => r.phase === 1));
  assert.equal(after.length, 120);
  const residual = before[before.length - 1].remaining;
  close(after[0].payment, frenchMonthlyPayment(residual, Math.pow(1.02, 1 / 12) - 1, 120));
  close(t.remainingAt('2027-12-31'), residual);
  close(t.remainingAt('2025-01-01'), 100000);
  close(t.totalPrincipal, 100000);
});

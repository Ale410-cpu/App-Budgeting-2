import { parseAmountInput, sanitizeAmountInput, formatAmountInput } from '/Users/alessandromonauni/Desktop/Privato/app-budgeting/src/renderer/utils/amountInput';
import { isoToItalianDate, italianDateToIso } from '/Users/alessandromonauni/Desktop/Privato/app-budgeting/src/renderer/utils/italianDate';

const cases: [string, number][] = [
  ['12,50', 12.5],
  ['12.50', 12.5],
  ['1.234,56', 1234.56],
  ['1,234.56', 1234.56],
  ['1.234', 1234],
  ['1234', 1234],
  ['0,5', 0.5],
  ['1 234,56', 1234.56],
  ['€ 1.234,56', 1234.56],
  ['-12,50', -12.5],
  ['1.234.567,89', 1234567.89],
  ['', 0],
  ['abc', 0],
  ['12,', 12],
  ['12.', 12],
];
let failed = 0;
for (const [input, expected] of cases) {
  const got = parseAmountInput(input);
  const ok = Math.abs(got - expected) < 1e-6;
  if (!ok) { failed++; console.log('FAIL', JSON.stringify(input), got, 'atteso', expected); }
}
console.log('sanitize:', sanitizeAmountInput('1.234,56€'), '|', sanitizeAmountInput('12..5'), '|', sanitizeAmountInput('-12,5'));
console.log('format:', formatAmountInput(1234.5), formatAmountInput(12));
console.log('date:', isoToItalianDate('2026-03-08'), '|', italianDateToIso('08/03/2026'), '|', italianDateToIso('8/3/26'), '|', italianDateToIso('31/02/2026'));
console.log(failed === 0 ? 'TUTTI OK' : `${failed} FALLITI`);

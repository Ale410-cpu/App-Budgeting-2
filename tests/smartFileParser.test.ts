import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  parseCsvText,
  parseExcelBuffer,
  smartParseAmount,
  smartParseDate,
} from '../src/renderer/utils/smartFileParser';

test('date: formato italiano, ISO, con trattini e seriale Excel', () => {
  assert.equal(smartParseDate('03/11/2026'), '2026-11-03');
  assert.equal(smartParseDate('2026-11-03'), '2026-11-03');
  assert.equal(smartParseDate('03-11-2026'), '2026-11-03');
  assert.equal(smartParseDate(new Date(2026, 10, 3)), '2026-11-03');
  assert.equal(smartParseDate(46329), '2026-11-03');
  assert.equal(smartParseDate(''), null);
  assert.equal(smartParseDate(null), null);
});

test('importi: virgola decimale, punto delle migliaia, segno e parentesi', () => {
  assert.equal(smartParseAmount('-1.234,56')?.amount, -1234.56);
  assert.equal(smartParseAmount('-1.234,56')?.kind, 'expense');
  const income = smartParseAmount('+250,00');
  assert.equal(income?.amount, 250);
  assert.equal(income?.kind, 'income');
  assert.equal(smartParseAmount('(100,00)')?.amount, -100);
  assert.equal(smartParseAmount(''), null);
});

test('CSV con punto e virgola: intestazioni riconosciute e righe importate', () => {
  const csv = [
    'Data;Descrizione;Importo',
    '03/11/2026;Supermercato;-45,30',
    '05/11/2026;Stipendio;1.800,00',
  ].join('\n');
  const result = parseCsvText(csv, 'smart', 'Conto test');
  assert.equal(result.fileType, 'csv');
  assert.equal(result.transactions.length, 2);
  const [spesa, stipendio] = result.transactions;
  assert.equal(spesa.date, '2026-11-03');
  assert.equal(spesa.merchant, 'Supermercato');
  assert.equal(spesa.amount, -45.3);
  assert.equal(spesa.kind, 'expense');
  assert.equal(spesa.account, 'Conto test');
  assert.equal(stipendio.amount, 1800);
  assert.equal(stipendio.kind, 'income');
});

test('CSV vuoto: nessun movimento e nessun errore', () => {
  const result = parseCsvText('   ');
  assert.equal(result.transactions.length, 0);
});

test('Excel con colonne Entrate/Uscite separate', () => {
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Data', 'Descrizione', 'Uscite', 'Entrate'],
    ['10/11/2026', 'Bolletta luce', '62,10', ''],
    ['12/11/2026', 'Rimborso', '', '20,00'],
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Movimenti');
  const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  const result = parseExcelBuffer(buffer);
  assert.equal(result.transactions.length, 2);
  const [bolletta, rimborso] = result.transactions;
  assert.equal(bolletta.amount, -62.1);
  assert.equal(bolletta.kind, 'expense');
  assert.equal(rimborso.amount, 20);
  assert.equal(rimborso.kind, 'income');
});

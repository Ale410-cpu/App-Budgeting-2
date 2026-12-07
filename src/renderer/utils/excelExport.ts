import * as XLSX from 'xlsx';
import { type Transaction } from '../types';
import { formatDateToItalian } from './formatters';

export function sanitizeFormulaInjection(value: string | number | undefined): string | number {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^[=+\-@\t\r]/.test(trimmed)) {
      return `'${value}`;
    }
    return value;
  }
  return value ?? '';
}

export function buildTransactionsWorkbook(transactions: Transaction[]) {
  const rows = transactions.map((transaction) => {
    const isIncome = transaction.kind === 'income';
    const amountVal = Math.abs(transaction.amount);
    return {
      'Data': formatDateToItalian(transaction.date),
      'Tipo': isIncome ? 'Deposito' : 'Prelievo',
      'Conto': sanitizeFormulaInjection(transaction.account),
      'Beneficiario': sanitizeFormulaInjection(transaction.merchant),
      'Valuta': 'EUR',
      'Categoria': sanitizeFormulaInjection(transaction.category),
      'Sotto-Categoria': sanitizeFormulaInjection(transaction.subcategory),
      'Note': sanitizeFormulaInjection(transaction.note),
      'Prelievo': !isIncome ? amountVal : '',
      'Deposito': isIncome ? amountVal : '',
    };
  });

  const worksheet = XLSX.utils.json_to_sheet(rows, {
    header: [
      'Data',
      'Tipo',
      'Conto',
      'Beneficiario',
      'Valuta',
      'Categoria',
      'Sotto-Categoria',
      'Note',
      'Prelievo',
      'Deposito'
    ],
  });
  const workbook = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(workbook, worksheet, 'Transazioni');

  return workbook;
}

export function buildImportTemplateWorkbook() {
  const templateRows = [
    {
      'Data': '16/06/2021',
      'Tipo': 'Prelievo',
      'Conto': 'Raiffeisen',
      'Beneficiario': 'POS SKORPION EXPRESS GMBH 16.06.21 21:07:00 EUR',
      'Valuta': 'EUR',
      'Categoria': 'Alimentazione',
      'Sotto-Categoria': 'Ristorante',
      'Note': '',
      'Prelievo': '37,00 €',
      'Deposito': '',
    },
    {
      'Data': '17/06/2021',
      'Tipo': 'Deposito',
      'Conto': 'Conto principale',
      'Beneficiario': 'Stipendio',
      'Valuta': 'EUR',
      'Categoria': 'Entrate',
      'Sotto-Categoria': 'Lavoro',
      'Note': '',
      'Prelievo': '',
      'Deposito': '1500,00 €',
    }
  ];

  const templateSheet = XLSX.utils.json_to_sheet(templateRows, {
    header: [
      'Data',
      'Tipo',
      'Conto',
      'Beneficiario',
      'Valuta',
      'Categoria',
      'Sotto-Categoria',
      'Note',
      'Prelievo',
      'Deposito'
    ],
  });

  const assetTemplateRows = [
    {
      'Nome': 'SWDA.MI',
      'Tipo': 'ETF',
      'Istituto': 'Directa',
      'Quantità': '10',
      'Valore Unitario': '82,50',
      'Ticker': 'SWDA.MI',
      'Note': 'Msci World ETF'
    },
    {
      'Nome': 'Bitcoin',
      'Tipo': 'Altro',
      'Istituto': 'Coinbase',
      'Quantità': '0,05',
      'Valore Unitario': '58000,00',
      'Ticker': 'BTC-USD',
      'Note': 'Crypto'
    }
  ];

  const assetTemplateSheet = XLSX.utils.json_to_sheet(assetTemplateRows, {
    header: [
      'Nome',
      'Tipo',
      'Istituto',
      'Quantità',
      'Valore Unitario',
      'Ticker',
      'Note'
    ]
  });

  const swdaTransactionsRows = [
    {
      'Data': '10/03/25',
      'Azioni': '0,0139',
      'Prezzo': '35,96 €',
      'Commissioni': '1,00 €',
      'Valore': '0,50 €'
    },
    {
      'Data': '12/03/25',
      'Azioni': '10,0000',
      'Prezzo': '82,50 €',
      'Commissioni': '1,50 €',
      'Valore': '826,50 €'
    }
  ];

  const swdaSheet = XLSX.utils.json_to_sheet(swdaTransactionsRows, {
    header: [
      'Data',
      'Azioni',
      'Prezzo',
      'Commissioni',
      'Valore'
    ]
  });

  const instructionsSheet = XLSX.utils.aoa_to_sheet([
    ['Importazione guidata in Excel'],
    ['1. FOGLIO TRANSAZIONI (Transazioni generali):'],
    ['Compila il foglio "Transazioni" con le tue spese ed entrate giornaliere.'],
    ['Colonne: Data, Tipo, Conto, Beneficiario, Valuta, Categoria, Sotto-Categoria, Note, Prelievo, Deposito.'],
    ['Usa date nel formato italiano (es. DD/MM/YYYY o DD/MM/YY).'],
    [''],
    ['2. FOGLIO ASSET (Importazione Asset patrimoniali):'],
    ['Compila il foglio "Asset" con gli investimenti o beni patrimoniali che possiedi.'],
    ['Colonne: Nome, Tipo, Istituto, Quantità, Valore Unitario, Ticker, Note.'],
    ['Tipo consigliati: "ETF", "Azioni", "Obbligazioni", "Liquidità", "Fondo", "Altro".'],
    [''],
    ['3. FOGLI DI DETTAGLIO ASSET (Transazioni relative a ciascun Asset):'],
    ['Puoi creare un foglio Excel separato denominato ESATTAMENTE come il "Nome" dell\'asset (es. "SWDA.MI" o "Bitcoin").'],
    ['In quel foglio, compila le transazioni di acquisto o vendita di quell\'asset con queste esatte colonne:'],
    ['Data, Azioni, Prezzo, Commissioni, Valore.'],
    ['La colonna "Azioni" rappresenta la quantità di quote acquistate (numero positivo) o vendute (numero negativo).'],
    ['La colonna "Prezzo" è il prezzo di carico unitario, "Commissioni" sono i costi e "Valore" è il totale dell\'operazione.'],
  ]);

  const workbook = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(workbook, templateSheet, 'Transazioni');
  XLSX.utils.book_append_sheet(workbook, assetTemplateSheet, 'Asset');
  XLSX.utils.book_append_sheet(workbook, swdaSheet, 'SWDA.MI');
  XLSX.utils.book_append_sheet(workbook, instructionsSheet, 'Istruzioni');

  return workbook;
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** File Excel con tutte le transazioni, pronto da salvare. */
export function transactionsWorkbookBlob(transactions: Transaction[]): Blob {
  const buffer = XLSX.write(buildTransactionsWorkbook(transactions), { bookType: 'xlsx', type: 'array' });
  return new Blob([buffer], { type: XLSX_MIME });
}

/** File Excel di esempio per l'import, pronto da salvare. */
export function importTemplateWorkbookBlob(): Blob {
  const buffer = XLSX.write(buildImportTemplateWorkbook(), { bookType: 'xlsx', type: 'array' });
  return new Blob([buffer], { type: XLSX_MIME });
}

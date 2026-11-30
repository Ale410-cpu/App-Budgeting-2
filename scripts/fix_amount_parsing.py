#!/usr/bin/env python3
"""Sostituisce i parsing manuali degli importi con parseAmountInput (virgola o punto)."""
import sys

REPLACEMENTS = [
    # Prima le forme più specifiche (contengono .replace(',', '.')).
    ("Number(draft.amount.replace(',', '.'))", "parseAmountInput(draft.amount)", 1),
    ("Number(assetTxDraft.quantity.replace(',', '.'))", "parseAmountInput(assetTxDraft.quantity)", 1),
    ("Number(assetTxDraft.unitValue.replace(',', '.'))", "parseAmountInput(assetTxDraft.unitValue)", 1),
    ("Number(budgetDraft.limitPercent.replace(',', '.'))", "parseAmountInput(budgetDraft.limitPercent)", 1),
    ("Number(budgetDraft.limit.replace(',', '.'))", "parseAmountInput(budgetDraft.limit)", 1),
    ("Number(subcategory.limitPercent.replace(',', '.'))", "parseAmountInput(subcategory.limitPercent)", 1),
    ("Number(subcategory.limit.replace(',', '.'))", "parseAmountInput(subcategory.limit)", 1),
    ("Number(assetDraft.quantity.replace(',', '.'))", "parseAmountInput(assetDraft.quantity)", 1),
    ("Number(assetDraft.unitValue.replace(',', '.'))", "parseAmountInput(assetDraft.unitValue)", 1),
    # Poi le forme generiche.
    ("Number(draft.amount)", "parseAmountInput(draft.amount)", 2),
    ("(Number(draft.limitPercent) || 0)", "(parseAmountInput(draft.limitPercent) || 0)", 1),
    ("(Number(subcategory.limitPercent) || 0)", "(parseAmountInput(subcategory.limitPercent) || 0)", 1),
    ("parseFloat(filterMinAmount)", "parseAmountInput(filterMinAmount)", 1),
    ("parseFloat(filterMaxAmount)", "parseAmountInput(filterMaxAmount)", 1),
    ("parseFloat(recurringDraft.amount)", "parseAmountInput(recurringDraft.amount)", 1),
    ("parseInt(recurringDraft.dayOfMonth, 10)", "parseAmountInput(recurringDraft.dayOfMonth)", 2),
    ("parseInt(recurringDraft.dayOfWeek, 10)", "parseAmountInput(recurringDraft.dayOfWeek)", 2),
    ("parseInt(recurringDraft.intervalDays, 10)", "parseAmountInput(recurringDraft.intervalDays)", 2),
    ("parseFloat(pacDraft.amount)", "parseAmountInput(pacDraft.amount)", 1),
    ("parseInt(pacDraft.dayOfMonth, 10)", "parseAmountInput(pacDraft.dayOfMonth)", 2),
    ("parseFloat(mortgageDraft.principal)", "parseAmountInput(mortgageDraft.principal)", 2),
    ("parseInt(mortgageDraft.years, 10)", "parseAmountInput(mortgageDraft.years)", 2),
    ("parseFloat(mortgageDraft.annualRatePercent)", "parseAmountInput(mortgageDraft.annualRatePercent)", 2),
    ("parseInt(mortgageDraft.installmentDay, 10)", "parseAmountInput(mortgageDraft.installmentDay)", 2),
    ("parseFloat(renegotiationDraft.newAnnualRatePercent)", "parseAmountInput(renegotiationDraft.newAnnualRatePercent)", 2),
    ("parseInt(renegotiationDraft.newRemainingYears, 10)", "parseAmountInput(renegotiationDraft.newRemainingYears)", 2),
    ("parseFloat(mortgageDraft.extraMonthlyPayment)", "parseAmountInput(mortgageDraft.extraMonthlyPayment)", 1),
    ("Number(newAsset.unitValue)", "parseAmountInput(newAsset.unitValue)", 2),
    ("Number(event.target.value) || 0", "parseAmountInput(event.target.value) || 0", 1),
    ("event.target.value === '' ? 0 : Number(event.target.value)", "event.target.value === '' ? 0 : parseAmountInput(event.target.value)", 1),
]

for path in sys.argv[1:]:
    with open(path, encoding='utf-8') as fh:
        content = fh.read()
    for old, new, expected in REPLACEMENTS:
        found = content.count(old)
        if found != expected:
            print(f'  ATTENZIONE {path}: "{old}" trovato {found} volte (attesi {expected})')
        content = content.replace(old, new)
    with open(path, 'w', encoding='utf-8') as fh:
        fh.write(content)
    print(f'{path}: aggiornato')

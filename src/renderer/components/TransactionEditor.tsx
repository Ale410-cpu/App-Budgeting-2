import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { type BudgetCategory, type Transaction, type TransactionDraft, type TransactionKind } from '../types';
import { parseAmountInput } from '../utils/amountInput';
import { isTransferCategory } from '../utils/cashback';
import { formatDisplayDate, formatEuro, formatLongDate } from '../utils/formatters';
import { formatNumber } from '../utils/italianNumber';
import { AmountInput } from './AmountInput';
import { AutocompleteInput } from './AutocompleteInput';
import { DateInput } from './DateInput';

export function TransactionEditor({
  mode,
  draft,
  editingTransaction,
  categoryOptions,
  subcategoryOptions,
  accountOptions,
  candidateExpenses,
  allTransactions,
  budgetCategories,
  onChange,
  onSubmit,
  onReset,
  onDelete,
}: {
  mode: 'create' | 'edit';
  draft: TransactionDraft;
  editingTransaction: Transaction | null;
  categoryOptions: string[];
  subcategoryOptions: string[];
  accountOptions: string[];
  candidateExpenses: Transaction[];
  allTransactions: Transaction[];
  budgetCategories: BudgetCategory[];
  onChange: <K extends keyof TransactionDraft>(field: K, value: TransactionDraft[K]) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onReset: () => void;
  onDelete: () => void;
}) {
  const [isCustomAccount, setIsCustomAccount] = useState<boolean>(false);
  const [newAccountName, setNewAccountName] = useState<string>('');

  useEffect(() => {
    if (isCustomAccount && accountOptions.includes(draft.account)) {
      setIsCustomAccount(false);
      setNewAccountName('');
    }
  }, [draft.account, accountOptions, isCustomAccount]);

  // Sottocategorie suggerite nel modulo: solo quelle legate alla categoria
  // inserita (definite nel budget o già usate in passato con la stessa
  // categoria). Il campo resta a testo libero: inserirne una nuova è
  // sempre possibile digitandola direttamente.
  const normalizedCategory = draft.category.trim().toLowerCase();
  const matchedBudgetCategory = normalizedCategory
    ? (budgetCategories.find((category) => category.name.trim().toLowerCase() === normalizedCategory) ?? null)
    : null;

  const subcategorySuggestions = useMemo(() => {
    if (!normalizedCategory) return subcategoryOptions;

    const tied = new Set<string>();
    matchedBudgetCategory?.subcategories.forEach((subcategory) => {
      const name = subcategory.name.trim();
      if (name) tied.add(name);
    });
    allTransactions.forEach((transaction) => {
      if (transaction.category.trim().toLowerCase() !== normalizedCategory) return;
      const name = transaction.subcategory.trim();
      if (name) tied.add(name);
    });

    // Categoria non presente nel budget e mai usata: comportamento precedente.
    if (!matchedBudgetCategory && tied.size === 0) return subcategoryOptions;

    return Array.from(tied).sort((a, b) => a.localeCompare(b, 'it', { sensitivity: 'base' }));
  }, [normalizedCategory, matchedBudgetCategory, subcategoryOptions, allTransactions]);

  const showSubcategoryHint = Boolean(normalizedCategory && matchedBudgetCategory && subcategorySuggestions.length === 0);

  const handleConfirmNewAccount = (nameToConfirm: string) => {
    const trimmed = nameToConfirm.trim();
    if (!trimmed) {
      handleCancelNewAccount();
      return;
    }

    const existing = accountOptions.find((acc) => acc.toLowerCase() === trimmed.toLowerCase());
    if (existing) {
      onChange('account', existing);
      setIsCustomAccount(false);
      setNewAccountName('');
      return;
    }

    onChange('account', trimmed);
    setIsCustomAccount(false);
    setNewAccountName('');
  };

  const handleCancelNewAccount = () => {
    setNewAccountName('');
    setIsCustomAccount(false);
    const fallback = accountOptions.includes(draft.account) ? draft.account : (accountOptions[0] || 'Conto principale');
    onChange('account', fallback);
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isCustomAccount) {
      const trimmed = newAccountName.trim();
      if (!trimmed) {
        handleCancelNewAccount();
        return;
      }
      const existing = accountOptions.find((acc) => acc.toLowerCase() === trimmed.toLowerCase());
      if (existing) {
        onChange('account', existing);
        setIsCustomAccount(false);
      } else {
        onChange('account', trimmed);
        setIsCustomAccount(false);
        setNewAccountName('');
      }
    }
    onSubmit(event);
  };

  return (
    <article className="panel editor-panel">
      <div className="panel-header">
        <div>
          <p className="panel-title">{mode === 'edit' ? 'Modifica transazione' : 'Nuova transazione'}</p>
          <h4>{mode === 'edit' ? 'Aggiorna il movimento selezionato' : 'Crea un nuovo movimento nel registro'}</h4>
        </div>
      </div>

      <form className="transaction-form" onSubmit={handleFormSubmit}>
        <div className="form-grid">
          <label className="form-field">
            <span>Data</span>
            <DateInput value={draft.date} onChange={(event) => onChange('date', event.target.value)} required />
          </label>
          <label className="form-field">
            <span>{draft.isTransfer ? 'Descrizione' : 'Esercente'}</span>
            <input
              value={draft.merchant}
              onChange={(event) => onChange('merchant', event.target.value)}
              placeholder={draft.isTransfer ? 'Facoltativa (es. Fondo emergenza)' : 'Nome esercente'}
              required={!draft.isTransfer}
            />
          </label>
          {!draft.isTransfer && (<>
          <label className="form-field">
            <span>Categoria</span>
            <AutocompleteInput
              value={draft.category}
              onChange={(value) => onChange('category', value)}
              options={categoryOptions}
              placeholder="Categoria budget"
              required
              ariaLabel="Categoria"
            />
          </label>
          <label className="form-field">
            <span>Sottocategoria</span>
            <AutocompleteInput
              value={draft.subcategory}
              onChange={(value) => onChange('subcategory', value)}
              options={subcategorySuggestions}
              placeholder="Sottocategoria facoltativa"
              ariaLabel="Sottocategoria"
            />
            {showSubcategoryHint ? (
              <span style={{ fontSize: '0.72rem', color: 'var(--muted)', marginTop: '4px', display: 'block' }}>
                Nessuna sottocategoria associata a «{draft.category.trim()}»: digita direttamente nel campo per inserirne una nuova.
              </span>
            ) : null}
          </label>
          </>)}
          <label className="form-field">
            <span>{draft.isTransfer ? 'Da conto' : 'Conto'}</span>
            {!isCustomAccount ? (
              <select
                value={accountOptions.includes(draft.account) ? draft.account : (draft.account ? '__CUSTOM__' : '')}
                onChange={(event) => {
                  const val = event.target.value;
                  if (val === '__NEW__') {
                    setIsCustomAccount(true);
                    setNewAccountName('');
                  } else if (val === '__CUSTOM__') {
                    setIsCustomAccount(true);
                    setNewAccountName(draft.account);
                  } else {
                    setIsCustomAccount(false);
                    onChange('account', val);
                  }
                }}
                required
              >
                <option value="" disabled>-- Seleziona un conto --</option>
                {accountOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
                {!accountOptions.includes(draft.account) && draft.account ? (
                  <option value="__CUSTOM__">{draft.account} (Nuovo)</option>
                ) : null}
                <option value="__NEW__" style={{ fontWeight: 600, color: 'var(--accent)' }}>
                  + Inserisci nuovo conto...
                </option>
              </select>
            ) : (
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center', width: '100%' }}>
                <input
                  type="text"
                  value={newAccountName}
                  onChange={(event) => setNewAccountName(event.target.value)}
                  placeholder="Nome del nuovo conto"
                  autoFocus
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      handleConfirmNewAccount(newAccountName);
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      handleCancelNewAccount();
                    }
                  }}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="pill pill-primary"
                  style={{ padding: '6px 10px', fontSize: '0.78rem', whiteSpace: 'nowrap', cursor: 'pointer' }}
                  onClick={() => handleConfirmNewAccount(newAccountName)}
                >
                  OK
                </button>
                <button
                  type="button"
                  className="pill"
                  style={{ padding: '6px 10px', fontSize: '0.78rem', whiteSpace: 'nowrap', cursor: 'pointer' }}
                  onClick={handleCancelNewAccount}
                >
                  Annulla
                </button>
              </div>
            )}
          </label>
          {draft.isTransfer && (
            <label className="form-field">
              <span>A conto</span>
              <select value={draft.transferToAccount} onChange={(event) => onChange('transferToAccount', event.target.value)} required>
                <option value="" disabled>-- Conto di arrivo --</option>
                {accountOptions
                  .filter((option) => option.trim().toLowerCase() !== draft.account.trim().toLowerCase())
                  .map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                {draft.transferToAccount && !accountOptions.includes(draft.transferToAccount) ? (
                  <option value={draft.transferToAccount}>{draft.transferToAccount}</option>
                ) : null}
              </select>
            </label>
          )}
          <label className="form-field">
            <span>Importo</span>
            <AmountInput inputMode="decimal" step="0.01" value={draft.amount} onChange={(event) => onChange('amount', event.target.value)} placeholder="0,00" required />
          </label>
          <label className="form-field">
            <span>Tipo</span>
            <select
              value={draft.isTransfer ? 'transfer' : draft.kind}
              onChange={(event) => {
                if (event.target.value === 'transfer') {
                  onChange('isTransfer', true);
                  onChange('kind', 'expense');
                  onChange('needsReimbursement', false);
                  onChange('isReimbursement', false);
                  onChange('reimbursesTransactionId', '');
                  onChange('category', 'Trasferimenti');
                  onChange('subcategory', 'Giroconto');
                  return;
                }
                if (draft.isTransfer) {
                  onChange('isTransfer', false);
                  onChange('transferToAccount', '');
                  onChange('category', '');
                  onChange('subcategory', '');
                }
                const nextKind = event.target.value as TransactionKind;
                onChange('kind', nextKind);
                if (nextKind === 'income') {
                  onChange('needsReimbursement', false);
                } else {
                  onChange('isReimbursement', false);
                  onChange('reimbursesTransactionId', '');
                }
              }}
            >
              <option value="expense">Uscita</option>
              <option value="income">Entrata</option>
              <option value="transfer">Giroconto tra conti</option>
            </select>
          </label>
        </div>

        {draft.isTransfer && (
          <div
            style={{
              padding: '10px 14px',
              borderRadius: '12px',
              background: 'var(--info-soft)',
              border: '1px solid var(--info-border)',
              marginBottom: '14px',
              fontSize: '0.78rem',
              color: 'var(--muted)',
              lineHeight: 1.4,
            }}
          >
            <strong style={{ display: 'block', color: 'var(--text)', fontSize: '0.84rem' }}>🔄 Giroconto</strong>
            Registra un'uscita su <strong>{draft.account || 'conto di partenza'}</strong> e un'entrata su{' '}
            <strong>{draft.transferToAccount || 'conto di arrivo'}</strong>, collegate tra loro: se ne modifichi o elimini una, cambia anche l'altra.
            Non conta come spesa né come entrata nei report e nel cashback.
          </div>
        )}

        {/* Banner Informativo Trasferimento Patrimoniale */}
        {!draft.isTransfer && isTransferCategory(draft.category, draft.subcategory) && (
          <div
            style={{
              padding: '10px 14px',
              borderRadius: '12px',
              background: 'var(--info-soft)',
              border: '1px solid var(--info-border)',
              marginBottom: '14px',
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              fontSize: '0.82rem',
              color: 'var(--info)',
            }}
          >
            <span style={{ fontSize: '1.25rem' }}>🔄</span>
            <div>
              <strong style={{ display: 'block', color: 'var(--text)', fontSize: '0.84rem' }}>
                Trasferimento Patrimoniale Interno
              </strong>
              <span style={{ color: 'var(--muted)', fontSize: '0.76rem', lineHeight: '1.3' }}>
                Questo movimento viene considerato uno spostamento interno tra conti o verso asset/investimenti. Non compare come spesa/uscita nei grafici e preserva l'integrità del patrimonio complessivo.
              </span>
            </div>
          </div>
        )}

        {/* Sezione Gestione Rimborsi */}
        {draft.kind === 'expense' && !draft.isTransfer && (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: '12px',
              background: draft.needsReimbursement ? 'var(--warning-soft)' : 'var(--overlay-subtle)',
              border: draft.needsReimbursement ? '1px solid var(--warning-border)' : '1px solid var(--border)',
              transition: 'all 0.2s ease',
              marginBottom: '14px',
            }}
          >
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={draft.needsReimbursement}
                onChange={(e) => onChange('needsReimbursement', e.target.checked)}
                style={{ accentColor: 'var(--warning)', width: '18px', height: '18px', cursor: 'pointer', marginTop: '2px' }}
              />
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 650, fontSize: '0.84rem', color: draft.needsReimbursement ? 'var(--warning)' : 'var(--text)' }}>
                    ⏳ Questa spesa deve essere rimborsata
                  </span>
                  {draft.needsReimbursement && (
                    <span
                      style={{
                        fontSize: '0.68rem',
                        padding: '1px 7px',
                        borderRadius: '6px',
                        background: 'var(--warning-soft)',
                        color: 'var(--warning)',
                        fontWeight: 650,
                      }}
                    >
                      In attesa di rimborso
                    </span>
                  )}
                </div>
                <p style={{ margin: '3px 0 0 0', fontSize: '0.73rem', color: 'var(--muted)', lineHeight: 1.4 }}>
                  Spunta questa casella se stai anticipando denaro (es. conto pagato per amici, viaggi, spese lavorative o di salute) e prevedi di ricevere un rimborso.
                </p>
                {draft.needsReimbursement && (
                  <div style={{ marginTop: '10px', paddingTop: '8px', borderTop: '1px solid var(--warning-border)', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.74rem', color: 'var(--muted)', fontWeight: 600 }}>Scadenza concordata (opzionale):</span>
                    <DateInput
                      value={draft.reimbursementDueDate || ''}
                      onChange={(e) => onChange('reimbursementDueDate', e.target.value)}
                      style={{
                        padding: '3px 8px',
                        borderRadius: '6px',
                        border: '1px solid var(--border)',
                        background: 'var(--input-bg)',
                        color: 'var(--text)',
                        fontSize: '0.76rem',
                      }}
                    />
                  </div>
                )}
              </div>
            </label>
          </div>
        )}

        {draft.kind === 'income' && (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: '12px',
              background: draft.isReimbursement ? 'var(--success-soft)' : 'var(--overlay-subtle)',
              border: draft.isReimbursement ? '1px solid var(--success-border)' : '1px solid var(--border)',
              transition: 'all 0.2s ease',
              marginBottom: '14px',
            }}
          >
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={draft.isReimbursement}
                onChange={(e) => {
                  const checked = e.target.checked;
                  onChange('isReimbursement', checked);
                  if (!checked) {
                    onChange('reimbursesTransactionId', '');
                  } else if (!draft.reimbursesTransactionId && candidateExpenses.length > 0) {
                    const firstTarget = candidateExpenses.find((t) => t.needsReimbursement) || candidateExpenses[0];
                    if (firstTarget) {
                      onChange('reimbursesTransactionId', firstTarget.id);
                      const alreadyReimbursed = allTransactions
                        .filter((t) => t.kind === 'income' && t.reimbursesTransactionId === firstTarget.id && (!editingTransaction || t.id !== editingTransaction.id))
                        .reduce((s, t) => s + Math.abs(t.amount), 0);
                      const rem = Math.max(0, Math.abs(firstTarget.amount) - alreadyReimbursed);
                      if (!draft.amount || parseAmountInput(draft.amount) === 0) {
                        onChange('amount', rem > 0 ? formatNumber(rem, 2) : formatNumber(Math.abs(firstTarget.amount), 2));
                      }
                      if (!draft.merchant || draft.merchant === 'Rimborso' || draft.merchant.startsWith('Rimborso da ')) {
                        onChange('merchant', `Rimborso da ${firstTarget.merchant}`);
                      }
                    }
                  }
                }}
                style={{ accentColor: 'var(--success)', width: '18px', height: '18px', cursor: 'pointer', marginTop: '2px' }}
              />
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 650, fontSize: '0.84rem', color: draft.isReimbursement ? 'var(--success)' : 'var(--text)' }}>
                    🔄 Questa entrata è un rimborso di una spesa precedente
                  </span>
                  {draft.isReimbursement && (
                    <span
                      style={{
                        fontSize: '0.68rem',
                        padding: '1px 7px',
                        borderRadius: '6px',
                        background: 'var(--success-soft)',
                        color: 'var(--success)',
                        fontWeight: 650,
                      }}
                    >
                      Rimborso collegato
                    </span>
                  )}
                </div>
                <p style={{ margin: '3px 0 0 0', fontSize: '0.73rem', color: 'var(--muted)', lineHeight: 1.4 }}>
                  Collega questo accredito a una spesa sostenuta in precedenza per saldare o coprire il rimborso dovuto.
                </p>
              </div>
            </label>

            {draft.isReimbursement && (
              <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px', borderTop: '1px solid var(--border)', paddingTop: '10px' }}>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                  Seleziona la spesa da rimborsare:
                </label>
                {candidateExpenses.length === 0 ? (
                  <div style={{ fontSize: '0.76rem', color: 'var(--muted)', fontStyle: 'italic', padding: '4px 0' }}>
                    Nessuna spesa trovata nel registro da collegare.
                  </div>
                ) : (
                  <>
                    <select
                      value={draft.reimbursesTransactionId}
                      onChange={(e) => {
                        const selectedId = e.target.value;
                        onChange('reimbursesTransactionId', selectedId);
                        const targetTx = candidateExpenses.find((t) => t.id === selectedId);
                        if (targetTx) {
                          const alreadyReimbursed = allTransactions
                            .filter((t) => t.kind === 'income' && t.reimbursesTransactionId === targetTx.id && (!editingTransaction || t.id !== editingTransaction.id))
                            .reduce((s, t) => s + Math.abs(t.amount), 0);
                          const rem = Math.max(0, Math.abs(targetTx.amount) - alreadyReimbursed);
                          if (!draft.amount || parseAmountInput(draft.amount) === 0 || draft.amount === '0,00') {
                            onChange('amount', rem > 0 ? formatNumber(rem, 2) : formatNumber(Math.abs(targetTx.amount), 2));
                          }
                          if (!draft.merchant || draft.merchant === 'Rimborso' || draft.merchant.startsWith('Rimborso da ')) {
                            onChange('merchant', `Rimborso da ${targetTx.merchant}`);
                          }
                        }
                      }}
                      required={draft.isReimbursement}
                      style={{
                        padding: '8px 10px',
                        borderRadius: '8px',
                        border: '1px solid var(--border)',
                        background: 'var(--input-bg)',
                        color: 'var(--text)',
                        fontSize: '0.82rem',
                        fontWeight: 500,
                        width: '100%',
                      }}
                    >
                      <option value="" disabled>-- Scegli la spesa precedente --</option>
                      {candidateExpenses.filter((t) => t.needsReimbursement).length > 0 && (
                        <optgroup label="⏳ Spese contrassegnate 'Da rimborsare'">
                          {candidateExpenses.filter((t) => t.needsReimbursement).map((tx) => {
                            const alreadyReimbursed = allTransactions
                              .filter((t) => t.kind === 'income' && t.reimbursesTransactionId === tx.id && (!editingTransaction || t.id !== editingTransaction.id))
                              .reduce((s, t) => s + Math.abs(t.amount), 0);
                            const rem = Math.max(0, Math.abs(tx.amount) - alreadyReimbursed);
                            const isDone = rem <= 0.009;
                            return (
                              <option key={tx.id} value={tx.id}>
                                {formatDisplayDate(tx.date)} - {tx.merchant} ({formatEuro(Math.abs(tx.amount))}) - {isDone ? 'Già saldata' : `Restano da rimborsare: ${formatEuro(rem)}`}
                              </option>
                            );
                          })}
                        </optgroup>
                      )}
                      {candidateExpenses.filter((t) => !t.needsReimbursement).length > 0 && (
                        <optgroup label="Altre uscite registrate nel budget">
                          {candidateExpenses.filter((t) => !t.needsReimbursement).map((tx) => (
                            <option key={tx.id} value={tx.id}>
                              {formatDisplayDate(tx.date)} - {tx.merchant} ({formatEuro(Math.abs(tx.amount))})
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>

                    {/* Dettaglio Spesa Selezionata */}
                    {(() => {
                      const selectedExpense = candidateExpenses.find((t) => t.id === draft.reimbursesTransactionId);
                      if (!selectedExpense) return null;
                      const alreadyReimbursed = allTransactions
                        .filter((t) => t.kind === 'income' && t.reimbursesTransactionId === selectedExpense.id && (!editingTransaction || t.id !== editingTransaction.id))
                        .reduce((s, t) => s + Math.abs(t.amount), 0);
                      const remaining = Math.max(0, Math.abs(selectedExpense.amount) - alreadyReimbursed);
                      return (
                        <div
                          style={{
                            padding: '9px 12px',
                            borderRadius: '8px',
                            backgroundColor: 'var(--info-soft)',
                            border: '1px solid var(--info-border)',
                            fontSize: '0.76rem',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            gap: '8px',
                          }}
                        >
                          <div>
                            <span style={{ color: 'var(--muted)' }}>Spesa collegata: </span>
                            <strong style={{ color: 'var(--text)' }}>{selectedExpense.merchant}</strong> ({formatDisplayDate(selectedExpense.date)})
                            <div style={{ color: 'var(--muted)', fontSize: '0.72rem', marginTop: '2px' }}>
                              {selectedExpense.category}{selectedExpense.subcategory ? ` · ${selectedExpense.subcategory}` : ''} ({selectedExpense.account})
                            </div>
                          </div>
                          <div style={{ textAlign: 'right' }}>
                            <div style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>Importo spesa: <strong>{formatEuro(Math.abs(selectedExpense.amount))}</strong></div>
                            <div style={{ fontSize: '0.76rem', color: remaining > 0 ? 'var(--warning)' : 'var(--success)', fontWeight: 650 }}>
                              {remaining > 0 ? `Restano da coprire: ${formatEuro(remaining)}` : 'Interamente rimborsata'}
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </>
                )}
              </div>
            )}
          </div>
        )}

        <label className="form-field form-field-wide">
          <span>Nota</span>
          <textarea
            rows={3}
            value={draft.note}
            onChange={(event) => onChange('note', event.target.value)}
            placeholder="Dettaglio opzionale della transazione"
          />
        </label>

        <div className="form-actions">
          <button className="pill pill-primary" type="submit">
            {mode === 'edit' ? 'Salva modifiche' : 'Aggiungi transazione'}
          </button>
          <button
            className="pill"
            type="button"
            onClick={() => {
              setIsCustomAccount(false);
              setNewAccountName('');
              onReset();
            }}
          >
            Svuota modulo
          </button>
          {mode === 'edit' ? (
            <button className="danger-button" type="button" onClick={onDelete}>
              Elimina transazione
            </button>
          ) : null}
        </div>

        {editingTransaction ? (
          <p className="import-hint">Stai modificando {editingTransaction.merchant} del {formatLongDate(editingTransaction.date)}.</p>
        ) : null}
      </form>

    </article>
  );
}

import { type FormEvent } from 'react';
import { type BudgetCategory, type BudgetCategoryDraft, type BudgetSubcategoryDraft } from '../types';
import { parseAmountInput } from '../utils/amountInput';
import { formatEuro } from '../utils/formatters';
import { AmountInput } from './AmountInput';

export function BudgetCategoryEditor({
  mode,
  draft,
  editingCategory,
  onChange,
  onSubcategoryChange,
  onAddSubcategory,
  onRemoveSubcategory,
  onSubmit,
  onReset,
  onDelete,
  totalMonthIncome,
}: {
  mode: 'create' | 'edit';
  draft: BudgetCategoryDraft;
  editingCategory: BudgetCategory | null;
  onChange: (field: keyof Omit<BudgetCategoryDraft, 'subcategories'>, value: any) => void;
  onSubcategoryChange: (subcategoryId: string, field: keyof Omit<BudgetSubcategoryDraft, 'id'>, value: any) => void;
  onAddSubcategory: () => void;
  onRemoveSubcategory: (subcategoryId: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onReset: () => void;
  onDelete: () => void;
  totalMonthIncome: number;
}) {
  const limitType = draft.limitType || 'fixed';

  return (
    <div className="budget-editor">
      <div className="panel-header">
        <div>
          <p className="panel-title">{mode === 'edit' ? 'Modifica categoria' : 'Nuova categoria'}</p>
          <h4>{mode === 'edit' ? 'Aggiorna il budget e le sottocategorie' : 'Crea una categoria con budget dedicato'}</h4>
        </div>
      </div>

      <form className="transaction-form" onSubmit={onSubmit}>
        <div className="form-grid">
          <label className="form-field">
            <span>Nome categoria</span>
            <input value={draft.name} onChange={(event) => onChange('name', event.target.value)} placeholder="Nome categoria" required />
          </label>
          <label className="form-field">
            <span>Tipo di limite</span>
            <select
              value={limitType}
              onChange={(event) => onChange('limitType', event.target.value)}
            >
              <option value="fixed">Importo fisso (€)</option>
              <option value="percentage">Percentuale entrate (%)</option>
            </select>
          </label>
          {limitType === 'percentage' ? (
            <label className="form-field">
              <span>Quota percentuale (%)</span>
              <AmountInput
                inputMode="decimal"
                step="0.1"
                min={0.1}
                max={100}
                value={draft.limitPercent}
                onChange={(event) => onChange('limitPercent', event.target.value)}
                placeholder="%"
              />
              <span style={{ fontSize: '0.75rem', color: 'var(--muted)', marginTop: '4px', display: 'block' }}>
                Equivale a <strong>{formatEuro((totalMonthIncome * (parseAmountInput(draft.limitPercent) || 0)) / 100)}</strong> (su {formatEuro(totalMonthIncome)} entrate)
              </span>
            </label>
          ) : (
            <label className="form-field">
              <span>Budget (€)</span>
              <AmountInput inputMode="decimal" step="0.01" value={draft.limit} onChange={(event) => onChange('limit', event.target.value)} placeholder="0,00" />
            </label>
          )}
          <label className="form-field">
            <span>Colore</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', width: '100%' }}>
              <input
                type="color"
                value={draft.color}
                onChange={(event) => onChange('color', event.target.value)}
                style={{
                  width: '36px',
                  height: '36px',
                  padding: '2px',
                  borderRadius: '8px',
                  border: '1px solid var(--border)',
                  cursor: 'pointer',
                  background: 'var(--input-bg)',
                  flexShrink: 0,
                }}
              />
              <span style={{ fontSize: '0.8rem', fontFamily: 'var(--font-mono)', color: 'var(--text)', textTransform: 'uppercase' }}>
                {draft.color}
              </span>
            </div>
          </label>
          <label className="form-field form-field-note">
            <span>Nota</span>
            <input value={draft.note} onChange={(event) => onChange('note', event.target.value)} placeholder="Annotazione facoltativa" />
          </label>
        </div>

        <div className="subcategory-editor">
          <div className="subcategory-editor-header">
            <div>
              <p className="panel-title">Sottocategorie</p>
              <h4>Dettaglio per voci più specifiche</h4>
            </div>
            <button className="ghost-button" type="button" onClick={onAddSubcategory}>
              Aggiungi sottocategoria
            </button>
          </div>

          <div className="subcategory-list">
            {draft.subcategories.length ? (
              draft.subcategories.map((subcategory) => {
                const subLimitType = subcategory.limitType || 'fixed';
                return (
                  <div
                    className="subcategory-row"
                    key={subcategory.id}
                    style={{ borderLeft: `4px solid ${draft.color || 'var(--accent)'}` }}
                  >
                    <label className="form-field">
                      <span>Nome</span>
                      <input
                        value={subcategory.name}
                        onChange={(event) => onSubcategoryChange(subcategory.id, 'name', event.target.value)}
                        placeholder="Nome sottocategoria"
                        required
                      />
                    </label>
                    <label className="form-field">
                      <span>Tipo limite</span>
                      <select
                        value={subLimitType}
                        onChange={(event) => onSubcategoryChange(subcategory.id, 'limitType', event.target.value)}
                        style={{
                          width: '100%',
                          padding: '0.6rem',
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid var(--border)',
                          background: 'var(--panel-bg)',
                          color: 'var(--text)',
                        }}
                      >
                        <option value="fixed">Fisso (€)</option>
                        <option value="percentage">% Entrate</option>
                      </select>
                    </label>
                    {subLimitType === 'percentage' ? (
                      <label className="form-field">
                        <span>Quota (%)</span>
                        <AmountInput
                          inputMode="decimal"
                          step="0.1"
                          min={0.1}
                          max={100}
                          value={subcategory.limitPercent}
                          onChange={(event) => onSubcategoryChange(subcategory.id, 'limitPercent', event.target.value)}
                          placeholder="%"
                        />
                        <span style={{ fontSize: '0.68rem', color: 'var(--muted)', marginTop: '2px', display: 'block' }}>
                          ~{formatEuro((totalMonthIncome * (parseAmountInput(subcategory.limitPercent) || 0)) / 100)}
                        </span>
                      </label>
                    ) : (
                      <label className="form-field">
                        <span>Budget (€)</span>
                        <AmountInput
                          inputMode="decimal"
                          step="0.01"
                          value={subcategory.limit}
                          onChange={(event) => onSubcategoryChange(subcategory.id, 'limit', event.target.value)}
                          placeholder="0,00"
                        />
                      </label>
                    )}
                    <label className="form-field form-field-wide">
                      <span>Nota</span>
                      <input
                        value={subcategory.note}
                        onChange={(event) => onSubcategoryChange(subcategory.id, 'note', event.target.value)}
                        placeholder="Nota facoltativa"
                      />
                    </label>
                    <button className="danger-button" type="button" onClick={() => onRemoveSubcategory(subcategory.id)}>
                      Rimuovi
                    </button>
                  </div>
                );
              })
            ) : (
              <div className="empty-state">
                <strong>Nessuna sottocategoria ancora inserita.</strong>
                <p>Usa il pulsante sopra per aggiungere voci dedicate a questa categoria.</p>
              </div>
            )}
          </div>
        </div>

        <div className="form-actions">
          <button className="pill pill-primary" type="submit">
            {mode === 'edit' ? 'Salva categoria' : 'Aggiungi categoria'}
          </button>
          <button className="pill" type="button" onClick={onReset}>
            Svuota modulo
          </button>
          {mode === 'edit' ? (
            <button className="danger-button" type="button" onClick={onDelete}>
              Elimina categoria
            </button>
          ) : null}
        </div>

        {editingCategory ? (
          <p className="import-hint">Stai modificando {editingCategory.name} con budget {formatEuro(editingCategory.limitType === 'percentage' ? (totalMonthIncome * (editingCategory.limitPercent || 0)) / 100 : editingCategory.limit)}.</p>
        ) : null}
      </form>
    </div>
  );
}

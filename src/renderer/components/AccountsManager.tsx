import React, { useEffect, useState } from 'react';
import { AmountInput } from './AmountInput';
import { parseAmountInput } from '../utils/amountInput';
import { ACCOUNT_TYPE_LABELS, type Account, type AccountType, accountKey } from '../utils/accounts';

export type AccountUsage = {
  transactions: number;
  recurring: number;
  pac: number;
  mortgages: number;
  cashback: number;
  /** Asset il cui istituto coincide con il conto. */
  assets: number;
};

export function emptyAccountUsage(): AccountUsage {
  return { transactions: 0, recurring: 0, pac: 0, mortgages: 0, cashback: 0, assets: 0 };
}

export function totalAccountUsage(usage: AccountUsage): number {
  return usage.transactions + usage.recurring + usage.pac + usage.mortgages + usage.cashback + usage.assets;
}

const USAGE_LABELS: Array<[keyof AccountUsage, string, string]> = [
  ['transactions', 'movimento', 'movimenti'],
  ['recurring', 'ricorrente', 'ricorrenti'],
  ['pac', 'PAC', 'PAC'],
  ['mortgages', 'mutuo', 'mutui'],
  ['cashback', 'regola cashback', 'regole cashback'],
  ['assets', 'asset', 'asset'],
];

/** "2 movimenti · 1 regola cashback"; senza i movimenti se includeTransactions e' false. */
export function describeAccountUsage(usage: AccountUsage, includeTransactions = true): string {
  return USAGE_LABELS.filter(([field]) => (includeTransactions || field !== 'transactions') && usage[field] > 0)
    .map(([field, singular, plural]) => `${usage[field]} ${usage[field] === 1 ? singular : plural}`)
    .join(' · ');
}

interface AccountsManagerProps {
  accounts: Account[];
  usage: Map<string, AccountUsage>;
  openingDateLabel: string;
  formatEuro: (value: number) => string;
  /** Ritorna un messaggio di errore oppure null se il conto e' stato creato. */
  onAdd: (name: string, type: AccountType, initialCapital: number) => string | null;
  onUpdate: (id: string, patch: Partial<Pick<Account, 'type' | 'initialCapital' | 'archived'>>) => void;
  /** Ritorna un messaggio di errore oppure null se la rinomina e' riuscita. */
  onRename: (id: string, newName: string) => string | null;
  onMerge: (sourceId: string, targetId: string) => void;
  onDelete: (id: string) => void;
}

const fieldStyle: React.CSSProperties = {
  padding: '6px 10px',
  borderRadius: '8px',
  border: '1px solid var(--border)',
  background: 'var(--input-bg)',
  color: 'var(--text)',
  fontSize: '0.84rem',
};

const typeOptions = Object.entries(ACCOUNT_TYPE_LABELS) as Array<[AccountType, string]>;

function AccountRow({
  account,
  accounts,
  usage,
  formatEuro,
  onUpdate,
  onRename,
  onMerge,
  onDelete,
}: {
  account: Account;
  accounts: Account[];
  usage: AccountUsage;
  formatEuro: (value: number) => string;
  onUpdate: AccountsManagerProps['onUpdate'];
  onRename: AccountsManagerProps['onRename'];
  onMerge: AccountsManagerProps['onMerge'];
  onDelete: AccountsManagerProps['onDelete'];
}) {
  const [nameDraft, setNameDraft] = useState(account.name);
  const [nameError, setNameError] = useState<string | null>(null);

  useEffect(() => {
    setNameDraft(account.name);
    setNameError(null);
  }, [account.name]);

  const commitName = () => {
    if (nameDraft.trim() === account.name) {
      setNameDraft(account.name);
      setNameError(null);
      return;
    }
    const error = onRename(account.id, nameDraft);
    setNameError(error);
    if (error) setNameDraft(account.name);
  };

  const inUse = totalAccountUsage(usage) > 0;
  const usageText = describeAccountUsage(usage);
  const mergeTargets = accounts.filter((other) => other.id !== account.id);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        background: 'var(--panel-card-bg)',
        padding: '12px 16px',
        borderRadius: '14px',
        border: '1px solid var(--border)',
        opacity: account.archived ? 0.7 : 1,
      }}
    >
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px', alignItems: 'end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '0.7rem', color: 'var(--muted)', fontWeight: 600 }}>Nome</span>
          <input
            type="text"
            value={nameDraft}
            onChange={(event) => setNameDraft(event.target.value)}
            onBlur={commitName}
            onKeyDown={(event) => {
              if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
              if (event.key === 'Escape') {
                setNameDraft(account.name);
                setNameError(null);
              }
            }}
            aria-label={`Nome del conto ${account.name}`}
            style={{ ...fieldStyle, fontWeight: 600 }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '0.7rem', color: 'var(--muted)', fontWeight: 600 }}>Tipo</span>
          <select
            value={account.type}
            onChange={(event) => onUpdate(account.id, { type: event.target.value as AccountType })}
            style={fieldStyle}
          >
            {typeOptions.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '0.7rem', color: 'var(--muted)', fontWeight: 600 }}>Capitale iniziale (€)</span>
          <AmountInput
            step="any"
            value={account.initialCapital === 0 ? '' : account.initialCapital}
            placeholder="0,00"
            onChange={(event) => {
              const value = event.target.value === '' ? 0 : parseAmountInput(event.target.value);
              onUpdate(account.id, { initialCapital: Number.isFinite(value) ? value : 0 });
            }}
            style={{ ...fieldStyle, textAlign: 'right', fontWeight: 600 }}
          />
        </label>
      </div>

      {nameError && <span style={{ fontSize: '0.75rem', color: 'var(--danger)' }}>{nameError}</span>}

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
          {usageText ? `Usato da: ${usageText}` : 'Non usato'}
          {account.archived ? ' · archiviato (non proposto nei nuovi movimenti)' : ''}
          {' · '}capitale {formatEuro(account.initialCapital)}
        </span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
          {mergeTargets.length > 0 && (
            <select
              value=""
              onChange={(event) => {
                if (event.target.value) onMerge(account.id, event.target.value);
              }}
              aria-label={`Unisci ${account.name} in un altro conto`}
              style={{ ...fieldStyle, fontSize: '0.78rem', padding: '5px 8px' }}
            >
              <option value="">Unisci in…</option>
              {mergeTargets.map((other) => (
                <option key={other.id} value={other.id}>{other.name}</option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="pill"
            onClick={() => onUpdate(account.id, { archived: !account.archived })}
            style={{ padding: '5px 12px', fontSize: '0.78rem' }}
          >
            {account.archived ? 'Riattiva' : 'Archivia'}
          </button>
          <button
            type="button"
            className="pill"
            onClick={() => onDelete(account.id)}
            disabled={inUse}
            title={inUse ? `Il conto è usato (${usageText}): uniscilo a un altro conto o archivialo` : 'Elimina il conto'}
            style={{ padding: '5px 12px', fontSize: '0.78rem', color: inUse ? undefined : 'var(--danger)' }}
          >
            Elimina
          </button>
        </div>
      </div>
    </div>
  );
}

export const AccountsManager: React.FC<AccountsManagerProps> = ({
  accounts,
  usage,
  openingDateLabel,
  formatEuro,
  onAdd,
  onUpdate,
  onRename,
  onMerge,
  onDelete,
}) => {
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<AccountType>('corrente');
  const [newCapital, setNewCapital] = useState('');
  const [addError, setAddError] = useState<string | null>(null);

  const sorted = [...accounts].sort((a, b) => {
    if (Boolean(a.archived) !== Boolean(b.archived)) return a.archived ? 1 : -1;
    return a.name.localeCompare(b.name, 'it', { sensitivity: 'base' });
  });
  const totalCapital = accounts.reduce((sum, account) => sum + account.initialCapital, 0);

  const handleAdd = (event: React.FormEvent) => {
    event.preventDefault();
    const capital = newCapital.trim() ? parseAmountInput(newCapital) : 0;
    const error = onAdd(newName, newType, Number.isFinite(capital) ? capital : 0);
    setAddError(error);
    if (!error) {
      setNewName('');
      setNewCapital('');
      setNewType('corrente');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text)' }}>Conti</span>
      <p style={{ fontSize: '0.72rem', color: 'var(--muted)', margin: 0 }}>
        Il capitale iniziale è il saldo di ogni conto al {openingDateLabel}. Rinominare o unire un conto aggiorna anche
        movimenti, ricorrenti, PAC, mutui, regole cashback e asset collegati. I conti usati nei movimenti
        vengono aggiunti qui in automatico; maiuscole e spazi diversi vengono ricondotti allo stesso conto.
      </p>

      {sorted.length === 0 ? (
        <div style={{ padding: '16px', background: 'var(--overlay-subtle)', borderRadius: '14px', border: '1px solid var(--border)', fontSize: '0.8rem', color: 'var(--muted)', textAlign: 'center' }}>
          Nessun conto ancora: aggiungine uno qui sotto oppure registra un movimento.
        </div>
      ) : (
        sorted.map((account) => (
          <AccountRow
            key={account.id}
            account={account}
            accounts={accounts}
            usage={usage.get(accountKey(account.name)) || emptyAccountUsage()}
            formatEuro={formatEuro}
            onUpdate={onUpdate}
            onRename={onRename}
            onMerge={onMerge}
            onDelete={onDelete}
          />
        ))
      )}

      <form
        onSubmit={handleAdd}
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: '10px',
          alignItems: 'end',
          padding: '12px 16px',
          borderRadius: '14px',
          border: '1px dashed var(--border)',
        }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '0.7rem', color: 'var(--muted)', fontWeight: 600 }}>Nuovo conto</span>
          <input
            type="text"
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            placeholder="Es. Conto Fineco"
            style={fieldStyle}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '0.7rem', color: 'var(--muted)', fontWeight: 600 }}>Tipo</span>
          <select value={newType} onChange={(event) => setNewType(event.target.value as AccountType)} style={fieldStyle}>
            {typeOptions.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '0.7rem', color: 'var(--muted)', fontWeight: 600 }}>Capitale iniziale (€)</span>
          <AmountInput
            step="any"
            value={newCapital}
            placeholder="0,00"
            onChange={(event) => setNewCapital(event.target.value)}
            style={{ ...fieldStyle, textAlign: 'right' }}
          />
        </label>
        <button type="submit" className="pill pill-primary" style={{ padding: '8px 14px', fontSize: '0.82rem' }}>
          Aggiungi conto
        </button>
        {addError && <span style={{ gridColumn: '1 / -1', fontSize: '0.75rem', color: 'var(--danger)' }}>{addError}</span>}
      </form>

      <div
        style={{
          padding: '12px 16px',
          borderRadius: '14px',
          border: '1px dashed var(--border)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: '0.85rem',
          background: 'var(--accent-soft)',
        }}
      >
        <span style={{ color: 'var(--muted)', fontWeight: 500 }}>Cassa iniziale totale (somma):</span>
        <strong style={{ color: 'var(--accent)', fontSize: '0.95rem' }}>{formatEuro(totalCapital)}</strong>
      </div>
    </div>
  );
};

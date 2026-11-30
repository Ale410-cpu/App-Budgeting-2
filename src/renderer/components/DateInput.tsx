import React, { useEffect, useRef, useState } from 'react';
import { Calendar } from 'lucide-react';
import { isoToItalianDate, italianDateToIso } from '../utils/italianDate';

/**
 * Campo data in formato italiano (gg/mm/aaaa).
 *
 * Sostituisce `<input type="date">`, che mostra la data nel formato del
 * browser/sistema e che inoltre non è sempre disponibile su WebView.
 * L'utente può digitare la data oppure usare il pulsante del calendario,
 * che apre il selettore nativo del sistema.
 */
export type DateInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'type' | 'onChange' | 'value' | 'min' | 'max'
> & {
  /** Data in formato ISO `YYYY-MM-DD`. */
  value: string;
  onChange: (event: { target: { value: string } }) => void;
  min?: string;
  max?: string;
};

export function DateInput({ value, onChange, min, max, className, style, id, name, required, disabled, placeholder, ...rest }: DateInputProps) {
  const [text, setText] = useState<string>(() => isoToItalianDate(value));
  const lastEmitted = useRef<string>(value ?? '');
  const nativeRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const incoming = value ?? '';
    if (incoming === lastEmitted.current) return;
    lastEmitted.current = incoming;
    setText(isoToItalianDate(incoming));
  }, [value]);

  const emit = (iso: string) => {
    lastEmitted.current = iso;
    setText(isoToItalianDate(iso));
    onChange({ target: { value: iso } });
  };

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    // Si accettano anche "/" "-" e "." come separatori: "08/03/2026",
    // "08-03-2026" e "08.03.2026" sono equivalenti.
    const raw = event.target.value.replace(/[^\d/\-.]/g, '').slice(0, 10);
    setText(raw);
    const iso = italianDateToIso(raw);
    if (iso) {
      lastEmitted.current = iso;
      onChange({ target: { value: iso } });
    }
  };

  const handleBlur = () => {
    const trimmed = text.trim();
    if (!trimmed) {
      lastEmitted.current = '';
      onChange({ target: { value: '' } });
      return;
    }
    const iso = italianDateToIso(trimmed);
    if (iso) {
      emit(iso);
    } else {
      // Data non valida: si torna al valore precedente.
      setText(isoToItalianDate(lastEmitted.current));
    }
  };

  const openPicker = () => {
    const native = nativeRef.current;
    if (!native) return;
    native.focus();
    try {
      native.showPicker?.();
    } catch {
      /* browser senza supporto: l'utente può comunque digitare la data */
    }
  };

  return (
    <span className="date-input" style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '6px', width: '100%' }}>
      <input
        {...rest}
        id={id}
        name={name}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        maxLength={10}
        required={required}
        disabled={disabled}
        className={className}
        style={style}
        placeholder={placeholder ?? 'gg/mm/aaaa'}
        value={text}
        onChange={handleChange}
        onBlur={handleBlur}
      />
      <button
        type="button"
        onClick={openPicker}
        disabled={disabled}
        aria-label="Scegli la data"
        title="Scegli la data"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '6px',
          borderRadius: '8px',
          border: '1px solid var(--border)',
          background: 'var(--input-bg)',
          color: 'var(--muted)',
          cursor: disabled ? 'not-allowed' : 'pointer',
          flex: '0 0 auto',
        }}
      >
        <Calendar size={16} />
      </button>
      <input
        ref={nativeRef}
        type="date"
        value={lastEmitted.current}
        min={min}
        max={max}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => emit(event.target.value)}
        style={{
          position: 'absolute',
          right: 0,
          bottom: 0,
          width: '1px',
          height: '1px',
          opacity: 0,
          pointerEvents: 'none',
          border: 'none',
          padding: 0,
        }}
      />
    </span>
  );
}

export default DateInput;

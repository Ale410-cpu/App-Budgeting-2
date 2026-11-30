import React, { useEffect, useRef, useState } from 'react';
import { formatAmountInput, parseAmountInput, sanitizeAmountInput } from '../utils/amountInput';

/**
 * Campo di input per importi/quantità che accetta sia il punto sia la virgola
 * come separatore decimale.
 *
 * Viene usato al posto di `<input type="number">` perché i browser rifiutano
 * la virgola nei campi numerici (il valore diventerebbe vuoto), mentre
 * l'utente italiano scrive naturalmente `12,50`.
 */
export type AmountInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'type' | 'onChange' | 'value' | 'min' | 'max' | 'step'
> & {
  value: string | number;
  onChange: (event: { target: { value: string } }) => void;
  min?: number;
  max?: number;
  step?: number | string;
  /** Normalizza il testo quando il campo perde il focus (virgola decimale, limiti min/max). */
  normalizeOnBlur?: boolean;
};

function decimalsFromStep(step: number | string | undefined): number {
  if (typeof step === 'number') return Number.isInteger(step) ? 0 : 2;
  if (typeof step === 'string') {
    const match = /^0\.(0+)$/.exec(step.trim());
    if (match) return match[1].length;
    if (/^\d+$/.test(step.trim())) return 0;
    if (step.trim() === 'any') return 8;
  }
  return 2;
}

export function AmountInput({
  value,
  onChange,
  min,
  max,
  step,
  normalizeOnBlur = true,
  onBlur,
  ...rest
}: AmountInputProps) {
  const initialText = typeof value === 'number' ? formatAmountInput(value, 6) : (value ?? '');
  const [text, setText] = useState<string>(initialText);
  const lastEmitted = useRef<string>(initialText);

  // Sincronizza con il valore del padre quando cambia "al di fuori" (reset,
  // import da file, selezione di un preset, ...).
  useEffect(() => {
    const isNumericProp = typeof value === 'number';
    const incoming = isNumericProp ? formatAmountInput(value, 6) : (value ?? '');
    if (incoming === lastEmitted.current) return;
    if (incoming === text) return;
    if (isNumericProp) {
      // Se il campo è vuoto l'utente lo sta svuotando: non interromperlo.
      if (text.trim() === '') return;
      // Se il valore esterno equivale numericamente a quello mostrato non si
      // interrompe la digitazione (es. "12." mentre l'utente scrive "12.5").
      if (parseAmountInput(incoming) === parseAmountInput(text)) return;
    }
    lastEmitted.current = incoming;
    setText(incoming);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const emit = (next: string) => {
    lastEmitted.current = next;
    setText(next);
    onChange({ target: { value: next } });
  };

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const cleaned = sanitizeAmountInput(event.target.value);
    emit(cleaned);
  };

  const handleBlur = (event: React.FocusEvent<HTMLInputElement>) => {
    if (normalizeOnBlur && text.trim() !== '') {
      const parsed = parseAmountInput(text);
      if (!Number.isFinite(parsed)) {
        setText(lastEmitted.current);
      } else {
        let next = parsed;
        if (typeof min === 'number' && next < min) next = min;
        if (typeof max === 'number' && next > max) next = max;
        const formatted = formatAmountInput(next, decimalsFromStep(step));
        if (formatted !== text) emit(formatted);
      }
    }
    onBlur?.(event);
  };

  return (
    <input
      {...rest}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      value={text}
      onChange={handleChange}
      onBlur={handleBlur}
    />
  );
}

export default AmountInput;

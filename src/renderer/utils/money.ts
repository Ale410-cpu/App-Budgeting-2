/**
 * Aritmetica degli importi in euro.
 *
 * Gli importi restano salvati in euro (numeri con al massimo 2 decimali), ma
 * ogni somma o arrotondamento passa dai centesimi interi: con i numeri in
 * virgola mobile `0.1 + 0.2` vale `0.30000000000000004` e, sommando migliaia
 * di movimenti, compaiono differenze di un centesimo che falsano i saldi e la
 * riconciliazione con la banca.
 */

/** Euro → centesimi interi (0 per valori non numerici). */
export function toCents(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  // toPrecision(15) toglie il rumore della virgola mobile (1.005 * 100 vale
  // 100.49999999999999); l'arrotondamento è simmetrico rispetto allo zero,
  // così -1.005 diventa -1.01 come 1.005 diventa 1.01.
  const scaled = Number((Math.abs(value) * 100).toPrecision(15));
  const cents = Math.round(scaled);
  return value < 0 ? -cents : cents;
}

/** Centesimi interi → euro. */
export function fromCents(cents: number): number {
  const value = cents / 100;
  return Object.is(value, -0) ? 0 : value;
}

/** Arrotonda un importo al centesimo. */
export function roundMoney(value: number): number {
  return fromCents(toCents(value));
}

/** Somma di importi senza errori di arrotondamento. */
export function sumMoney(values: Iterable<number>): number {
  let cents = 0;
  for (const value of values) cents += toCents(value);
  return fromCents(cents);
}

/** Somma di un campo numerico di una lista, senza errori di arrotondamento. */
export function sumMoneyBy<T>(items: readonly T[], pick: (item: T) => number): number {
  let cents = 0;
  for (const item of items) cents += toCents(pick(item));
  return fromCents(cents);
}

/** Due importi coincidono al centesimo? */
export function moneyEquals(left: number, right: number): boolean {
  return toCents(left) === toCents(right);
}

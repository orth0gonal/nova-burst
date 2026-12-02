/**
 * Stablecoin amounts are kept as integer micro-units (6 decimals, like USDC)
 * so that settlement math never accumulates floating point error.
 */

/** Integer amount in 1e-6 units of the stablecoin. */
export type Micro = number;

export const MICRO_PER_UNIT = 1_000_000;
export const STABLECOIN_SYMBOL = "USDC";

/** Convert a decimal stablecoin amount (e.g. 0.25) to micro-units. */
export function toMicro(units: number): Micro {
  return Math.round(units * MICRO_PER_UNIT);
}

/** Format micro-units as a human-readable amount, e.g. "1.25 USDC". */
export function formatAmount(amount: Micro, withSymbol = true): string {
  const sign = amount < 0 ? "-" : "";
  const abs = Math.abs(amount);
  const whole = Math.floor(abs / MICRO_PER_UNIT);
  const frac = String(abs % MICRO_PER_UNIT).padStart(6, "0").replace(/0{1,4}$/, "");
  const text = `${sign}${whole}.${frac.length < 2 ? frac.padEnd(2, "0") : frac}`;
  return withSymbol ? `${text} ${STABLECOIN_SYMBOL}` : text;
}

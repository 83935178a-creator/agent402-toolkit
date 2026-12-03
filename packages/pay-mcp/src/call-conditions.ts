// Optional per-call conditions for x402_fetch / x402_quote (approved 129). Both are off unless the caller sets them, and
// they can only ADD a refusal: they never raise a limit, widen an allowlist or skip another check.
//   maxPrice   { amount: "0.05", asset: "USDC" }: refuse any option above this amount, or in another asset
//   validUntil ISO time with offset: after this moment pay-mcp does not sign (checked before the request and again right
//              before signing). Nothing is scheduled or kept: pay-mcp never signs later on its own.
// Internal review only, not independently audited.
import { formatUnits, DECIMALS } from './units.js';

export interface CallConditions { maxPrice?: { amount: string; asset: string }; validUntil?: string }

export const OVER_CALL_MAX_PRICE = 'over_call_max_price';
export const CALL_EXPIRED = 'call_expired';

const AMOUNT = new RegExp(`^\\d{1,15}(\\.\\d{1,${DECIMALS}})?$`);

/** "0.05" → 50000n (6 decimals); null when the text is not a plain decimal */
export function toBaseUnits(amount: string): bigint | null {
  if (typeof amount !== 'string' || !AMOUNT.test(amount)) return null;
  const [i, f = ''] = amount.split('.');
  return BigInt(i) * 10n ** BigInt(DECIMALS) + BigInt(f.padEnd(DECIMALS, '0'));
}

/** Refusal reasons for validUntil at `now` (empty = still valid or not set). An unreadable time fails closed */
export function validUntilReasons(validUntil: string | undefined, now: Date): string[] {
  const reasons: string[] = [];
  if (validUntil === undefined) return reasons;
  const t = Date.parse(validUntil);
  if (typeof validUntil !== 'string' || Number.isNaN(t)) reasons.push(`call_expired: validUntil is not a readable time, so nothing is signed`);
  else if (now.getTime() >= t) reasons.push(`call_expired: validUntil ${new Date(t).toISOString()} has passed`);
  return reasons;
}

/** Refusal reasons for maxPrice against one payment option (asset symbol as pay-mcp knows it, amount in base units) */
export function maxPriceReasons(maxPrice: CallConditions['maxPrice'], option: { asset: string | null; amount: string }): string[] {
  const reasons: string[] = [];
  if (maxPrice === undefined) return reasons;
  const max = toBaseUnits(maxPrice?.amount);
  const want = typeof maxPrice?.asset === 'string' ? maxPrice.asset.trim().toUpperCase() : '';
  if (max === null || !want) reasons.push(`over_call_max_price: maxPrice needs amount (a decimal with at most ${DECIMALS} places) and asset`);
  else if ((option.asset ?? '').toUpperCase() !== want) reasons.push(`over_call_max_price: this option is in ${option.asset ?? 'an unknown asset'}, maxPrice is in ${want}`);
  else if (!/^\d+$/.test(option.amount) || BigInt(option.amount) > max) reasons.push(`over_call_max_price: ${/^\d+$/.test(option.amount) ? formatUnits(option.amount, want) : option.amount} is above ${formatUnits(max, want)}`);
  return reasons;
}

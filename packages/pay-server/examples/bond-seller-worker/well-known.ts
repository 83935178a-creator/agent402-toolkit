// GET /.well-known/x402 for discovery tools such as x402scan (Merit-Systems/x402scan docs/DISCOVERY.md):
// version 1 and the full URL of the paid route. Only with X402_PRICE_USD set; unset = this path stays a 404 as before.
// Describes the route only: price, payTo, accepted assets and every payment check are unchanged.

export const WELL_KNOWN_X402_PATH = '/.well-known/x402';
export const X402_JOB_PATH = '/x402/job';

/** The body for GET /.well-known/x402, or null when the x402 route is off (X402_PRICE_USD unset or blank) */
export function wellKnownX402(priceUsd: string | undefined, origin: string): { version: 1; resources: string[] } | null {
  if (!priceUsd || !priceUsd.trim()) return null;
  return { version: 1, resources: [new URL(X402_JOB_PATH, origin).toString()] };
}

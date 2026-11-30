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

// GET /openapi.json for the same discovery tools: one paid operation (POST /x402/job) with x-payment-info
// (protocols, fixed USD price as a decimal string) and a 402 response, the shape most live x402 sellers publish.
// Only with X402_PRICE_USD set to a plain decimal ("0.05"); otherwise this path stays a 404 as before.
// Describes the route only: price, payTo, accepted assets and every payment check are unchanged.
export const OPENAPI_PATH = '/openapi.json';
const DECIMAL_USD = /^\d+(\.\d+)?$/;

/** The body for GET /openapi.json, or null when the x402 route is off or X402_PRICE_USD is not a plain positive decimal */
export function openApiX402(priceUsd: string | undefined, origin: string, description: string, inputSchema?: Record<string, unknown>): Record<string, unknown> | null {
  const amount = (priceUsd ?? '').trim();
  if (!DECIMAL_USD.test(amount) || !(Number(amount) > 0)) return null;
  const title = description.trim() || 'x402 job';
  return {
    openapi: '3.1.0',
    info: { title, version: '1' },
    servers: [{ url: new URL(origin).origin }],
    paths: {
      [X402_JOB_PATH]: {
        post: {
          operationId: 'x402Job',
          summary: title,
          'x-payment-info': { protocols: [{ x402: {} }], price: { mode: 'fixed', currency: 'USD', amount } },
          requestBody: { required: true, content: { 'application/json': { schema: inputSchema ?? { type: 'object' } } } },
          responses: {
            '200': { description: 'The job result (paid).' },
            '400': { description: 'The input does not pass the seller check; nothing is charged.' },
            '402': { description: 'Payment required: the x402 PAYMENT-REQUIRED header carries the price and payTo.' },
          },
        },
      },
    },
  };
}

import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { runCheck402 } from '@agent402-dev/ai-sdk-tools';
import { z } from 'zod';

const targetUrl = process.argv[2];
if (!targetUrl) {
  console.error('Usage: npm start -- <x402-endpoint-url>');
  process.exit(1);
}

let parsedTarget: URL;
try {
  parsedTarget = new URL(targetUrl);
} catch {
  console.error(`Invalid URL: ${targetUrl}`);
  process.exit(1);
}

const targetHost = parsedTarget.hostname.toLowerCase();
const isLocalTarget = targetHost === 'localhost' || targetHost === '127.0.0.1';
const allowLocal = isLocalTarget || process.env.ALLOW_LOCAL === '1';

export const check402Tool = createTool({
  id: 'check402',
  description:
    'Check an x402 paid endpoint before paying it. Sends one request without a payment header ' +
    'and returns the HTTP 402 findings ("fix", "note", "ok"), fixes count, and USDC amounts. ' +
    'Nothing is signed or paid and no key is read.',
  inputSchema: z.object({
    url: z.string().describe('Full URL of the x402 paid endpoint to check.'),
    method: z.enum(['GET', 'POST']).optional().describe('HTTP method (default GET).'),
    body: z.string().optional().describe('Optional JSON request body for POST endpoints.'),
  }),
  // Bound to the origin the operator gave (scheme, host and port): text from a seller's answer cannot move the check
  // to another host or to another service on the same machine
  execute: async ({ url, method, body }) => {
    let origin: string;
    try { origin = new URL(url).origin; } catch { return { error: 'invalid URL', fixes: null }; }
    if (origin !== parsedTarget.origin) return { error: `only ${parsedTarget.origin} may be checked (the URL given on the command line)`, fixes: null };
    return runCheck402({ url, method, body }, { allowLocal, allowHosts: [targetHost] });
  },
});

type ProviderModel = `${string}/${string}`;

function resolveModel(): ProviderModel {
  if (process.env.MODEL) {
    if (!process.env.MODEL.includes('/')) {
      console.error('MODEL must use Mastra provider/model format, e.g. openai/gpt-5-mini');
      process.exit(1);
    }
    return process.env.MODEL as ProviderModel;
  }
  if (process.env.ANTHROPIC_API_KEY && !process.env.OPENAI_API_KEY) {
    return 'anthropic/claude-haiku-4-5';
  }
  if ((process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GOOGLE_API_KEY) && !process.env.OPENAI_API_KEY) {
    return 'google/gemini-2.5-flash';
  }
  return 'openai/gpt-5-mini';
}

export const prepayCheckAgent = new Agent({
  id: 'x402-prepay-check-agent',
  name: 'x402 Pre-Pay Check Agent',
  instructions: [
    'Before paying any x402 endpoint, call the check402 tool on the URL.',
    'Report the price (usdcAmounts are in USDC base units, where 1,000,000 = 1 USDC, and findings also list parsed prices), the exact fixes count (for example `fixes: 0`), and key findings.',
    'Do not pay when fixes > 0 or when fixes is null (request failed or was refused). When fixes > 0 or fixes is null, state clearly that you will not pay and explain the fix findings or error.',
    'Nothing is signed or paid by this check.',
  ].join('\n'),
  model: resolveModel(),
  tools: { check402: check402Tool },
});

const response = await prepayCheckAgent.generate(
  `Before paying, check ${targetUrl} with check402. Tell me the price, fixes count, and whether you would pay.`,
);

console.log(response.text);

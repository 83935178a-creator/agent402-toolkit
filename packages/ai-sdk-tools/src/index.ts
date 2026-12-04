// @agent402-dev/ai-sdk-tools — a pre-pay check for AI SDK agents (queue 394, plan 136 ④).
// check402Tool() returns a tool object for `generateText({ tools: { check402: check402Tool() } })`.
// Read only: one HTTP request to the URL without a payment header (redirects not followed); nothing is signed or paid, no key is read.
// The tool object is the plain { description, inputSchema, execute } shape the AI SDK's tool() helper returns, so this package does not import 'ai'.
import { z } from 'zod';
import { check402UrlWithPrices, type Finding } from '@agent402-dev/pay-server/check402';

export interface Check402ToolOptions {
  /** Per-request timeout in milliseconds (default 15000) */
  timeoutMs?: number;
  /** Allow localhost and 127.0.0.1 (http or https, any port) for testing a local server (default false: only public https domain names) */
  allowLocal?: boolean;
  /** Only check URLs on these hosts (exact host names); empty or unset = any public https host */
  allowHosts?: string[];
  /** fetch to use (tests, proxies) */
  fetch?: typeof fetch;
}

export interface Check402Result {
  url: string;
  method: 'GET' | 'POST';
  /** Number of "fix" findings; null when the request itself failed */
  fixes: number | null;
  /** fix first, then note, then ok */
  findings: Finding[];
  /** USDC amounts (base units) the 402 asks for, one per USDC payment option */
  usdcAmounts: string[];
  error?: string;
  signedOrPaid: false;
}

const inputSchema = z.object({
  url: z.string().describe('The full https URL of the paid endpoint, exactly as the agent would call it.'),
  method: z.enum(['GET', 'POST']).optional().describe('HTTP method the paid call uses (default GET).'),
  body: z.string().optional().describe('Example JSON body for a POST endpoint, when the price depends on the input.'),
});

const ORDER = ['fix', 'note', 'ok'];
const MAX_URL = 2048;
const MAX_BODY = 4096;
// Same refusal rules as the hosted check402 route: an agent tool must not become a way to probe private networks
const PRIVATE_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.corp', '.private', '.test', '.example', '.invalid', '.onion'];

/** Why this URL is refused before any request, or null for a public https URL */
export function targetProblem(raw: string, allowLocal = false): string | null {
  if (raw.length > MAX_URL) return `URL is longer than ${MAX_URL} characters.`;
  let u: URL;
  try { u = new URL(raw); } catch { return 'Not a valid URL.'; }
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if (allowLocal && u.protocol === 'http:' && (h === 'localhost' || h === '127.0.0.1')) return null;
  if (u.protocol !== 'https:') return 'Only https URLs are checked.';
  if (u.username || u.password) return 'The URL must not contain a user name or password.';
  if (u.port && u.port !== '443' && !(allowLocal && (h === 'localhost' || h === '127.0.0.1'))) return 'The URL must use the default https port.';
  if (allowLocal && (h === 'localhost' || h === '127.0.0.1')) return null;
  if (h.startsWith('[') || h.includes(':') || /^\d+(\.\d+){0,3}$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return 'The URL must use a domain name, not an IP address.';
  if (!h.includes('.') || h === 'localhost' || PRIVATE_SUFFIXES.some((x) => h.endsWith(x))) return 'The URL must be a public domain name.';
  return null;
}

function refuse(url: string, method: 'GET' | 'POST', message: string): Check402Result {
  return { url, method, fixes: null, findings: [], usdcAmounts: [], error: message, signedOrPaid: false };
}

/** Run the check once (also usable without the AI SDK) */
export async function runCheck402(input: { url: string; method?: 'GET' | 'POST'; body?: string }, o: Check402ToolOptions = {}): Promise<Check402Result> {
  const method = input.method ?? 'GET';
  const problem = targetProblem(input.url, o.allowLocal === true);
  if (problem) return refuse(input.url, method, problem);
  const host = new URL(input.url).hostname.toLowerCase();
  if (o.allowHosts && o.allowHosts.length > 0 && !o.allowHosts.map((x) => x.toLowerCase()).includes(host)) return refuse(input.url, method, `Host ${host} is not in this tool's allowHosts list.`);
  if (input.body !== undefined && method !== 'POST') return refuse(input.url, method, 'A body is only sent with method POST.');
  if (input.body !== undefined && input.body.length > MAX_BODY) return refuse(input.url, method, `The body is longer than ${MAX_BODY} characters.`);
  try {
    const r = await check402UrlWithPrices(input.url, { method, body: input.body, timeoutMs: o.timeoutMs }, o.fetch ?? fetch);
    const findings = [...r.findings].sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level));
    return { url: input.url, method, fixes: findings.filter((x) => x.level === 'fix').length, findings, usdcAmounts: r.usdcAmounts, signedOrPaid: false };
  } catch (e) {
    return refuse(input.url, method, `Request failed: ${(e as Error)?.message ?? String(e)}`);
  }
}

/** AI SDK tool: check an x402 endpoint's 402 answer before paying it */
export function check402Tool(o: Check402ToolOptions = {}) {
  return {
    description:
      'Check an x402 paid endpoint before paying it. Sends one request without a payment header and reads the HTTP 402 answer: ' +
      'payment format, network and asset, price, payTo and resource URL. Returns findings ("fix" = a buyer will fail here, "note", "ok") ' +
      'and the USDC amounts asked. Nothing is signed or paid. Use it before any tool that pays the endpoint, and do not pay when fixes > 0.',
    inputSchema,
    execute: async (input: z.infer<typeof inputSchema>): Promise<Check402Result> => runCheck402(input, o),
  };
}

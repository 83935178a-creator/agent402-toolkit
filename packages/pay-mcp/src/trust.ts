// Trust a seller from inside the agent: x402_trust reads the seller's 402 without paying, shows the host and the
// recipient(s) to the human (MCP elicitation) and, only on an explicit yes, adds them to the allowlists and to a
// local file (trusted.json) so they survive a restart. Limits are never changed. A client that cannot ask the human
// gets a refusal with the settings to add by hand, so text in a page or a prompt cannot add a seller on its own.
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { createAgent, type AgentDeps, type ConfirmAnswer } from './agent.js';
import type { PayPolicy } from './policy.js';
import { normalizePayTo } from './evm-policy.js';
import { publicHostProblem } from './netguard.js';

export interface TrustEntry { domain: string; payTo: string[]; at: string }
export interface TrustStore {
  path: string;
  list(): TrustEntry[];
  add(e: TrustEntry): void;
  /** Removes a domain; returns the entry removed, if any */
  remove(domain: string): TrustEntry | null;
}

/** A host as URL.host writes it (lowercase, IPv6 in brackets, port if not 443). */
const hostOk = (h: string) => { try { return h.length > 0 && new URL(`https://${h}/`).host === h.toLowerCase(); } catch { return false; } };

export function fileTrustStore(path: string): TrustStore {
  const read = (): TrustEntry[] => {
    if (!existsSync(path)) return [];
    let j: { version?: number; entries?: TrustEntry[] } | null;
    try { j = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new Error(`${path}: cannot read the trusted-sellers file (${(e as Error).message}). Fix or delete it, or set X402_TRUST_FILE=off`); }
    if (!j || j.version !== 1 || !Array.isArray(j.entries)) throw new Error(`${path}: not a trusted-sellers file (version 1). Fix or delete it, or set X402_TRUST_FILE=off`);
    // Only well-formed entries: a host name and payment addresses (Solana base58 or 0x EVM)
    return j.entries.filter((e) => e && typeof e.domain === 'string' && hostOk(e.domain) && Array.isArray(e.payTo))
      .map((e) => ({ domain: e.domain.toLowerCase(), payTo: e.payTo.filter((x) => typeof x === 'string' && validPayTo(x)).map(normalizePayTo), at: String(e.at ?? '') }))
      .filter((e) => e.payTo.length > 0);
  };
  const write = (entries: TrustEntry[]) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const buf = Buffer.from(JSON.stringify({ version: 1, entries }, null, 1), 'utf8');
    const tmp = `${path}.${randomBytes(8).toString('hex')}.tmp`;
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      try { for (let off = 0; off < buf.length;) off += writeSync(fd, buf, off, buf.length - off); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(tmp, path);
    } catch (e) { try { unlinkSync(tmp); } catch { /* not created */ } throw e; }
  };
  return {
    path,
    list: read,
    add(e) {
      const all = read().filter((x) => x.domain !== e.domain);
      const prev = read().find((x) => x.domain === e.domain);
      all.push({ ...e, payTo: [...new Set([...(prev?.payTo ?? []), ...e.payTo].map(normalizePayTo))] });
      write(all);
    },
    remove(domain) {
      const d = domain.toLowerCase();
      const all = read();
      const hit = all.find((x) => x.domain === d) ?? null;
      if (hit) write(all.filter((x) => x.domain !== d));
      return hit;
    },
  };
}

/** Adds the stored trusted sellers to the policy's allowlists (in place, no duplicates). */
export function applyTrust(policy: PayPolicy, store: TrustStore): number {
  const entries = store.list();
  for (const e of entries) {
    if (!policy.allowedDomains.includes(e.domain)) policy.allowedDomains.push(e.domain);
    for (const p of e.payTo) if (!policy.trustedPayTo.includes(p)) policy.trustedPayTo.push(p);
  }
  return entries.length;
}

const PAYTO_REASON = /^pay_to_not_trusted/;
const MAX_RECIPIENTS = 2;
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** A Solana address (base58, 32 bytes) or an EVM address (0x + 40 hex). Anything else is never shown or stored. */
export function validPayTo(s: string): boolean {
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) return true;
  if (!B58.test(s)) return false;
  let n = 0n; for (const c of s) n = n * 58n + BigInt('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.indexOf(c));
  let bytes = 0; while (n > 0n) { n >>= 8n; bytes++; }
  const lead = s.length - s.replace(/^1+/, '').length;
  return bytes + lead === 32;
}
/** A host asked about recently and declined: not asked again for this long (repeated prompts wear people down). */
const DECLINE_QUIET_MS = 10 * 60_000;
const declined = new Map<string, number>();

export interface TrustDeps extends Omit<AgentDeps, 'confirm'> {
  confirm: (message: string, label?: string) => Promise<ConfirmAnswer>;
  trust: TrustStore;
  /** Private-address check before the first request (default: netguard publicHostProblem) */
  hostCheck?: (host: string) => Promise<string | null>;
}

type Opt = { asset: string | null; amount: string; payTo: string; network: string; ok: boolean; reasons: string[] };
const fmt = (o: Opt) => (o.asset === 'USDC' || o.asset === null ? `${Number(o.amount) / 1e6} USDC` : `${o.amount} ${o.asset} smallest units`) + ` on ${o.network.startsWith('eip155') ? 'Base' : 'Solana'}`;

export async function trustSeller(d: TrustDeps, spec: { url: string; method?: 'GET' | 'POST' }) {
  let u: URL;
  try { u = new URL(spec.url); } catch { return { result: 'refused' as const, reasons: ['invalid_url'] }; }
  if (u.protocol !== 'https:') return { result: 'refused' as const, reasons: ['insecure_url: only https sellers can be trusted'] };
  if (u.hostname.endsWith('.')) return { result: 'refused' as const, reasons: ['invalid_url: host name ends with a dot'] };
  const host = u.host.toLowerCase();
  const now = (d.now?.() ?? new Date()).getTime();
  for (const [h, until] of declined) if (until <= now) declined.delete(h);
  while (declined.size >= 1_000) declined.delete(declined.keys().next().value as string);
  const quietUntil = declined.get(host) ?? 0;
  if (quietUntil > now) return { result: 'refused' as const, reasons: [`recently_declined: you declined ${host} a few minutes ago; ask again later or add it by hand`] };
  // Not a request tool: one GET (or one POST with no body, for sellers that price only POST), no headers, public hosts only,
  // no redirects (the host shown is the host that answered)
  const hp = await (d.hostCheck ?? publicHostProblem)(host);
  if (hp) return { result: 'refused' as const, reasons: [`${hp}: ${host}`] };
  const peek: PayPolicy = { ...d.policy, allowedDomains: [...d.policy.allowedDomains, host] };
  const agent = createAgent({ ...d, policy: peek, wallet: d.wallet, maxRedirects: 0, confirm: async () => 'decline' });
  const method = spec.method === 'POST' ? 'POST' : 'GET';
  const q = await agent.quote({ url: u.toString(), method }) as { result: string; reasons?: string[]; options?: Opt[]; protocol?: string; httpStatus?: number };
  if (q.protocol === 'mpp') return { result: 'refused' as const, reasons: ['mpp_not_paid: pay-mcp does not pay MPP challenges, so there is nothing to trust'] };
  if (!q.options) {
    const st = q.httpStatus ? ` (HTTP ${q.httpStatus} to ${method})` : '';
    return { result: 'refused' as const, reasons: q.result === 'not_required' ? [`not_a_paid_url: the URL did not answer 402 Payment Required${st}${method === 'GET' ? '; if it prices only POST requests, call x402_trust with method POST' : ''}`] : (q.reasons ?? ['no_payment_requirements']) };
  }
  // Options that only fail because the recipient is not trusted yet (or already pass): trusting fixes exactly these.
  // Other options (another chain, over a limit) are never shown or stored, and their text is not returned.
  const fixable = q.options.filter((o) => o.ok || (o.reasons.length > 0 && o.reasons.every((r) => PAYTO_REASON.test(r))));
  if (!fixable.length) {
    const why = [...new Set(q.options.flatMap((o) => o.reasons.filter((r) => !PAYTO_REASON.test(r)).map((r) => r.split(':')[0])))];
    return { result: 'refused' as const, reasons: ['trusting_would_not_help: every payment option fails another rule', ...why].slice(0, 12) };
  }
  // A recipient that is not a payment address is never shown to you or stored
  if (fixable.some((o) => !validPayTo(o.payTo))) return { result: 'refused' as const, reasons: ['invalid_pay_to: a payment option names a recipient that is not a Solana or EVM address'] };
  const p = d.policy;
  const trusted = new Set(p.trustedPayTo.map(normalizePayTo));
  const fresh = [...new Set(fixable.map((o) => normalizePayTo(o.payTo)).filter((x) => !trusted.has(x)))];
  if (fresh.length > MAX_RECIPIENTS) return { result: 'refused' as const, reasons: [`too_many_recipients: ${fresh.length} different new recipients; add the one you expect to X402_TRUSTED_PAY_TO by hand`] };
  if (p.allowedDomains.includes(host) && !fresh.length) return { result: 'already_trusted' as const, domain: host, payTo: [] };
  const lines = fixable.map((o) => `- ${fmt(o)}, paid to ${o.payTo}${trusted.has(normalizePayTo(o.payTo)) ? ' (already trusted)' : ''}`).join('\n');
  const message = `Trust seller ${host} for x402 payments?\n${lines}\n`
    + `Your limits stay as set (at most ${p.maxUsdPerPayment} USD per payment, ${p.maxUsdPerDay} USD and ${p.maxPaymentsPerDay} payments per day). `
    + `After this, ${host} can ask for payment to any of your ${trusted.size + fresh.length} trusted recipients, and any of your ${new Set([...p.allowedDomains, host]).size} allowed sellers can ask for payment to the new recipient${fresh.length === 1 ? '' : 's'}. `
    + `Nothing is paid now. Saved in ${d.trust.path}; undo with x402_untrust.`;
  const ans = await d.confirm(message, 'Trust this seller as described above');
  if (ans === 'unsupported') {
    return { result: 'refused' as const, reasons: ['confirmation_required: this client cannot ask you (MCP elicitation), so a seller cannot be trusted from here'],
      manual: { X402_ALLOWED_DOMAINS: [...new Set([...p.allowedDomains, host])].join(','), X402_TRUSTED_PAY_TO: [...new Set([...p.trustedPayTo, ...fresh])].join(',') },
      next: 'Add these values to the server settings and restart it.' };
  }
  if (ans !== 'accept') { declined.set(host, now + DECLINE_QUIET_MS); return { result: 'declined_by_user' as const, domain: host, payTo: fresh }; }
  const payTo = [...new Set(fixable.map((o) => normalizePayTo(o.payTo)))];
  d.trust.add({ domain: host, payTo, at: new Date(now).toISOString() });
  if (!p.allowedDomains.includes(host)) p.allowedDomains.push(host);
  for (const x of payTo) if (!trusted.has(x)) p.trustedPayTo.push(x);
  return { result: 'trusted' as const, domain: host, payTo, savedIn: d.trust.path, next: 'Call x402_quote on the URL, then x402_fetch with its quoteId.' };
}

/** Removes a seller added with x402_trust (settings from the environment are not touched). */
export function untrustSeller(policy: PayPolicy, store: TrustStore, envDomains: string[], envPayTo: string[], domain: string) {
  let host = domain.trim().toLowerCase();
  try { if (/^https?:\/\//.test(host)) host = new URL(host).host; } catch { /* plain host */ }
  host = host.replace(/\.$/, '');
  const hit = store.remove(host);
  if (!hit) return { result: 'not_found' as const, domain: host, trusted: store.list().map((e) => e.domain), reasons: envDomains.includes(host) ? ['this domain comes from X402_ALLOWED_DOMAINS; remove it there'] : [] };
  if (!envDomains.includes(host)) { const i = policy.allowedDomains.indexOf(host); if (i >= 0) policy.allowedDomains.splice(i, 1); }
  const stillUsed = new Set(store.list().flatMap((e) => e.payTo));
  for (const x of hit.payTo) {
    if (envPayTo.includes(x) || stillUsed.has(x)) continue;
    const i = policy.trustedPayTo.indexOf(x); if (i >= 0) policy.trustedPayTo.splice(i, 1);
  }
  return { result: 'removed' as const, domain: host, payTo: hit.payTo, note: 'Another pay-mcp server already running with the same file keeps this seller until it restarts.' };
}

// Trust a seller from inside the agent: x402_trust reads the seller's 402 without paying, shows the host and the
// recipient(s) to the human (MCP elicitation) and, only on an explicit yes, adds them to the allowlists and to a
// local file (trusted.json) so they survive a restart. Limits are never changed. A client that cannot ask the human
// gets a refusal with the settings to add by hand, so text in a page or a prompt cannot add a seller on its own.
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { createAgent, type AgentDeps, type ConfirmAnswer } from './agent.js';
import type { PayPolicy } from './policy.js';

export interface TrustEntry { domain: string; payTo: string[]; at: string }
export interface TrustStore {
  path: string;
  list(): TrustEntry[];
  add(e: TrustEntry): void;
  /** Removes a domain; returns the entry removed, if any */
  remove(domain: string): TrustEntry | null;
}

export function fileTrustStore(path: string): TrustStore {
  const read = (): TrustEntry[] => {
    if (!existsSync(path)) return [];
    const j = JSON.parse(readFileSync(path, 'utf8')) as { version?: number; entries?: TrustEntry[] };
    if (j.version !== 1 || !Array.isArray(j.entries)) throw new Error(`${path}: not a trusted-sellers file (version 1)`);
    return j.entries.filter((e) => e && typeof e.domain === 'string' && Array.isArray(e.payTo)).map((e) => ({ domain: e.domain.toLowerCase(), payTo: e.payTo.filter((x) => typeof x === 'string'), at: String(e.at ?? '') }));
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
      all.push({ ...e, payTo: [...new Set([...(prev?.payTo ?? []), ...e.payTo])] });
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

export interface TrustDeps extends Omit<AgentDeps, 'confirm'> {
  confirm: (message: string) => Promise<ConfirmAnswer>;
  trust: TrustStore;
}

type Opt = { asset: string | null; amount: string; payTo: string; network: string; ok: boolean; reasons: string[] };
const fmt = (o: Opt) => (o.asset === 'USDC' || o.asset === null ? `${Number(o.amount) / 1e6} USDC` : `${o.amount} ${o.asset} smallest units`) + ` on ${o.network.startsWith('eip155') ? 'Base' : 'Solana'}`;

export async function trustSeller(d: TrustDeps, spec: { url: string; method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string }) {
  let u: URL;
  try { u = new URL(spec.url); } catch { return { result: 'refused' as const, reasons: ['invalid_url'] }; }
  if (u.protocol !== 'https:') return { result: 'refused' as const, reasons: ['insecure_url: only https sellers can be trusted'] };
  const host = u.host.toLowerCase();
  // Read the 402 with this host allowed for the read only; nothing is signed (quote never signs)
  const peek: PayPolicy = { ...d.policy, allowedDomains: [...d.policy.allowedDomains, host] };
  const agent = createAgent({ ...d, policy: peek, wallet: d.wallet, confirm: async () => 'decline' });
  const q = await agent.quote(spec) as { result: string; reasons?: string[]; options?: Opt[] };
  if (!q.options) return { result: 'refused' as const, reasons: q.result === 'not_required' ? ['not_a_paid_url: the URL did not answer 402 Payment Required'] : (q.reasons ?? ['no_payment_requirements']) };
  // Options that only fail because the recipient is not trusted yet (or already pass): trusting fixes exactly these
  const fixable = q.options.filter((o) => o.ok || (o.reasons.length > 0 && o.reasons.every((r) => PAYTO_REASON.test(r))));
  if (!fixable.length) {
    return { result: 'refused' as const, reasons: ['trusting_would_not_help: every payment option fails another rule', ...q.options.flatMap((o) => o.reasons.filter((r) => !PAYTO_REASON.test(r)))].slice(0, 12), options: q.options };
  }
  const payTo = [...new Set(fixable.map((o) => o.payTo))];
  if (payTo.length > MAX_RECIPIENTS) return { result: 'refused' as const, reasons: [`too_many_recipients: ${payTo.length} different recipients; add the one you expect to X402_TRUSTED_PAY_TO by hand`] };
  const already = d.policy.allowedDomains.includes(host) && payTo.every((p) => d.policy.trustedPayTo.includes(p));
  if (already) return { result: 'already_trusted' as const, domain: host, payTo };
  const p = d.policy;
  const message = `Trust seller ${host} for x402 payments, paying recipient ${payTo.join(' or ')}? `
    + `Price now: ${fixable.map(fmt).join('; ')}. Your limits stay as set (at most ${p.maxUsdPerPayment} USD per payment, ${p.maxUsdPerDay} USD and ${p.maxPaymentsPerDay} payments per day). `
    + `Nothing is paid now. Saved in ${d.trust.path}; undo with x402_untrust.`;
  const ans = await d.confirm(message);
  if (ans === 'unsupported') {
    return { result: 'refused' as const, reasons: ['confirmation_required: this client cannot ask you (MCP elicitation), so a seller cannot be trusted from here'],
      manual: { X402_ALLOWED_DOMAINS: [...new Set([...p.allowedDomains, host])].join(','), X402_TRUSTED_PAY_TO: [...new Set([...p.trustedPayTo, ...payTo])].join(',') },
      next: 'Add these values to the server settings and restart it.' };
  }
  if (ans !== 'accept') return { result: 'declined_by_user' as const, domain: host, payTo };
  d.trust.add({ domain: host, payTo, at: (d.now?.() ?? new Date()).toISOString() });
  if (!p.allowedDomains.includes(host)) p.allowedDomains.push(host);
  for (const x of payTo) if (!p.trustedPayTo.includes(x)) p.trustedPayTo.push(x);
  return { result: 'trusted' as const, domain: host, payTo, savedIn: d.trust.path, next: 'Call x402_quote on the URL, then x402_fetch with its quoteId.' };
}

/** Removes a seller added with x402_trust (settings from the environment are not touched). */
export function untrustSeller(policy: PayPolicy, store: TrustStore, envDomains: string[], envPayTo: string[], domain: string) {
  const host = domain.trim().toLowerCase();
  const hit = store.remove(host);
  if (!hit) return { result: 'not_found' as const, domain: host, reasons: envDomains.includes(host) ? ['this domain comes from X402_ALLOWED_DOMAINS; remove it there'] : [] };
  if (!envDomains.includes(host)) { const i = policy.allowedDomains.indexOf(host); if (i >= 0) policy.allowedDomains.splice(i, 1); }
  const stillUsed = new Set(store.list().flatMap((e) => e.payTo));
  for (const x of hit.payTo) {
    if (envPayTo.includes(x) || stillUsed.has(x)) continue;
    const i = policy.trustedPayTo.indexOf(x); if (i >= 0) policy.trustedPayTo.splice(i, 1);
  }
  return { result: 'removed' as const, domain: host, payTo: hit.payTo };
}

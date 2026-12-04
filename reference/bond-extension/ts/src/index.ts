// Reference implementation (TypeScript, standalone) of the x402 `extensions.bond` buyer-side check, version 1, scheme agent402-bond-v2.
// Read only: parses the seller's claim from a 402 answer and reads the bond token account with one Solana RPC call
// (getAccountInfo, jsonParsed, commitment "confirmed"). Never signs or pays. A claim is never trusted; a verified bond
// can only remove an *extra* confirmation a buyer added for unbonded sellers, never an existing check or limit.
// No dependencies (global fetch only). Same results and reason strings as the Python reference and ../test-vectors.json.
// Internal review only, not independently audited.

export const SOLANA_MAINNET_CAIP2 = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
export const BOND_READ_COMMITMENT = 'confirmed';
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DEC = /^[1-9]\d{0,19}$/;
const TOKEN_PROGRAMS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);

export interface BondClaim {
  version: 1;
  scheme: 'agent402-bond-v2';
  network: string;
  program: string;
  seller: string;
  bondAccount: string;
  asset: { symbol: string; mint: string };
  /** Base units, positive integer string */
  maxCover: string;
}

export type ParseResult = null | { claim: BondClaim } | { invalid: string[] };

export interface VerifyResult {
  verified: boolean;
  reasons: string[];
  balance?: string;
  coverUsd: number | null;
  readAtSlot?: number;
  readCommitment?: string;
  /** Always false: a balance read is not cover reserved for this payment */
  reservedForThisPayment: false;
}

export type RpcPost = (url: string, body: unknown) => Promise<unknown>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isB58 = (v: unknown): v is string => typeof v === 'string' && B58.test(v);

/** null when there is no claim; {claim} or {invalid: reasons} otherwise */
export function parseBondClaim(extensions: unknown): ParseResult {
  if (!isObj(extensions) || !('bond' in extensions)) return null;
  const b = extensions.bond;
  if (!isObj(b)) return { invalid: ['bond extension is not an object'] };
  const bad: string[] = [];
  if (b.version !== 1) bad.push('unsupported bond extension version');
  if (b.scheme !== 'agent402-bond-v2') bad.push('unsupported bond scheme');
  if (b.network !== SOLANA_MAINNET_CAIP2) bad.push('bond is not on Solana mainnet');
  for (const k of ['program', 'seller', 'bondAccount']) if (!isB58(b[k])) bad.push(`bond ${k} is not a base58 address`);
  const asset = b.asset;
  if (!isObj(asset) || typeof asset.symbol !== 'string' || !isB58(asset.mint)) bad.push('bond asset is missing or malformed');
  const mc = b.maxCover;
  if (typeof mc !== 'string' || !DEC.test(mc)) bad.push('bond maxCover is not a positive integer string');
  if (bad.length) return { invalid: bad };
  const a = asset as { symbol: string; mint: string };
  return {
    claim: {
      version: 1, scheme: 'agent402-bond-v2', network: b.network as string, program: b.program as string, seller: b.seller as string,
      bondAccount: b.bondAccount as string, asset: { symbol: a.symbol, mint: a.mint }, maxCover: BigInt(mc as string).toString(),
    },
  };
}

async function defaultPost(url: string, body: unknown): Promise<unknown> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  return r.json();
}

export interface VerifyDeps { rpcUrl: string; v2Program: string; usdcMint: string; post?: RpcPost }

/** Read the bond token account and compare it with the claim */
export async function verifyBondClaim(c: BondClaim, d: VerifyDeps): Promise<VerifyResult> {
  return { ...(await read(c, d)), reservedForThisPayment: false };
}

async function read(c: BondClaim, d: VerifyDeps): Promise<Omit<VerifyResult, 'reservedForThisPayment'>> {
  const reasons: string[] = [];
  if (c.program !== d.v2Program) reasons.push('bond program is not the Agent402 Bond v2 program');
  let at: { readAtSlot?: number; readCommitment?: string } = {};
  let info: unknown;
  try {
    const j = await (d.post ?? defaultPost)(d.rpcUrl, {
      jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [c.bondAccount, { encoding: 'jsonParsed', commitment: BOND_READ_COMMITMENT }],
    });
    const result = isObj(j) ? j.result : undefined;
    info = isObj(result) ? result.value : undefined;
    const ctx = isObj(result) ? result.context : undefined;
    const slot = isObj(ctx) ? ctx.slot : undefined;
    if (typeof slot === 'number' && Number.isSafeInteger(slot) && slot >= 0) at = { readAtSlot: slot, readCommitment: BOND_READ_COMMITMENT };
  } catch (e) {
    return { verified: false, reasons: [...reasons, `bond account could not be read: ${e instanceof Error ? e.message : String(e)}`], coverUsd: null };
  }
  if (!info) return { verified: false, reasons: [...reasons, 'bond account does not exist'], coverUsd: null, ...at };
  const acct = info as Record<string, unknown>;
  if (!TOKEN_PROGRAMS.has(acct.owner as string)) reasons.push('bond account is not a token account');
  const parsed = isObj(acct.data) && isObj(acct.data.parsed) ? acct.data.parsed : {};
  const p = isObj(parsed.info) ? parsed.info : undefined;
  if (!p || Object.keys(p).length === 0) return { verified: false, reasons: [...reasons, 'bond account data could not be parsed'], coverUsd: null, ...at };
  if (p.mint !== c.asset.mint) reasons.push('bond account holds a different mint than claimed');
  if (p.owner !== c.seller) reasons.push('bond account does not belong to the claimed seller');
  if (p.state && p.state !== 'initialized') reasons.push(`bond account is ${String(p.state)}`);
  const amt = isObj(p.tokenAmount) ? p.tokenAmount.amount : undefined;
  const balance = typeof amt === 'string' && /^\d+$/.test(amt) ? BigInt(amt) : null;
  if (balance === null) reasons.push('bond balance could not be read');
  else if (balance < BigInt(c.maxCover)) reasons.push('bond balance is below the claimed maxCover');
  const isUsdc = c.asset.mint === d.usdcMint;
  const out: Omit<VerifyResult, 'reservedForThisPayment'> = { verified: reasons.length === 0, reasons, coverUsd: isUsdc && reasons.length === 0 ? Number(c.maxCover) / 1e6 : null };
  if (balance !== null) out.balance = balance.toString();
  return { ...out, ...at };
}

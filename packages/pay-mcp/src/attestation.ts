// Optional third-party attestation input (off by default). A caller may attach a signed statement about the payment
// receiver; it is checked offline against signers the user lists in X402_ATTESTATION_SIGNERS (base58 Ed25519 keys),
// the same way X402_TRUSTED_PAY_TO works. No network call is made and nothing is bought.
// This module can only ADD a refusal or a confirmation step: it never raises a limit, widens an allow list or lets
// through a payment the other rules refuse. Internal review only, not independently audited.
//
// Envelope (JSON, or base64url of that JSON):
//   { "v": 1, "subject": "<payTo>", "verdict": "ALLOW" | "WARN" | "BLOCK", "issuedAt": <unix s>, "expiresAt": <unix s>,
//     "signer": "<base58 Ed25519 public key>", "sig": "<base64url Ed25519 signature>" }
// Signed message (UTF-8): "agent402-attestation-v1\n" + subject + "\n" + verdict + "\n" + issuedAt + "\n" + expiresAt
// Optional "alg" (crypto agility): absent or "ed25519" is the only accepted value; anything else is refused as
// attestation_unsupported_alg before any signature check. A future algorithm would come with a new signed-message prefix.
import { getBase58Encoder } from '@solana/kit';

export const ATTESTATION_PREFIX = 'agent402-attestation-v1';
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const VERDICTS = new Set(['ALLOW', 'WARN', 'BLOCK']);
/** Longest validity accepted (issuedAt → expiresAt) */
export const MAX_ATTESTATION_TTL_S = 7 * 24 * 3600;
/** Allowed clock skew for an issuedAt slightly in the future */
const SKEW_S = 60;
const MAX_TOKEN_LEN = 4096;

export interface AttestationPolicy {
  /** Trusted signer keys; empty = feature off (an attached attestation is ignored with a warning) */
  signers: string[];
  /** X402_ATTESTATION_REQUIRED=on: refuse a payment that has no valid attestation from a listed signer */
  required: boolean;
}

export interface AttestationEnv { X402_ATTESTATION_SIGNERS?: string; X402_ATTESTATION_REQUIRED?: string }

export function attestationPolicyFromEnv(env: AttestationEnv): AttestationPolicy {
  const listed = (env.X402_ATTESTATION_SIGNERS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  // A key that is not a base58 public key stops the server: dropping it silently could switch X402_ATTESTATION_REQUIRED off
  const bad = listed.filter((s) => !B58.test(s));
  if (bad.length) throw new Error(`X402_ATTESTATION_SIGNERS: not a base58 public key: ${bad.map((b) => b.slice(0, 12)).join(', ')}`);
  const signers = listed;
  return { signers, required: signers.length > 0 && (env.X402_ATTESTATION_REQUIRED ?? '').trim().toLowerCase() === 'on' };
}

export const ATTESTATION_ALGS = ['ed25519'] as const;

export interface Attestation { alg?: 'ed25519'; subject: string; verdict: 'ALLOW' | 'WARN' | 'BLOCK'; issuedAt: number; expiresAt: number; signer: string; sig: string }

export function attestationMessage(a: Pick<Attestation, 'subject' | 'verdict' | 'issuedAt' | 'expiresAt'>): string {
  return `${ATTESTATION_PREFIX}\n${a.subject}\n${a.verdict}\n${a.issuedAt}\n${a.expiresAt}`;
}

/** Parse the envelope (JSON text or base64url JSON). Returns the reasons it is unusable */
export function parseAttestation(token: string): { att: Attestation } | { invalid: string; code?: 'unsupported_alg' } {
  if (typeof token !== 'string' || !token.trim() || token.length > MAX_TOKEN_LEN) return { invalid: 'attestation is empty or too long' };
  let o: unknown;
  const t = token.trim();
  try { o = JSON.parse(t.startsWith('{') ? t : Buffer.from(t, 'base64url').toString('utf8')); } catch { return { invalid: 'attestation is not JSON or base64url JSON' }; }
  if (!o || typeof o !== 'object') return { invalid: 'attestation is not an object' };
  const r = o as Record<string, unknown>;
  if (r.v !== 1) return { invalid: 'unsupported attestation version' };
  if (r.alg !== undefined && r.alg !== 'ed25519') return { invalid: `alg ${String(r.alg).slice(0, 32)} is not supported (ed25519 only)`, code: 'unsupported_alg' };
  if (typeof r.subject !== 'string' || !r.subject || r.subject.length > 128) return { invalid: 'attestation subject is missing' };
  if (typeof r.verdict !== 'string' || !VERDICTS.has(r.verdict)) return { invalid: 'attestation verdict must be ALLOW, WARN or BLOCK' };
  if (!Number.isSafeInteger(r.issuedAt) || !Number.isSafeInteger(r.expiresAt)) return { invalid: 'attestation issuedAt/expiresAt must be integer unix seconds' };
  if (typeof r.signer !== 'string' || !B58.test(r.signer)) return { invalid: 'attestation signer is not a base58 key' };
  if (typeof r.sig !== 'string' || !/^[A-Za-z0-9_-]{80,100}$/.test(r.sig)) return { invalid: 'attestation sig is not base64url' };
  return { att: { subject: r.subject, verdict: r.verdict as Attestation['verdict'], issuedAt: r.issuedAt as number, expiresAt: r.expiresAt as number, signer: r.signer, sig: r.sig } };
}

export interface AttestationCheck {
  /** 'refuse' adds a refusal reason, 'confirm' asks the human (same as other confirmation checks), 'pass' changes nothing */
  effect: 'refuse' | 'confirm' | 'pass';
  reason?: string;
  /** what was read (no free text from the attestation is returned) */
  verdict?: Attestation['verdict'];
  signer?: string;
  expiresAt?: number;
}

async function sigOk(a: Attestation): Promise<boolean> {
  try {
    const pub = getBase58Encoder().encode(a.signer);
    if (pub.length !== 32) return false;
    const sig = new Uint8Array(Buffer.from(a.sig, 'base64url'));
    if (sig.length !== 64) return false;
    const key = await crypto.subtle.importKey('raw', pub as BufferSource, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, sig as BufferSource, new TextEncoder().encode(attestationMessage(a)) as BufferSource);
  } catch { return false; }
}

/** Check an attached attestation (or its absence) for one payment receiver. Feature off → always 'pass' */
export async function checkAttestation(p: AttestationPolicy, token: string | undefined, payTo: string, now: Date): Promise<AttestationCheck> {
  if (!p.signers.length) return { effect: 'pass' };
  if (token === undefined || token === '') return p.required ? { effect: 'refuse', reason: 'attestation_missing: X402_ATTESTATION_REQUIRED=on and no attestation was attached' } : { effect: 'pass' };
  const parsed = parseAttestation(token);
  if ('invalid' in parsed) {
    return parsed.code === 'unsupported_alg'
      ? { effect: 'refuse', reason: `attestation_unsupported_alg: ${parsed.invalid}` }
      : { effect: 'refuse', reason: `attestation_invalid: ${parsed.invalid}` };
  }
  const a = parsed.att;
  const base = { verdict: a.verdict, signer: a.signer, expiresAt: a.expiresAt };
  if (!p.signers.includes(a.signer)) return { effect: 'refuse', reason: `attestation_signer_not_trusted: ${a.signer}`, ...base };
  if (a.subject !== payTo) return { effect: 'refuse', reason: 'attestation_subject_mismatch: the attestation is not about this payment receiver', ...base };
  const t = Math.floor(now.getTime() / 1000);
  if (a.expiresAt <= a.issuedAt || a.expiresAt - a.issuedAt > MAX_ATTESTATION_TTL_S) return { effect: 'refuse', reason: 'attestation_invalid: validity window is empty or longer than 7 days', ...base };
  if (a.issuedAt > t + SKEW_S) return { effect: 'refuse', reason: 'attestation_invalid: issuedAt is in the future', ...base };
  if (t >= a.expiresAt) return { effect: 'refuse', reason: 'attestation_expired', ...base };
  if (!(await sigOk(a))) return { effect: 'refuse', reason: 'attestation_bad_signature', ...base };
  if (a.verdict === 'BLOCK') return { effect: 'refuse', reason: `attestation_block: signer ${a.signer} says BLOCK for this receiver`, ...base };
  if (a.verdict === 'WARN') return { effect: 'confirm', ...base };
  return { effect: 'pass', ...base };
}

// Standalone TypeScript reference implementation of extensions.bond (queue 392 ③) against the shared vectors.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBondClaim, verifyBondClaim, type BondClaim } from '../reference/bond-extension/ts/src/index.js';

const V = JSON.parse(readFileSync(new URL('../reference/bond-extension/test-vectors.json', import.meta.url), 'utf8'));
const deps = { v2Program: V.deps.v2Program as string, usdcMint: V.deps.usdcMint as string };

describe('parse vectors', () => {
  for (const v of V.parse) it(v.name, () => { expect(parseBondClaim(v.extensions)).toEqual(v.expect); });
  it('boolean version is rejected', () => {
    const b = { ...V.parse[2].extensions.bond, version: true };
    expect((parseBondClaim({ bond: b }) as { invalid: string[] }).invalid).toContain('unsupported bond extension version');
  });
});

describe('verify vectors', () => {
  for (const v of V.verify) it(v.name, async () => {
    const claim = (parseBondClaim({ bond: v.claim }) as { claim: BondClaim }).claim;
    const sent: any[] = [];
    const got = await verifyBondClaim(claim, { rpcUrl: 'https://rpc.example', ...deps, post: async (_u, b) => { sent.push(b); return v.rpc; } });
    expect(got).toEqual(v.expect);
    expect(sent[0].method).toBe('getAccountInfo');
    expect(sent[0].params[1]).toEqual({ encoding: 'jsonParsed', commitment: 'confirmed' });
  });
  it('read failure', async () => {
    const claim = (parseBondClaim(V.parse[2].extensions) as { claim: BondClaim }).claim;
    const got = await verifyBondClaim(claim, { rpcUrl: 'x', ...deps, post: async () => { throw new Error('timeout'); } });
    expect(got).toEqual({ verified: false, reasons: ['bond account could not be read: timeout'], coverUsd: null, reservedForThisPayment: false });
  });
});

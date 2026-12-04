// Spec form (extensions.bond.info) of the TypeScript reference against the shared spec vectors (queue 392-b).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBondInfo, verifyBondInfo, type BondInfo } from '../reference/bond-extension/ts/src/spec.js';

const V = JSON.parse(readFileSync(new URL('../reference/bond-extension/test-vectors-spec.json', import.meta.url), 'utf8'));
const policy = { rpcUrl: 'https://rpc.example', supportedNetworks: V.deps.supportedNetworks, trustedPrograms: V.deps.trustedPrograms, usdcMint: V.deps.usdcMint };

describe('spec parse vectors', () => {
  for (const v of V.parse) it(v.name, () => { expect(parseBondInfo(v.extensions)).toEqual(v.expect); });
});

describe('spec verify vectors', () => {
  for (const v of V.verify) it(v.name, async () => {
    const sent: any[] = [];
    const got = await verifyBondInfo(v.info as BondInfo, { ...policy, post: async (_u, b) => { sent.push(b); if (v.rpcError) throw new Error(v.rpcError); return v.rpc; } });
    expect(got).toEqual(v.expect);
    expect(sent.length).toBe(v.read ? 1 : 0);
    if (sent.length) expect(sent[0]).toMatchObject({ method: 'getAccountInfo', params: [v.info.bondAccount, { encoding: 'jsonParsed', commitment: 'confirmed' }] });
  });
});

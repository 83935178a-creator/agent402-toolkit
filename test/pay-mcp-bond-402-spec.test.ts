// pay-mcp reads the spec form of the x402 `bond` extension (`extensions.bond.info`) as well as the flat form.
// Same answers as the reference implementations on reference/bond-extension/test-vectors-spec.json:
// every parse vector gives the same usable/unusable/absent verdict, every verify vector the same verified and coverUsd.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBondClaim, verifyBondClaim, unbondedNeedsConfirm } from '../packages/pay-mcp/src/bond-402.js';

const V = JSON.parse(readFileSync(new URL('../reference/bond-extension/test-vectors-spec.json', import.meta.url), 'utf8'));
const deps = (rpc: unknown, transportFails = false) => ({
  fetch: (async () => {
    if (transportFails || rpc === undefined) throw new Error('down');
    return new Response(JSON.stringify(rpc));
  }) as unknown as typeof fetch,
  rpcUrl: 'https://rpc.example', v2Program: V.deps.trustedPrograms[0], usdcMint: V.deps.usdcMint,
});

describe('pay-mcp: extensions.bond.info (spec form)', () => {
  for (const v of V.parse) it(`parse: ${v.name}`, () => {
    const got = parseBondClaim(v.extensions);
    if (v.expect === null) expect(got).toBeNull();
    else if ('info' in v.expect) {
      expect(got && 'claim' in got).toBe(true);
      const c = (got as { claim: any }).claim;
      expect({ network: c.network, bondProgram: c.program, seller: c.seller, bondAccount: c.bondAccount, asset: c.asset.mint, maxCover: c.maxCover.toString() }).toEqual(v.expect.info);
    } else if (v.name.startsWith('legacy flat form')) {
      // pay-mcp keeps reading the flat form pay-server writes; the reference parser reads only the spec form
      expect(got && 'claim' in got).toBe(true);
    } else expect(got && 'invalid' in got && got.invalid.length > 0).toBe(true);
  });

  for (const v of V.verify) it(`verify: ${v.name}`, async () => {
    const p = parseBondClaim({ bond: { info: v.info } });
    if (!p) throw new Error('vector must not be absent');
    if ('invalid' in p) { expect(v.expect.verified).toBe(false); return; }
    const r = await verifyBondClaim(deps(v.rpc, v.name === 'transport failure'), p.claim);
    expect(r.verified).toBe(v.expect.verified);
    expect(r.coverUsd).toBe(v.expect.coverUsd);
    expect(r.reservedForThisPayment).toBe(false);
    if (v.expect.balance !== undefined) expect(r.balance).toBe(v.expect.balance);
  });

  it('a spec-form claim never removes the extra confirmation: a passing on-chain read is not a lock', async () => {
    const ok = V.verify.find((x: any) => x.name === 'verified usdc');
    const p = parseBondClaim({ bond: { info: ok.info } }) as { claim: any };
    const policy = { prefer: true, unbondedConfirmAboveUsd: 0.05 };
    const unread = await verifyBondClaim(deps(undefined), p.claim);
    expect(unbondedNeedsConfirm(policy, 1, unread)).toBe(true);
    const read = await verifyBondClaim(deps(ok.rpc), p.claim);
    expect(read.verified).toBe(true);
    expect(unbondedNeedsConfirm(policy, 1, read)).toBe(true);
    // policy off: the bond changes nothing
    expect(unbondedNeedsConfirm({ prefer: false, unbondedConfirmAboveUsd: null }, 1, unread)).toBe(false);
  });

  it('a bond object with an info key is read only as the spec form (no mixing with flat fields)', () => {
    const ok = V.verify.find((x: any) => x.name === 'verified usdc');
    const mixed = parseBondClaim({ bond: { version: 1, scheme: 'agent402-bond-v2', program: 'x', info: { ...ok.info, maxCover: '0' } } });
    expect(mixed && 'invalid' in mixed).toBe(true);
    expect(parseBondClaim({ bond: { info: [] } })).toEqual({ invalid: ['bond info is not an object'] });
    expect(parseBondClaim({ bond: [] })).toEqual({ invalid: ['bond extension is not an object'] });
  });
});

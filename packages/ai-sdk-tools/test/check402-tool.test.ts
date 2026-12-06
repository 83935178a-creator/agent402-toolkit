// AI SDK pre-pay check tool (queue 394, plan 136 ④): read only, no payment header, private targets refused.
import { describe, expect, it } from 'vitest';
import { encodePaymentRequiredHeader } from '@x402/core/http';
import { check402Tool, runCheck402, targetProblem } from '../src/index.js';
/** Name lookup that answers a public address (no real DNS in tests) */
const PUB = async () => [{ address: '93.184.215.14' }];

const SOL = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const URL0 = 'https://seller.example.com/paid';
const opt = (o: Record<string, unknown> = {}) => ({ scheme: 'exact', network: SOL, asset: USDC, amount: '2000', payTo: '11111111111111111111111111111111', maxTimeoutSeconds: 60, extra: { feePayer: '2wKupLR9q6wXYppw8Gr2NvWxKBUqm4PPJKkQfoxHDBg4' }, ...o });
const pr = (accepts: unknown[], url = URL0) => ({ x402Version: 2, resource: { url, description: 'Paid report', mimeType: 'application/json' }, accepts });

function fake402(body: unknown, seen: RequestInit[] = []) {
  return (async (_u: string, init: RequestInit) => {
    seen.push(init);
    return new Response(JSON.stringify(body), { status: 402, headers: { 'payment-required': encodePaymentRequiredHeader(body as never), 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

describe('check402Tool', () => {
  it('has the AI SDK tool shape and a zod input schema', () => {
    const t = check402Tool();
    expect(typeof t.description).toBe('string');
    expect(t.description).toContain('Nothing is signed or paid');
    expect(typeof t.execute).toBe('function');
    expect(t.inputSchema.safeParse({ url: URL0 }).success).toBe(true);
    expect(t.inputSchema.safeParse({ url: URL0, method: 'PUT' }).success).toBe(false);
  });

  it('a clean 402: no fixes, the USDC amount, no payment header sent', async () => {
    const seen: RequestInit[] = [];
    const r = await check402Tool({ lookup: PUB, fetch: fake402(pr([opt()]), seen) }).execute({ url: URL0 });
    expect(r.fixes).toBe(0);
    expect(r.usdcAmounts).toEqual(['2000']);
    expect(r.signedOrPaid).toBe(false);
    expect(seen).toHaveLength(1);
    const h = new Headers(seen[0].headers as HeadersInit);
    expect(h.has('payment-signature')).toBe(false);
    expect(h.has('x-payment')).toBe(false);
    expect(seen[0].redirect).toBe('manual');
  });

  it('a broken 402 (http resource URL) returns a fix first', async () => {
    const r = await runCheck402({ url: URL0 }, { lookup: PUB, fetch: fake402(pr([opt()], 'http://seller.example.com/paid')) });
    expect(r.fixes).toBeGreaterThan(0);
    expect(r.findings[0].level).toBe('fix');
  });

  it('a 200 answer (no 402) is reported, not thrown', async () => {
    const f = (async () => new Response('ok', { status: 200 })) as unknown as typeof fetch;
    const r = await runCheck402({ url: URL0 }, { lookup: PUB, fetch: f });
    expect(r.fixes).not.toBeNull();
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it('a network error becomes error text with fixes null', async () => {
    const f = (async () => { throw new Error('boom'); }) as unknown as typeof fetch;
    const r = await runCheck402({ url: URL0 }, { lookup: PUB, fetch: f });
    expect(r.fixes).toBeNull();
    expect(r.error).toBe('Request failed: network error.');
    expect(r.error).not.toContain('boom');
  });

  it('a domain that resolves to a private or loopback address is refused before any request (185)', async () => {
    const seen: string[] = [];
    const f = (async (u: string) => { seen.push(String(u)); return new Response('x'); }) as unknown as typeof fetch;
    for (const address of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '::1', '::ffff:192.168.1.1']) {
      const r = await runCheck402({ url: URL0 }, { lookup: async () => [{ address }], fetch: f });
      expect(r.error).toContain('private, loopback or reserved');
    }
    expect(seen).toEqual([]);
    expect(targetProblem('https://kubernetes.default.svc/x')).toContain('public domain');
    const ok = await runCheck402({ url: URL0 }, { dnsCheck: false, fetch: (async () => new Response('ok', { status: 200 })) as unknown as typeof fetch });
    expect(ok.error).toBeUndefined();
  });

  it('seller values in messages are cut and the body read is capped (185)', async () => {
    const long = 'x'.repeat(5000);
    const big = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(65_536)); } });
    const f = (async () => new Response(big, { status: 402, headers: { 'payment-required': encodePaymentRequiredHeader({ x402Version: 2, resource: { url: URL0 }, accepts: [{ scheme: long, network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', asset: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', amount: '10000', payTo: 'x', maxTimeoutSeconds: 60 }] } as never) } })) as unknown as typeof fetch;
    const r = await runCheck402({ url: URL0 }, { lookup: PUB, fetch: f });
    const m = r.findings.find((x) => x.code === 'scheme')!.message;
    expect(m.length).toBeLessThan(300);
    for (const x of r.findings) expect(x.message.length).toBeLessThanOrEqual(601);
  });

  it('allowHosts limits which hosts are requested', async () => {
    const seen: RequestInit[] = [];
    const r = await runCheck402({ url: URL0 }, { allowHosts: ['other.example.com'], lookup: PUB, fetch: fake402(pr([opt()]), seen) });
    expect(r.error).toContain('allowHosts');
    expect(seen).toHaveLength(0);
  });

  it('a body only goes with POST', async () => {
    const seen: RequestInit[] = [];
    expect((await runCheck402({ url: URL0, body: '{}' }, { lookup: PUB, fetch: fake402(pr([opt()]), seen) })).error).toContain('POST');
    await runCheck402({ url: URL0, method: 'POST', body: '{"q":1}' }, { lookup: PUB, fetch: fake402(pr([opt()]), seen) });
    expect(seen[0].method).toBe('POST');
    expect(seen[0].body).toBe('{"q":1}');
  });
});

describe('targetProblem', () => {
  it.each([
    ['http://seller.example.com/p', 'https'],
    ['https://127.0.0.1/p', 'IP'],
    ['https://10.0.0.1/p', 'IP'],
    ['https://[::1]/p', 'IP'],
    ['https://0x7f000001/p', 'IP'],
    ['https://localhost/p', 'public'],
    ['https://svc.internal/p', 'public'],
    ['https://intranet/p', 'public'],
    ['https://api.seller.com:8443/p', 'port'],
    ['https://u:p@api.seller.com/p', 'user name'],
    ['not a url', 'valid'],
    ['https://a.com/' + 'x'.repeat(2100), 'longer'],
  ])('refuses %s', (u, why) => { expect(targetProblem(u)).toContain(why); });

  it('accepts a public https domain', () => { expect(targetProblem('https://api.seller.com/paid?x=1')).toBeNull(); });
  it('allowLocal opens localhost only', () => {
    expect(targetProblem('http://localhost:4021/paid', true)).toBeNull();
    expect(targetProblem('http://127.0.0.1:4021/paid', true)).toBeNull();
    expect(targetProblem('https://10.0.0.1/p', true)).toContain('IP');
  });
});

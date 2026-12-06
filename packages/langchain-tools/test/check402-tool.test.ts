// LangChain.js pre-pay check tool (queue 394, approval 149): read only, no payment header, private targets refused.
import { describe, expect, it } from 'vitest';
import { ToolMessage } from '@langchain/core/messages';
import { encodePaymentRequiredHeader } from '@x402/core/http';
import { check402Tool, CHECK402_DESCRIPTION } from '../src/index.js';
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

describe('langchain check402Tool', () => {
  it('is a structured tool named check402 with the shared description', () => {
    const t = check402Tool();
    expect(t.name).toBe('check402');
    expect(t.description).toBe(CHECK402_DESCRIPTION);
    expect(t.description).toContain('Nothing is signed or paid');
    expect(t.responseFormat).toBe('content_and_artifact');
  });

  it('a tool call (as an agent sends it) returns a ToolMessage: JSON content + result artifact, no payment header sent', async () => {
    const seen: RequestInit[] = [];
    const t = check402Tool({ lookup: PUB, fetch: fake402(pr([opt()]), seen) });
    const m = await t.invoke({ type: 'tool_call', id: 'call_1', name: 'check402', args: { url: URL0 } });
    expect(m).toBeInstanceOf(ToolMessage);
    expect(m.tool_call_id).toBe('call_1');
    const parsed = JSON.parse(String(m.content));
    expect(parsed.fixes).toBe(0);
    expect(parsed.usdcAmounts).toEqual(['2000']);
    expect(parsed.signedOrPaid).toBe(false);
    expect(m.artifact.fixes).toBe(0);
    expect(seen).toHaveLength(1);
    const h = new Headers(seen[0].headers as HeadersInit);
    expect(h.has('payment-signature')).toBe(false);
    expect(h.has('x-payment')).toBe(false);
    expect(seen[0].redirect).toBe('manual');
  });

  it('a broken 402 (http resource URL) reports a fix first', async () => {
    const m = await check402Tool({ lookup: PUB, fetch: fake402(pr([opt()], 'http://seller.example.com/paid')) }).invoke({ type: 'tool_call', id: 'c2', name: 'check402', args: { url: URL0 } });
    expect(m.artifact.fixes).toBeGreaterThan(0);
    expect(m.artifact.findings[0].level).toBe('fix');
  });

  it('a private target is refused before any request', async () => {
    const seen: RequestInit[] = [];
    const m = await check402Tool({ lookup: PUB, fetch: fake402(pr([opt()]), seen) }).invoke({ type: 'tool_call', id: 'c3', name: 'check402', args: { url: 'https://10.0.0.1/paid' } });
    expect(m.artifact.fixes).toBeNull();
    expect(m.artifact.error).toContain('IP');
    expect(seen).toHaveLength(0);
  });

  it('allowHosts limits which hosts are requested', async () => {
    const seen: RequestInit[] = [];
    const m = await check402Tool({ allowHosts: ['other.example.com'], lookup: PUB, fetch: fake402(pr([opt()]), seen) }).invoke({ type: 'tool_call', id: 'c4', name: 'check402', args: { url: URL0 } });
    expect(m.artifact.error).toContain('allowHosts');
    expect(seen).toHaveLength(0);
  });

  it('input outside the schema (method PUT) is rejected by LangChain before the check runs', async () => {
    const seen: RequestInit[] = [];
    await expect(check402Tool({ lookup: PUB, fetch: fake402(pr([opt()]), seen) }).invoke({ url: URL0, method: 'PUT' } as never)).rejects.toThrow();
    expect(seen).toHaveLength(0);
  });

  it('a POST body is passed through', async () => {
    const seen: RequestInit[] = [];
    await check402Tool({ lookup: PUB, fetch: fake402(pr([opt()]), seen) }).invoke({ type: 'tool_call', id: 'c5', name: 'check402', args: { url: URL0, method: 'POST', body: '{"q":1}' } });
    expect(seen[0].method).toBe('POST');
    expect(seen[0].body).toBe('{"q":1}');
  });
});

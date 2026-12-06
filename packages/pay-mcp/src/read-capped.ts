// Reads a response body up to a byte limit, so a seller cannot make this process hold an unbounded response in memory.
export class ResponseTooLarge extends Error {
  constructor(max: number) { super(`response_too_large: over ${max} bytes`); this.name = 'ResponseTooLarge'; }
}

/** Default limit for paid responses and pre-payment bodies (32 MB) */
export const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

export async function readCapped(res: Response, max: number): Promise<ArrayBuffer> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) { await res.body?.cancel().catch(() => undefined); throw new ResponseTooLarge(max); }
  if (!res.body) return new ArrayBuffer(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => undefined); throw new ResponseTooLarge(max); }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out.buffer;
}

export async function readCappedText(res: Response, max: number): Promise<string> {
  return new TextDecoder().decode(await readCapped(res, max));
}

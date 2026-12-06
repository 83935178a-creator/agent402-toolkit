// Reads a request body as text up to a byte limit: a declared Content-Length over the limit is refused before reading,
// and a streamed body is cut off as soon as it passes the limit (never buffered whole first).
export class BodyTooLarge extends Error { status = 413; constructor() { super('body too large'); this.name = 'BodyTooLarge'; } }

export async function readBodyCapped(req: Request, maxBytes: number): Promise<string> {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new BodyTooLarge();
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { await reader.cancel().catch(() => undefined); throw new BodyTooLarge(); }
    chunks.push(value);
  }
  const out = new Uint8Array(total); let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(out);
}

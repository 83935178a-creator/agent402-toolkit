// Public-host check for requests pay-mcp makes outside the payment allowlist (seller directory, receipt key lookup):
// the host name must not be local by its text, and every address it resolves to must be public. A name that does not
// resolve is let through (the request then fails the normal way). Residual risk: DNS rebinding between lookup and connect.
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const v4num = (a: string): number | null => {
  const p = a.split('.'); if (p.length !== 4) return null;
  let n = 0; for (const x of p) { if (!/^\d{1,3}$/.test(x)) return null; const v = Number(x); if (v > 255) return null; n = n * 256 + v; }
  return n;
};
const V4_BLOCKS: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
function v4Public(a: string): boolean {
  const n = v4num(a); if (n === null) return false;
  for (const [base, bits] of V4_BLOCKS) { const b = v4num(base)!; const size = 2 ** (32 - bits); if (n >= b && n < b + size) return false; }
  return true;
}
/** Expand an IPv6 text to 8 16-bit groups (embedded IPv4 tail allowed). null when not IPv6. Pure */
function v6groups(a: string): number[] | null {
  let s = a.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const m = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (m) { const n = v4num(m[2]); if (n === null) return null; s = m[1] + ((n >>> 16) & 0xffff).toString(16) + ':' + (n & 0xffff).toString(16); }
  const halves = s.split('::'); if (halves.length > 2) return null;
  const part = (x: string) => (x === '' ? [] : x.split(':'));
  const head = part(halves[0]), tail = halves.length === 2 ? part(halves[1]) : [];
  const fill = 8 - head.length - tail.length; if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
  const g = [...head, ...Array(halves.length === 2 ? fill : 0).fill('0'), ...tail];
  const out: number[] = []; for (const x of g) { if (!/^[0-9a-f]{1,4}$/.test(x)) return null; out.push(parseInt(x, 16)); }
  return out.length === 8 ? out : null;
}
const v4of = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
function v6Public(a: string): boolean {
  const g = v6groups(a); if (!g) return false;
  if (g.every((x) => x === 0)) return false;                                    // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return false;            // ::1
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return v4Public(v4of(g[6], g[7])); // v4-mapped / -compatible
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4Public(v4of(g[6], g[7])); // NAT64
  if (g[0] === 0x2002) return v4Public(v4of(g[1], g[2]));                         // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return false;                                   // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return false;     // link local, old site local
  if ((g[0] & 0xff00) === 0xff00) return false;                                   // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false;                           // documentation
  if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return false;       // discard 100::/64
  if (g[0] === 0x2001 && g[1] < 0x0200) return false;                             // 2001::/23 special purpose (incl. Teredo)
  return true;
}
/** True when an IP address text (v4 or v6, brackets allowed) is a public unicast address. Pure */
export function isPublicIp(a: string): boolean {
  const s = a.replace(/^\[|\]$/g, '');
  const k = isIP(s.replace(/%.*$/, ''));
  if (k === 4) return v4Public(s);
  if (k === 6) return v6Public(s);
  return false;
}
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.localdomain', '.svc', '.arpa', '.test', '.invalid', '.onion'];
/** Why a URL host must not be asked, judged by its text alone; null when the text is fine. Pure */
export function hostTextBlocked(host: string): string | null {
  const h = host.toLowerCase().replace(/\.$/, '');
  const bare = h.replace(/^\[|\]$/g, '');
  if (isIP(bare.replace(/%.*$/, ''))) return isPublicIp(bare) ? null : 'private_address';
  if (/^[\d.]+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return 'private_address';   // odd numeric forms (2130706433, 0x7f000001, 127.1)
  if (h === 'localhost' || !h.includes('.') || LOCAL_SUFFIXES.some((s) => h.endsWith(s))) return 'private_address';
  return null;
}
const dnsCheckOff = () => (process.env.X402_DNS_CHECK ?? '').trim().toLowerCase() === 'off' || !!(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy);

/** Why this host must not be asked (text, then DNS), or null. `lookup` replaces the resolver in tests */
export async function publicHostProblem(host: string, lookup: (h: string) => Promise<{ address: string }[]> = (h) => dnsLookup(h, { all: true, verbatim: true })): Promise<string | null> {
  const h = host.toLowerCase().replace(/:\d+$/, '');
  const t = hostTextBlocked(h);
  if (t) return 'private_address';
  // Behind an HTTP(S) proxy, or with fake-IP or split DNS, local answers do not show where the request goes: only the name rules apply.
  // X402_DNS_CHECK=off turns the address check off on purpose.
  if (dnsCheckOff()) return null;
  let addrs: { address: string }[];
  try { addrs = await lookup(h.replace(/\.$/, '')); } catch { return null; }
  return addrs.some((a) => !isPublicIp(a.address)) ? 'private_address' : null;
}

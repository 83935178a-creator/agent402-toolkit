// Summary of a seller's x402 discovery metadata (extensions.bazaar, resource.iconUrl) for x402_quote.
// Read only and shape only: lengths, presence and formats. The seller's own text is never repeated (it is data, not instructions),
// and nothing here affects the payment rules, the chosen option or the quote.

/** Longest resource.description to send, in Unicode code points (longer ones have been refused at payment by the CDP facilitator, x402 issue #2993) */
export const DISCOVERY_DESCRIPTION_MAX = 500;

export interface DiscoverySummary {
  /** extensions.bazaar is present */
  bazaar: boolean;
  /** resource.description length in Unicode code points (0 when missing) */
  descriptionLength: number;
  /** At most DISCOVERY_DESCRIPTION_MAX code points */
  descriptionWithinLimit: boolean;
  inputExample: boolean;
  /** Request method the input example declares (GET = query parameters, POST = body); null when missing or another value */
  inputMethod: 'GET' | 'POST' | null;
  outputExample: boolean;
  schema: boolean;
  /** Icon format from the URL path (png, jpg, jpeg, webp, gif, svg, other), or null when there is no iconUrl */
  iconFormat: string | null;
  /** The icon URL uses https */
  iconHttps: boolean | null;
  /** The 402 also carries a sign-in-with-x (SIWX) challenge: the route asks for a wallet sign-in. pay-mcp never signs in; a $0 option here is a sign-in gate and stays refused */
  signInWithX: boolean;
  /** The 402 declares the x402 payment-identifier (idempotency) extension: 'optional' or 'required' from info.required; null when absent or malformed. Shown only: pay-mcp does not send a payment id */
  paymentIdentifier: 'optional' | 'required' | null;
  /** Things discovery catalogs are known to reject (short codes) */
  notes: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function paymentIdentifierOf(ext: unknown): 'optional' | 'required' | null {
  const pid = isObj(ext) ? ext['payment-identifier'] : undefined;
  const info = isObj(pid) && isObj(pid.info) ? pid.info : null;
  if (!info || typeof info.required !== 'boolean') return null;
  return info.required ? 'required' : 'optional';
}

export function discoverySummary(pr: { resource?: unknown; extensions?: unknown }): DiscoverySummary {
  const resource = isObj(pr.resource) ? pr.resource : {};
  const desc = typeof resource.description === 'string' ? resource.description.trim() : '';
  const bz = isObj(pr.extensions) && isObj(pr.extensions.bazaar) ? pr.extensions.bazaar : null;
  const info = bz && isObj(bz.info) ? bz.info : null;
  let iconFormat: string | null = null;
  let iconHttps: boolean | null = null;
  if (typeof resource.iconUrl === 'string') {
    try {
      const u = new URL(resource.iconUrl);
      iconHttps = u.protocol === 'https:';
      const m = /\.([a-z0-9]+)$/i.exec(u.pathname);
      const ext = m ? m[1].toLowerCase() : '';
      iconFormat = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext) ? ext : 'other';
    } catch { iconFormat = 'other'; iconHttps = false; }
  }
  const s: DiscoverySummary = {
    bazaar: bz !== null,
    descriptionLength: [...desc].length,
    descriptionWithinLimit: [...desc].length > 0 && [...desc].length <= DISCOVERY_DESCRIPTION_MAX,
    inputExample: !!info && isObj(info.input),
    inputMethod: info && isObj(info.input) && (info.input.method === 'GET' || info.input.method === 'POST') ? info.input.method : null,
    outputExample: !!info && info.output !== undefined,
    schema: !!bz && isObj(bz.schema),
    iconFormat,
    iconHttps,
    signInWithX: isObj(pr.extensions) && isObj(pr.extensions['sign-in-with-x']),
    paymentIdentifier: paymentIdentifierOf(pr.extensions),
    notes: [],
  };
  if ([...desc].length === 0) s.notes.push('no_description');
  else if ([...desc].length > DISCOVERY_DESCRIPTION_MAX) s.notes.push('description_too_long');
  if (bz && !s.inputExample) s.notes.push('bazaar_without_input_example');
  if (bz && !s.schema) s.notes.push('bazaar_without_schema');
  if (iconFormat === 'svg' || iconFormat === 'other') s.notes.push('icon_format_not_accepted');
  if (iconHttps === false) s.notes.push('icon_not_https');
  return s;
}

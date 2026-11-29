// Read only: standing SPL token allowances (approve → delegate) on the payment wallet's own token accounts.
// A delegate can move up to its delegated amount without this wallet signing again, so pay-mcp's caps,
// allowlists and confirmations do not apply to it. wallet_status lists them only when one exists (otherwise
// its output is unchanged). Never signs, never revokes, never pays.

export interface TokenAllowance {
  asset: string;
  tokenAccount: string;
  delegate: string;
  /** Delegated amount in the token's smallest unit */
  delegatedAmount: string;
  /** Delegated amount in token units, e.g. "5 USDC" */
  delegatedDisplay: string;
}

interface ParsedAccount {
  pubkey?: string;
  account?: { data?: { parsed?: { info?: { delegate?: string; delegatedAmount?: { amount?: string; uiAmountString?: string } } } } };
}

/** Picks accounts with a delegate and a non-zero delegated amount from a getTokenAccountsByOwner (jsonParsed) result */
export function allowancesFromAccounts(asset: string, accounts: ParsedAccount[]): TokenAllowance[] {
  const outList: TokenAllowance[] = [];
  for (const a of accounts) {
    const info = a.account?.data?.parsed?.info;
    const amount = info?.delegatedAmount?.amount;
    if (!info?.delegate || !a.pubkey || !amount || !/^\d+$/.test(amount) || BigInt(amount) === 0n) continue;
    outList.push({ asset, tokenAccount: a.pubkey, delegate: info.delegate, delegatedAmount: amount, delegatedDisplay: `${info.delegatedAmount?.uiAmountString ?? amount} ${asset}` });
  }
  return outList;
}

/** Reads allowances for each configured mint. Returns null if any RPC read fails (the caller then shows nothing new) */
export function rpcAllowances(rpcUrl: string, fetchFn: typeof fetch = fetch) {
  return async (owner: string, mints: Record<string, string | undefined>): Promise<TokenAllowance[] | null> => {
    const all: TokenAllowance[] = [];
    for (const [asset, mint] of Object.entries(mints)) {
      if (!mint) continue;
      try {
        const r = await fetchFn(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [owner, { mint }, { encoding: 'jsonParsed' }] }) });
        const j = (await r.json()) as { result?: { value?: ParsedAccount[] } };
        if (!j.result || !Array.isArray(j.result.value)) return null;
        all.push(...allowancesFromAccounts(asset, j.result.value));
      } catch { return null; }
    }
    return all;
  };
}

/** One warning line per allowance */
export function allowanceWarning(a: TokenAllowance): string {
  return `${a.asset} token account ${a.tokenAccount} has a standing allowance: ${a.delegate} may move up to ${a.delegatedDisplay} without a new signature, outside pay-mcp limits and confirmations. If you did not set it, revoke it (spl-token revoke ${a.tokenAccount}).`;
}

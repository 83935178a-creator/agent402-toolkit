# Vercel AI SDK Bond v2 Agent Example

A runnable example using the **Vercel AI SDK** (`ai` + `@ai-sdk/mcp`) where an LLM agent calls the real `@agent402-dev/pay-mcp` Bond v2 tools over stdio MCP against a local Surfpool fork of Solana mainnet.

No real funds are used, nothing is sent to mainnet, and the script refuses any non-local RPC or seller URL (`127.0.0.1`, `localhost`, or `::1` only).

## What it runs

In a single `demo.ts --serve` session, the agent runs two scenes:

1. **Seller does not deliver (`no-deliver`)**
   - The agent calls `bond_v2_quote` and `bond_v2_start` with an input containing `no-deliver`.
   - Buyer USDC drops by **-0.20 USDC** (deposit locked on chain alongside the seller's 0.50 USDC bond).
   - The harness advances the local fork clock past `deliver_by + grace` via `POST http://127.0.0.1:8791/fork/advance`.
   - The agent calls `bond_v2_settle` to settle `SellerDefault` and claim **+0.70 USDC** back (net **+0.50 USDC**).
2. **Seller delivers**
   - The agent calls `bond_v2_quote`, `bond_v2_start`, `bond_v2_result` (verifies the delivered output against the on-chain output hash), `bond_v2_accept`, and `bond_v2_settle` to close the deal.
   - Buyer USDC changes by net **-2.50 USDC** (full job price paid to seller; seller's bond returned).

## Prerequisites

- Node.js 20+ (tested on Node v22.14.0)
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started) (tested on surfpool 1.9.0; on Windows run inside WSL2)
- An OpenAI API key (`OPENAI_API_KEY`) or any OpenAI-compatible endpoint (`OPENAI_BASE_URL` + `OPENAI_MODEL`, defaults to `gpt-4o-mini`)

## Install

From the repository root:

```sh
npm install
cd examples/vercel-ai-bond-agent
npm install
```

## Run (3 terminals)

**Terminal 1** — start the local Solana mainnet fork:

```sh
surfpool start --network mainnet --no-tui
```

**Terminal 2** — start the Bond v2 demo seller and throwaway fork wallets (from the repository root):

```sh
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
```

Copy the printed `mcp-config.json` path (for example `/tmp/bond-v2-demo-XXXXXX/mcp-config.json`).

**Terminal 3** — run the Vercel AI SDK agent:

```sh
cd examples/vercel-ai-bond-agent
export OPENAI_API_KEY="sk-..."
# Optional: export OPENAI_MODEL="gpt-4o-mini"
npm start -- /tmp/bond-v2-demo-XXXXXX/mcp-config.json
```

When finished, stop Terminal 2 with Ctrl+C (or `POST http://127.0.0.1:8791/stop`) so `demo.ts` deletes the temporary throwaway keypair folder.

## Safety guards

- Refuses any non-loopback `X402_RPC_URL` or `SELLER_URL`.
- Preserves all environment variables from `demo.ts --serve` unchanged, only adding `X402_BOND_CONFIRM_ABOVE_USD=3` on the verified local fork because headless MCP clients do not display elicitation forms.
- Never reads, copies, or commits key files; reads the buyer's public address via the MCP `wallet_status` tool and queries USDC balances read-only from the local fork RPC.

## Typecheck

```sh
cd examples/vercel-ai-bond-agent
npm run typecheck
```

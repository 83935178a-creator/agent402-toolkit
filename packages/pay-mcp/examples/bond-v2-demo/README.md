# Try it: the seller does not deliver, and the agent gets its deposit back plus the seller's bond

This runs the same scene as the Agent402 Bond v2 mainnet demo on your machine, against a local fork of Solana mainnet.
The fork fetches the Bond v2 program as currently deployed on mainnet (`Dpvdw53zwFbNhNp4KiTBXS1SNge467M8frtHn2Gr36Ev`),
with its config and USDC counter; the script stops if any of them is missing.
No real funds: the script creates throwaway wallets and funds them on the fork. Nothing is sent to mainnet, and the
script refuses to run against an RPC whose host is not 127.0.0.1, localhost or ::1. The fork needs internet access to read
mainnet accounts (it sends nothing).

## You need
- Node.js 20 or newer, git
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started) (local mainnet fork; tested with surfpool 1.7.0).
  Its getting-started page installs it with `curl -sL https://run.surfpool.run/ | bash` or builds it from source.
  On Windows, run Surfpool and the demo inside WSL2. Then, in its own terminal:

  ```
  surfpool start --network mainnet --no-tui
  ```

## Run
```
git clone https://github.com/agent402-dev/agent402-toolkit
cd agent402-toolkit && npm install
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts
```

## What you will see (about a minute)
0. A plan section: the demo terms are checked against the program rules and the live mainnet caps (read from the fork).
1. A demo seller (run by the script) quotes a job: price 2.5 USDC, seller bond 0.5 USDC, buyer deposit 0.2 USDC,
   delivery within 300 seconds, then a one-hour grace period.
2. The buyer agent uses the real `@agent402-dev/pay-mcp` tools (`bond_v2_quote`, `bond_v2_start`) over MCP. The purchase
   confirmation your MCP host would show is printed. The deposit and the seller bond are locked in the deal account on chain.
3. The seller never delivers. Before the deadline the buyer tool refuses to settle.
4. The script moves the fork clock past `deliver_by + grace` (on mainnet this is a real wait of about 65 minutes).
5. The buyer tool calls `bond_v2_settle` with no human step: the program decides `SellerDefault`, the buyer gets 0.7 USDC back
   (its deposit plus the seller bond), the seller loses its 0.5 USDC bond, and the deal account closes.
6. For comparison, a delivered job: the result is checked against the output hash the seller committed on chain, the buyer
   accepts, the seller is paid 2.5 USDC and gets its bond back.

The script prints `all checks passed` when every balance matches. Options: `BOND_RPC` (default `http://127.0.0.1:8899`,
local only) and `BOND_DEMO_PORT` (demo seller port, default 8791).

## Use it from your own agent
`demo.ts --serve` sets up the same fork wallets and demo seller, then keeps running instead of playing the scene:

```
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
```

It prints an MCP server config (stdio: `npx tsx packages/pay-mcp/src/server.ts` with the env it needs, including a throwaway
buyer key file) that you can give to any agent framework or MCP host. Your agent then calls `bond_v2_quote`, `bond_v2_start`,
`bond_v2_result`, `bond_v2_accept` and `bond_v2_settle` itself against `http://127.0.0.1:8791`.

- A job input containing `no-deliver` makes the demo seller break its promise; any other input is delivered (upper-cased).
- After opening a `no-deliver` deal, `POST http://127.0.0.1:8791/fork/advance` with `{"deal":"<deal>"}` moves the fork clock
  past `deliver_by + grace` (on mainnet this is a real wait), so the agent can settle.
- Opening a deal asks for a purchase confirmation through MCP elicitation (a form). If your MCP host cannot show one,
  `bond_v2_start` answers `confirmation_required` and signs nothing. For this local fork only, you may add
  `"X402_BOND_CONFIRM_ABOVE_USD": "3"` to the env so the 2.5 USDC demo purchase does not need it.
- Ctrl+C (or `POST http://127.0.0.1:8791/stop`) stops the seller and deletes the throwaway key.

## On mainnet
The same steps with two Agent402 demo wallets (both sides run by Agent402): transaction links on the demo page.
Run locally, the script prints fork transaction signatures (they do not exist on mainnet).

Bond v2 caps on mainnet as of 2026-12-05: 100 USDC per deal, 2,000 USDC in total; the demo prints the live caps. Internal review only, not independently audited.

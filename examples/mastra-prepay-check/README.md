# Mastra pre-pay check for x402 endpoints

Small runnable [Mastra](https://mastra.ai) example that checks an x402 paid endpoint before paying it, using `runCheck402` from [`@agent402-dev/ai-sdk-tools`](../../packages/ai-sdk-tools).

Nothing is signed or paid and no wallet, private key, or RPC is needed — only one HTTP request without a payment header is sent.

## Install

```sh
cd examples/mastra-prepay-check
npm install
```

Set an LLM API key for your chosen provider (no wallet or RPC key is needed):

```sh
export OPENAI_API_KEY=sk-...
# Optional: override the default model (provider/model format)
# export MODEL=openai/gpt-5-mini
# Or use Anthropic / Google:
# export ANTHROPIC_API_KEY=...
# export GOOGLE_GENERATIVE_AI_API_KEY=...
```

## Run

Against a live x402 endpoint:

```sh
npm start -- "https://agent402-tx-receipts.agent402-ebc.workers.dev/x402/receipts?signatures=5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW"
```

The agent calls `check402`, prints the price (`0.05 USDC`, base units `50000`) and `fixes: 0`, and notes whether it would proceed.

### Test against a local broken 402

Start a local server that returns HTTP `402` with a broken `PAYMENT-REQUIRED` header (for example, missing or malformed payment requirements):

```sh
node -e "require('http').createServer((req, res) => { res.writeHead(402, { 'content-type': 'application/json' }); res.end('{}'); }).listen(4021)"
```

Then run the agent against it:

```sh
npm start -- http://127.0.0.1:4021/paid
```

Because `fixes > 0`, the agent reports the `fix` findings and states that it will not pay.

## Result fields

The `check402` tool calls `runCheck402({ url })` and returns:

| Field | Description |
|---|---|
| `url` | The endpoint URL that was checked. |
| `method` | HTTP method sent (`GET` or `POST`). |
| `fixes` | Number of `fix` findings a buyer will fail on (`0` = no blocking issues; `null` if the request failed or was refused). |
| `findings` | Array of `{ level, code, message }` sorted `fix` first, then `note`, then `ok`. |
| `usdcAmounts` | Array of USDC amounts requested in base units (`1,000,000` = `1 USDC`), one per USDC payment option. |
| `error` | Present when the request failed or was refused before sending. |
| `signedOrPaid` | Always `false` — nothing is signed or paid. |

## Versions

- `@mastra/core`: `1.87.0`
- `@agent402-dev/ai-sdk-tools`: `0.1.0`
- `zod`: `4.3.6`
- `tsx`: `4.23.15`
- Model tested: `google/gemini-2.5-flash` (overridable via `MODEL`; defaults to `openai/gpt-5-mini`, or `anthropic/claude-haiku-4-5` / `google/gemini-2.5-flash` when only the matching provider key is set)

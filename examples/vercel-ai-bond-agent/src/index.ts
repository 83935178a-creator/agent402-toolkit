/**
 * Vercel AI SDK + @agent402-dev/pay-mcp Bond v2 agent example (local Surfpool fork only).
 *
 * Connects to the stdio MCP server printed by:
 *   npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
 *
 * Runs two scenes in the same --serve session:
 *   1. Seller does not deliver ("no-deliver"): agent calls bond_v2_quote -> bond_v2_start,
 *      harness advances the local fork clock past deliver_by + grace via POST /fork/advance,
 *      then the agent calls bond_v2_settle and recovers its deposit + the seller's bond
 *      (-0.2 USDC at open, +0.7 USDC at settle, net +0.5 USDC).
 *   2. Seller delivers: agent calls bond_v2_quote -> bond_v2_start -> bond_v2_result
 *      (verifies on-chain output hash) -> bond_v2_accept -> bond_v2_settle (net -2.5 USDC).
 *
 * Usage:
 *   OPENAI_API_KEY=... npm start -- /tmp/bond-v2-demo-XXXX/mcp-config.json
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateText, stepCountIs } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { experimental_createMCPClient as createMCPClient } from '@ai-sdk/mcp';
import { Experimental_StdioMCPTransport as StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio';

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

interface McpServerEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

interface McpConfigFile {
  mcpServers?: Record<string, McpServerEntry>;
}

function assertLocalUrl(raw: string, label: string): URL {
  const parsed = new URL(raw);
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(`Refusing non-local ${label}: ${raw} (local Surfpool fork only)`);
  }
  return parsed;
}

async function getUsdcBalance(rpcUrl: string, ownerAddress: string): Promise<number> {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getTokenAccountsByOwner',
      params: [
        ownerAddress,
        { mint: USDC_MINT },
        { encoding: 'jsonParsed', commitment: 'confirmed' },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`RPC error (${res.status}) while reading USDC balance`);
  }
  const json = (await res.json()) as {
    result?: {
      value?: Array<{
        account?: {
          data?: {
            parsed?: {
              info?: {
                tokenAmount?: { amount?: string; decimals?: number };
              };
            };
          };
        };
      }>;
    };
    error?: { message: string };
  };
  if (json.error) {
    throw new Error(`RPC error: ${json.error.message}`);
  }
  let raw = 0n;
  for (const item of json.result?.value ?? []) {
    const amt = item.account?.data?.parsed?.info?.tokenAmount?.amount;
    if (amt) raw += BigInt(amt);
  }
  return Number(raw) / 1_000_000;
}

function fmtUsd(val: number): string {
  return `${val.toFixed(2)} USDC`;
}

function fmtDelta(delta: number): string {
  const sign = delta >= 0 ? '+' : '';
  return `${sign}${delta.toFixed(2)} USDC`;
}

function extractTextFromMcpResult(res: unknown): string {
  if (typeof res === 'string') return res;
  if (res && typeof res === 'object' && 'content' in res) {
    const content = (res as { content?: Array<{ text?: string }> }).content;
    if (Array.isArray(content)) {
      return content.map((c) => c.text ?? '').join('\n');
    }
  }
  return JSON.stringify(res);
}

function logSteps(
  steps: Array<{
    toolCalls?: Array<{ toolName: string; input?: unknown }>;
    toolResults?: Array<{ toolName: string; output?: unknown }>;
  }>,
): { openedDeal?: string } {
  let openedDeal: string | undefined;
  for (const step of steps) {
    for (const tc of step.toolCalls ?? []) {
      console.log(`  [tool call]   ${tc.toolName}(${JSON.stringify(tc.input ?? {})})`);
    }
    for (const tr of step.toolResults ?? []) {
      const txt = extractTextFromMcpResult(tr.output);
      const compact = txt.replace(/\s+/g, ' ').slice(0, 260);
      console.log(`  [tool result] ${tr.toolName} -> ${compact}${txt.length > 260 ? '...' : ''}`);
      if (tr.toolName === 'bond_v2_start') {
        try {
          const parsed = JSON.parse(txt) as { deal?: string; result?: string };
          if (parsed.result === 'opened' && parsed.deal) {
            openedDeal = parsed.deal;
          }
        } catch {
          const match = txt.match(/"deal"\s*:\s*"([1-9A-HJ-NP-Za-km-z]{32,44})"/);
          if (match) openedDeal = match[1];
        }
      }
    }
  }
  return { openedDeal };
}

async function advanceForkClock(sellerUrl: string, deal: string): Promise<void> {
  const res = await fetch(`${sellerUrl}/fork/advance`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deal }),
  });
  const body = await res.text();
  if (!res.ok) {
    throw new Error(`POST ${sellerUrl}/fork/advance failed (${res.status}): ${body}`);
  }
  console.log(`  [fork clock]  advanced past deliver_by + grace: ${body}`);
}

function loadLocalEnv(): void {
  const envPath = join(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  for (const rawLine of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !(key in process.env)) process.env[key] = val;
  }
}

async function main(): Promise<void> {
  loadLocalEnv();
  const configPath = process.argv[2] ?? process.env.MCP_CONFIG_PATH;
  if (!configPath) {
    console.error(
      'Usage: npm start -- <path-to-mcp-config.json>\n' +
        'Start `npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve` first and pass its printed mcp-config.json path.',
    );
    process.exit(2);
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.error('Missing OPENAI_API_KEY in environment.');
    process.exit(2);
  }

  const modelName = process.env.OPENAI_MODEL ?? 'gpt-4o-mini';
  const baseURL = process.env.OPENAI_BASE_URL;
  const sellerUrl = (process.env.SELLER_URL ?? 'http://127.0.0.1:8791').replace(/\/$/, '');

  assertLocalUrl(sellerUrl, 'SELLER_URL');

  const rawConfig = JSON.parse(readFileSync(configPath, 'utf8')) as McpConfigFile;
  const entry = rawConfig.mcpServers?.['agent402-pay'];
  if (!entry) {
    throw new Error(`No mcpServers["agent402-pay"] entry found in ${configPath}`);
  }

  const rpcUrl = entry.env.X402_RPC_URL;
  if (!rpcUrl) {
    throw new Error('Missing X402_RPC_URL in mcp-config.json');
  }
  assertLocalUrl(rpcUrl, 'X402_RPC_URL');

  // Keep every env value from demo.ts --serve unchanged; only set X402_BOND_CONFIRM_ABOVE_USD=3
  // on this verified local fork so a headless MCP client without elicitation UI can open/accept the 2.5 USDC demo job.
  const childEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) childEnv[k] = v;
  }
  Object.assign(childEnv, entry.env, { X402_BOND_CONFIRM_ABOVE_USD: '3' });

  const openai = createOpenAI({ apiKey, ...(baseURL ? { baseURL } : {}) });
  const model = openai(modelName);

  const transport = new StdioMCPTransport({
    command: entry.command,
    args: entry.args,
    env: childEnv,
  });

  const mcpClient = await createMCPClient({ transport });

  try {
    const allTools = await mcpClient.tools();
    const bondToolNames = [
      'wallet_status',
      'bond_v2_quote',
      'bond_v2_start',
      'bond_v2_result',
      'bond_v2_accept',
      'bond_v2_settle',
    ];
    const tools: Record<string, (typeof allTools)[string]> = {};
    for (const name of bondToolNames) {
      if (allTools[name]) tools[name] = allTools[name];
    }

    // Read buyer public address via wallet_status (never touches or reads the key file directly)
    const walletStatusTool = tools.wallet_status;
    if (!walletStatusTool?.execute) {
      throw new Error('wallet_status tool not exposed by @agent402-dev/pay-mcp');
    }
    const wsRaw = await walletStatusTool.execute(
      {},
      { toolCallId: 'init-wallet-status', messages: [], context: {} },
    );
    const wsJson = JSON.parse(extractTextFromMcpResult(wsRaw)) as {
      wallet?: { address?: string };
      address?: string;
    };
    const buyerAddress = wsJson.wallet?.address ?? wsJson.address;
    if (!buyerAddress) {
      throw new Error(`Could not determine buyer address from wallet_status: ${JSON.stringify(wsJson)}`);
    }

    console.log(`=== Vercel AI SDK Bond v2 Agent (local Surfpool fork) ===`);
    console.log(`model:  ${modelName}`);
    console.log(`seller: ${sellerUrl}`);
    console.log(`rpc:    ${rpcUrl}`);
    console.log(`buyer:  ${buyerAddress}`);

    // ------------------------------------------------------------------
    // RUN 1: Seller does NOT deliver -> buyer claims deposit + seller bond
    // ------------------------------------------------------------------
    console.log(`\n=== Run 1: Seller does not deliver ("no-deliver") ===`);
    const r1Before = await getUsdcBalance(rpcUrl, buyerAddress);
    console.log(`  buyer USDC before open:   ${fmtUsd(r1Before)}`);

    const openRes = await generateText({
      model,
      tools,
      stopWhen: stepCountIs(6),
      system:
        'You are an autonomous buyer agent using @agent402-dev/pay-mcp Bond v2 tools on a local Surfpool fork. ' +
        'Follow the requested tool sequence accurately and report the exact deal address and tool outcomes concisely.',
      prompt:
        `Using the demo seller at ${sellerUrl}:\n` +
        `1. Call bond_v2_quote with url="${sellerUrl}".\n` +
        `2. Call bond_v2_start with url="${sellerUrl}" and input="no-deliver: bond v2 default test".\n` +
        `3. Stop after opening the deal and report the deal address and locked deposit/bond amounts.`,
    });
    const { openedDeal: deal1 } = logSteps(openRes.steps);
    console.log(`  [agent]       ${openRes.text.trim()}`);

    if (!deal1) {
      throw new Error('Agent did not open a deal in Run 1');
    }

    const r1AfterOpen = await getUsdcBalance(rpcUrl, buyerAddress);
    console.log(
      `  buyer USDC after open:    ${fmtUsd(r1AfterOpen)} (change: ${fmtDelta(r1AfterOpen - r1Before)}; expected: -0.20 USDC)`,
    );

    await advanceForkClock(sellerUrl, deal1);

    const settleRes = await generateText({
      model,
      tools,
      stopWhen: stepCountIs(5),
      system:
        'You are an autonomous buyer agent using @agent402-dev/pay-mcp Bond v2 tools on a local Surfpool fork. ' +
        'Settle the defaulted deal and report the settlement result clearly.',
      prompt:
        `The fork clock has now passed deliver_by + grace for deal "${deal1}" and the seller never delivered.\n` +
        `Call bond_v2_settle with deal="${deal1}" to claim your deposit plus the seller's bond, then summarize the outcome.`,
    });
    logSteps(settleRes.steps);
    console.log(`  [agent]       ${settleRes.text.trim()}`);

    const r1AfterSettle = await getUsdcBalance(rpcUrl, buyerAddress);
    console.log(
      `  buyer USDC after settle:  ${fmtUsd(r1AfterSettle)} (settle change: ${fmtDelta(r1AfterSettle - r1AfterOpen)}; expected: +0.70 USDC | net: ${fmtDelta(r1AfterSettle - r1Before)}; expected: +0.50 USDC)`,
    );

    // ------------------------------------------------------------------
    // RUN 2: Seller delivers -> verify output hash, accept, settle & close
    // ------------------------------------------------------------------
    console.log(`\n=== Run 2: Seller delivers (verify -> accept -> settle) ===`);
    const r2Before = await getUsdcBalance(rpcUrl, buyerAddress);
    console.log(`  buyer USDC before run 2:  ${fmtUsd(r2Before)}`);

    const deliverRes = await generateText({
      model,
      tools,
      stopWhen: stepCountIs(10),
      system:
        'You are an autonomous buyer agent using @agent402-dev/pay-mcp Bond v2 tools on a local Surfpool fork. ' +
        'Complete the full happy-path bond deal step by step and report the verified work and settlement status.',
      prompt:
        `Using the demo seller at ${sellerUrl}:\n` +
        `1. Call bond_v2_quote with url="${sellerUrl}".\n` +
        `2. Call bond_v2_start with url="${sellerUrl}" and input="Agent402 Vercel AI SDK delivered job".\n` +
        `3. Call bond_v2_result with url="${sellerUrl}" and the returned deal address to verify the delivered work against the on-chain output hash.\n` +
        `4. If result is "verified", call bond_v2_accept with url="${sellerUrl}" and the deal address.\n` +
        `5. Call bond_v2_settle with the deal address to claim and close the deal.\n` +
        `Report the deal address, verified output, and final status.`,
    });
    logSteps(deliverRes.steps);
    console.log(`  [agent]       ${deliverRes.text.trim()}`);

    const r2After = await getUsdcBalance(rpcUrl, buyerAddress);
    console.log(
      `  buyer USDC after run 2:   ${fmtUsd(r2After)} (net change: ${fmtDelta(r2After - r2Before)}; expected: -2.50 USDC)`,
    );
  } finally {
    await mcpClient.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

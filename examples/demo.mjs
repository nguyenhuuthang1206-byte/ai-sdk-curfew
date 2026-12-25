// node examples/demo.mjs            free: local seller, throwaway key, no network
// node examples/demo.mjs --pay      live: buys one $0.01 brief with AGENT_PRIVATE_KEY
// add --wallet to sign in a browser wallet instead of using a key
import { existsSync } from "node:fs";
import { generateText, isStepCount, tool } from "ai";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { createCurfew, judge, usd } from "../dist/index.js";
import { scriptedModel } from "./scripted-model.mjs";

const num = (x, digits) => (x == null ? "n/a" : x.toFixed(digits));
const live = process.argv.includes("--pay");
const wallet = process.argv.includes("--wallet");
const envFile = new URL("../.env", import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

async function liveSigner() {
  if (wallet) return (await import("./wallet-signer.mjs")).walletSigner();
  const key = process.env.AGENT_PRIVATE_KEY ?? "";
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    console.error("Set AGENT_PRIVATE_KEY (0x + 64 hex) in .env, or run: npm run demo:wallet");
    process.exit(1);
  }
  return privateKeyToAccount(key);
}

let seller;
const options = { guard: ["swap"] };
if (live) {
  options.signer = await liveSigner();
  options.maxPerDay = 0.05;
} else {
  const { startSeller } = await import("../test/seller.mjs");
  const now = Date.parse("2026-10-14T12:00:00Z");
  seller = await startSeller({
    data: {
      asOf: new Date(now).toISOString(), flags: [],
      coins: [{ symbol: "btc", price: 82655, change24h: 0.21 }],
      events: [{ date: "2026-10-14", time: "08:30", title: "US CPI", category: "Macro", importance: 3 }],
    },
  });
  Object.assign(options, { signer: privateKeyToAccount(generatePrivateKey()), baseUrl: seller.origin, now: () => now });
  console.log("Free demo: local seller, sample data, clock set 30 minutes before a CPI release.\n");
}

const curfew = createCurfew(options);
const filled = [];
const result = await generateText({
  model: scriptedModel([{ toolName: "swap", input: { from: "USDC", to: "ETH", usd: 100 } }]),
  tools: {
    ...curfew.tools,
    swap: tool({
      description: "Swap tokens (dry run)",
      inputSchema: z.object({ from: z.string(), to: z.string(), usd: z.number() }),
      execute: async (order) => (filled.push(order), "filled (dry run)"),
    }),
  },
  toolApproval: curfew.toolApproval,
  stopWhen: isStepCount(3),
  prompt: "Buy $100 of ETH.",
});

const latest = curfew.latest();
if (!latest) {
  console.error((await curfew.check()).reason);
  process.exitCode = 1;
} else {
  const { brief, receipt } = latest;
  const v = await curfew.check();
  const outcome = filled.length ? "ran (dry run)" : v.action === "block" ? "blocked before it ran" : "held for a person to approve";
  console.log(`paid      ${usd(receipt.amount)} USDC on Base`);
  console.log(`tx        ${live ? receipt.transaction : "(sample, nothing was paid)"}`);
  if (live) console.log(`          https://basescan.org/tx/${receipt.transaction}`);
  console.log(`brief     ${brief.asOf}, ${brief.events.length} events in the next 48h`);
  for (const c of brief.coins) console.log(`          ${c.symbol.toUpperCase().padEnd(5)}${num(c.price, 2).padStart(12)}  ${num(c.change24h, 1)}% 24h`);
  for (const e of brief.events) console.log(`          ${e.date} ${e.time ?? "--:--"} ET  [${e.importance}] ${e.title}`);
  console.log(`verdict   ${v.action}: ${v.reason}`);
  console.log(`swap      ${outcome}`);
  const asked = result.content.find((p) => p.type === "tool-approval-request" && !p.isAutomatic);
  if (asked) console.log(`          approval request: ${asked.reason}`);

  // Replay the same data around the next release to show the whole curve. Costs nothing.
  const next = brief.events.find((e) => e.time && e.importance >= 3);
  if (!live && next) {
    console.log("\nthe same swap at other times");
    for (const [label, min] of [["26h before", -26 * 60], ["12h before", -720], ["1h before", -60], ["30m after", 30], ["1h after", 60]]) {
      const t = Date.parse("2026-10-14T12:30:00Z") + min * 60_000;
      console.log(`  ${label.padEnd(12)}${judge({ ...brief, asOf: new Date(t).toISOString() }, t).action}`);
    }
  }
}
seller?.close();
options.signer.close?.();

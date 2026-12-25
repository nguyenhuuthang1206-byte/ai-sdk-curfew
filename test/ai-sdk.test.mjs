// Runs the real AI SDK loop. Only the language model is scripted.
import assert from "node:assert/strict";
import { test } from "node:test";
import { generateText, isStepCount, tool } from "ai";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { createCurfew } from "../dist/index.js";
import { scriptedModel } from "../examples/scripted-model.mjs";
import { startSeller } from "./seller.mjs";

const CPI = { date: "2026-10-14", time: "08:30", title: "US CPI", category: "Macro", importance: 3 };

async function run(t, when, events = [CPI]) {
  const now = Date.parse(when);
  const seller = await startSeller({ data: { asOf: new Date(now).toISOString(), coins: [], events, flags: [] } });
  t.after(seller.close);
  const swaps = [];
  const curfew = createCurfew({ signer: privateKeyToAccount(generatePrivateKey()), guard: ["swap"], baseUrl: seller.origin, now: () => now });
  const tools = {
    ...curfew.tools,
    price: tool({ inputSchema: z.object({}), execute: async () => 1 }),
    swap: tool({ inputSchema: z.object({ usd: z.number() }), execute: async (i) => (swaps.push(i), "filled") }),
  };
  const go = (calls, messages = [{ role: "user", content: "buy" }]) =>
    generateText({ model: scriptedModel(calls), tools, toolApproval: curfew.toolApproval, stopWhen: isStepCount(4), messages });
  return { seller, swaps, go };
}
const SWAP = { toolName: "swap", input: { usd: 100 } };

test("the swap runs when the calendar is clear", async (t) => {
  const { go, swaps } = await run(t, "2026-10-20T12:00:00Z");
  await go([SWAP]);
  assert.deepEqual(swaps, [{ usd: 100 }]);
});

test("the swap is denied before CPI and the model is told why", async (t) => {
  const { go, swaps } = await run(t, "2026-10-14T12:00:00Z");
  const r = await go([SWAP]);
  assert.equal(swaps.length, 0);
  assert.match(JSON.stringify(r.responseMessages), /US CPI at 2026-10-14 12:30 UTC/);
});

test("the day before CPI a person decides; approval lets the swap run", async (t) => {
  const { go, swaps } = await run(t, "2026-10-14T01:00:00Z");
  const r = await go([SWAP]);
  assert.equal(swaps.length, 0);
  const req = r.content.find((p) => p.type === "tool-approval-request");
  assert.match(req.reason, /US CPI is due/);
  await go([], [
    { role: "user", content: "buy" }, ...r.responseMessages,
    { role: "tool", content: [{ type: "tool-approval-response", approvalId: req.approvalId, approved: true }] },
  ]);
  assert.equal(swaps.length, 1);
});

test("an approval given earlier does not get a trade past a block", async (t) => {
  const now = { at: Date.parse("2026-10-14T01:00:00Z") };
  const seller = await startSeller({ data: { asOf: "", coins: [], events: [CPI], flags: [] } });
  t.after(seller.close);
  const swaps = [];
  const curfew = createCurfew({ signer: privateKeyToAccount(generatePrivateKey()), guard: ["swap"], baseUrl: seller.origin, now: () => now.at });
  const tools = { swap: tool({ inputSchema: z.object({ usd: z.number() }), execute: async (i) => (swaps.push(i), "filled") }) };
  const go = (calls, messages) => {
    seller.body.data.asOf = new Date(now.at).toISOString();
    return generateText({ model: scriptedModel(calls), tools, toolApproval: curfew.toolApproval, messages });
  };
  const ask = [{ role: "user", content: "buy" }];
  const r = await go([SWAP], ask);
  const req = r.content.find((p) => p.type === "tool-approval-request");
  now.at = Date.parse("2026-10-14T12:00:00Z");
  await go([], [...ask, ...r.responseMessages, { role: "tool", content: [{ type: "tool-approval-response", approvalId: req.approvalId, approved: true }] }]);
  assert.equal(swaps.length, 0);
});

test("unguarded tools are free and never trigger a purchase", async (t) => {
  const { go, seller } = await run(t, "2026-10-14T12:00:00Z");
  await go([{ toolName: "price", input: {} }]);
  assert.equal(seller.quotes, 0);
});

test("the model can ask first; the check and the swap share one purchase", async (t) => {
  const { go, seller, swaps } = await run(t, "2026-10-20T12:00:00Z");
  await go([{ toolName: "checkCurfew", input: {} }, SWAP]);
  assert.equal(swaps.length, 1);
  assert.equal(seller.settled.size, 1);
});

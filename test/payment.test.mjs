import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createCurfew } from "../dist/index.js";
import { startSeller } from "./seller.mjs";

const NOW = Date.parse("2026-10-20T12:00:00Z");
const calm = () => ({ data: { asOf: new Date(NOW).toISOString(), coins: [], events: [], flags: [] } });

async function setup(t, tweak, opts) {
  const seller = await startSeller(calm(), tweak);
  t.after(seller.close);
  const clock = { now: NOW };
  const signer = privateKeyToAccount(generatePrivateKey());
  let signatures = 0;
  const counted = { address: signer.address, signTypedData: (m) => (signatures++, signer.signTypedData(m)) };
  const curfew = createCurfew({ signer: counted, guard: ["swap"], baseUrl: seller.origin, retryDelayMs: 5, now: () => clock.now, ...opts });
  return { seller, clock, curfew, signer, signatures: () => signatures };
}

test("pays once, verifies the receipt, caches, then buys again", async (t) => {
  const { seller, clock, curfew, signer } = await setup(t);
  assert.equal((await curfew.check()).action, "allow");
  assert.equal((await curfew.check()).action, "allow");
  assert.equal(seller.settled.size, 1);
  const [row] = curfew.ledger();
  assert.equal(row.status, "settled");
  assert.equal(row.amount, "10000");
  assert.equal(row.payer, signer.address);
  assert.equal(row.transaction, curfew.latest().receipt.transaction);
  clock.now += 5 * 60_000;
  await curfew.check();
  assert.equal(seller.settled.size, 2);
});

test("ten parallel checks share one payment", async (t) => {
  const { seller, curfew } = await setup(t);
  await Promise.all(Array.from({ length: 10 }, () => curfew.check()));
  assert.equal(seller.settled.size, 1);
});

for (const [name, tweak, why] of [
  ["a swapped payee", { offer: { payTo: "0x000000000000000000000000000000000000dEaD" } }, /unexpected payee/],
  ["a raised price", { offer: { amount: "60000" } }, /per-call cap/],
  ["a zero price", { offer: { amount: "0" } }, /invalid price/],
  ["another token", { offer: { asset: "0x000000000000000000000000000000000000dEaD" } }, /no USDC on Base/],
  ["another network", { offer: { network: "eip155:1" } }, /no USDC on Base/],
  ["terms for another resource", { resourceUrl: "https://evil.example/x" }, /another resource/],
  ["a server error instead of a price", { quoteStatus: 503 }, /got 503/],
]) {
  test(`refuses ${name} without signing`, async (t) => {
    const { curfew, signatures } = await setup(t, tweak);
    const v = await curfew.check();
    assert.equal(v.action, "ask");
    assert.match(v.reason, why);
    assert.equal(signatures(), 0);
    assert.equal(curfew.ledger().length, 0);
  });
}

test("a lost reply is retried with the same signature, so it is paid once", async (t) => {
  const { seller, curfew, signatures } = await setup(t, { dropReplies: 1 });
  assert.equal((await curfew.check()).action, "allow");
  assert.equal(seller.paidCalls, 2);
  assert.equal(signatures(), 1);
  assert.equal(seller.settled.size, 1);
});

test("an unknown outcome counts as spent and pauses buying", async (t) => {
  const { seller, clock, curfew, signatures } = await setup(t, { neverSettle: true });
  assert.match((await curfew.check()).reason, /outcome unknown/);
  assert.equal(curfew.ledger()[0].status, "unknown");
  assert.match((await curfew.check()).reason, /paused/);
  assert.equal(signatures(), 1);
  seller.neverSettle = false;
  clock.now += 5 * 60_000;
  assert.equal((await curfew.check()).action, "allow");
});

for (const [name, tweak] of [["not JSON", { rawBody: "<html>" }], ["the wrong shape", { body: { data: {} } }], ["an error after payment", { paidStatus: 502 }]]) {
  test(`a paid reply that is ${name} asks a person and does not buy again at once`, async (t) => {
    const { curfew, signatures } = await setup(t, tweak);
    assert.equal((await curfew.check()).action, "ask");
    assert.equal((await curfew.check()).action, "ask");
    assert.equal(signatures(), 1);
    assert.equal(curfew.ledger()[0].status, "settled");
  });
}

test("a rejected payment is not recorded as spent", async (t) => {
  const { curfew } = await setup(t, { reject: true });
  assert.match((await curfew.check()).reason, /USDC balance/);
  assert.equal(curfew.ledger().length, 0);
});

test("the daily cap holds, survives a restart and rolls off after 24 hours", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "curfew-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const ledgerFile = join(dir, "ledger.jsonl");
  const { seller, clock, curfew, signer } = await setup(t, {}, { maxPerDay: 0.02, cacheMin: 0, ledgerFile });
  await curfew.check();
  await curfew.check();
  assert.match((await curfew.check()).reason, /daily budget/);
  assert.equal(readFileSync(ledgerFile, "utf8").trim().split("\n").length, 2);
  const restarted = createCurfew({ signer, guard: ["swap"], baseUrl: seller.origin, now: () => clock.now, maxPerDay: 0.02, ledgerFile });
  assert.match((await restarted.check()).reason, /daily budget/);
  clock.now += 86_400_000;
  seller.body.data.asOf = new Date(clock.now).toISOString();
  assert.equal((await restarted.check()).action, "allow");
});

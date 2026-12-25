import assert from "node:assert/strict";
import { test } from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createCurfew } from "../dist/index.js";
import { walletSigner } from "../examples/wallet-signer.mjs";
import { startSeller } from "./seller.mjs";

test("a browser wallet can sign the payment without exposing a key", async (t) => {
  const now = Date.now();
  const seller = await startSeller({ data: { asOf: new Date(now).toISOString(), coins: [], events: [], flags: [] } });
  t.after(seller.close);
  const log = t.mock.method(console, "log", () => {});
  const opening = walletSigner();
  while (!log.mock.calls.length) await new Promise((r) => setTimeout(r, 10));
  const url = log.mock.calls[0].arguments[0].match(/http:\S+/)[0];

  // Play the part of the page and the wallet.
  const wallet = privateKeyToAccount(generatePrivateKey());
  const api = (p, body) => fetch(url + p, body && { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());
  await api("/account", { address: wallet.address });
  const signer = await opening;
  t.after(signer.close);
  const check = createCurfew({ signer, guard: ["swap"], baseUrl: seller.origin }).check();
  let typedData;
  while (!typedData) ({ typedData } = await api("/request"));
  const { EIP712Domain, ...types } = typedData.types;
  assert.equal(EIP712Domain.length, 4);
  await api("/signature", { signature: await wallet.signTypedData({ ...typedData, types }) });
  assert.equal((await check).action, "allow");
  assert.equal(seller.settled.size, 1);
});

test("the signing page rejects other hosts and origins", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const opening = walletSigner();
  while (!log.mock.calls.length) await new Promise((r) => setTimeout(r, 10));
  const url = log.mock.calls[0].arguments[0].match(/http:\S+/)[0];
  assert.equal((await fetch(url + "/request", { headers: { origin: "https://evil.example" } })).status, 404);
  assert.equal((await fetch(new URL("/", url))).status, 404);
  await fetch(url + "/account", { method: "POST", body: JSON.stringify({ address: "0x" + "1".repeat(40) }) });
  (await opening).close();
});

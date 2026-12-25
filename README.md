# ai-sdk-curfew

A trading curfew for Vercel AI SDK agents.

Your agent wants to swap 30 minutes before CPI. A prompt that says "be careful around macro events" may or may not stop it. This package does: it buys the [Blockchain IQ](https://www.blockchainiq.co) market brief over x402 for $0.01, and the AI SDK refuses to run the swap. The model is told why and when it can try again.

```
verdict   block: US CPI at 2026-10-14 12:30 UTC. No trades until 2026-10-14 13:15 UTC.
swap      blocked before it ran
```

The decision is code, not model output. The model cannot talk its way past it.

## Try it

Node 22 or later.

```bash
git clone https://github.com/nguyenhuuthang1206-byte/ai-sdk-curfew
cd ai-sdk-curfew
npm install
npm run demo          # free: local seller, sample data, no wallet
```

Make one real paid call ($0.01 USDC on Base, no gas needed):

```bash
cp .env.example .env  # put a dedicated wallet's key in AGENT_PRIVATE_KEY
npm run demo:paid
```

Or sign in your browser wallet, so no key ever touches the project:

```bash
npm run demo:wallet
```

The paid demo prints the transaction hash, the brief it bought, the verdict and what happened to a dry-run swap. The language model in the demos is scripted, so you need no model API key. Everything else is the real AI SDK loop.

## Use it

```ts
import { generateText, isStepCount } from "ai";
import { createCurfew } from "ai-sdk-curfew";
import { privateKeyToAccount } from "viem/accounts";

const curfew = createCurfew({
  signer: privateKeyToAccount(process.env.AGENT_PRIVATE_KEY as `0x${string}`),
  guard: ["swap", "openPosition"], // your tools that move money
  ledgerFile: "curfew-ledger.jsonl",
});

await generateText({
  model,
  tools: { ...yourTools, ...curfew.tools },
  toolApproval: curfew.toolApproval,
  stopWhen: isStepCount(8),
  prompt: "Rebalance to 60/40 ETH/USDC",
});
```

`toolApproval` also works with `streamText` and `ToolLoopAgent`. Tools you did not list in `guard` run as before and cost nothing.

The package is not on npm. Install it from GitHub: `npm install github:nguyenhuuthang1206-byte/ai-sdk-curfew`.

## What it decides

| Situation | Result |
| --- | --- |
| High-importance event within 2 hours, or less than 45 minutes ago | **Block.** The tool does not run and the model gets the reason |
| High-importance event within 24 hours | **Ask.** The AI SDK raises an approval request for a person |
| BTC or ETH moved 7% or more in 24 hours | **Ask** |
| Event today with no published time | **Ask** |
| Brief is over 30 minutes old, could not be bought, or cannot be read | **Ask.** A failure never turns into a silent yes |
| None of these | **Allow** |

Every number is an option in `rules`. An approval is checked again when it comes back: if CPI has moved inside two hours by then, the trade is still blocked.

The brief gives event times in US Eastern. They are converted to UTC with daylight-saving changes handled, and tested on both sides of the March and November switches.

## How it pays

One brief covers five minutes of decisions, and parallel tool calls share one purchase.

Before signing, it checks the 402 terms: exact scheme, USDC on Base, the payee Blockchain IQ publishes, the right resource, and a price at or under your cap ($0.05 by default). If anything differs, it signs nothing.

There is a rolling 24-hour budget ($0.50 by default). The amount is reserved before signing, and `ledgerFile` keeps the total across restarts.

If the reply to a paid call is lost, it resends the same signed authorization. That authorization has one nonce, so USDC can settle it once at most. If there is still no receipt, the call is written to the ledger as `unknown`, counted as spent, and buying stops for one cache period.

## Tests

```bash
npm test
```

30 tests. A local seller checks each EIP-712 signature, and the approval tests run through the real `generateText`. They cover altered payment terms, lost replies, bad bodies after payment, the budget across restarts, and window edges to the second.

## Limits

- The brief looks 48 hours ahead. Events already seen are remembered in memory, so if you restart just after a release, the 45-minute cool-down for that release may be missed.
- It gates tools that the AI SDK executes. Provider-executed tools are outside its reach.
- The rules are a safety brake. They do not say whether a trade is good, and the data is not investment advice.

## Code

| File | Job |
| --- | --- |
| `src/policy.ts` | The rules, as a pure function |
| `src/client.ts` | x402 checks, signing, settlement |
| `src/budget.ts` | Spend cap and ledger |
| `src/index.ts` | AI SDK wiring |

MIT licence. Built for the Blockchain IQ Happy Holidays Build Contest, Vercel AI SDK slot.

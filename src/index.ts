import { tool } from "ai";
import { z } from "zod";
import { Budget, BudgetError, toAtomic, type LedgerEntry } from "./budget.js";
import { BIQ_PAY_TO, BiqClient, PaymentRefused, type Receipt, type Signer } from "./client.js";
import { assertBrief, DEFAULT_RULES, judge, type Brief, type BriefEvent, type Rules, type Verdict } from "./policy.js";

export type CurfewOptions = {
  signer: Signer;
  /** Names of the tools that move money, e.g. ["swap", "openPosition"]. */
  guard: readonly string[];
  rules?: Partial<Rules>;
  /** Dollars. Defaults: $0.05 per call, $0.50 per rolling 24 hours. */
  maxPerCall?: number;
  maxPerDay?: number;
  /** Reuse a brief for this long before buying a new one. Default 5 minutes. */
  cacheMin?: number;
  /** JSON Lines file. Keeps the daily cap across restarts. */
  ledgerFile?: string;
  baseUrl?: string;
  payTo?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  retryDelayMs?: number;
  now?: () => number;
};

type ApprovalStatus = undefined | { type: "user-approval" | "denied"; reason: string };

export type Curfew = {
  /** Pass to generateText, streamText or ToolLoopAgent as `toolApproval`. */
  toolApproval: (args: { toolCall: { toolName: string } }) => Promise<ApprovalStatus>;
  /** Optional read-only tool, so the model can ask before it plans a trade. */
  tools: { checkCurfew: ReturnType<typeof makeTool> };
  /** The current verdict. Never throws: if the data cannot be bought, it asks a person. */
  check: () => Promise<Verdict>;
  /** The most recent brief and its on-chain receipt. */
  latest: () => { brief: Brief; receipt: Receipt } | undefined;
  ledger: () => readonly LedgerEntry[];
};

const makeTool = (check: () => Promise<Verdict>) =>
  tool({
    description:
      "Check whether trading is allowed right now. Returns allow, ask or block, with the reason and the time a block ends. Call it before planning a trade.",
    inputSchema: z.object({}),
    execute: check,
  });

const RESOURCE = "/api/x402/v1/brief";

export function createCurfew(options: CurfewOptions): Curfew {
  if (options.guard.length === 0) throw new Error("guard is empty: name at least one tool to protect");
  const now = options.now ?? Date.now;
  const rules = { ...DEFAULT_RULES, ...options.rules };
  const cacheMs = (options.cacheMin ?? 5) * 60_000;
  const guarded = new Set(options.guard);
  const budget = new Budget(toAtomic(options.maxPerDay ?? 0.5), now, options.ledgerFile);
  const client = new BiqClient({
    signer: options.signer,
    budget,
    maxPerCall: toAtomic(options.maxPerCall ?? 0.05),
    baseUrl: options.baseUrl ?? "https://www.blockchainiq.co",
    payTo: options.payTo ?? BIQ_PAY_TO,
    fetch: options.fetch ?? fetch,
    timeoutMs: options.timeoutMs ?? 20_000,
    retryDelayMs: options.retryDelayMs ?? 1_500,
    now,
  });

  let latest: { brief: Brief; receipt: Receipt; at: number } | undefined;
  let pending: Promise<void> | undefined;
  let pausedUntil = 0;
  // The brief lists upcoming events only. Remember the ones already seen, so
  // the cool-down after a release still applies once it leaves the feed.
  const seen = new Map<string, BriefEvent>();

  async function refresh() {
    const { body, receipt } = await client.buy<{ data: unknown }>(RESOURCE);
    assertBrief(body.data);
    for (const e of body.data.events) seen.set(`${e.date}|${e.time}|${e.title}`, e);
    for (const [key, e] of seen) if (Date.parse(e.date) < now() - 3 * 86_400_000) seen.delete(key);
    latest = { brief: body.data, receipt, at: now() };
  }

  async function check(): Promise<Verdict> {
    try {
      if (!latest || now() - latest.at >= cacheMs) {
        if (now() < pausedUntil) throw new Error("the last paid call failed, so buying is paused");
        // Parallel tool calls share one purchase.
        pending ??= refresh().finally(() => (pending = undefined));
        await pending;
      }
      return judge({ ...latest!.brief, events: [...seen.values()] }, now(), rules);
    } catch (e) {
      // Refusals cost nothing and may be retried. Anything else happened after
      // paying, so wait before paying again.
      const unpaid = e instanceof PaymentRefused || e instanceof BudgetError;
      if (!unpaid && now() >= pausedUntil) pausedUntil = now() + cacheMs;
      const why = e instanceof Error ? e.message : String(e);
      return { action: "ask", reason: `curfew data unavailable: ${why}` };
    }
  }

  return {
    check,
    tools: { checkCurfew: makeTool(check) },
    latest: () => latest && { brief: latest.brief, receipt: latest.receipt },
    ledger: () => budget.entries,
    toolApproval: async ({ toolCall }) => {
      if (!guarded.has(toolCall.toolName)) return undefined;
      const v = await check();
      if (v.action === "allow") return undefined;
      return { type: v.action === "block" ? "denied" : "user-approval", reason: v.reason };
    },
  };
}

export { BASE, BIQ_PAY_TO, PaymentRefused, PaymentUnknown, USDC_BASE } from "./client.js";
export type { Receipt, Signer } from "./client.js";
export { BudgetError, usd } from "./budget.js";
export type { LedgerEntry } from "./budget.js";
export { DEFAULT_RULES, judge } from "./policy.js";
export type { Brief, BriefCoin, BriefEvent, Rules, Verdict } from "./policy.js";

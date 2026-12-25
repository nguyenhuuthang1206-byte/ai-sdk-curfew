import { easternDate, easternToUtc } from "./clock.js";

export type BriefEvent = {
  date: string;
  /** US Eastern HH:MM, or null when the release has no set time. */
  time: string | null;
  title: string;
  category: string;
  importance: number;
};
export type BriefCoin = { symbol: string; price: number | null; change24h: number | null };
export type Brief = { asOf: string; coins: BriefCoin[]; events: BriefEvent[]; flags: string[] };

export type Rules = {
  /** Block trades this long before a high-importance event. */
  blockBeforeMin: number;
  /** Keep blocking this long after it. */
  blockAfterMin: number;
  /** Ask a person when a high-importance event is this close. */
  askBeforeMin: number;
  /** Ask a person when BTC or ETH moved this much in 24h, in percent. */
  askOnMovePct: number;
  /** Events at or above this importance count (1 to 3). */
  minImportance: number;
  /** A brief older than this is not trusted. */
  maxAgeMin: number;
};

export const DEFAULT_RULES: Rules = {
  blockBeforeMin: 120,
  blockAfterMin: 45,
  askBeforeMin: 24 * 60,
  askOnMovePct: 7,
  minImportance: 3,
  maxAgeMin: 30,
};

export type Verdict = {
  action: "allow" | "ask" | "block";
  reason: string;
  /** When a block ends, ISO UTC. */
  until?: string;
  event?: { title: string; at: string | null };
};

const MIN = 60_000;
const hhmm = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";

export function assertBrief(x: unknown): asserts x is Brief {
  const b = x as Brief | null;
  if (!b || typeof b !== "object" || Number.isNaN(Date.parse(b.asOf)) || !Array.isArray(b.events) || !Array.isArray(b.coins)) {
    throw new Error("the brief does not have the expected shape");
  }
}

/** Pure function: same brief, same clock, same verdict. Strictest matching rule wins. */
export function judge(brief: Brief, now: number, rules: Rules = DEFAULT_RULES): Verdict {
  const age = (now - Date.parse(brief.asOf)) / MIN;
  if (age > rules.maxAgeMin) {
    return { action: "ask", reason: `market brief is ${Math.round(age)} minutes old` };
  }

  let block: { verdict: Verdict; end: number } | undefined;
  let ask: Verdict | undefined;
  for (const e of brief.events) {
    if (!(e.importance >= rules.minImportance)) continue;
    const at = e.time ? easternToUtc(e.date, e.time) : NaN;
    if (Number.isNaN(at)) {
      // No usable time: treat the whole New York day as uncertain.
      if (e.date === easternDate(now)) {
        ask ??= { action: "ask", reason: `${e.title} is due today with no set time`, event: { title: e.title, at: null } };
      }
      continue;
    }
    const event = { title: e.title, at: new Date(at).toISOString() };
    const end = at + rules.blockAfterMin * MIN;
    if (now >= at - rules.blockBeforeMin * MIN && now < end) {
      if (!block || end > block.end) {
        block = {
          end,
          verdict: {
            action: "block",
            reason: `${e.title} at ${hhmm(at)}. No trades until ${hhmm(end)}.`,
            until: new Date(end).toISOString(),
            event,
          },
        };
      }
    } else if (at > now && at - now <= rules.askBeforeMin * MIN) {
      ask ??= { action: "ask", reason: `${e.title} is due at ${hhmm(at)}`, event };
    }
  }
  if (block) return block.verdict;
  if (ask) return ask;

  for (const c of brief.coins) {
    if (!["btc", "eth"].includes(String(c.symbol).toLowerCase()) || c.change24h === null) continue;
    if (Math.abs(c.change24h) >= rules.askOnMovePct) {
      return { action: "ask", reason: `${c.symbol.toUpperCase()} moved ${c.change24h.toFixed(1)}% in 24 hours` };
    }
  }
  return { action: "allow", reason: "no high-importance event nearby and majors are calm" };
}

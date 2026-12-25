import assert from "node:assert/strict";
import { test } from "node:test";
import { judge } from "../dist/index.js";
import { easternDate, easternToUtc } from "../dist/clock.js";

const CPI = { date: "2026-10-14", time: "08:30", title: "US CPI", category: "Macro", importance: 3 }; // 12:30 UTC
const at = (t) => Date.parse(t);
const brief = (now, over = {}) => ({ asOf: new Date(now).toISOString(), coins: [], events: [CPI], flags: [], ...over });
const act = (t, over, rules) => judge(brief(at(t), over), at(t), rules).action;

test("Eastern time converts in summer, winter and across both clock changes", () => {
  const iso = (d, t) => new Date(easternToUtc(d, t)).toISOString();
  assert.equal(iso("2026-07-15", "08:30"), "2026-07-15T12:30:00.000Z");
  assert.equal(iso("2026-12-15", "08:30"), "2026-12-15T13:30:00.000Z");
  assert.equal(iso("2026-03-08", "01:30"), "2026-03-08T06:30:00.000Z"); // before spring forward
  assert.equal(iso("2026-03-08", "03:30"), "2026-03-08T07:30:00.000Z"); // after
  assert.equal(iso("2026-10-31", "23:30"), "2026-11-01T03:30:00.000Z"); // before fall back
  assert.equal(iso("2026-11-01", "08:30"), "2026-11-01T13:30:00.000Z"); // after
  assert.ok(Number.isNaN(easternToUtc("2026-10-14", "8:30 AM")));
  assert.equal(easternDate(at("2026-10-14T03:00:00Z")), "2026-10-13");
});

test("window edges around a release", () => {
  assert.equal(act("2026-10-13T12:29:00Z"), "allow"); // 24h01m before
  assert.equal(act("2026-10-13T12:30:00Z"), "ask");
  assert.equal(act("2026-10-14T10:29:59Z"), "ask");
  assert.equal(act("2026-10-14T10:30:00Z"), "block"); // 2h before
  assert.equal(act("2026-10-14T12:30:00Z"), "block");
  assert.equal(act("2026-10-14T13:14:59Z"), "block");
  assert.equal(act("2026-10-14T13:15:00Z"), "allow"); // 45m after
});

test("overlapping events report the latest end", () => {
  const v = judge(brief(at("2026-10-14T12:00:00Z"), { events: [CPI, { ...CPI, time: "10:00", title: "JOLTS" }] }), at("2026-10-14T12:00:00Z"));
  assert.equal(v.until, "2026-10-14T14:45:00.000Z");
  assert.equal(v.event.title, "JOLTS");
});

test("minor events are ignored, untimed ones ask for that New York day", () => {
  assert.equal(act("2026-10-14T12:30:00Z", { events: [{ ...CPI, importance: 2 }] }), "allow");
  assert.equal(act("2026-10-14T12:30:00Z", { events: [{ ...CPI, importance: 2 }] }, { ...{ blockBeforeMin: 120, blockAfterMin: 45, askBeforeMin: 1440, askOnMovePct: 7, maxAgeMin: 30 }, minImportance: 2 }), "block");
  assert.equal(act("2026-10-14T12:30:00Z", { events: [{ ...CPI, time: null }] }), "ask");
  assert.equal(act("2026-10-15T12:30:00Z", { events: [{ ...CPI, time: null }] }), "allow");
});

test("large moves in majors ask, in either direction; other coins and nulls do not", () => {
  const coins = (symbol, change24h) => ({ events: [], coins: [{ symbol, price: 1, change24h }] });
  const t = "2026-10-20T12:00:00Z";
  assert.equal(act(t, coins("btc", -7)), "ask");
  assert.equal(act(t, coins("eth", 9)), "ask");
  assert.equal(act(t, coins("btc", 6.9)), "allow");
  assert.equal(act(t, coins("xrp", 30)), "allow");
  assert.equal(act(t, coins("btc", null)), "allow");
});

test("a stale brief is never trusted", () => {
  const now = at("2026-10-20T12:00:00Z");
  assert.equal(judge(brief(now - 31 * 60_000, { events: [] }), now).action, "ask");
});

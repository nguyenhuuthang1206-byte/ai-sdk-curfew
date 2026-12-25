const parts = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

/** New York wall clock minus UTC, in ms, at a given instant. */
function offsetAt(utc: number): number {
  const p = Object.fromEntries(parts.formatToParts(utc).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(utc / 1000) * 1000;
}

/**
 * Blockchain IQ dates events in US Eastern time. Convert to a UTC timestamp,
 * including across daylight-saving changes. NaN if the input is malformed.
 */
export function easternToUtc(date: string, time: string): number {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d\d:\d\d$/.test(time)) return NaN;
  const wall = Date.parse(`${date}T${time}:00Z`);
  const guess = wall - offsetAt(wall);
  return wall - offsetAt(guess);
}

/** Calendar date in New York, as yyyy-mm-dd. */
export function easternDate(utc: number): string {
  return new Date(utc + offsetAt(utc)).toISOString().slice(0, 10);
}

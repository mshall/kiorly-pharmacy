/**
 * Market business day (EG: Africa/Cairo). Lot expiry is evaluated against the MARKET calendar day, identically in the DB
 * (kx_today(), migration 0003) and here, so the service check and the DB trigger can never disagree.
 */
export const MARKET_TZ = process.env.MARKET_TZ ?? "Africa/Cairo";

/** Today's market date as a Date at 00:00 UTC (the way Prisma represents @db.Date values). */
export function marketToday(now: Date = new Date()): Date {
  return new Date(`${marketDay(now)}T00:00:00.000Z`);
}
/** The market calendar date (YYYY-MM-DD) of an instant. */
export function marketDay(instant: Date, tz: string = MARKET_TZ): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}
/**
 * The instant a market calendar date starts. Use it to filter timestamps by market date: UTC midnight is 2 or 3 hours late in Cairo.
 * Where daylight saving skips midnight, the day starts at the first instant that exists.
 */
export function marketDayStart(day: string, tz: string = MARKET_TZ): Date {
  const utc = new Date(`${day}T00:00:00.000Z`).getTime();
  const wall = new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const offset = (at: number) => {
    const p = Object.fromEntries(wall.formatToParts(at).map((x) => [x.type, Number(x.value)])) as Record<string, number>;
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - at;
  };
  const candidates = [utc - offset(utc - 86_400_000), utc - offset(utc + 86_400_000)].sort((a, b) => a - b);
  return new Date(candidates.find((c) => marketDay(new Date(c), tz) === day) ?? candidates[1]!);
}
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

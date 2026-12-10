/**
 * Demand forecast evaluation on stockout-adjusted daily history (pure, no I/O).
 * A day on which the medicine could not be sold (no stock all day) is CENSORED: it says nothing about demand, so it is neither learned from nor scored.
 * Method: rolling origin. For every later day, each method predicts it from the earlier available days only.
 * The baselines are naive and moving averages. The one more complex candidate (same weekday) is chosen only when it beats the best baseline by MIN_GAIN.
 */
export interface DemandDay { /** YYYY-MM-DD */ date: string; units: number; available: boolean }
export const BASELINES = ["NAIVE", "MOVING_AVERAGE_7", "MOVING_AVERAGE_28"] as const;
export const CANDIDATES = ["WEEKDAY_AVERAGE_4"] as const;
export type Method = (typeof BASELINES)[number] | (typeof CANDIDATES)[number];
export const MIN_TRAIN = 14;
export const MIN_SCORED = 14;
export const MIN_GAIN = 0.05;

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const weekday = (d: string) => new Date(`${d}T00:00:00.000Z`).getUTCDay();

export function predict(method: Method, history: DemandDay[], targetDate: string): number | null {
  const seen = history.filter((d) => d.available);
  if (!seen.length) return null;
  if (method === "NAIVE") return seen[seen.length - 1]!.units;
  if (method === "MOVING_AVERAGE_7") return mean(seen.slice(-7).map((d) => d.units));
  if (method === "MOVING_AVERAGE_28") return mean(seen.slice(-28).map((d) => d.units));
  const same = seen.filter((d) => weekday(d.date) === weekday(targetDate)).slice(-4);
  return same.length >= 2 ? mean(same.map((d) => d.units)) : mean(seen.slice(-28).map((d) => d.units));
}

export interface MethodScore { method: Method; baseline: boolean; scoredDays: number; mae: number | null; wape: number | null }
export interface Evaluation {
  status: "EVALUATED" | "INSUFFICIENT_HISTORY";
  historyDays: number; censoredDays: number; scoredDays: number;
  /** Mean units per day over all days, and over available days only (the stockout adjustment). */
  rawDailyMean: number; adjustedDailyMean: number | null;
  scores: MethodScore[];
  selected: Method | null;
  reason: "BEST_BASELINE" | "CANDIDATE_BEATS_BASELINES" | "INSUFFICIENT_HISTORY";
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function evaluate(days: DemandDay[]): Evaluation {
  const methods: Method[] = [...BASELINES, ...CANDIDATES];
  const err = new Map<Method, number>(methods.map((m) => [m, 0]));
  let scored = 0, actualSum = 0;
  for (let i = MIN_TRAIN; i < days.length; i++) {
    const target = days[i]!;
    if (!target.available) continue;
    const history = days.slice(0, i);
    const preds = methods.map((m) => predict(m, history, target.date));
    if (preds.some((p) => p === null)) continue; // every method is scored on the same days
    methods.forEach((m, k) => err.set(m, err.get(m)! + Math.abs(preds[k]! - target.units)));
    scored++; actualSum += target.units;
  }
  const available = days.filter((d) => d.available);
  const base = {
    historyDays: days.length, censoredDays: days.length - available.length, scoredDays: scored,
    rawDailyMean: r3(mean(days.map((d) => d.units)) ?? 0), adjustedDailyMean: available.length ? r3(mean(available.map((d) => d.units))!) : null,
  };
  const scores = methods.map((m) => ({ method: m, baseline: (BASELINES as readonly string[]).includes(m), scoredDays: scored, mae: scored ? r3(err.get(m)! / scored) : null, wape: scored && actualSum > 0 ? r3(err.get(m)! / actualSum) : null }));
  if (scored < MIN_SCORED || actualSum === 0) return { status: "INSUFFICIENT_HISTORY", ...base, scores, selected: null, reason: "INSUFFICIENT_HISTORY" };
  const best = (list: MethodScore[]) => list.reduce((a, b) => (err.get(b.method)! < err.get(a.method)! ? b : a));
  const bestBase = best(scores.filter((s) => s.baseline)), bestCand = best(scores.filter((s) => !s.baseline));
  const wins = err.get(bestCand.method)! < err.get(bestBase.method)! * (1 - MIN_GAIN);
  return { status: "EVALUATED", ...base, scores, selected: wins ? bestCand.method : bestBase.method, reason: wins ? "CANDIDATE_BEATS_BASELINES" : "BEST_BASELINE" };
}

/** The typical error over a horizon, in units: the chosen method's mean absolute daily error, growing with the square root of the days. Null without a backtest. */
export function forecastSpread(e: Evaluation, horizonDays: number): number | null {
  const mae = e.scores.find((s) => s.method === e.selected)?.mae;
  return mae == null ? null : Math.ceil(mae * Math.sqrt(horizonDays));
}

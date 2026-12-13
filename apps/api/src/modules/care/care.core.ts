import type { followupReminders } from "@kiorly/engines";

const DAY = 86_400_000;
const d = (s: string) => new Date(`${s}T00:00:00Z`).getTime();
export const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((d(b) - d(a)) / DAY);

/** P03: units of each medicine to give today so every one runs out on the sync date (short fill), rounded up to whole units. */
export function alignmentUnits(items: Array<{ drugId: string; dailyUnits: number }>, today: string, syncOn: string) {
  const days = Math.max(daysBetween(today, syncOn), 0);
  return items.map((i) => ({ drugId: i.drugId, days, units: Math.ceil(i.dailyUnits * days) }));
}

/**
 * P03 adherence as proportion of days covered (PDC) in a window: each fill covers quantity / daily units days from its date, an early fill carries
 * over (no double counting), days past the window end are cut. Result in whole percent; null when the window has no fill at all.
 */
export function pdc(fills: Array<{ on: string; units: number }>, dailyUnits: number, from: string, to: string): number | null {
  const sorted = fills.filter((f) => f.on <= to).sort((a, b) => a.on.localeCompare(b.on));
  if (!sorted.length || dailyUnits <= 0) return null;
  const total = daysBetween(from, to) + 1;
  let coveredUntil = d(from) - DAY; let covered = 0;
  for (const f of sorted) {
    const days = Math.floor(f.units / dailyUnits);
    const start = Math.max(d(f.on), coveredUntil + DAY);
    const end = Math.min(start + (days - 1) * DAY, d(to));
    if (end >= start && end >= d(from)) { covered += Math.round((end - Math.max(start, d(from))) / DAY) + 1; coveredUntil = end; }
    else coveredUntil = Math.max(coveredUntil, start + (days - 1) * DAY);
  }
  return Math.round((Math.min(covered, total) / total) * 100);
}

/** S07 rule the Pharmacy runs on the shared follow-up engine: collect the synced medicines (SUPPLY anchor = last sync + cycle). */
export const MEDSYNC_RULE: followupReminders.FollowupRule = { id: "pharmacy-medsync", vertical: "PHARMACY", kind: "SUPPLY", label: "Medication sync collection", leadDays: 3, graceDays: 3, lapseDays: 30, maxAttempts: 2, attemptSpacingDays: 2, purpose: "RECALL_REMINDER", templateKey: "followup.medsync", channels: ["WHATSAPP", "SMS"] };

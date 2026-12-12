import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { routePlanner } from "@kiorly/engines";

export const DELIVERY_TERMINAL = ["DELIVERED", "FAILED", "CANCELLED"] as const;
export const DELIVERY_OPEN = ["NEW", "ASSIGNED", "OUT_FOR_DELIVERY"] as const;

/** Local minutes of the day in the market time zone (the route planner works in minutes 0..1440). */
export function localMinutes(now: Date, tz: string): number {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  return Number(p.find((x) => x.type === "hour")!.value) * 60 + Number(p.find((x) => x.type === "minute")!.value);
}

/** 4-digit handover code for proof of delivery; only its digest is stored. */
export const newHandoverCode = () => String(randomInt(0, 10_000)).padStart(4, "0");
export const codeDigest = (orderId: string, code: string) => createHash("sha256").update(`${orderId}:${code}`).digest("hex");
export function codeMatches(orderId: string, code: string, digest: string): boolean {
  const a = Buffer.from(codeDigest(orderId, code), "hex"), b = Buffer.from(digest, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface PlanOrder { id: string; lat: number | null; lng: number | null; windowFrom: number | null; windowTo: number | null; priority: number }

/**
 * S25 for one driver: orders with a location are sequenced by the shared route planner (cheapest insertion + 2-opt over a straight-line estimate,
 * so the plan is labelled ESTIMATED); orders without a location or that fit no window keep their given order after the planned ones.
 * Without a branch location nothing is planned (MANUAL).
 */
export async function sequenceRun(branch: { lat: number | null; lng: number | null }, orders: PlanOrder[], startMinute: number, serviceMinutes = 5) {
  if (branch.lat == null || branch.lng == null) return { order: orders.map((o) => o.id), basis: "MANUAL" as const, plannedMinutes: null, unplanned: orders.map((o) => ({ id: o.id, reason: "NO_BRANCH_LOCATION" })) };
  const at = { lat: branch.lat, lng: branch.lng };
  const located = orders.filter((o) => o.lat != null && o.lng != null);
  // The planner's day ends at 24:00. With no time windows the clock does not change the order, so a run built late at night is planned from the
  // start of the day instead of dropping stops that would finish after midnight. Windowed runs keep the real start time.
  const from = located.some((o) => o.windowFrom != null && o.windowTo != null) ? Math.min(startMinute, 1439) : 0;
  const plan = await routePlanner.planRoutes(
    [{ workerRef: "driver", start: at, end: at, shift: { from, to: 1440 } }],
    located.map((o) => ({ stopRef: o.id, at: { lat: o.lat!, lng: o.lng! }, serviceMinutes, ...(o.windowFrom != null && o.windowTo != null ? { window: { from: o.windowFrom, to: o.windowTo } } : {}), priority: o.priority })),
    routePlanner.estimatedMatrix(),
  );
  const route = plan.routes[0];
  const planned = route?.visits.map((v) => v.stopRef) ?? [];
  const rest = orders.map((o) => o.id).filter((id) => !planned.includes(id));
  const unplanned = [...plan.unassigned.map((u) => ({ id: u.stopRef, reason: u.reason as string })), ...orders.filter((o) => o.lat == null || o.lng == null).map((o) => ({ id: o.id, reason: "NO_LOCATION" }))];
  return { order: [...planned, ...rest], basis: planned.length ? plan.basis : ("MANUAL" as const), plannedMinutes: route ? route.endsAt - from : null, unplanned, visits: route?.visits ?? [] };
}

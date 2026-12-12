/**
 * WP5 (spec 25, DEL-01, scenario 29): when may a medicine be delivered, how is it handed over, what does the courier see. Pure.
 * Delivery is DENIED unless the country policy lists the medication class. OTP: 6 digits, only a salted digest is stored, expires, limited attempts.
 */
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import type { PharmacyPolicy } from "../../common/erx-policy.core";

export type DeliveryDenial = "DELIVERY_POLICY_UNKNOWN" | "DELIVERY_NOT_PERMITTED" | "DELIVERY_CLASS_NOT_LISTED" | "DELIVERY_CLASS_UNKNOWN" | "DELIVERY_RESTRICTED_CLASS";
/** Classes that are never delivered by this gate, even if a policy lists them: they need a formally approved workflow, not a flag. */
const NEVER = new Set(["CONTROLLED", "NARCOTIC", "PSYCHOTROPIC", "RESTRICTED", "SPECIAL_FORM"]);
export function decideDelivery(policy: PharmacyPolicy | null, classes: Array<string | null | undefined>): { allow: true } | { allow: false; code: DeliveryDenial } {
  if (!policy) return { allow: false, code: "DELIVERY_POLICY_UNKNOWN" };
  if (!policy.delivery.allowed) return { allow: false, code: "DELIVERY_NOT_PERMITTED" };
  for (const c of classes) {
    if (!c) return { allow: false, code: "DELIVERY_CLASS_UNKNOWN" };
    if (NEVER.has(c)) return { allow: false, code: "DELIVERY_RESTRICTED_CLASS" };
    if (!policy.delivery.classes.includes(c)) return { allow: false, code: "DELIVERY_CLASS_NOT_LISTED" };
  }
  return { allow: true };
}

export const OTP_TTL_MS = 24 * 3_600_000;
export const OTP_MAX_ATTEMPTS = 5;
export const newOtp = () => String(randomInt(0, 1_000_000)).padStart(6, "0");
export const otpDigest = (orderId: string, otp: string, salt: string) => createHash("sha256").update(`${salt}:${orderId}:${otp}`).digest("hex");
export function checkOtp(i: { orderId: string; otp: string; salt: string; digest: string; expiresAt: Date; attempts: number; now: Date }): "OK" | "WRONG" | "EXPIRED" | "LOCKED" {
  if (i.attempts >= OTP_MAX_ATTEMPTS) return "LOCKED";
  if (i.now.getTime() > i.expiresAt.getTime()) return "EXPIRED";
  if (!/^\d{6}$/.test(i.otp)) return "WRONG";
  const a = Buffer.from(otpDigest(i.orderId, i.otp, i.salt), "hex"), b = Buffer.from(i.digest, "hex");
  return a.length === b.length && timingSafeEqual(a, b) ? "OK" : "WRONG";
}

/** What a courier sees: where, whom to ask for, a count, and handling flags. No diagnosis, no drug names, no prescriber, no national id. */
export interface CourierView { orderNumber: string; recipientFirstName: string; phone: string; address: string; area: string | null; packageCount: number; coldChain: boolean; requiresOtp: true; windowFrom: number | null; windowTo: number | null }
export function courierView(o: { number: string; recipientName: string; phone: string; address: string; area: string | null; windowFrom: number | null; windowTo: number | null }, packageCount: number, coldChain: boolean): CourierView {
  return { orderNumber: o.number, recipientFirstName: o.recipientName.trim().split(/\s+/)[0] ?? "", phone: o.phone, address: o.address, area: o.area, packageCount, coldChain, requiresOtp: true, windowFrom: o.windowFrom, windowTo: o.windowTo };
}

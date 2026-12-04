import { randomBytes } from "node:crypto";
import { signSurveyToken } from "@kiorex/contracts";

/** Opaque survey reference at the Pharmacy (one per invitation). */
export const shortSurveyRef = () => randomBytes(9).toString("base64url").replace(/[-_]/g, "x");

/**
 * Signs the Kiorex survey token (contracts 1.68.0: up to 512 characters; orgName optional). The full name and the Kiorex listing id (providerRef, the listed
 * branch) are sent; if a very long name still does not fit, the name is left out (Kiorex shows the listing or registration name) rather than cut. Never throws:
 * null means no token could be made, and the caller skips that sale.
 */
export function signSurveyLink(secret: string, c: { clientKey: string; orgRef: string; orgName: string; surveyRef: string; expiresAt: Date; locale?: "ar" | "en"; providerRef?: string }): { token: string; providerRef: boolean; orgName: string | null } | null {
  const name = c.orgName.trim().replace(/\s+/g, " ").slice(0, 60);
  const attempt = (withName: boolean, withProvider: boolean) => {
    try { return signSurveyToken(secret, { product: "PHARMACY", clientKey: c.clientKey, orgRef: c.orgRef, ...(withName && name ? { orgName: name } : {}), surveyRef: c.surveyRef, expiresAt: c.expiresAt, ...(c.locale ? { locale: c.locale } : {}), ...(withProvider && c.providerRef ? { providerRef: c.providerRef } : {}) } as Parameters<typeof signSurveyToken>[1]); } catch { return null; }
  };
  for (const [n, p] of [[true, true], [false, true], [true, false], [false, false]] as const) {
    if (p && !c.providerRef) continue;
    const t = attempt(n, p);
    if (t) return { token: t, providerRef: p && !!c.providerRef, orgName: n ? name : null };
  }
  return null;
}

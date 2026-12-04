import { randomBytes } from "node:crypto";
import { signSurveyToken } from "@kiorex/contracts";

/** Short opaque survey reference (12 base62-ish characters): the sv1 token has a fixed length budget. */
export const shortSurveyRef = () => randomBytes(9).toString("base64url").replace(/[-_]/g, "x");

/**
 * Signs the Kiorex survey token within the contract's length limit (contracts 1.63.0: about 256 characters). Arabic names cost about three characters each
 * once encoded, so the name is shortened only as far as needed (whole words first, at least 12 characters kept); providerRef (the Kiorex listing id) is
 * dropped before the name gets shorter than that, and the review is then filed under the organisation. Returns null when nothing fits.
 */
export function signSurveyLink(secret: string, c: { clientKey: string; orgRef: string; orgName: string; surveyRef: string; expiresAt: Date; locale?: "ar" | "en"; providerRef?: string }): { token: string; providerRef: boolean; orgName: string } | null {
  const name = c.orgName.trim().replace(/\s+/g, " ").slice(0, 60);
  const attempt = (n: string, pr: boolean) => { try { return signSurveyToken(secret, { product: "PHARMACY", clientKey: c.clientKey, orgRef: c.orgRef, orgName: n, surveyRef: c.surveyRef, expiresAt: c.expiresAt, ...(c.locale ? { locale: c.locale } : {}), ...(pr && c.providerRef ? { providerRef: c.providerRef } : {}) }); } catch { return null; } };
  const candidates = (min: number) => { const out: string[] = [name]; const words = name.split(" "); for (let k = words.length - 1; k >= 1; k--) { const w = words.slice(0, k).join(" "); if (w.length >= min) out.push(w); } for (let l = name.length - 1; l >= min; l--) out.push(name.slice(0, l).trim()); return [...new Set(out)]; };
  for (const pr of c.providerRef ? [true, false] : [false]) for (const n of candidates(pr ? 12 : 1)) { const t = attempt(n, pr); if (t) return { token: t, providerRef: pr, orgName: n }; }
  return null;
}

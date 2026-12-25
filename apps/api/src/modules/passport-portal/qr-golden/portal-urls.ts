import { publicQrUrl } from "../portal-profile.core";

/** Synthetic portal URLs in the real `publicQrUrl` shape (hosts are fictional test hosts). */
export function portalUrls(): string[] {
  const bases = ["https://pharmacy.example", "https://pharmacy.test.example", "http://localhost:5180", "https://nile-pharmacy.example.test"];
  const slugs = ["nile-pharmacy", "a1", "smile-and-care-pharmacy-giza", "صيدلية-النيل", "x".repeat(60), "pharm-24h", "dr-sara-pharmacy-nasr-city-branch-two"];
  const sources = ["branch", "practitioner", "poster", "invoice", "prescription", "qr"] as const;
  const out: string[] = [];
  for (const b of bases) for (const s of slugs) for (const src of sources) out.push(publicQrUrl(b, encodeURIComponent(s), src));
  for (const b of bases) out.push(publicQrUrl(b, "nile-pharmacy", "branch", "CAI01"), publicQrUrl(b, "nile-pharmacy", "branch", "ABCDEF123456"));
  return out;
}

import { DEVICE_REGISTRY } from "./device-registry";
import { inRange, type DeviceClass, type DeviceRegistry, type DeviceRegistryEntry, type EvidenceLevel, type Transport } from "./device-registry.contract";

/** What a device reports about itself (or what the operator typed). Every field is checked against the registry; none is assumed. */
export interface DeviceReport {
  deviceClass: DeviceClass; os: string; osVersion: string; vendor: string; model: string;
  driver: string; driverVersion: string; sdk?: string; sdkVersion?: string; firmware: string;
}
export type Dimension = "os" | "model" | "driver" | "sdk" | "firmware";
export type MatchStatus = "supported" | "unsupported" | "unknown";
export interface MatchResult { status: MatchStatus; entry?: DeviceRegistryEntry; evidence?: EvidenceLevel; failed: Dimension[] }

const lc = (s: string | undefined) => (s ?? "").trim().toLowerCase();

/** Which dimensions of a report fit an entry. */
function dimensionsFailing(e: DeviceRegistryEntry, r: DeviceReport): Dimension[] {
  const out: Dimension[] = [];
  if (lc(e.os.name) !== lc(r.os) || !inRange(r.osVersion, e.os.versions)) out.push("os");
  if (lc(e.model.vendor) !== lc(r.vendor) || lc(e.model.name) !== lc(r.model)) out.push("model");
  if (lc(e.driver.name) !== lc(r.driver) || !inRange(r.driverVersion, e.driver.versions)) out.push("driver");
  if (e.sdk.name === "none") { if (r.sdk && lc(r.sdk) !== "none") out.push("sdk"); }
  else if (lc(e.sdk.name) !== lc(r.sdk) || !r.sdkVersion || !e.sdk.versions || !inRange(r.sdkVersion, e.sdk.versions)) out.push("sdk");
  if (!inRange(r.firmware, e.firmware)) out.push("firmware");
  return out;
}

/**
 * Match a reported device against the registry. `supported` only when ONE entry fits on all five dimensions.
 * `unsupported` = the model is listed but some other dimension does not fit (reports which). `unknown` = the model is not in the registry at all.
 */
export function matchDevice(r: DeviceReport, reg: DeviceRegistry = DEVICE_REGISTRY): MatchResult {
  const sameClass = reg.entries.filter((e) => e.deviceClass === r.deviceClass);
  let best: { e: DeviceRegistryEntry; failed: Dimension[] } | undefined;
  for (const e of sameClass) {
    const failed = dimensionsFailing(e, r);
    if (!failed.length) return { status: "supported", entry: e, evidence: e.evidence.level, failed: [] };
    if (!failed.includes("model") && (!best || failed.length < best.failed.length)) best = { e, failed };
  }
  return best ? { status: "unsupported", entry: best.e, failed: best.failed } : { status: "unknown", failed: ["model"] };
}

/** Labels shown next to a device. Simulated is never worded as tested or certified. */
export const EVIDENCE_LABELS: Record<EvidenceLevel, { en: string; ar: string }> = {
  simulated: { en: "Simulated (software only, not tested on hardware)", ar: "محاكاة برمجية فقط (لم تُختبر على جهاز فعلي)" },
  hardware_tested: { en: "Hardware tested", ar: "تم اختباره على جهاز فعلي" },
  certified: { en: "Certified", ar: "معتمد" },
};
export const evidenceLabel = (level: EvidenceLevel, lang: "en" | "ar" = "en") => EVIDENCE_LABELS[level][lang];

/** May a screen or document use this wording for this entry? Only an entry at the matching level may be called tested or certified. */
export function claimAllowed(level: EvidenceLevel, claim: EvidenceLevel): boolean {
  const rank: Record<EvidenceLevel, number> = { simulated: 0, hardware_tested: 1, certified: 2 };
  return rank[level] >= rank[claim];
}

/** What the runtime can really do. Discovery exists only where the platform exposes it and the user grants it per device. */
export interface DiscoveryEnv { webUsb: boolean; webBluetooth: boolean; networkScan: boolean; bridgePaired: boolean; osPrintDialog: boolean }
export interface DiscoveredDevice { key: string; report: DeviceReport; connected: boolean; transport: Transport }
export type DiscoveryMode = "assisted" | "manual";
const transportAvailable = (t: Transport, env: DiscoveryEnv) => t === "web_usb" ? env.webUsb : t === "web_bluetooth" ? env.webBluetooth : t === "network" ? env.networkScan : t === "paired_bridge" ? env.bridgePaired : env.osPrintDialog;

/**
 * Never assume universal discovery: a transport that the platform does not offer yields NO devices and a `manual` mode (operator picks a
 * registry entry by hand). Even where discovery works, only devices the registry knows are offered as supported.
 */
export function discoveryMode(env: DiscoveryEnv, transport: Transport): { mode: DiscoveryMode; reason?: string } {
  return transportAvailable(transport, env) ? { mode: "assisted" } : { mode: "manual", reason: `DISCOVERY_UNAVAILABLE:${transport}` };
}
export function discover(env: DiscoveryEnv, seen: DiscoveredDevice[]): DiscoveredDevice[] {
  return seen.filter((d) => transportAvailable(d.transport, env));
}

export type PickerStatus = "ready" | "disconnected" | "unsupported" | "unknown";
export interface PickerRow { key: string; label: string; status: PickerStatus; evidence?: EvidenceLevel; evidenceLabel?: string; failed: Dimension[] }
/** Print-picker style list: every discovered device with a status; supported ones first, then by label. */
export function pickerRows(devices: DiscoveredDevice[], env: DiscoveryEnv, reg: DeviceRegistry = DEVICE_REGISTRY): PickerRow[] {
  const order: Record<PickerStatus, number> = { ready: 0, disconnected: 1, unsupported: 2, unknown: 3 };
  return discover(env, devices).map((d): PickerRow => {
    const m = matchDevice(d.report, reg);
    const status: PickerStatus = m.status === "supported" ? (d.connected ? "ready" : "disconnected") : m.status;
    return { key: d.key, label: `${d.report.vendor} ${d.report.model}`, status, evidence: m.evidence, evidenceLabel: m.evidence ? evidenceLabel(m.evidence) : undefined, failed: m.failed };
  }).sort((a, b) => order[a.status] - order[b.status] || a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
}

/** Branch defaults are explicit settings. If none is set the answer is "none": the first discovered device is never chosen silently. */
export type BranchDeviceDefaults = Record<string, Partial<Record<DeviceClass, string>>>;
export function branchDefault(defaults: BranchDeviceDefaults, branchId: string, cls: DeviceClass): { deviceKey: string | null; reason?: "NO_EXPLICIT_DEFAULT" } {
  const k = defaults[branchId]?.[cls];
  return k ? { deviceKey: k } : { deviceKey: null, reason: "NO_EXPLICIT_DEFAULT" };
}

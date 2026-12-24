/**
 * Device compatibility registry contract (G01 S06, v1.0.0).
 *
 * A registry entry says: this OS + model + driver + SDK + firmware combination is known to work with this approved adapter, at this evidence level.
 * Nothing outside the registry is "supported": an unknown combination is reported as unknown, never guessed.
 * Evidence levels are kept apart on purpose: `simulated` (adapter exercised against a software simulator only), `hardware_tested`
 * (a dated test report on the real device exists) and `certified` (a certification reference exists). Entries in this repository are
 * simulated until a human attaches a real report; the validator refuses to accept the higher levels without a reference.
 */
export const DEVICE_REGISTRY_CONTRACT_VERSION = "1.0.0" as const;

export const DEVICE_CLASSES = ["receipt_printer", "barcode_scanner", "cash_drawer", "card_terminal"] as const;
export type DeviceClass = (typeof DEVICE_CLASSES)[number];

export const EVIDENCE_LEVELS = ["simulated", "hardware_tested", "certified"] as const;
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];

/** How a browser or app reaches the device. `paired_bridge` is the only transport that needs a local bridge. */
export const TRANSPORTS = ["os_print_dialog", "web_usb", "web_bluetooth", "network", "paired_bridge"] as const;
export type Transport = (typeof TRANSPORTS)[number];

/** Adapters a registry entry may name. A new adapter is added here in code review, never from data. */
export const APPROVED_ADAPTERS = ["sim-escpos-printer", "sim-hid-scanner", "sim-cash-drawer", "sim-card-terminal", "sim-os-print"] as const;
export type AdapterId = (typeof APPROVED_ADAPTERS)[number];

export interface VersionRange { min: string; max?: string }

export interface DeviceRegistryEntry {
  id: string;
  deviceClass: DeviceClass;
  /** Dimension 1: operating system and the version range it was checked on. */
  os: { name: string; versions: VersionRange };
  /** Dimension 2: hardware model. */
  model: { vendor: string; name: string };
  /** Dimension 3: driver. */
  driver: { name: string; versions: VersionRange };
  /** Dimension 4: SDK; `name: "none"` states explicitly that no SDK is involved. */
  sdk: { name: string; versions: VersionRange | null };
  /** Dimension 5: firmware range. */
  firmware: VersionRange;
  adapter: AdapterId;
  transport: Transport;
  /** Paper widths in mm the entry was checked for (receipt printers only). */
  paperWidthsMm?: ReadonlyArray<58 | 80>;
  evidence: { level: EvidenceLevel; reportRef?: string; testedOn?: string; certificationRef?: string };
}

export interface DeviceRegistry { contractVersion: typeof DEVICE_REGISTRY_CONTRACT_VERSION; entries: ReadonlyArray<DeviceRegistryEntry> }

const DIMENSIONS = ["os", "model", "driver", "sdk", "firmware"] as const;
export const REGISTRY_DIMENSIONS = DIMENSIONS;

/** Compare dotted numeric versions ("1.10.2" > "1.9"); non-numeric parts compare as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((p) => Number.parseInt(p, 10) || 0), pb = b.split(".").map((p) => Number.parseInt(p, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] ?? 0) - (pb[i] ?? 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
}
export const inRange = (v: string, r: VersionRange): boolean => compareVersions(v, r.min) >= 0 && (r.max === undefined || compareVersions(v, r.max) <= 0);

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Returns every problem found (empty = valid). Pure; the contract test and any loader call it. */
export function validateRegistry(reg: DeviceRegistry): string[] {
  const out: string[] = [];
  if (reg.contractVersion !== DEVICE_REGISTRY_CONTRACT_VERSION) out.push(`contractVersion must be ${DEVICE_REGISTRY_CONTRACT_VERSION}`);
  const ids = new Set<string>();
  for (const e of reg.entries) {
    const at = `entry ${e.id || "(no id)"}`;
    if (!e.id) out.push(`${at}: id is required`);
    if (ids.has(e.id)) out.push(`${at}: duplicate id`);
    ids.add(e.id);
    if (!DEVICE_CLASSES.includes(e.deviceClass)) out.push(`${at}: unknown deviceClass`);
    if (!TRANSPORTS.includes(e.transport)) out.push(`${at}: unknown transport`);
    if (!APPROVED_ADAPTERS.includes(e.adapter)) out.push(`${at}: adapter ${String(e.adapter)} is not approved`);
    if (!e.os?.name || !e.os.versions?.min) out.push(`${at}: OS name and minimum version are required`);
    if (!e.model?.vendor || !e.model.name) out.push(`${at}: model vendor and name are required`);
    if (!e.driver?.name || !e.driver.versions?.min) out.push(`${at}: driver name and minimum version are required`);
    if (!e.sdk?.name) out.push(`${at}: sdk must be stated (use name "none" when no SDK is involved)`);
    else if (e.sdk.name !== "none" && !e.sdk.versions?.min) out.push(`${at}: sdk version range is required`);
    if (!e.firmware?.min) out.push(`${at}: firmware minimum version is required`);
    if (!EVIDENCE_LEVELS.includes(e.evidence?.level)) out.push(`${at}: unknown evidence level`);
    if (e.evidence?.level === "hardware_tested" && !(e.evidence.reportRef && e.evidence.testedOn && ISO_DAY.test(e.evidence.testedOn))) out.push(`${at}: hardware_tested needs reportRef and a testedOn date (YYYY-MM-DD)`);
    if (e.evidence?.level === "certified" && !(e.evidence.certificationRef && e.evidence.reportRef)) out.push(`${at}: certified needs certificationRef and reportRef`);
    if (e.evidence?.level === "simulated" && (e.evidence.reportRef || e.evidence.certificationRef)) out.push(`${at}: a simulated entry must not carry hardware references`);
    if (e.deviceClass === "receipt_printer" && !e.paperWidthsMm?.length) out.push(`${at}: receipt printers list the paper widths they were checked for`);
  }
  return out;
}

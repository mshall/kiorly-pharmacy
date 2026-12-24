import type { DeviceRegistryEntry } from "./device-registry.contract";

/**
 * Local bridge policy: a paired bridge is allowed ONLY for an entry whose transport is `paired_bridge`, with a short list of narrow scopes,
 * bound to one origin, branch and device, and a short lifetime. No scope reaches files, shell or other devices.
 */
export const BRIDGE_SCOPES = ["print.receipt", "print.test", "drawer.open", "device.status"] as const;
export type BridgeScope = (typeof BRIDGE_SCOPES)[number];
export const BRIDGE_PAIRING_TTL_MS = 12 * 3_600_000;

export interface BridgePairing { origin: string; branchId: string; deviceKey: string; scopes: ReadonlyArray<string>; pairedAt: number }
export interface BridgeRequest { origin: string; branchId: string; deviceKey: string; scope: string; at: number }
export type BridgeDecision = { allow: true } | { allow: false; reason: "SCOPE_NOT_ALLOWED" | "ORIGIN_MISMATCH" | "BRANCH_MISMATCH" | "DEVICE_MISMATCH" | "PAIRING_EXPIRED" };

/** A bridge is required only where the browser cannot reach the device itself. */
export const bridgeRequired = (e: Pick<DeviceRegistryEntry, "transport">): boolean => e.transport === "paired_bridge";

/** Scopes a new pairing may hold: the intersection with the allow-list; a wildcard or unknown scope is dropped (and reported). */
export function grantScopes(requested: ReadonlyArray<string>): { granted: BridgeScope[]; refused: string[] } {
  const granted = requested.filter((s): s is BridgeScope => (BRIDGE_SCOPES as readonly string[]).includes(s));
  return { granted: [...new Set(granted)], refused: requested.filter((s) => !(BRIDGE_SCOPES as readonly string[]).includes(s)) };
}

export function authorizeBridge(p: BridgePairing, r: BridgeRequest): BridgeDecision {
  if (r.at - p.pairedAt > BRIDGE_PAIRING_TTL_MS || r.at < p.pairedAt) return { allow: false, reason: "PAIRING_EXPIRED" };
  if (r.origin !== p.origin) return { allow: false, reason: "ORIGIN_MISMATCH" };
  if (r.branchId !== p.branchId) return { allow: false, reason: "BRANCH_MISMATCH" };
  if (r.deviceKey !== p.deviceKey) return { allow: false, reason: "DEVICE_MISMATCH" };
  if (!p.scopes.includes(r.scope) || !(BRIDGE_SCOPES as readonly string[]).includes(r.scope)) return { allow: false, reason: "SCOPE_NOT_ALLOWED" };
  return { allow: true };
}

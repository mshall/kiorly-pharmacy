import type { ScannedPack } from "./serials.core";

export type Verification = "NOT_CHECKED" | "VERIFIED_MOCK" | "VERIFIED" | "FAILED";
export interface TrackTraceAdapter {
  /** none | mock | eda | sfda | tatmeen */
  readonly id: string;
  /** Market the national system serves (null for none and mock). */
  readonly market: string | null;
  verify(pack: ScannedPack): Promise<{ verification: Verification; note?: string }>;
  /** Reports a dispensed pack to the national system; reported=false when nothing was sent. */
  reportDispensed(pack: ScannedPack): Promise<{ reported: boolean; note?: string }>;
}

/** KX_WIRE_TRACK_TRACE unset or off: serials are scanned and stored; nothing is checked or reported. */
export class NoTrackTrace implements TrackTraceAdapter {
  readonly id = "none"; readonly market = null;
  async verify() { return { verification: "NOT_CHECKED" as const }; }
  async reportDispensed() { return { reported: false }; }
}

/** KX_WIRE_TRACK_TRACE=mock: deterministic fixture. A serial starting with "FAKE" fails verification; nothing is ever reported anywhere. */
export class MockTrackTrace implements TrackTraceAdapter {
  readonly id = "mock"; readonly market = null;
  async verify(p: ScannedPack) {
    return p.serial.toUpperCase().startsWith("FAKE") ? { verification: "FAILED" as const, note: "mock: serial unknown to the fixture registry" } : { verification: "VERIFIED_MOCK" as const, note: "mock verification (not a national check)" };
  }
  async reportDispensed() { return { reported: false, note: "mock: dispense report not sent" }; }
}

/**
 * National adapters: scaffolds only. Their request formats, endpoints and credentials come from the official integration guides
 * (Egypt EDA track-and-trace guideline, Saudi SFDA RSD/DTTS guide, UAE Tatmeen), which a human must read and approve first
 * (gap P01 dependency, NEEDS_HUMAN). Until then every call refuses and the pack stays NOT_CHECKED; no interface is invented here.
 */
class NationalScaffold implements TrackTraceAdapter {
  constructor(readonly id: "eda" | "sfda" | "tatmeen", readonly market: string, private readonly system: string) {}
  async verify() { return { verification: "NOT_CHECKED" as const, note: `${this.system} adapter not implemented (official specification not verified)` }; }
  async reportDispensed() { return { reported: false, note: `${this.system} adapter not implemented (official specification not verified)` }; }
}
export const EdaTrackTrace = () => new NationalScaffold("eda", "EG", "Egypt EDA track and trace");
export const SfdaRsdTrackTrace = () => new NationalScaffold("sfda", "SA", "Saudi SFDA RSD");
export const TatmeenTrackTrace = () => new NationalScaffold("tatmeen", "AE", "UAE Tatmeen");

/** Adapter for this process from KX_WIRE_TRACK_TRACE (off by default). A national adapter answers only for its own market. */
export function trackTraceFor(market: string, env: NodeJS.ProcessEnv = process.env): TrackTraceAdapter {
  const v = (env.KX_WIRE_TRACK_TRACE ?? "").trim().toLowerCase();
  if (v === "mock") return new MockTrackTrace();
  const national = v === "eda" ? EdaTrackTrace() : v === "sfda" ? SfdaRsdTrackTrace() : v === "tatmeen" ? TatmeenTrackTrace() : null;
  if (national && national.market === market.toUpperCase()) return national;
  return new NoTrackTrace();
}

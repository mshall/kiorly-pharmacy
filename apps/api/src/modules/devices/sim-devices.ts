import { contentHash } from "./receipt-layout";
import type { DeviceRegistryEntry } from "./device-registry.contract";

/**
 * SIMULATED devices and the operations built on them. No real hardware is touched here: the "link" is a software object that can be told to
 * fail, so reconnect, test print, diagnostics, fallback, unplug-mid-print and uncertain-terminal behaviour are exercised without a device.
 * Passing these checks proves the logic only; it never upgrades a registry entry above `simulated`.
 */
export class DeviceError extends Error { constructor(readonly code: "DISCONNECTED" | "TIMEOUT" | "REFUSED", msg?: string) { super(msg ?? code); } }

export interface DeviceLink { readonly id: string; isConnected(): boolean; connect(): Promise<boolean>; write(chunk: string): Promise<void> }

export class SimulatedLink implements DeviceLink {
  readonly written: string[] = [];
  connectCalls = 0;
  private up: boolean;
  /** Script: how many of the next `connect()` calls fail, and after how many successful writes the cable is "pulled" (undefined = never). */
  constructor(readonly id: string, opts: { connected?: boolean; connectFailures?: number; unplugAfterWrites?: number } = {}) {
    this.up = opts.connected ?? true; this.failConnects = opts.connectFailures ?? 0; this.unplugAfter = opts.unplugAfterWrites;
  }
  private failConnects: number; private unplugAfter?: number;
  isConnected() { return this.up; }
  async connect() { this.connectCalls++; if (this.failConnects > 0) { this.failConnects--; return false; } this.up = true; return true; }
  async write(chunk: string) {
    if (!this.up) throw new DeviceError("DISCONNECTED");
    if (this.unplugAfter !== undefined && this.written.length >= this.unplugAfter) { this.up = false; throw new DeviceError("DISCONNECTED", "unplugged mid-print"); }
    this.written.push(chunk);
  }
}

export const checkConnection = (link: DeviceLink): { state: "connected" | "disconnected" } => ({ state: link.isConnected() ? "connected" : "disconnected" });

/** Bounded reconnect: at most `maxAttempts` tries with an injected sleep (exponential), then a clear failure. Never loops forever. */
export async function reconnect(link: DeviceLink, o: { maxAttempts?: number; baseDelayMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<{ ok: boolean; attempts: number }> {
  const max = o.maxAttempts ?? 3, base = o.baseDelayMs ?? 250, sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (link.isConnected()) return { ok: true, attempts: 0 };
  for (let i = 1; i <= max; i++) {
    if (await link.connect()) return { ok: true, attempts: i };
    if (i < max) await sleep(base * 2 ** (i - 1));
  }
  return { ok: false, attempts: max };
}

export type PrintState = "COMPLETE" | "INTERRUPTED" | "NOT_SENT";
export interface PrintResult { state: PrintState; chunksSent: number; chunksTotal: number; contentHash: string; reprintOf?: string; error?: string }

/** Send lines in chunks. An unplug mid-print leaves INTERRUPTED with how far it got; the caller reprints, it never re-charges (this module has no payment access). */
export async function printLines(link: DeviceLink, lines: string[], o: { chunkLines?: number; reprintOf?: string } = {}): Promise<PrintResult> {
  const size = o.chunkLines ?? 4, chunks: string[] = [];
  for (let i = 0; i < lines.length; i += size) chunks.push(lines.slice(i, i + size).join("\n"));
  const hash = contentHash(lines);
  if (!link.isConnected()) return { state: "NOT_SENT", chunksSent: 0, chunksTotal: chunks.length, contentHash: hash, reprintOf: o.reprintOf, error: "DISCONNECTED" };
  let sent = 0;
  try { for (const c of chunks) { await link.write(c); sent++; } } catch (e) {
    return { state: "INTERRUPTED", chunksSent: sent, chunksTotal: chunks.length, contentHash: hash, reprintOf: o.reprintOf, error: e instanceof DeviceError ? e.code : "ERROR" };
  }
  return { state: "COMPLETE", chunksSent: sent, chunksTotal: chunks.length, contentHash: hash, reprintOf: o.reprintOf };
}

export const reprint = (link: DeviceLink, lines: string[], original: PrintResult) => printLines(link, ["*** REPRINT ***", ...lines], { reprintOf: original.contentHash });

export const TEST_PAGE = ["KIORLY TEST PAGE", "SIMULATED DEVICE", "0123456789", "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "ابجد هوز حطي كلمن", "--------------------------------"];
export const testPrint = (link: DeviceLink) => printLines(link, TEST_PAGE);

export interface Diagnostics { deviceId: string; registryEntry: string; adapter: string; evidence: string; connection: "connected" | "disconnected"; lastError: string | null; checkedAt: string }
/** Support snapshot: ids and states only, never receipt content or customer data. */
export function diagnostics(link: DeviceLink, entry: DeviceRegistryEntry, lastError: string | null, now: Date): Diagnostics {
  return { deviceId: link.id, registryEntry: entry.id, adapter: entry.adapter, evidence: entry.evidence.level, connection: checkConnection(link).state, lastError, checkedAt: now.toISOString() };
}

/** Safe fallback: try each output in order. A failed device never blocks the sale (the receipt stays available); nothing here retries a payment. */
export async function printWithFallback(chain: Array<{ name: string; link: DeviceLink }>, lines: string[]): Promise<{ ok: boolean; usedIndex: number | null; usedName: string | null; attempts: Array<{ name: string; state: PrintState }>; receiptStillAvailable: true }> {
  const attempts: Array<{ name: string; state: PrintState }> = [];
  for (let i = 0; i < chain.length; i++) {
    const r = await printLines(chain[i]!.link, lines);
    attempts.push({ name: chain[i]!.name, state: r.state });
    if (r.state === "COMPLETE") return { ok: true, usedIndex: i, usedName: chain[i]!.name, attempts, receiptStillAvailable: true };
  }
  return { ok: false, usedIndex: null, usedName: null, attempts, receiptStillAvailable: true };
}

/** Simulated card terminal. `script` is the answer for the next charge; "NO_RESPONSE" = the link dropped before an answer arrived. */
export type TerminalAnswer = "APPROVED" | "DECLINED" | "NO_RESPONSE";
export class SimulatedTerminal {
  /** idempotency key -> what the terminal really did (the truth a status query can learn). */
  readonly charges = new Map<string, { amount: string; outcome: "APPROVED" | "DECLINED" }>();
  constructor(private script: TerminalAnswer[], private readonly truthWhenSilent: "APPROVED" | "DECLINED" = "APPROVED") {}
  charge(key: string, amount: string): { answer: TerminalAnswer } {
    const existing = this.charges.get(key);
    if (existing) return { answer: existing.outcome };
    const answer = this.script.shift() ?? "APPROVED";
    this.charges.set(key, { amount, outcome: answer === "NO_RESPONSE" ? this.truthWhenSilent : answer });
    return { answer };
  }
  status(key: string): { known: boolean; outcome?: "APPROVED" | "DECLINED" } { const c = this.charges.get(key); return c ? { known: true, outcome: c.outcome } : { known: false }; }
}

export type TenderState = "PAID" | "DECLINED" | "UNCERTAIN";
/** A silent terminal is UNCERTAIN: not paid, not declined, and the till must not charge again. Resolution asks the terminal about the SAME key. */
export function tenderFromAnswer(a: TerminalAnswer): TenderState { return a === "APPROVED" ? "PAID" : a === "DECLINED" ? "DECLINED" : "UNCERTAIN"; }
export function resolveUncertain(term: SimulatedTerminal, key: string): TenderState {
  const s = term.status(key);
  return !s.known ? "UNCERTAIN" : s.outcome === "APPROVED" ? "PAID" : "DECLINED";
}

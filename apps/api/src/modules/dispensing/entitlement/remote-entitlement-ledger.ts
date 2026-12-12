import { createHmac } from "node:crypto";
import type {
  CommitRequest, CommitResult, CorrectRequest, CorrectResult, EntitlementLedgerPort, GetResult, RegisterRequest, RegisterResult, ReleaseRequest, ReleaseResult, ReserveRequest, ReserveResult,
} from "./entitlement-ledger.port";

export interface RemoteLedgerConfig { baseUrl: string; secret: string; clientKey: string; timeoutMs?: number; fetchFn?: typeof fetch; now?: () => Date }
const OUTCOMES = new Set(["REGISTERED", "RESERVED", "COMMITTED", "RELEASED", "CORRECTED", "REJECTED", "FOUND"]);

/**
 * Signed REST client for the issuer-of-record ledger (Platform verification gateway, contracts 1.86.0).
 * Fail closed: a timeout, network error, non-2xx, unreadable or unrecognised answer is UNAVAILABLE, which callers treat as "cannot verify eligibility: block digital dispensing".
 * Never retries a non-idempotent call itself; every call carries the caller's idempotency key so the caller may retry safely.
 * Signature: sha256=HMAC-SHA256(secret, "<unix seconds>.<raw body>") in X-Kiorly-Signature, with X-Kiorly-Timestamp and X-Kiorly-Client-Key.
 */
export class RemoteEntitlementLedger implements EntitlementLedgerPort {
  constructor(private readonly c: RemoteLedgerConfig) {}
  private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<Record<string, unknown> | null> {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const ts = String(Math.floor((this.c.now?.() ?? new Date()).getTime() / 1000));
    const sig = `sha256=${createHmac("sha256", this.c.secret).update(`${ts}.${raw}`).digest("hex")}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.c.timeoutMs ?? 4000);
    try {
      const res = await (this.c.fetchFn ?? fetch)(`${this.c.baseUrl.replace(/\/$/, "")}${path}`, { method, headers: { "content-type": "application/json", "X-Kiorly-Timestamp": ts, "X-Kiorly-Signature": sig, "X-Kiorly-Client-Key": this.c.clientKey }, body: method === "POST" ? raw : undefined, signal: ctl.signal });
      if (res.status === 404 && method === "GET") return { outcome: "REJECTED", code: "NOT_FOUND" };
      if (!res.ok) return null;
      const j = (await res.json()) as unknown;
      return j && typeof j === "object" && OUTCOMES.has((j as { outcome?: string }).outcome ?? "") ? (j as Record<string, unknown>) : null;
    } catch { return null; } finally { clearTimeout(timer); }
  }
  private async post<T extends { outcome: string }>(path: string, body: unknown): Promise<T | { outcome: "UNAVAILABLE" }> {
    const j = await this.call("POST", path, body);
    return (j as T | null) ?? { outcome: "UNAVAILABLE" };
  }
  register(r: RegisterRequest): Promise<RegisterResult> { return this.post("/entitlements/v1/register", r); }
  reserve(r: ReserveRequest): Promise<ReserveResult> { return this.post("/entitlements/v1/reserve", r); }
  commit(r: CommitRequest): Promise<CommitResult> { return this.post("/entitlements/v1/commit", r); }
  release(r: ReleaseRequest): Promise<ReleaseResult> { return this.post("/entitlements/v1/release", r); }
  correct(r: CorrectRequest): Promise<CorrectResult> { return this.post("/entitlements/v1/correct", r); }
  async get(ref: string): Promise<GetResult> {
    const j = await this.call("GET", `/entitlements/v1/${encodeURIComponent(ref)}`);
    if (!j) return { outcome: "UNAVAILABLE" };
    if (j.outcome === "REJECTED") return { outcome: "REJECTED", code: "NOT_FOUND" };
    return j.outcome === "FOUND" || j.entitlementRef ? { outcome: "FOUND", state: (j.state ?? j) as never } : { outcome: "UNAVAILABLE" };
  }
}

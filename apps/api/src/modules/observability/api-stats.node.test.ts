import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ApiStats, pct } from "./api-stats";

describe("api stats", () => {
  it("route classes strip ids and query strings", () => {
    assert.equal(ApiStats.routeClass("get", "/api/v1/pos/sales/cmx2fo1bp0011ygs3il3t0dg1/receipt?x=1"), "GET /pos/sales/:id/receipt");
  });
  it("summary: 5xx are failures, 4xx are not; percentiles; old buckets drop out", () => {
    const s = new ApiStats(); const now = Date.now();
    for (let i = 0; i < 98; i++) s.record("POST", "/api/v1/orders", 201, 10 + i, now);
    s.record("POST", "/api/v1/orders", 422, 5, now); s.record("POST", "/api/v1/orders", 500, 900, now);
    const r = s.summary((k) => k === "POST /orders", 60, now);
    assert.deepEqual([r.requests, r.serverErrors, r.clientErrors, r.successRate], [100, 1, 1, 0.99]);
    assert.ok(r.p99Ms! >= 100);
    assert.equal(s.summary((k) => k === "POST /orders", 60, now + 2 * 3_600_000).requests, 0);
  });
  it("percentile of nothing is null", () => assert.equal(pct([], 90), null));
});

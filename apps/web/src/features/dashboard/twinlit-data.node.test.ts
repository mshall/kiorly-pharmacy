import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { twinlitOptions, type DashSnapshot, type DashTrend } from "./twinlit-data";

const t = (k: string, v?: Record<string, string | number>) => `${k}${v ? JSON.stringify(v) : ""}`;
const snap: DashSnapshot = { rxQueue: 4, rxVerification: 0, awaitingSignoff: 2, refillsDue: 0, blockedLots: 1, expiring30: 7, expiredInStock: 2, lowStock: 3, syncConflicts: 0 };
const trend: DashTrend = { days: 3, labels: ["2026-12-15", "2026-12-16", "2026-12-17"], sales: [400, 0, 600], previous: [200, 200, 100], counts: [4, 0, 6] };
type Out = { live: boolean; single: boolean; hide: string[]; note: string; label: string; data: { kpi: { life: { series: number[]; compare: number[]; value: number; delta: string; breakdown: string[][] } }; alert: { life: { big: string } }; feed: { life: { items: { title: string; time: string }[] } } } };
const o = (s = snap, tr = trend) => twinlitOptions(s, tr, t, "en", "EGP") as unknown as Out;

describe("Twinlit dashboard options from real pharmacy figures", () => {
  it("uses the real series, shows real figures only (live: false), one side", () => {
    const x = o();
    assert.equal(x.live, false); assert.equal(x.single, true);
    assert.deepEqual(x.data.kpi.life.series, [400, 0, 600]); assert.deepEqual(x.data.kpi.life.compare, [200, 200, 100]);
    assert.equal(x.data.kpi.life.value, 1000); assert.equal(x.data.kpi.life.delta, "+100%");
    assert.equal(x.data.kpi.life.breakdown[1][1], "0 EGP", "a quiet day is a real zero");
  });
  it("no previous period gives no percentage rather than a made-up one", () => {
    assert.equal(o(snap, { ...trend, previous: [0, 0, 0] }).data.kpi.life.delta, "–");
  });
  it("attention adds expired, blocked, sync and controlled; the feed lists only what is waiting, largest first", () => {
    const x = o();
    assert.equal(x.data.alert.life.big, "3");
    assert.deepEqual(x.data.feed.life.items.map((i) => [i.title, i.time]), [["dash.expiring30", "7"], ["dash.rxQueue", "4"], ["dash.lowStock", "3"], ["dash.awaitingSignoff", "2"]]);
  });
  it("the unused slots are hidden", () => { assert.deepEqual(o().hide, ["night", "rings", "range", "sleep"]); });
  it("a note says where the figures come from", () => { assert.equal(o().note, "dashtw.note"); assert.ok(o().label); });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BRIDGE_PAIRING_TTL_MS, DEVICE_REGISTRY, RECEIPT_COLUMNS, SimulatedLink, SimulatedTerminal, TEST_PAGE, authorizeBridge, branchDefault, bridgeRequired, cellWidth, checkConnection, contentHash,
  diagnostics, discover, discoveryMode, grantScopes, layoutReceipt, pickerRows, printLines, printWithFallback, reconnect, reprint, resolveUncertain, tenderFromAnswer, testPrint,
  type DiscoveredDevice, type DiscoveryEnv, type DeviceReport, type ReceiptDoc,
} from "./index";

const printerReport: DeviceReport = { deviceClass: "receipt_printer", os: "windows", osVersion: "11.0", vendor: "Simulated", model: "Thermal Printer S80", driver: "sim-escpos-driver", driverVersion: "1.4", sdk: "none", firmware: "2.5" };
const env: DiscoveryEnv = { webUsb: true, webBluetooth: false, networkScan: false, bridgePaired: true, osPrintDialog: true };
const entry = DEVICE_REGISTRY.entries[0]!;
const noSleep = async () => {};

describe("S06-R068 never assume universal discovery; S06-R060 picker with status", () => {
  it("a transport the platform does not offer yields manual mode and no devices", () => {
    assert.deepEqual(discoveryMode(env, "web_bluetooth"), { mode: "manual", reason: "DISCOVERY_UNAVAILABLE:web_bluetooth" });
    assert.deepEqual(discoveryMode(env, "web_usb"), { mode: "assisted" });
    const bt: DiscoveredDevice = { key: "bt1", report: printerReport, connected: true, transport: "web_bluetooth" };
    assert.deepEqual(discover(env, [bt]), []);
  });
  it("the picker lists supported first with a status and the evidence label; unknown devices are shown as unknown, never as ready", () => {
    const devs: DiscoveredDevice[] = [
      { key: "z", report: { ...printerReport, model: "Mystery" }, connected: true, transport: "web_usb" },
      { key: "b", report: printerReport, connected: false, transport: "paired_bridge" },
      { key: "a", report: printerReport, connected: true, transport: "paired_bridge" },
      { key: "c", report: { ...printerReport, firmware: "9.9" }, connected: true, transport: "web_usb" },
    ];
    const rows = pickerRows(devs, env);
    assert.deepEqual(rows.map((r) => [r.key, r.status]), [["a", "ready"], ["b", "disconnected"], ["c", "unsupported"], ["z", "unknown"]]);
    assert.deepEqual(rows[2]!.failed, ["firmware"]);
    assert.match(rows[0]!.evidenceLabel!, /Simulated/);
    assert.equal(rows[3]!.evidence, undefined);
  });
});

describe("S06-R061 explicit branch defaults", () => {
  it("returns the configured device, and NO device (never 'the first one') when none is set", () => {
    const d = { b1: { receipt_printer: "dev-1" } };
    assert.deepEqual(branchDefault(d, "b1", "receipt_printer"), { deviceKey: "dev-1" });
    assert.deepEqual(branchDefault(d, "b1", "cash_drawer"), { deviceKey: null, reason: "NO_EXPLICIT_DEFAULT" });
    assert.deepEqual(branchDefault(d, "b2", "receipt_printer"), { deviceKey: null, reason: "NO_EXPLICIT_DEFAULT" });
  });
});

describe("S06-R059 least-privilege paired local bridge only where required", () => {
  const p = { origin: "https://pos.example.test", branchId: "b1", deviceKey: "d1", scopes: ["print.receipt", "device.status"], pairedAt: 1_000 };
  const req = (o: Partial<{ origin: string; branchId: string; deviceKey: string; scope: string; at: number }> = {}) => ({ origin: p.origin, branchId: "b1", deviceKey: "d1", scope: "print.receipt", at: 2_000, ...o });
  it("required only for the paired_bridge transport", () => {
    assert.equal(bridgeRequired(DEVICE_REGISTRY.entries.find((e) => e.id === "sim-printer-usb-80")!), true);
    assert.equal(bridgeRequired(DEVICE_REGISTRY.entries.find((e) => e.id === "sim-printer-os-dialog")!), false);
    assert.equal(bridgeRequired(DEVICE_REGISTRY.entries.find((e) => e.id === "sim-scanner-hid")!), false);
  });
  it("wildcards and file/shell scopes are never granted", () => {
    const g = grantScopes(["print.receipt", "*", "fs.read", "shell.exec", "print.receipt"]);
    assert.deepEqual(g.granted, ["print.receipt"]); assert.deepEqual(g.refused, ["*", "fs.read", "shell.exec"]);
  });
  it("a request is allowed only inside the pairing: same origin, branch, device, scope and lifetime", () => {
    assert.deepEqual(authorizeBridge(p, req()), { allow: true });
    assert.deepEqual(authorizeBridge(p, req({ scope: "drawer.open" })), { allow: false, reason: "SCOPE_NOT_ALLOWED" });
    assert.deepEqual(authorizeBridge(p, req({ origin: "https://evil.example.test" })), { allow: false, reason: "ORIGIN_MISMATCH" });
    assert.deepEqual(authorizeBridge(p, req({ branchId: "b2" })), { allow: false, reason: "BRANCH_MISMATCH" });
    assert.deepEqual(authorizeBridge(p, req({ deviceKey: "d2" })), { allow: false, reason: "DEVICE_MISMATCH" });
    assert.deepEqual(authorizeBridge(p, req({ at: p.pairedAt + BRIDGE_PAIRING_TTL_MS + 1 })), { allow: false, reason: "PAIRING_EXPIRED" });
    assert.deepEqual(authorizeBridge({ ...p, scopes: ["*"] }, req({ scope: "*" })), { allow: false, reason: "SCOPE_NOT_ALLOWED" });
  });
});

describe("S06-R062/R063/R064/R066 reconnect, test print, connection check, diagnostics (simulated)", () => {
  it("R064 connection check reports the link state", () => { assert.deepEqual(checkConnection(new SimulatedLink("a")), { state: "connected" }); assert.deepEqual(checkConnection(new SimulatedLink("a", { connected: false })), { state: "disconnected" }); });
  it("R062 reconnect retries with backoff, stops at the limit, and does nothing when already connected", async () => {
    const delays: number[] = [];
    const sleep = async (ms: number) => { delays.push(ms); };
    const l = new SimulatedLink("a", { connected: false, connectFailures: 2 });
    assert.deepEqual(await reconnect(l, { maxAttempts: 3, baseDelayMs: 100, sleep }), { ok: true, attempts: 3 });
    assert.deepEqual(delays, [100, 200]);
    const dead = new SimulatedLink("b", { connected: false, connectFailures: 99 });
    assert.deepEqual(await reconnect(dead, { maxAttempts: 3, sleep: noSleep }), { ok: false, attempts: 3 });
    assert.equal(dead.connectCalls, 3);
    const up = new SimulatedLink("c");
    assert.deepEqual(await reconnect(up, { sleep: noSleep }), { ok: true, attempts: 0 });
    assert.equal(up.connectCalls, 0);
  });
  it("R063 test print sends the fixed test page and reports complete; on a dead link it reports NOT_SENT", async () => {
    const l = new SimulatedLink("a");
    const r = await testPrint(l);
    assert.equal(r.state, "COMPLETE"); assert.equal(l.written.join("\n"), TEST_PAGE.join("\n"));
    assert.equal((await testPrint(new SimulatedLink("b", { connected: false }))).state, "NOT_SENT");
  });
  it("R066 diagnostics carry ids and states only (no receipt content), with the evidence level", async () => {
    const l = new SimulatedLink("dev-9", { connected: false });
    const d = diagnostics(l, entry, "DISCONNECTED", new Date("2026-12-25T10:00:00Z"));
    assert.deepEqual(d, { deviceId: "dev-9", registryEntry: "sim-printer-usb-80", adapter: "sim-escpos-printer", evidence: "simulated", connection: "disconnected", lastError: "DISCONNECTED", checkedAt: "2026-12-25T10:00:00.000Z" });
  });
});

describe("S06-R067 safe fallback on device failure", () => {
  it("falls through the chain, records each attempt, keeps the receipt available", async () => {
    const doc = layoutReceipt({ title: "Shop", lines: [{ name: "Item", qty: 1, unitPrice: "5.00", lineTotal: "5.00" }], total: "5.00" }, 80);
    const r = await printWithFallback([{ name: "usb", link: new SimulatedLink("u", { connected: false }) }, { name: "os", link: new SimulatedLink("o") }], doc);
    assert.deepEqual(r, { ok: true, usedIndex: 1, usedName: "os", attempts: [{ name: "usb", state: "NOT_SENT" }, { name: "os", state: "COMPLETE" }], receiptStillAvailable: true });
  });
  it("when every output fails the result says so and the receipt is still available", async () => {
    const r = await printWithFallback([{ name: "usb", link: new SimulatedLink("u", { connected: false }) }], ["x"]);
    assert.equal(r.ok, false); assert.equal(r.receiptStillAvailable, true);
  });
});

describe("S06-R070 58/80 mm width, S06-R071 RTL receipts", () => {
  const doc: ReceiptDoc = {
    title: "Kiorly Pharmacy Branch With A Rather Long Name", total: "1234.50", footer: "Thank you for choosing us, come again soon",
    lines: [{ name: "Paracetamol 500 mg film coated tablets pack of twenty", qty: 2, unitPrice: "10.00", lineTotal: "20.00" }, { name: "Vitamin C", qty: 1, unitPrice: "1214.50", lineTotal: "1214.50" }],
  };
  const ar: ReceiptDoc = { title: "صيدلية كيورلي الفرع الرئيسي", total: "١٢٣٤٫٥٠", footer: "شكراً لزيارتكم", lines: [{ name: "باراسيتامول ٥٠٠ ملجم أقراص مغلفة بعبوة من عشرين قرصاً", qty: 2, unitPrice: "10.00", lineTotal: "20.00" }, { name: "فيتامين سي", qty: 1, unitPrice: "1214.50", lineTotal: "1214.50" }] };
  for (const w of [58, 80] as const) {
    it(`${w} mm: no line is wider than ${RECEIPT_COLUMNS[w]} columns, amounts stay whole, text wraps instead of clipping`, () => {
      const lines = layoutReceipt(doc, w);
      for (const l of lines) assert.ok(cellWidth(l) <= RECEIPT_COLUMNS[w], `${l} (${cellWidth(l)})`);
      assert.ok(lines.some((l) => l.endsWith("1214.50")) && lines.some((l) => l.endsWith("1234.50")));
      assert.ok(lines.join(" ").includes("twenty"), "long names wrap, they are not cut");
    });
    it(`${w} mm RTL: Arabic text right-aligned, amount at the left edge, digits unchanged, never wider than the paper`, () => {
      const lines = layoutReceipt(ar, w, true);
      for (const l of lines) assert.ok(cellWidth(l) <= RECEIPT_COLUMNS[w], `${l} (${cellWidth(l)})`);
      const item = lines.find((l) => l.startsWith("1214.50"))!;
      assert.ok(item.endsWith("فيتامين سي"), item);
      assert.ok(lines.some((l) => l.startsWith("20.00")) && lines.join(" ").includes("عشرين"));
      assert.ok(lines.find((l) => l.endsWith("شكراً لزيارتكم")) !== undefined);
    });
  }
  it("combining marks take no column (Arabic with harakat does not overflow)", () => {
    assert.equal(cellWidth("مُحَمَّد"), 4);
    const lines = layoutReceipt({ title: "مُحَمَّد".repeat(8), lines: [], total: "0.00" }, 58, true);
    for (const l of lines) assert.ok(cellWidth(l) <= 32);
  });
  it("layout is deterministic, so a reprint is byte-identical", () => assert.equal(contentHash(layoutReceipt(doc, 80)), contentHash(layoutReceipt(doc, 80))));
});

describe("S06-R072 unplug mid-print, S06-R051 reprint is a new print job, never a new charge", () => {
  const lines = layoutReceipt({ title: "Shop", lines: [{ name: "A", qty: 1, unitPrice: "1.00", lineTotal: "1.00" }, { name: "B", qty: 1, unitPrice: "2.00", lineTotal: "2.00" }], total: "3.00", footer: "bye" }, 58);
  it("an unplugged cable leaves INTERRUPTED with the progress; a reprint on a restored link completes with the same content and marks itself as a reprint", async () => {
    const link = new SimulatedLink("p", { unplugAfterWrites: 1 });
    const first = await printLines(link, lines, { chunkLines: 3 });
    assert.equal(first.state, "INTERRUPTED"); assert.equal(first.chunksSent, 1); assert.ok(first.chunksTotal > 1); assert.equal(first.error, "DISCONNECTED");
    assert.deepEqual(checkConnection(link), { state: "disconnected" });
    const back = new SimulatedLink("p");
    const again = await reprint(back, lines, first);
    assert.equal(again.state, "COMPLETE"); assert.equal(again.reprintOf, first.contentHash);
    assert.ok(back.written.join("\n").startsWith("*** REPRINT ***"));
    assert.ok(back.written.join("\n").includes(lines.join("\n")), "the reprint carries the full original content");
  });
});

describe("S06-R073 uncertain terminal response", () => {
  it("a silent terminal is UNCERTAIN, not paid and not declined; resolving asks the terminal about the SAME key and never charges twice", () => {
    const term = new SimulatedTerminal(["NO_RESPONSE"], "APPROVED");
    const a = term.charge("sale-1", "50.00");
    assert.equal(tenderFromAnswer(a.answer), "UNCERTAIN");
    assert.equal(resolveUncertain(term, "sale-1"), "PAID");
    term.charge("sale-1", "50.00");
    assert.equal(term.charges.size, 1, "a retry with the same key is the same charge");
  });
  it("a silent terminal that did not take the money resolves to DECLINED; an unknown key stays UNCERTAIN", () => {
    const term = new SimulatedTerminal(["NO_RESPONSE"], "DECLINED");
    term.charge("sale-2", "10.00");
    assert.equal(resolveUncertain(term, "sale-2"), "DECLINED");
    assert.equal(resolveUncertain(term, "never-sent"), "UNCERTAIN");
    assert.equal(tenderFromAnswer("APPROVED"), "PAID"); assert.equal(tenderFromAnswer("DECLINED"), "DECLINED");
  });
});

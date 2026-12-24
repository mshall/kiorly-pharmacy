import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  APPROVED_ADAPTERS, DEVICE_REGISTRY, DEVICE_REGISTRY_CONTRACT_VERSION, REGISTRY_DIMENSIONS, claimAllowed, compareVersions, evidenceLabel, matchDevice, validateRegistry,
  type DeviceRegistry, type DeviceRegistryEntry, type DeviceReport,
} from "./index";

const printer = DEVICE_REGISTRY.entries.find((e) => e.id === "sim-printer-usb-80")!;
const good: DeviceReport = { deviceClass: "receipt_printer", os: "Windows", osVersion: "11.0", vendor: "Simulated", model: "Thermal Printer S80", driver: "sim-escpos-driver", driverVersion: "1.4", sdk: "none", firmware: "2.5" };
const reg = (e: Partial<DeviceRegistryEntry>[]): DeviceRegistry => ({ contractVersion: DEVICE_REGISTRY_CONTRACT_VERSION, entries: e.map((x) => ({ ...printer, ...x })) });

describe("S06-R052 registry contract: versioned, validated, five dimensions", () => {
  it("the shipped registry is valid and carries the contract version", () => { assert.deepEqual(validateRegistry(DEVICE_REGISTRY), []); assert.equal(DEVICE_REGISTRY.contractVersion, "1.0.0"); });
  it("rejects a wrong contract version and duplicate ids", () => {
    assert.match(validateRegistry({ ...DEVICE_REGISTRY, contractVersion: "0.9.0" as never }).join(), /contractVersion/);
    assert.match(validateRegistry(reg([{ id: "a" }, { id: "a" }])).join(), /duplicate id/);
  });
  it("the five dimensions are exactly OS, model, driver, SDK, firmware", () => assert.deepEqual([...REGISTRY_DIMENSIONS], ["os", "model", "driver", "sdk", "firmware"]));
});

describe("S06-R053..R057 each dimension is required and each one decides a match", () => {
  it("R053 OS: name and minimum version are required; a wrong OS or version does not match", () => {
    assert.match(validateRegistry(reg([{ os: { name: "", versions: { min: "" } } }])).join(), /OS name/);
    assert.deepEqual(matchDevice({ ...good, os: "linux" }).failed, ["os"]);
    assert.deepEqual(matchDevice({ ...good, osVersion: "9.0" }).failed, ["os"]);
  });
  it("R054 model: vendor and name are required; another model is unknown, not guessed", () => {
    assert.match(validateRegistry(reg([{ model: { vendor: "", name: "" } }])).join(), /model vendor/);
    const m = matchDevice({ ...good, model: "Mystery Printer" });
    assert.equal(m.status, "unknown"); assert.deepEqual(m.failed, ["model"]);
  });
  it("R055 driver: name and version range are required and checked", () => {
    assert.match(validateRegistry(reg([{ driver: { name: "", versions: { min: "" } } }])).join(), /driver name/);
    assert.deepEqual(matchDevice({ ...good, driverVersion: "2.0" }).failed, ["driver"]);
    assert.deepEqual(matchDevice({ ...good, driver: "other" }).failed, ["driver"]);
  });
  it("R056 SDK: must be stated (\"none\" is a statement); a listed SDK needs its version in range", () => {
    assert.match(validateRegistry(reg([{ sdk: { name: "", versions: null } }])).join(), /sdk must be stated/);
    const t = { deviceClass: "card_terminal", os: "android", osVersion: "14", vendor: "Simulated", model: "Card Terminal T1", driver: "sim-terminal-link", driverVersion: "3.2", sdk: "sim-terminal-sdk", sdkVersion: "3.5", firmware: "5.1" } as const;
    assert.equal(matchDevice(t).status, "supported");
    assert.deepEqual(matchDevice({ ...t, sdkVersion: "2.0" }).failed, ["sdk"]);
    assert.deepEqual(matchDevice({ ...t, sdk: undefined, sdkVersion: undefined }).failed, ["sdk"]);
    assert.deepEqual(matchDevice({ ...good, sdk: "surprise-sdk" }).failed, ["sdk"], "an SDK the entry does not use is a mismatch");
  });
  it("R057 firmware: a minimum is required; below or above the range is unsupported", () => {
    assert.match(validateRegistry(reg([{ firmware: { min: "" } }])).join(), /firmware minimum/);
    assert.deepEqual(matchDevice({ ...good, firmware: "1.0" }).failed, ["firmware"]);
    assert.deepEqual(matchDevice({ ...good, firmware: "3.0" }).failed, ["firmware"]);
    assert.equal(matchDevice(good).status, "supported");
  });
  it("versions compare numerically, not as text", () => { assert.equal(compareVersions("1.10", "1.9"), 1); assert.equal(compareVersions("2", "2.0.0"), 0); });
});

describe("S06-R058 approved adapters only", () => {
  it("an entry naming an adapter outside the approved list is refused", () => assert.match(validateRegistry(reg([{ adapter: "vendor-blob" as never }])).join(), /not approved/));
  it("every shipped entry uses an approved adapter", () => { for (const e of DEVICE_REGISTRY.entries) assert.ok(APPROVED_ADAPTERS.includes(e.adapter), e.id); });
});

describe("S06-R069 simulated vs hardware-tested vs certified stay distinct", () => {
  it("every shipped entry is simulated and no shipped entry carries a hardware reference", () => {
    for (const e of DEVICE_REGISTRY.entries) { assert.equal(e.evidence.level, "simulated", e.id); assert.equal(e.evidence.reportRef, undefined); }
  });
  it("hardware_tested needs a report and a dated test; certified needs a certification reference; simulated may not carry either", () => {
    assert.match(validateRegistry(reg([{ evidence: { level: "hardware_tested" } }])).join(), /hardware_tested needs/);
    assert.deepEqual(validateRegistry(reg([{ evidence: { level: "hardware_tested", reportRef: "R-1", testedOn: "2026-12-01" } }])), []);
    assert.match(validateRegistry(reg([{ evidence: { level: "certified", reportRef: "R-1" } }])).join(), /certified needs/);
    assert.match(validateRegistry(reg([{ evidence: { level: "simulated", reportRef: "R-1" } }])).join(), /must not carry/);
  });
  it("wording follows the level: a simulated entry can never be called tested or certified", () => {
    assert.equal(claimAllowed("simulated", "hardware_tested"), false); assert.equal(claimAllowed("simulated", "certified"), false);
    assert.equal(claimAllowed("hardware_tested", "certified"), false); assert.equal(claimAllowed("certified", "hardware_tested"), true);
    assert.doesNotMatch(evidenceLabel("simulated"), /certified|hardware tested/i);
    assert.match(evidenceLabel("simulated", "ar"), /محاكاة/);
  });
});

describe("S06-R068 / R058 guard: no source file in this module assumes universal discovery or an unapproved adapter", () => {
  const src = readdirSync(__dirname).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  it("no navigator.* device enumeration, wildcard filters or 'all devices' shortcuts in the module sources", () => {
    for (const f of src) {
      const t = readFileSync(join(__dirname, f), "utf8");
      assert.doesNotMatch(t, /navigator\.(usb|bluetooth)\.(getDevices|requestDevice)/, f);
      assert.doesNotMatch(t, /acceptAllDevices|filters:\s*\[\s*\]/, f);
    }
  });
});

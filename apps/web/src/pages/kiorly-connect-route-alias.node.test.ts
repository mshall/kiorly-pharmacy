import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

describe("V4-P0-BRAND connect route aliases (pharmacy)", () => {
  it("dual-mounts /kiorly-connect and keeps /kiorex-connect", () => {
    const app = readFileSync(join(here, "../app/App.tsx"), "utf8");
    assert.match(app, /path="kiorly-connect"/);
    assert.match(app, /path="kiorly-connect\/steps"/);
    assert.match(app, /path="kiorex-connect"/);
    assert.match(app, /path="kiorex-connect\/steps"/);
  });
  it("UI links prefer /kiorly-connect while API wire stays /kiorex-connect", () => {
    const door = readFileSync(join(here, "KiorlyFrontDoor.tsx"), "utf8");
    assert.match(door, /const PAGE = "\/kiorly-connect"/);
    assert.match(door, /const API = "\/kiorex-connect"/);
    assert.doesNotMatch(door, /api(?:<[^>]+>)?\(`\$\{PAGE\}/);
    const wizard = readFileSync(join(here, "KiorlyConnect.tsx"), "utf8");
    assert.match(wizard, /api<Connect>\("\/kiorex-connect"\)/);
    assert.doesNotMatch(wizard, /\/kiorly-connect/);
    const layout = readFileSync(join(here, "../components/Layout.tsx"), "utf8");
    assert.match(layout, /to: "\/kiorly-connect"/);
    const growth = readFileSync(join(here, "../features/growth/GrowthPage.tsx"), "utf8");
    assert.match(growth, /to="\/kiorly-connect"/);
  });
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

describe("V4-P0-BRAND connect route aliases (pharmacy)", () => {
  it("mounts /kiorly-connect and its steps page", () => {
    const app = readFileSync(join(here, "../app/App.tsx"), "utf8");
    assert.match(app, /path="kiorly-connect"/);
    assert.match(app, /path="kiorly-connect\/steps"/);
  });
  it("UI links use /kiorly-connect and the API wire is /kiorly-connect", () => {
    const door = readFileSync(join(here, "KiorlyFrontDoor.tsx"), "utf8");
    assert.match(door, /const PAGE = "\/kiorly-connect"/);
    assert.match(door, /const API = "\/kiorly-connect"/);
    assert.doesNotMatch(door, /api(?:<[^>]+>)?\(`\$\{PAGE\}/);
    const wizard = readFileSync(join(here, "KiorlyConnect.tsx"), "utf8");
    assert.match(wizard, /api<Connect>\("\/kiorly-connect"\)/);
    const layout = readFileSync(join(here, "../components/Layout.tsx"), "utf8");
    assert.match(layout, /to: "\/kiorly-connect"/);
    const growth = readFileSync(join(here, "../features/growth/GrowthPage.tsx"), "utf8");
    assert.match(growth, /to="\/kiorly-connect"/);
  });
});

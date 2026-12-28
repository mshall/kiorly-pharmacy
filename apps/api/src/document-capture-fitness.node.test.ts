/**
 * Architecture fitness (W359 / DC-11, adopted by W583-D2 / Q-219): no NEW document camera, scanner, picker or canvas image encoder
 * outside the shared Document Capture SDK (@kiorly/document-capture). The engine is the canonical Clinic file
 * `scripts/ci/document-capture-fitness.mjs`, copied byte for byte and pinned by SHA-256 below, so drift is a red test,
 * not a silent fork. Rule, allowlist and adoption/update procedure: Clinic `_docs/document-capture/FITNESS_RULE.md`.
 * Runs on the real tree inside the existing `npm run test:unit -w api` (part of `npm test`; no new required-check name).
 * The real-tree run uses today's date, so a MIGRATE_TO_SDK row past its expiry turns this suite red until the screen moves.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const root = resolve(__dirname, "..", "..", "..");
const script = join(root, "scripts", "ci", "document-capture-fitness.mjs");
const configFile = join(root, "scripts", "ci", "document-capture-fitness.config.json");
const allowlistFile = join(root, "scripts", "ci", "document-capture-allowlist.json");
/** SHA-256 of Clinic origin/main `scripts/ci/document-capture-fitness.mjs` (canonical copy c443becf...9ac7b). */
const ENGINE_SHA256 = "c443becfe6945a8c6856a31e36d4facc88fe32a838a1a5a03cdf0b5a0989ac7b";
/** Coordinator decision 20261226T1005Z: one programme date for every MIGRATE_TO_SDK row. Rows may leave early, never move later. */
const PROGRAMME_EXPIRY = "2027-06-30";
/** MIGRATE_TO_SDK rows at adoption (inventory PH-01, PH-02). Shrink-only: a migrated screen deletes its id here and its row. */
const ADOPTED_MIGRATE_IDS = ["PH-01", "PH-02"];
const TODAY = "2026-12-28";

type Entry = { id: string; file: string; signals: Record<string, number>; class: string; owner: string; expiry: string | null; expiryRef: string };
const run = (args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
const allow = JSON.parse(readFileSync(allowlistFile, "utf8")) as { entries: Entry[] };
const migrate = allow.entries.filter((e) => e.class === "MIGRATE_TO_SDK");

describe("document capture fitness rule", () => {
  it("vendored engine is identical to the canonical Clinic copy (pinned SHA-256)", () => {
    assert.equal(createHash("sha256").update(readFileSync(script)).digest("hex"), ENGINE_SHA256);
  });

  it("the real tree has no unauthorised capture implementation, stale or expired allowlist entry", () => {
    const r = run(["--repo", root]);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /document-capture-fitness: \d+ files scanned, 4 allowlist entries/);
    assert.ok(r.stdout.includes("document-capture-fitness: ok"));
  });

  it("allowlist rows carry an owner and a reason, with exact files and no wildcards", () => {
    assert.ok(allow.entries.length > 0);
    for (const e of allow.entries) {
      assert.equal(typeof e.owner, "string");
      assert.ok(e.owner.length > 0);
      assert.ok(typeof e.expiryRef === "string" && e.expiryRef.length > 0);
      assert.doesNotMatch(String(e.file), /[*?{}[\]]/);
    }
  });

  it("MIGRATE_TO_SDK rows only shrink and never move past the programme expiry", () => {
    for (const e of migrate) {
      assert.ok(ADOPTED_MIGRATE_IDS.includes(e.id), `${e.id} is not an adopted MIGRATE_TO_SDK row`);
      assert.match(String(e.expiry), /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(String(e.expiry) <= PROGRAMME_EXPIRY, `${e.id} expiry ${e.expiry} is later than ${PROGRAMME_EXPIRY}`);
      assert.match(e.expiryRef, /^tracker PH-0[12] \(DC-10\)/);
    }
  });

  describe("mutation proofs on a scratch tree (real config and real allowlist)", () => {
    let dir = "";
    const config = JSON.parse(readFileSync(configFile, "utf8")) as { roots: string[] };
    const go = (today = TODAY) => run(["--repo", dir, "--today", today]);
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "dcfit-ph-"));
      for (const r of config.roots) mkdirSync(join(dir, r), { recursive: true });
      for (const e of allow.entries) {
        mkdirSync(join(dir, dirname(e.file)), { recursive: true });
        cpSync(join(root, e.file), join(dir, e.file));
      }
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("scratch copy of the scanned files with the real allowlist passes", () => {
      const r = go();
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.ok(r.stdout.includes("document-capture-fitness: ok"));
    });

    it("still passes on the expiry date itself", () => {
      const r = go(PROGRAMME_EXPIRY);
      assert.equal(r.status, 0, r.stdout + r.stderr);
    });

    it("fails loudly on every MIGRATE_TO_SDK row the day after its expiry", () => {
      const r = go("2027-07-01");
      assert.equal(r.status, 1);
      assert.ok(migrate.length > 0);
      for (const e of migrate) assert.ok(r.stderr.includes(`EXPIRED allowlist entry ${e.id}: ${e.file} was due to move to the SDK by ${e.expiry}`), r.stderr);
      assert.equal(r.stderr.match(/EXPIRED allowlist entry/g)?.length, migrate.length);
    });

    it('fails on a type="file" input added in a new file with the documented message', () => {
      const rel = "apps/web/src/pages/new-capture.tsx";
      mkdirSync(join(dir, dirname(rel)), { recursive: true });
      writeFileSync(join(dir, rel), 'export const NewCapture = () => <input type="file" accept="application/pdf" />;\n');
      const r = go();
      assert.equal(r.status, 1);
      assert.match(r.stderr, /NEW unauthorised document capture implementation: apps\/web\/src\/pages\/new-capture\.tsx \(FILE_INPUT x1, line 1\)/);
    });

    it("fails when a counted site is deleted without lowering its allowlist row", () => {
      const rel = "apps/web/src/pages/RxQueue.tsx";
      const before = readFileSync(join(dir, rel), "utf8");
      const after = before.replace('type="file"', 'type="text"');
      assert.notEqual(after, before, "the counted input must exist for this proof");
      writeFileSync(join(dir, rel), after);
      const r = go();
      assert.equal(r.status, 1);
      assert.match(r.stderr, /stale allowlist entry PH-01: apps\/web\/src\/pages\/RxQueue\.tsx has no capture sites any more, delete the entry \(ratchet\)/);
    });

    it("fails when a new capture site is added to an allowlisted file", () => {
      const rel = "apps/web/src/features/catalogue-maintenance/ImportCatalogueWizard.tsx";
      writeFileSync(join(dir, rel), `${readFileSync(join(dir, rel), "utf8")}\nconst extra = <input type="file" accept="application/pdf" />;\n`);
      const r = go();
      assert.equal(r.status, 1);
      assert.match(r.stderr, /NEW capture site in allowlisted file apps\/web\/src\/features\/catalogue-maintenance\/ImportCatalogueWizard\.tsx: FILE_INPUT 2 found, 1 allowed \(entry PH-04a, line 100,\d+\)\./);
    });
  });
});

// node --test scripts/ci/deploy-gate.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decide, isProperAncestor, parseBaselineSha, runGate } from "./deploy-gate.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "deploy-gate.mjs");
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);

async function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "pharmacy-deploy-gate-test-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function gitInit(dir) {
  const g = (args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  g(["init", "-q", "-b", "main"]);
  g(["config", "user.name", "test"]);
  g(["config", "user.email", "test@example.invalid"]);
  const commit = (name) => {
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", name], { cwd: dir });
    return g(["rev-parse", "HEAD"]);
  };
  const c1 = commit("c1");
  const c2 = commit("c2");
  const c3 = commit("c3");
  g(["checkout", "-q", "-b", "side", c1]);
  const side = commit("side");
  g(["checkout", "-q", "main"]);
  return { c1, c2, c3, side };
}

function yamlJobBlocks(yaml) {
  const idx = yaml.indexOf("\njobs:\n");
  assert.ok(idx >= 0, "workflow has jobs block");
  const section = yaml.slice(idx + 7);
  const parts = section.split(/\n(?= {2}[A-Za-z0-9_-]+:\n)/);
  const map = new Map();
  for (const p of parts) {
    const m = /^ {2}([A-Za-z0-9_-]+):\n/.exec(p);
    if (m) map.set(m[1], p);
  }
  return map;
}

test("decide: manual dispatch always proceeds even when ref equals deployed or ancestor", () => {
  assert.equal(decide({ event: "workflow_dispatch", ref: SHA_A, deployed: SHA_A, refIsAncestorOfDeployed: true }).proceed, true);
});

test("decide: missing or unparsable deployed sha fails open to proceed", () => {
  for (const deployed of [undefined, null, "", "abc1234", "z".repeat(40), `${SHA_A} extra`]) {
    assert.equal(decide({ event: "workflow_run", ref: SHA_B, deployed }).proceed, true, String(deployed));
  }
});

test("decide: ref equal to deployed skips (case-insensitive)", () => {
  assert.equal(decide({ event: "workflow_run", ref: SHA_A, deployed: SHA_A }).proceed, false);
  assert.equal(decide({ event: "workflow_run", ref: SHA_A.toUpperCase(), deployed: SHA_A }).proceed, false);
});

test("decide: proper ancestor skips, non-ancestor proceeds", () => {
  assert.equal(decide({ event: "workflow_run", ref: SHA_A, deployed: SHA_B, refIsAncestorOfDeployed: true }).proceed, false);
  assert.equal(decide({ event: "workflow_run", ref: SHA_B, deployed: SHA_A, refIsAncestorOfDeployed: false }).proceed, true);
  assert.equal(decide({ event: "workflow_run", ref: SHA_B, deployed: SHA_A }).proceed, true);
});

test("decide: missing or unparsable ref sha fails open to proceed", () => {
  for (const ref of [undefined, null, "", "1234567", "g".repeat(40)]) {
    assert.equal(decide({ event: "workflow_run", ref, deployed: SHA_A }).proceed, true, String(ref));
  }
});

test("isProperAncestor: linear ancestry, self excluded, unrelated branch and unknown sha false", async () => {
  await withTempDir((dir) => {
    const { c1, c2, c3, side } = gitInit(dir);
    assert.equal(isProperAncestor(c1, c3, { cwd: dir }), true);
    assert.equal(isProperAncestor(c2, c3, { cwd: dir }), true);
    assert.equal(isProperAncestor(c3, c2, { cwd: dir }), false);
    assert.equal(isProperAncestor(c3, c3, { cwd: dir }), false);
    assert.equal(isProperAncestor(side, c3, { cwd: dir }), false);
    assert.equal(isProperAncestor(SHA_C, c3, { cwd: dir }), false);
    assert.equal(isProperAncestor("not-a-sha", c3, { cwd: dir }), false);
  });
});

test("parseBaselineSha: strict sha=<40 hex> single value parsing", () => {
  assert.equal(parseBaselineSha(`sha=${SHA_A.toUpperCase()}\n`), SHA_A);
  assert.equal(parseBaselineSha("sha=\n"), null);
  assert.equal(parseBaselineSha(""), null);
  assert.equal(parseBaselineSha(`sha=${SHA_A}\nsha=${SHA_B}\n`), null);
  assert.equal(parseBaselineSha(`prefix sha=${SHA_A}`), null);
  assert.equal(parseBaselineSha(`sha=${SHA_A} extra`), null);
});

test("runGate: manual dispatch short-circuits without calling baseline resolver and writes GITHUB_OUTPUT", async () => {
  await withTempDir(async (dir) => {
    const outFile = join(dir, "out");
    let called = 0;
    const r = await runGate({
      env: { EVENT_NAME: "workflow_dispatch", REF_SHA: SHA_A, REPO: "mshall/kiorly-pharmacy", GITHUB_OUTPUT: outFile },
      cwd: dir,
      execBaseline: () => {
        called += 1;
        throw new Error("must not be called on manual dispatch");
      },
    });
    assert.equal(called, 0);
    assert.equal(r.proceed, true);
    assert.equal(readFileSync(outFile, "utf8"), "proceed=true\n");
  });
});

test("runGate: equal sha and ancestor sha from resolver skip using real git ancestry", async () => {
  await withTempDir(async (dir) => {
    const { c1, c3 } = gitInit(dir);
    const outEq = join(dir, "eq");
    const rEq = await runGate({
      env: { EVENT_NAME: "workflow_run", REF_SHA: c3, REPO: "mshall/kiorly-pharmacy", GITHUB_OUTPUT: outEq },
      cwd: dir,
      execBaseline: () => `sha=${c3}\n`,
    });
    assert.equal(rEq.proceed, false);
    assert.equal(readFileSync(outEq, "utf8"), "proceed=false\n");

    let seenRepo = null;
    const outAnc = join(dir, "anc");
    const rAnc = await runGate({
      env: { EVENT_NAME: "workflow_run", REF_SHA: c1, REPO: "mshall/kiorly-pharmacy", GITHUB_OUTPUT: outAnc },
      cwd: dir,
      execBaseline: (env) => {
        seenRepo = env.GITHUB_REPOSITORY;
        return `sha=${c3}\n`;
      },
    });
    assert.equal(seenRepo, "mshall/kiorly-pharmacy");
    assert.equal(rAnc.proceed, false);
    assert.equal(readFileSync(outAnc, "utf8"), "proceed=false\n");
  });
});

test("runGate: every baseline or state doubt fails open to proceed and never throws", async () => {
  for (const baseline of [
    () => { throw new Error("gh api failed"); },
    () => "sha=\n",
    () => "garbage\n",
    async () => { throw new Error("async failure"); },
  ]) {
    const r = await runGate({
      env: { EVENT_NAME: "workflow_run", REF_SHA: SHA_A, REPO: "mshall/kiorly-pharmacy" },
      execBaseline: baseline,
    });
    assert.equal(r.proceed, true);
  }
  const rBadRef = await runGate({
    env: { EVENT_NAME: "workflow_run", REF_SHA: "bad", REPO: "mshall/kiorly-pharmacy" },
    execBaseline: () => `sha=${SHA_A}\n`,
  });
  assert.equal(rBadRef.proceed, true);
});

test("runGate: real default resolver script fails open offline when repository unset and exits 0 via CLI", async () => {
  await withTempDir((dir) => {
    const outFile = join(dir, "cli-out");
    const res = spawnSync(process.execPath, [SCRIPT], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        EVENT_NAME: "workflow_run",
        REF_SHA: SHA_A,
        REPO: "",
        GITHUB_REPOSITORY: "",
        GITHUB_OUTPUT: outFile,
      },
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(readFileSync(outFile, "utf8"), "proceed=true\n");
  });
});

test("workflow wiring: gate job least privilege, build-push gated on changes and gate, release and launch guard unchanged", () => {
  const yaml = readFileSync(fileURLToPath(new URL("../../.github/workflows/deploy-kx-test.yml", import.meta.url)), "utf8");
  const jobs = yamlJobBlocks(yaml);
  for (const name of ["changes", "gate", "build-push", "release"]) assert.ok(jobs.has(name), `missing job ${name}`);

  assert.match(yaml, /group: deploy-kx-test-pharmacy\n {2}cancel-in-progress: false/);

  const gate = jobs.get("gate");
  assert.match(gate, /runs-on: ubuntu-latest/);
  assert.match(gate, /timeout-minutes: \d+/);
  assert.match(gate, /permissions:\n {6}contents: read\n {6}actions: read/);
  assert.doesNotMatch(gate, /id-token|secrets\.|AWS_|deploy-paths-gate/);
  assert.match(gate, /fetch-depth: 0/);
  assert.match(gate, /proceed: \$\{\{ steps\.g\.outputs\.proceed \}\}/);
  assert.match(gate, /node scripts\/ci\/deploy-gate\.mjs/);
  const gateSteps = gate.split(/\n {6}- /).slice(1);
  assert.ok(gateSteps.length >= 2, "gate has checkout and script steps");
  for (const st of gateSteps.slice(0, 2)) {
    assert.match(st, /if: github\.event_name != 'workflow_dispatch'/, "gate work steps skip on manual dispatch so rollback never depends on checkout or gate script");
  }

  const build = jobs.get("build-push");
  const needsLine = /^ {4}needs: .+$/m.exec(build)?.[0] ?? "";
  assert.ok(needsLine.includes("changes") && needsLine.includes("gate"), `build-push needs must include changes and gate, got ${needsLine}`);
  assert.doesNotMatch(build, /needs\.changes\.result == 'success'/, 'per coordinator RULING 0829Z item 1, build-push must not require changes.result success (failed/timed-out changes deploys as on main)');
  assert.match(build, /needs\.changes\.outputs\.deploy != 'false'/);
  assert.match(build, /needs\.gate\.outputs\.proceed != 'false'/);
  assert.doesNotMatch(build, /needs\.gate\.outputs\.proceed == 'true'/, "gate output must fail open (empty/missing output proceeds), never == 'true'");
  assert.match(build, /node scripts\/launch-block\/launch-guard\.mjs --target kx-test:pharmacy/);

  const changes = jobs.get("changes");
  assert.match(changes, /resolve-last-deployed-sha\.sh/);
  assert.match(changes, /deploy-paths-gate\.mjs --rev "\$HEAD_SHA" --from-rev "\$FROM_SHA"/);

  const rel = jobs.get("release");
  assert.match(rel, /needs: \[changes, build-push\]/);
  assert.match(rel, /needs\.build-push\.result == 'success'/);

  const ciYml = readFileSync(fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url)), "utf8");
  assert.match(ciYml, /node --test scripts\/ci\/deploy-gate\.test\.mjs/);
  assert.match(ciYml, /name: ci-required\n {4}if: always\(\)\n {4}needs: \[changes, ci, web-bundle, web-e2e\]/);
});

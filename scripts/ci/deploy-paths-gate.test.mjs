// node --test scripts/ci/deploy-paths-gate.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyCommit, classifyPaths, gate, main } from "./deploy-paths-gate.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "deploy-paths-gate.mjs");
const deploys = (files) => classifyPaths(files).deploy;

test("runtime source change deploys", () => {
  assert.equal(deploys(["apps/api/src/modules/pos/pos.service.ts"]), true);
  assert.equal(deploys(["apps/web/src/pages/Dashboard.tsx"]), true);
  assert.equal(deploys(["packages/ui/src/Button.tsx"]), true);
});

test("docs-only change skips", () => {
  const r = classifyPaths(["README.md", "AGENTS.md", "Docs/DEPLOYMENT.md", "Docs/openapi.json", "Docs/assets/shots/pos.png"]);
  assert.equal(r.deploy, false);
  assert.match(r.reason, /docs|test/i);
});

test("test-only change skips", () => {
  assert.equal(
    deploys([
      "apps/api/test/outbox-order.e2e-spec.ts",
      "apps/api/test/fixtures/e24-price-parity.golden.json",
      "apps/api/src/modules/pos/pos.service.spec.ts",
      "apps/web/src/lib/guides.node.test.ts",
      "apps/web/e2e/a11y-rtl.spec.ts",
      "apps/web/e2e/a11y-wcag22-lib.ts",
      "packages/ui/src/Button.test.tsx",
      "packages/ui/src/__tests__/helpers.ts",
    ]),
    false,
  );
});

test("mixed docs/test and runtime change deploys", () => {
  const r = classifyPaths(["Docs/GROWTH.md", "apps/api/test/a.e2e-spec.ts", "apps/api/src/main.ts"]);
  assert.equal(r.deploy, true);
  assert.match(r.reason, /apps\/api\/src\/main\.ts/);
});

test("empty or blank file list deploys (fail open)", () => {
  assert.equal(deploys([]), true);
  assert.equal(deploys(["", "   "]), true);
  assert.equal(deploys(undefined), true);
  assert.equal(deploys("README.md"), true);
});

test("unknown paths deploy", () => {
  for (const p of [".cursor/rules/kiorly.mdc", "tools/thing.mjs", "platform/x.json", "apps/web/src/notes.md", "./README.md", '"Docs/\\303\\251.md"']) {
    assert.equal(deploys([p]), true, p);
  }
});

test("workflow, build, dependency and infra changes deploy", () => {
  for (const p of [
    ".github/workflows/deploy-kx-test.yml",
    ".github/workflows/ci.yml",
    ".github/workflows/README.md",
    "apps/api/Dockerfile",
    ".dockerignore",
    "package.json",
    "package-lock.json",
    "apps/web/package.json",
    "vendor/kiorly-contracts-1.0.0.tgz",
    "infra/tofu/README.md",
    "infra/lambda/demo-seed/run.test.mjs",
    "scripts/ci/deploy-paths-gate.mjs",
    "scripts/ci/deploy-paths-gate.test.mjs",
    ".nvmrc",
    "apps/api/prisma/schema.prisma",
  ]) {
    assert.equal(deploys(["README.md", p]), true, p);
  }
});

test("bundled guide articles deploy (the web Help page imports them)", () => {
  assert.equal(deploys(["Docs/guides/pharmacy/articles/en/dispense.md"]), true);
  assert.equal(deploys(["Docs/guides/pharmacy/compiled/x.json"]), true);
});

test("source fixtures and traversal-shaped paths deploy", () => {
  assert.equal(deploys(["apps/api/src/modules/growth/fixtures/a.json"]), true);
  assert.equal(deploys(["Docs/../apps/api/src/main.ts"]), true);
  assert.equal(deploys(["apps/api/test/../src/main.ts"]), true);
  assert.equal(deploys(["/Docs/a.md"]), true);
  assert.equal(deploys(["Docs\\a.md"]), true);
});

test("only GitHub squash or PR-merge commits are eligible to skip", () => {
  const gh = "noreply@github.com";
  assert.equal(classifyCommit({ parents: 1, committerEmail: gh, subject: "test(pharmacy): W256 outbox order assertions (#124)" }).eligible, true);
  assert.equal(classifyCommit({ parents: 2, committerEmail: gh, subject: "Merge pull request #119 from mshall/deepseek/period-u7" }).eligible, true);
  assert.equal(classifyCommit({ parents: 1, committerEmail: "dev@example.com", subject: "docs: x (#5)" }).eligible, false);
  assert.equal(classifyCommit({ parents: 1, committerEmail: gh, subject: "Update README.md" }).eligible, false);
  assert.equal(classifyCommit({ parents: 2, committerEmail: gh, subject: "Merge branch 'main' into x" }).eligible, false);
  assert.equal(classifyCommit({ parents: 0, committerEmail: gh, subject: "x (#1)" }).eligible, false);
  assert.equal(classifyCommit({ parents: 3, committerEmail: gh, subject: "Merge pull request #2 from a/b" }).eligible, false);
  assert.equal(classifyCommit({}).eligible, false);
});

function tempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "deploy-gate-"));
  const env = { ...process.env, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@example.com" };
  const git = (args, extraEnv = {}) => execFileSync("git", args, { cwd: dir, env: { ...env, ...extraEnv }, encoding: "utf8" }).trim();
  const write = (p, s = "x\n") => {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), s);
  };
  git(["init", "-q", "-b", "main"]);
  git(["config", "commit.gpgsign", "false"]);
  write("apps/api/src/main.ts", "export {};\n");
  write("README.md", "# r\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "init"]);
  const commit = (subject, email = "noreply@github.com") => {
    git(["add", "-A"]);
    git(["commit", "-q", "--allow-empty", "-m", subject], { GIT_COMMITTER_EMAIL: email });
    return git(["rev-parse", "HEAD"]);
  };
  return { dir, git, write, commit, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("gate on a squash-shaped commit: docs-only skips, runtime deploys", () => {
  const r = tempRepo();
  try {
    r.write("Docs/GUIDE.md");
    r.write("apps/api/test/a.e2e-spec.ts");
    const docs = r.commit("docs: guide (#10)");
    assert.equal(gate({ cwd: r.dir, rev: docs, triggerEvent: "push" }).deploy, false);
    r.write("apps/api/src/main.ts", "export const x = 1;\n");
    const code = r.commit("feat: x (#11)");
    assert.equal(gate({ cwd: r.dir, rev: code, triggerEvent: "push" }).deploy, true);
  } finally {
    r.cleanup();
  }
});

test("gate fails open: direct push, non-push trigger, root commit, bad rev, not a repo", () => {
  const r = tempRepo();
  try {
    const root = r.git(["rev-parse", "HEAD"]);
    r.write("Docs/A.md");
    const direct = r.commit("docs: a (#12)", "dev@example.com");
    assert.equal(gate({ cwd: r.dir, rev: direct, triggerEvent: "push" }).deploy, true);
    r.write("Docs/B.md");
    const squash = r.commit("docs: b (#13)");
    assert.equal(gate({ cwd: r.dir, rev: squash, triggerEvent: "push" }).deploy, false);
    assert.equal(gate({ cwd: r.dir, rev: squash, triggerEvent: "workflow_dispatch" }).deploy, true);
    assert.equal(gate({ cwd: r.dir, rev: squash }).deploy, true);
    assert.equal(gate({ cwd: r.dir, rev: root, triggerEvent: "push" }).deploy, true);
    assert.equal(gate({ cwd: r.dir, rev: "deadbeef", triggerEvent: "push" }).deploy, true);
    assert.equal(gate({ cwd: tmpdir(), rev: squash, triggerEvent: "push" }).deploy, true);
  } finally {
    r.cleanup();
  }
});

test("gate sees both sides of a rename (source moved under Docs deploys)", () => {
  const r = tempRepo();
  try {
    mkdirSync(join(r.dir, "Docs"));
    r.git(["mv", "apps/api/src/main.ts", "Docs/main.ts"]);
    const sha = r.commit("chore: move (#14)");
    const res = gate({ cwd: r.dir, rev: sha, triggerEvent: "push" });
    assert.equal(res.deploy, true);
    assert.ok(res.files.includes("apps/api/src/main.ts"));
  } finally {
    r.cleanup();
  }
});

test("gate on a GitHub PR merge commit uses conservative per-commit union (over-deploys rather than drops code)", () => {
  const r = tempRepo();
  try {
    r.git(["checkout", "-q", "-b", "feature"]);
    r.write("Docs/C.md");
    r.commit("docs: c", "a@example.com");
    r.git(["checkout", "-q", "main"]);
    r.write("apps/api/src/main.ts", "export const y = 2;\n");
    r.commit("feat: y (#15)");
    r.git(["merge", "-q", "--no-ff", "feature", "-m", "Merge pull request #16 from mshall/feature"], { GIT_COMMITTER_EMAIL: "noreply@github.com" });
    const merge = r.git(["rev-parse", "HEAD"]);
    const res = gate({ cwd: r.dir, rev: merge, triggerEvent: "push" });
    // git log -m diffs a merge against every parent, so main's feature y touched in parent2 is also listed: over-deploys, never skips.
    assert.equal(res.deploy, true);
    assert.ok(res.files.includes("Docs/C.md"));
  } finally {
    r.cleanup();
  }
});

test("docs-only PR merge with unchanged main paths still skips cleanly under per-commit union", () => {
  const r = tempRepo();
  try {
    r.git(["checkout", "-q", "-b", "docs-branch"]);
    r.write("Docs/OnlyDocs.md", "only docs\n");
    r.write("README.md", "# r docs\n");
    r.commit("docs: guide update", "a@example.com");
    r.git(["checkout", "-q", "main"]);
    r.git(["merge", "-q", "--no-ff", "docs-branch", "-m", "Merge pull request #17 from mshall/docs-branch"], { GIT_COMMITTER_EMAIL: "noreply@github.com" });
    const merge = r.git(["rev-parse", "HEAD"]);
    const res = gate({ cwd: r.dir, rev: merge, triggerEvent: "push" });
    assert.ok(res.files.includes("Docs/OnlyDocs.md"));
    assert.ok(res.files.every((f) => f.startsWith("Docs/") || f === "README.md"));
    assert.equal(res.deploy, false);
  } finally {
    r.cleanup();
  }
});

test("main writes GitHub outputs and never throws", () => {
  const dir = mkdtempSync(join(tmpdir(), "deploy-gate-out-"));
  try {
    const out = join(dir, "out");
    const list = join(dir, "files");
    writeFileSync(out, "");
    writeFileSync(list, "README.md\nDocs/X.md\n");
    const r = main(["--files-from", list, "--github-output"], { GITHUB_OUTPUT: out });
    assert.equal(r.deploy, false);
    assert.match(readFileSync(out, "utf8"), /^deploy=false\nreason=[^\n]+\n$/);

    writeFileSync(out, "");
    const bad = main(["--files-from", join(dir, "missing"), "--github-output"], { GITHUB_OUTPUT: out });
    assert.equal(bad.deploy, true);
    assert.match(readFileSync(out, "utf8"), /^deploy=true\n/);

    assert.equal(main(["--bogus"], {}).deploy, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI exits 0 and prints the decision", () => {
  const p = spawnSync(process.execPath, [SCRIPT, "--files-from", "-"], { input: "apps/api/src/main.ts\n", encoding: "utf8" });
  assert.equal(p.status, 0);
  assert.equal(JSON.parse(p.stdout).deploy, true);
  const q = spawnSync(process.execPath, [SCRIPT, "--files-from", "-"], { input: "Docs/A.md\n", encoding: "utf8" });
  assert.equal(q.status, 0);
  assert.equal(JSON.parse(q.stdout).deploy, false);
});

test("fromRev range covers an undeployed intermediate code merge (A/B/C superseded pending run sequence)", () => {
  const r = tempRepo();
  try {
    const base = r.commit("docs: base deployed (#20)");
    r.write("apps/api/src/feature-b.ts", "export const b = 1;\n");
    const bSha = r.commit("feat: code b (#21)");
    r.write("Docs/C.md", "docs c\n");
    const cSha = r.commit("docs: docs c (#22)");
    assert.notEqual(bSha, base);
    // Without the last-deployed range the docs-only tip alone would wrongly skip (the bug).
    assert.equal(gate({ cwd: r.dir, rev: cSha, triggerEvent: "push" }).deploy, false);
    const ranged = gate({ cwd: r.dir, rev: cSha, fromRev: base, triggerEvent: "push" });
    assert.equal(ranged.deploy, true);
    assert.ok(ranged.files.includes("apps/api/src/feature-b.ts"));
    assert.ok(ranged.files.includes("Docs/C.md"));

    // Pure docs range since last deployed still skips via gate and via CLI --from-rev.
    r.write("Docs/D.md", "docs d\n");
    const dSha = r.commit("docs: docs d (#23)");
    assert.equal(gate({ cwd: r.dir, rev: dSha, fromRev: cSha, triggerEvent: "push" }).deploy, false);
    const cli = spawnSync(process.execPath, [SCRIPT, "--rev", dSha, "--from-rev", cSha, "--trigger-event", "push"], { cwd: r.dir, encoding: "utf8" });
    assert.equal(cli.status, 0);
    assert.equal(JSON.parse(cli.stdout).deploy, false);
  } finally {
    r.cleanup();
  }
});

test("IR 1300Z applied-then-reverted code with revert note does NOT cancel out to docs-only (union of commit paths deploys)", () => {
  const r = tempRepo();
  try {
    const oSha = r.git(["rev-parse", "HEAD"]); // O: released baseline
    r.write("apps/api/src/main.ts", "export const riskyA = 1;\n");
    const aSha = r.commit("fix: risky code A (#40)"); // A: applied to kx-test (build-push pushed, even if release later failed)
    r.write("apps/api/src/main.ts", "export {};\n"); // revert A back to exact O content
    r.write("Docs/revert-note.md", "revert note\n"); // revert PR also carries a docs note
    const rSha = r.commit("revert: risky code A (#41)");
    assert.ok(aSha !== oSha && rSha !== aSha);

    // Net tree diff O..R contains only the docs note — the old net-diff behaviour wrongly returned deploy=false.
    const netFiles = r.git(["diff", "--no-renames", "--name-only", oSha, rSha]).split("\n").filter(Boolean);
    assert.deepEqual(netFiles, ["Docs/revert-note.md"]);

    const res = gate({ cwd: r.dir, rev: rSha, fromRev: oSha, triggerEvent: "push" });
    assert.equal(res.deploy, true);
    assert.ok(res.files.includes("apps/api/src/main.ts"));
    assert.ok(res.files.includes("Docs/revert-note.md"));
  } finally {
    r.cleanup();
  }
});

test("fromRev bad, missing, non-ancestor or equal to rev fails open to deploy", () => {
  const r = tempRepo();
  try {
    r.write("Docs/A.md", "a\n");
    const aSha = r.commit("docs: a (#24)");
    r.write("Docs/B.md", "b\n");
    const bSha = r.commit("docs: b (#25)");
    assert.equal(gate({ cwd: r.dir, rev: bSha, fromRev: "not-a-sha", triggerEvent: "push" }).deploy, true);
    assert.equal(gate({ cwd: r.dir, rev: bSha, fromRev: "0".repeat(40), triggerEvent: "push" }).deploy, true);
    assert.equal(gate({ cwd: r.dir, rev: aSha, fromRev: bSha, triggerEvent: "push" }).deploy, true); // descendant, not ancestor
    assert.equal(gate({ cwd: r.dir, rev: aSha, fromRev: aSha, triggerEvent: "push" }).deploy, true); // empty range -> fail open
    // shallow clone missing fromRev object -> fail open
    const shallowDir = mkdtempSync(join(tmpdir(), "deploy-gate-shallow-"));
    try {
      rmSync(shallowDir, { recursive: true, force: true });
      execFileSync("git", ["clone", "-q", "--depth", "1", `file://${r.dir}`, shallowDir], { encoding: "utf8" });
      const shallowHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: shallowDir, encoding: "utf8" }).trim();
      assert.equal(gate({ cwd: shallowDir, rev: shallowHead, fromRev: aSha, triggerEvent: "push" }).deploy, true);
    } finally {
      rmSync(shallowDir, { recursive: true, force: true });
    }
  } finally {
    r.cleanup();
  }
});

const RESOLVER = join(dirname(fileURLToPath(import.meta.url)), "resolve-last-deployed-sha.sh");
const FILTER = join(dirname(fileURLToPath(import.meta.url)), "last-deployed-filter.jq");
const HEX_A = "a".repeat(40);
const HEX_B = "b".repeat(40);
const HEX_C = "c".repeat(40);
const bothJobs = (releaseName = "release / release") => ({
  jobs: [
    { name: "build-push", conclusion: "success" },
    { name: releaseName, conclusion: "success" },
  ],
});

function runResolver({ runs = [], jobsById = {}, artifacts = {}, listFails = false, unsetRepo = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "resolver-"));
  try {
    const bin = join(dir, "bin");
    const fix = join(dir, "fix");
    mkdirSync(bin);
    mkdirSync(fix);
    writeFileSync(join(fix, "runs.json"), JSON.stringify(runs));
    for (const [id, jobs] of Object.entries(jobsById)) {
      writeFileSync(join(fix, `jobs-${id}.json`), JSON.stringify(jobs));
    }
    for (const [id, content] of Object.entries(artifacts)) {
      writeFileSync(join(fix, `artifact-${id}.txt`), content);
    }
    const stub = join(bin, "gh");
    writeFileSync(
      stub,
      `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const a = process.argv.slice(2);
const dir = process.env.FAKE_GH_DIR;
if (a[0] === "run" && a[1] === "list") {
  if (process.env.FAKE_GH_LIST_FAIL === "1") process.exit(1);
  process.stdout.write(fs.readFileSync(path.join(dir, "runs.json"), "utf8"));
  process.exit(0);
}
if (a[0] === "run" && a[1] === "view") {
  const f = path.join(dir, "jobs-" + a[2] + ".json");
  if (!fs.existsSync(f)) process.exit(1);
  process.stdout.write(fs.readFileSync(f, "utf8"));
  process.exit(0);
}
if (a[0] === "run" && a[1] === "download") {
  const src = path.join(dir, "artifact-" + a[2] + ".txt");
  const di = a.indexOf("--dir");
  if (!fs.existsSync(src) || di < 0) process.exit(1);
  fs.mkdirSync(a[di + 1], { recursive: true });
  fs.copyFileSync(src, path.join(a[di + 1], "built-sha.txt"));
  process.exit(0);
}
process.exit(2);
`,
    );
    chmodSync(stub, 0o755);
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      FAKE_GH_DIR: fix,
      GITHUB_REPOSITORY: "mshall/kiorly-pharmacy",
    };
    if (listFails) env.FAKE_GH_LIST_FAIL = "1";
    if (unsetRepo) delete env.GITHUB_REPOSITORY;
    const p = spawnSync("bash", [RESOLVER], { env, encoding: "utf8" });
    const line = (p.stdout || "").trim();
    assert.equal(p.status, 0, `resolver exit nonzero: ${p.stderr}`);
    assert.match(line, /^sha=([0-9a-fA-F]{40})?$/, `unexpected resolver stdout: ${JSON.stringify(p.stdout)} stderr=${p.stderr}`);
    return line.slice(4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const runMeta = (id, updatedAt, over = {}) => ({
  databaseId: id, event: "workflow_run", status: "completed", conclusion: "success", updatedAt, ...over,
});
const skippedBuildJobs = () => ({
  jobs: [
    { name: "changes", conclusion: "success" },
    { name: "build-push", conclusion: "skipped" },
    { name: "release", conclusion: "skipped" },
  ],
});

test("resolver jq filter file compiles with system jq and matches build-push plus release job shapes", () => {
  const ok = spawnSync("jq", ["-e", "-f", FILTER], { input: JSON.stringify(bothJobs("release / release")), encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), "true");
  const okPlain = spawnSync("jq", ["-e", "-f", FILTER], { input: JSON.stringify(bothJobs("release")), encoding: "utf8" });
  assert.equal(okPlain.status, 0, okPlain.stderr);
  const noRelease = spawnSync("jq", ["-e", "-f", FILTER], {
    input: JSON.stringify({ jobs: [{ name: "build-push", conclusion: "success" }, { name: "release / release", conclusion: "skipped" }] }),
    encoding: "utf8",
  });
  assert.equal(noRelease.status, 1, noRelease.stderr);
  assert.equal(noRelease.stdout.trim(), "false");
});

test("resolver returns clean built-sha artifact from newest clean deploy and ignores docs-skip runs that never reached build-push", () => {
  const sha = runResolver({
    runs: [runMeta(101, "2026-12-29T12:00:03Z"), runMeta(102, "2026-12-29T12:00:02Z"), runMeta(103, "2026-12-29T12:00:01Z")],
    jobsById: { 101: skippedBuildJobs(), 102: bothJobs(), 103: bothJobs() },
    artifacts: { 101: HEX_A, 102: HEX_B, 103: HEX_C },
  });
  assert.equal(sha, HEX_B);
  const src = readFileSync(RESOLVER, "utf8");
  const codeOnly = src.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.equal(codeOnly.includes("headSha"), false, "resolver must not read outer headSha");
});

test("resolver fails OPEN (empty sha) over an intervening failed/partial/running deploy instead of bridging to older clean baseline", () => {
  // IR sequence: O released cleanly, newer A reached build-push (pushed image/CDN) but release failed -> baseline must fail open.
  for (const bad of [
    { meta: runMeta(201, "2026-12-29T12:00:03Z", { conclusion: "failure" }), jobs: { jobs: [{ name: "build-push", conclusion: "success" }, { name: "release / release", conclusion: "failure" }] } },
    { meta: runMeta(201, "2026-12-29T12:00:03Z", { conclusion: "failure" }), jobs: { jobs: [{ name: "build-push", conclusion: "failure" }, { name: "release / release", conclusion: "skipped" }] } },
    { meta: runMeta(201, "2026-12-29T12:00:03Z", { status: "in_progress", conclusion: "" }), jobs: { jobs: [{ name: "build-push", conclusion: "success" }, { name: "release / release", conclusion: "" }] } },
    { meta: runMeta(201, "2026-12-29T12:00:03Z", { conclusion: "cancelled" }), jobs: { jobs: [{ name: "build-push", conclusion: "cancelled" }, { name: "release / release", conclusion: "skipped" }] } },
  ]) {
    const sha = runResolver({
      runs: [bad.meta, runMeta(202, "2026-12-29T12:00:01Z")],
      jobsById: { 201: bad.jobs, 202: bothJobs() },
      artifacts: { 201: HEX_A, 202: HEX_C },
    });
    assert.equal(sha, "", "must fail open, never reuse older baseline over an uncertain deploy");
  }
});

test("resolver fails OPEN after manual workflow_dispatch deploy reaching build-push (manual rollback/branch deploy)", () => {
  const sha = runResolver({
    runs: [runMeta(211, "2026-12-29T12:00:03Z", { event: "workflow_dispatch" }), runMeta(212, "2026-12-29T12:00:01Z")],
    jobsById: { 211: bothJobs(), 212: bothJobs() },
    artifacts: { 211: HEX_A, 212: HEX_C },
  });
  assert.equal(sha, "");
});

test("resolver orders candidates by updatedAt so a re-run of an older run is seen at re-run time", () => {
  // Stub returns 301 first (older updatedAt, clean) and 302 second (newer updatedAt because it was re-run later, now failed):
  // script must sort by updatedAt desc and examine 302 first -> fail open empty sha.
  const sha = runResolver({
    runs: [
      runMeta(301, "2026-12-29T11:00:01Z"),
      runMeta(302, "2026-12-29T12:30:00Z", { conclusion: "failure" }),
    ],
    jobsById: { 301: bothJobs(), 302: { jobs: [{ name: "build-push", conclusion: "success" }, { name: "release", conclusion: "failure" }] } },
    artifacts: { 301: HEX_A, 302: HEX_B },
  });
  assert.equal(sha, "");
});

test("resolver fails open with empty sha on missing/malformed artifact on newest build run, gh errors and unset repo", () => {
  const base = { runs: [runMeta(401, "2026-12-29T12:00:01Z")], jobsById: { 401: bothJobs() } };
  assert.equal(runResolver({ ...base }), "");
  assert.equal(runResolver({ ...base, artifacts: { 401: "abc123\n" } }), "");
  assert.equal(runResolver({ ...base, artifacts: { 401: "z".repeat(40) + "\n" } }), "");
  assert.equal(runResolver({ ...base, artifacts: { 401: HEX_A + " extra\n" } }), "");
  assert.equal(runResolver({ ...base, listFails: true }), "");
  assert.equal(runResolver({ ...base, artifacts: { 401: HEX_A }, unsetRepo: true }), "");
});

test("resolver fails OPEN (empty sha) when a listed run jobs view fails or is malformed, never bridging past unreadable run", () => {
  const cleanOlder = { 502: bothJobs() };
  const runs = [runMeta(501, "2026-12-29T12:00:03Z"), runMeta(502, "2026-12-29T12:00:01Z")];
  // gh run view exits nonzero / file missing on newest run 501
  assert.equal(runResolver({ runs, jobsById: { ...cleanOlder }, artifacts: { 502: HEX_C } }), "");
  // gh run view returns empty jobs object or empty array on newest run 501
  assert.equal(runResolver({ runs, jobsById: { 501: {}, 502: bothJobs() }, artifacts: { 502: HEX_C } }), "");
  assert.equal(runResolver({ runs, jobsById: { 501: { jobs: [] }, 502: bothJobs() }, artifacts: { 502: HEX_C } }), "");
  // unreadable older run also fails open even after a newer skipped-build run was legitimately ignored
  assert.equal(
    runResolver({
      runs: [runMeta(503, "2026-12-29T12:00:04Z"), runMeta(504, "2026-12-29T12:00:03Z"), runMeta(505, "2026-12-29T12:00:01Z")],
      jobsById: { 503: skippedBuildJobs(), 505: bothJobs() },
      artifacts: { 505: HEX_C },
    }),
    "",
  );
});

test("workflow calls tested resolver, records exact built sha artifact and runs gate tests in CI", () => {
  const yaml = readFileSync(fileURLToPath(new URL("../../.github/workflows/deploy-kx-test.yml", import.meta.url)), "utf8");
  assert.match(yaml, /actions: read/);
  assert.match(yaml, /fetch-depth: 50/);
  assert.match(yaml, /--from-rev "\$FROM_SHA"/);
  assert.match(yaml, /scripts\/ci\/resolve-last-deployed-sha\.sh/);
  assert.match(yaml, /actions\/upload-artifact@[0-9a-f]{40}/);
  assert.match(yaml, /name: deploy-built-sha/);
  assert.match(yaml, /if-no-files-found: error/);
  assert.match(yaml, /overwrite: true/);
  assert.equal(yaml.includes("startswith(\"release /\")"), false, "jq filter belongs in the tested .jq file, not inline YAML");
  const ciYml = readFileSync(fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url)), "utf8");
  assert.match(ciYml, /node --test scripts\/ci\/deploy-paths-gate\.test\.mjs/);
});

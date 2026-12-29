// node --test scripts/ci/deploy-paths-gate.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("gate on a GitHub PR merge commit diffs against the first parent", () => {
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
    assert.deepEqual(res.files, ["Docs/C.md"]);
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

test("workflow resolves last deployed sha with actions: read and passes --from-rev", () => {
  const yaml = readFileSync(fileURLToPath(new URL("../../.github/workflows/deploy-kx-test.yml", import.meta.url)), "utf8");
  assert.match(yaml, /actions: read/);
  assert.match(yaml, /fetch-depth: 50/);
  assert.match(yaml, /--from-rev "\$FROM_SHA"/);
  assert.match(yaml, /build-push" and \.conclusion == "success"/);
});

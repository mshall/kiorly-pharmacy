#!/usr/bin/env node
/**
 * kx-test deploy paths gate (Q-417). Decides whether a green CI run on main should build, push and release Kiorly Pharmacy to kx-test.
 *
 * Fails open. It answers deploy=false only when BOTH hold:
 *  - the triggering commit came from a GitHub PR merge (web-flow committer; a squash commit ending in `(#N)` or a two-parent
 *    `Merge pull request #N from ...`); with `--from-rev <lastDeployedSha>` the changed paths are the whole range
 *    `<fromRev>..<rev>` so a docs-only merge that superseded a pending code run still deploys the range's code commits.
 *    Without `--from-rev` the range is `<rev>^1..<rev>`. A direct push or an unknown/non-ancestor fromRev always deploys;
 *    With `--from-rev`, paths are the UNION of paths touched by each commit in `<fromRev>..<rev>` (`git log -m`), never just the net
 *    tree diff, so code applied then reverted still triggers a deploy of current HEAD rather than cancelling out.
 *  - every changed path is on SKIP_RULES and on none of DEPLOY_RULES.
 * Anything else (error, missing parent or shallow history, empty list, odd path, other trigger) is deploy=true.
 * Scope: the deploy-kx-test workflow only; CI, security and PR checks never read it.
 *
 * Usage (always exits 0; prints {"deploy","reason"} as JSON; --github-output appends deploy= and reason= to $GITHUB_OUTPUT):
 *   node scripts/ci/deploy-paths-gate.mjs --rev <sha> [--from-rev <lastDeployedSha>] --trigger-event <workflow_run.event> [--github-output]
 *   node scripts/ci/deploy-paths-gate.mjs --files-from <file|-> [--github-output]
 * Node built-ins only; runs on the runner's preinstalled Node (20+).
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Checked first: a match deploys even when a skip rule would also match. */
export const DEPLOY_RULES = Object.freeze([
  ["workflows and repo tooling", /^\.github\//],
  ["infra", /^infra\//],
  ["vendored packages", /^vendor\//],
  ["scripts", /^scripts\//],
  ["guide articles bundled into the web Help page", /^Docs\/guides\//],
  ["Dockerfile", /(^|\/)Dockerfile[^/]*$/],
  ["package manifest, lockfile or runtime pin", /(^|\/)(package\.json|package-lock\.json|\.npmrc|\.nvmrc)$/],
]);

/** A path may skip only when it matches one of these. Neither is shipped in the API image nor the web bundle. */
export const SKIP_RULES = Object.freeze([
  ["root markdown", /^[^/]+\.md$/],
  ["Docs", /^Docs\//],
  ["api test suite", /^apps\/api\/test\//],
  ["web Playwright suite", /^apps\/web\/e2e\//],
  ["test file", /^(apps|packages)\/.+\.(test|spec)\.[cm]?[jt]sx?$/],
  ["__tests__ directory", /^(apps|packages)\/(.+\/)?__tests__\//],
]);

const GITHUB_COMMITTER = "noreply@github.com";
const SQUASH_SUBJECT = /\(#\d+\)$/;
const PR_MERGE_SUBJECT = /^Merge pull request #\d+ from \S+/;
const SHA = /^[0-9a-f]{7,40}$/i;

const deploy = (reason) => ({ deploy: true, reason });

/** A repo-relative path as git prints it with -z: no leading slash, backslash, quote, control character, or empty, `.` or `..` segment. */
function isPlainPath(p) {
  if (p.startsWith("/") || p.startsWith('"') || p.includes("\\") || /[\u0000-\u001f]/.test(p)) return false;
  return p.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

/** @param {unknown} files changed repo-relative paths @returns {{deploy: boolean, reason: string}} */
export function classifyPaths(files) {
  if (!Array.isArray(files)) return deploy("file list is not an array");
  if (files.some((f) => typeof f !== "string")) return deploy("file list has a non-string entry");
  const list = files.filter((f) => f.trim() !== "");
  if (list.length === 0) return deploy("no changed files found");
  for (const p of list) {
    if (!isPlainPath(p)) return deploy(`unexpected path shape: ${JSON.stringify(p)}`);
    const forced = DEPLOY_RULES.find(([, re]) => re.test(p));
    if (forced) return deploy(`${p} (${forced[0]})`);
    if (!SKIP_RULES.some(([, re]) => re.test(p))) return deploy(`${p} is not docs or tests`);
  }
  return { deploy: false, reason: `all ${list.length} changed paths are docs or tests` };
}

/** @param {{parents?: number, committerEmail?: string, subject?: string}} meta @returns {{eligible: boolean, reason: string}} */
export function classifyCommit({ parents, committerEmail, subject } = {}) {
  if (committerEmail !== GITHUB_COMMITTER) return { eligible: false, reason: "not a GitHub PR merge commit (a direct push may span several commits)" };
  if (parents === 1 && SQUASH_SUBJECT.test(subject ?? "")) return { eligible: true, reason: "GitHub squash merge" };
  if (parents === 2 && PR_MERGE_SUBJECT.test(subject ?? "")) return { eligible: true, reason: "GitHub PR merge commit" };
  return { eligible: false, reason: `unexpected commit shape (${parents ?? "unknown"} parents)` };
}

/**
 * @param {{cwd?: string, rev?: string, triggerEvent?: string, exec?: typeof execFileSync}} opts
 * @returns {{deploy: boolean, reason: string, files: string[]}}
 */
export function gate({ cwd = process.cwd(), rev, fromRev, triggerEvent, exec = execFileSync } = {}) {
  try {
    if (triggerEvent !== "push") return { ...deploy(`CI was triggered by ${triggerEvent || "an unknown event"}, not a push`), files: [] };
    if (typeof rev !== "string" || !SHA.test(rev)) return { ...deploy("no valid commit sha"), files: [] };
    const git = (...args) => exec("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const parents = git("rev-list", "--parents", "-n", "1", rev).trim().split(/\s+/).length - 1;
    const [committerEmail, subject] = git("log", "-1", "--format=%ce%x00%s", rev).replace(/\n$/, "").split("\0");
    const shape = classifyCommit({ parents, committerEmail, subject });
    if (!shape.eligible) return { ...deploy(shape.reason), files: [] };
    let base = `${rev}^1`;
    if (fromRev !== undefined && fromRev !== null && String(fromRev).trim() !== "") {
      const f = String(fromRev).trim();
      if (!SHA.test(f)) return { ...deploy("invalid from-rev sha (fail open)"), files: [] };
      try { git("merge-base", "--is-ancestor", f, rev); } catch {
        return { ...deploy("from-rev is not an ancestor of rev or missing from local history (fail open)"), files: [] };
      }
      base = f;
    }
    // Union of per-commit touched paths (git log -m --no-renames): net tree diff O..R would cancel applied-then-reverted code and skip its revert deploy.
    // -m is conservative on merge commits (diffs against every parent, so extra paths can only over-deploy, never under-deploy). -z avoids quoting.
    const raw = git("log", "-m", "--no-renames", "--name-only", "-z", "--format=", `${base}..${rev}`).split("\0").filter((s) => s.trim() !== "");
    const files = [...new Set(raw)];
    return { ...classifyPaths(files), files };
  } catch (err) {
    return { ...deploy(`gate error: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`), files: [] };
  }
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--github-output") args.githubOutput = true;
    else if (a === "--rev" || a === "--from-rev" || a === "--trigger-event" || a === "--files-from") {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      args[a.slice(2)] = argv[++i];
    } else throw new Error(`unknown argument ${a}`);
  }
  return args;
}

/** Never throws; returns the decision it printed. */
export function main(argv = process.argv.slice(2), env = process.env) {
  let result;
  try {
    const args = parseArgs(argv);
    if (args["files-from"] !== undefined) {
      const src = args["files-from"];
      result = classifyPaths(readFileSync(src === "-" ? 0 : src, "utf8").split(/\r?\n/));
    } else if (args.rev !== undefined) {
      result = gate({ rev: args.rev, fromRev: args["from-rev"], triggerEvent: args["trigger-event"] });
    } else {
      result = deploy("no --rev or --files-from given");
    }
  } catch (err) {
    result = deploy(`gate error: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
  }
  const reason = String(result.reason).replace(/[\r\n]+/g, " ").slice(0, 300);
  if (argv.includes("--github-output") && env.GITHUB_OUTPUT) {
    try {
      appendFileSync(env.GITHUB_OUTPUT, `deploy=${result.deploy}\nreason=${reason}\n`);
    } catch {
      // the workflow treats a missing output as deploy
    }
  }
  console.log(JSON.stringify({ deploy: result.deploy, reason }));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

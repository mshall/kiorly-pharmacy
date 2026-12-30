#!/usr/bin/env node
// Q-456 (design _docs/platform/DEPLOY_DEDUPE_DESIGN_2026-12-28.md section 2.2, pharmacy slice): Deploy to kx-test stale/duplicate gate.
// Baseline deployed sha is read from pharmacy's existing scripts/ci/resolve-last-deployed-sha.sh (latest clean build+release workflow_run
// with exact deploy-built-sha artifact; empty sha on any doubt). Skips ONLY on exact equality or proven proper ancestry; manual dispatch
// and every error, missing value or unknown git object fail open to proceed. Never fails a deploy on gate doubt.
import { execFileSync } from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SHA40_RE = /^[0-9a-f]{40}$/i;
const BASELINE_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "resolve-last-deployed-sha.sh");

export function decide({ event, ref, deployed, refIsAncestorOfDeployed } = {}) {
  if (event === "workflow_dispatch") return { proceed: true, reason: "manual dispatch always allowed (rollback or redeploy)" };
  if (typeof deployed !== "string" || !SHA40_RE.test(deployed)) return { proceed: true, reason: "no verified deployed sha baseline — fail open proceed" };
  if (typeof ref !== "string" || !SHA40_RE.test(ref)) return { proceed: true, reason: "ref sha missing or unparsable — fail open proceed" };
  if (ref.toLowerCase() === deployed.toLowerCase()) return { proceed: false, reason: "already deployed (ref equals verified deployed sha)" };
  if (refIsAncestorOfDeployed === true) return { proceed: false, reason: "newer commit already deployed (ref is proper ancestor of deployed sha)" };
  return { proceed: true, reason: "new or unrelated commit not known deployed" };
}

export function parseBaselineSha(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (lines.length !== 1) return null;
  const m = /^sha=([0-9a-fA-F]{40})$/.exec(lines[0]);
  return m ? m[1].toLowerCase() : null;
}

export function isProperAncestor(ref, deployed, opts = {}) {
  if (typeof ref !== "string" || !SHA40_RE.test(ref) || typeof deployed !== "string" || !SHA40_RE.test(deployed)) return false;
  const r = ref.toLowerCase();
  const d = deployed.toLowerCase();
  if (r === d) return false;
  const cwd = opts.cwd ?? process.cwd();
  const execGit = opts.execGit || ((args) => execFileSync("git", args, { cwd, stdio: "ignore" }));
  try {
    execGit(["merge-base", "--is-ancestor", r, d]);
    return true;
  } catch {
    return false;
  }
}

function cleanReason(s) {
  return String(s ?? "").replace(/[\r\n]+/g, " ").replace(/[^A-Za-z0-9 ._:;()/-]/g, " ").slice(0, 180);
}

export async function runGate({ env = process.env, cwd = process.cwd(), execBaseline, execGit } = {}) {
  const event = String(env.EVENT_NAME ?? "");
  let result;
  try {
    const ref = typeof env.REF_SHA === "string" ? env.REF_SHA.trim() : env.REF_SHA;
    if (event === "workflow_dispatch") {
      result = decide({ event, ref, deployed: null, refIsAncestorOfDeployed: false });
    } else {
      const repo = String(env.REPO ?? env.GITHUB_REPOSITORY ?? "");
      const baselineEnv = { ...env, GITHUB_REPOSITORY: repo };
      const raw = execBaseline
        ? await execBaseline(baselineEnv)
        : execFileSync("bash", [BASELINE_SCRIPT], {
            cwd,
            env: { ...process.env, ...baselineEnv },
            encoding: "utf8",
            maxBuffer: 8 * 1024 * 1024,
            stdio: ["ignore", "pipe", "pipe"],
          });
      const deployed = parseBaselineSha(raw);
      const refIsAncestorOfDeployed =
        deployed && typeof ref === "string" && SHA40_RE.test(ref)
          ? isProperAncestor(ref, deployed, { cwd, execGit })
          : false;
      result = decide({ event, ref, deployed, refIsAncestorOfDeployed });
    }
  } catch (e) {
    result = { proceed: true, reason: cleanReason(`gate error — fail open proceed (${String(e?.message ?? "unknown").slice(0, 60)})`) };
  }
  const reason = cleanReason(result.reason);
  if (env.GITHUB_OUTPUT) {
    try { appendFileSync(env.GITHUB_OUTPUT, `proceed=${result.proceed ? "true" : "false"}\n`, { mode: 0o600 }); } catch { /* fail open on runner output */ }
  }
  console.log(`::notice::deploy-gate proceed=${result.proceed ? "true" : "false"} reason=${reason}`);
  return { ...result, reason };
}

const isMain = (() => {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();

if (isMain) {
  runGate().catch((e) => {
    try { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, "proceed=true\n"); } catch { /* ignore */ }
    console.log(`::notice::deploy-gate fallback proceed=true (${cleanReason(e?.message ?? "error")})`);
  });
}

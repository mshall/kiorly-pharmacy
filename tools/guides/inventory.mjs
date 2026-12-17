#!/usr/bin/env node
// Code-derived feature inventory (the denominator for the feature-to-guide matrix). Independent of the guides.
// Heuristic, line based: an "action row" is a button, link or dialog title in a page source whose visible text is a locale key t("..").
// Output: Docs/guides/pharmacy/inventory.json  (deterministic; no timestamps).
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC = join(ROOT, "apps/web/src");
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk(SRC).filter((f) => /\.tsx$/.test(f) && !f.includes(".test."));
const routeOf = {}; // page file -> route, from App.tsx
const app = readFileSync(join(SRC, "app/App.tsx"), "utf8");
for (const m of app.matchAll(/<Route path="([^"]+)" element=\{<(\w+) \/>\}/g)) routeOf[m[2]] = routeOf[m[2]] ?? m[1];
const nav = [...readFileSync(join(SRC, "components/Layout.tsx"), "utf8").matchAll(/\{ to: "([^"]+)", label: t\("([^"]+)"[^)]*\)(?:, perm: "([^"]+)")?(?:, flag: "([^"]+)")?/g)].map((m) => ({ route: m[1], labelKey: m[2], perm: m[3] ?? null, flag: m[4] ?? null }));
const rows = [];
for (const f of files) {
  const rel = relative(ROOT, f); const lines = readFileSync(f, "utf8").split("\n");
  const comp = (readFileSync(f, "utf8").match(/export (?:default )?function (\w+)/) ?? [])[1];
  lines.forEach((ln, i) => {
    const ctx = [lines[i - 2] ?? "", lines[i - 1] ?? "", ln].join(" ");
    const L = ln.replace(/=>/g, "=@");
    for (const m of L.matchAll(/\bt\("([A-Za-z0-9_.]+)"/g)) {
      const k = m[1]; const before = L.slice(0, m.index);
      let kind = null;
      if (/\btitle=\{$/.test(before)) kind = "dialog";
      else { const o = [...before.matchAll(/<(Button|Link|NavLink|button|a)\b/g)].pop(); if (o) { const seg = before.slice(o.index + o[0].length); if (seg.includes(">") && !seg.includes("</") && !/\/>\s*\{?$/.test(seg.replace(/<[A-Za-z][^<>]*\/>/g, ""))) kind = /Link|NavLink|^a$/.test(o[1]) ? "link" : "button"; } }
      if (!kind) continue;
      rows.push({ file: rel, line: i + 1, component: comp ?? null, route: routeOf[comp] ?? null, kind, labelKey: k, perms: [...new Set([...ctx.matchAll(/can\("([a-z_.]+)"\)/g)].map((x) => x[1]))], flags: [...new Set([...ctx.matchAll(/flag\("([a-z_.]+)"\)/g)].map((x) => x[1]))], api: [...new Set([...ln.matchAll(/api(?:<[^>]*>)?\(\s*[`"]([^`"]+)[`"]/g)].map((x) => x[1]))] });
    }
  });
}
const uniq = new Map(); for (const r of rows) { const id = `${r.file}::${r.labelKey}`; if (!uniq.has(id)) uniq.set(id, r); }
const out = { generatedFrom: "apps/web/src/**/*.tsx", method: "line-based regex over JSX buttons/links/dialog titles; routes from App.tsx; nav from Layout.tsx", nav, actionRows: [...uniq.values()].sort((a, b) => (a.file + a.line).localeCompare(b.file + b.line)) };
const dir = join(ROOT, "Docs/guides/pharmacy"); mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "inventory.json"), JSON.stringify(out, null, 1) + "\n");
console.log(JSON.stringify({ routes: Object.keys(routeOf).length, nav: nav.length, actionRows: out.actionRows.length, files: files.length }));

// KFB guide viewer (Help > Guides): the markdown articles parse into guides, role filtering works, and the bundle wiring cannot silently go empty.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { guidesForPersonas } from "@kiorly/ui-components/guides";
import { buildGuides, personasForRole, ROLE_PERSONAS } from "./kfb-guides-model";
import type { Role } from "@/lib/types";

const ROOT = resolve(import.meta.dirname, "../../../../..");
const ARTICLES = join(ROOT, "Docs/guides/pharmacy/articles");
const texts = readdirSync(ARTICLES).flatMap((l) => readdirSync(join(ARTICLES, l)).filter((f) => f.endsWith(".md")).map((f) => readFileSync(join(ARTICLES, l, f), "utf8")));
const guides = buildGuides(texts);

test("the pharmacy guide articles bundle into a non-empty guide list in all four locales", () => {
  assert.ok(guides.length > 0, "guide count");
  assert.equal(guides.length, readdirSync(join(ARTICLES, "en")).filter((f) => f.endsWith(".md")).length);
  for (const g of guides) for (const l of ["ar", "en", "fr", "es"] as const) assert.ok(g.locales[l]?.steps.length, `${g.guideId} ${l}`);
});

test("no locale shows a raw step condition (perm:/state:/flag:) in its step text", () => {
  for (const g of guides) for (const [l, b] of Object.entries(g.locales)) for (const st of b?.steps ?? []) assert.doesNotMatch(st.text, /perm:|state:|flag:/, `${g.guideId} ${l}`);
});

test("every role maps to personas that exist in the guides, and an unknown role sees nothing", () => {
  const known = new Set(guides.flatMap((g) => g.personas));
  for (const [role, personas] of Object.entries(ROLE_PERSONAS)) for (const p of personas ?? []) assert.ok(known.has(p), `${role} -> ${p}`);
  assert.deepEqual(personasForRole(undefined), []);
});

test("role filtering: owner sees every guide, a cashier sees fewer and never the pharmacist-only verification", () => {
  const all = guidesForPersonas(guides, personasForRole("OWNER"));
  const cashier = guidesForPersonas(guides, personasForRole("CASHIER"));
  assert.equal(all.length, guides.length);
  assert.ok(cashier.length > 0 && cashier.length < all.length);
  assert.ok(!cashier.some((g) => g.guideId === "p-rx-verify"));
  assert.ok(guidesForPersonas(guides, personasForRole("PHARMACIST")).some((g) => g.guideId === "p-rx-verify"));
  for (const r of Object.keys(ROLE_PERSONAS) as Role[]) assert.ok(guidesForPersonas(guides, personasForRole(r)).length > 0, r);
});

test("the bundle uses a plain ** glob (no extglob) over the pharmacy articles, and the Docker build ships them", () => {
  const src = readFileSync(join(import.meta.dirname, "kfb-guides-bundle.ts"), "utf8");
  assert.match(src, /Docs\/guides\/pharmacy\/articles\/\*\*\/\*\.md/);
  assert.doesNotMatch(src, /!\(/);
  assert.match(readFileSync(join(ROOT, "apps/web/Dockerfile"), "utf8"), /COPY Docs\/guides\/pharmacy\/articles/);
  assert.match(readFileSync(join(ROOT, ".dockerignore"), "utf8"), /^!Docs\/guides\/pharmacy\/articles$/m);
});

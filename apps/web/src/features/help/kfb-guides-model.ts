import { guidesFromMarkdown, type Guide } from "@kiorly/ui-components/guides";
import type { Role } from "@/lib/types";

/**
 * KFB guide viewer (Help > Guides): pure model, no Vite-only APIs, so the node tests import it.
 * The Vite bundling of the markdown lives in kfb-guides-bundle.ts.
 */

/** Guide personas (front matter `personas`) each server role may read. `null` = every guide (owner). Mirrors the role matrix in `lib/rbac.ts`; the API stays the source of truth for actions. */
export const ROLE_PERSONAS: Record<Role, readonly string[] | null> = {
  OWNER: null,
  BRANCH_MANAGER: ["manager", "cashier", "assistant"],
  PHARMACIST: ["pharmacist", "cashier", "assistant"],
  CASHIER: ["cashier"],
  ASSISTANT: ["assistant", "cashier"],
  CHAIN_OPS: ["chain_ops"],
};

export const personasForRole = (role: Role | undefined): readonly string[] | null => (role && role in ROLE_PERSONAS ? ROLE_PERSONAS[role] : []);

/**
 * The library recognises only the English step condition suffix `_(applies when: ...)_`; the ar/fr/es articles carry it translated, which would show as raw
 * `perm:` codes in the step text. Rewrite the translated prefixes so every locale parses the same way (the viewer hides the condition when no `appliesWhen` label is passed).
 */
const CONDITION_PREFIX = /_\((?:ينطبق عندما|s['’]applique si|se aplica si)\s*:/g;
export const normaliseArticle = (text: string): string => text.replace(CONDITION_PREFIX, "_(applies when:");

/** Raw article texts in, guides out. Only `articles/<locale>/*.md` are guides; sibling reports are never passed in. */
export const buildGuides = (texts: readonly string[]): Guide[] => guidesFromMarkdown(texts.map(normaliseArticle));

import { buildGuides } from "./kfb-guides-model";

/**
 * Build-time bundle of the pharmacy guide articles (Docs/guides/pharmacy/articles/{ar,en,fr,es}/*.md). A plain `**` glob: an extglob pattern matched nothing
 * in the production build. The Docker build copies this folder (apps/web/Dockerfile); scripts/check-guides-bundled.mjs fails the build if the guides are missing from dist.
 */
const raw = import.meta.glob("../../../../../Docs/guides/pharmacy/articles/**/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

export const KFB_GUIDES = buildGuides(Object.values(raw));

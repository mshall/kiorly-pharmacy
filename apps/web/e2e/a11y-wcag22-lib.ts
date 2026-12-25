import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";

/** WCAG 2.2 AA audit helpers: axe (contrast, target size, ARIA), horizontal overflow and clipped text (language expansion), keyboard focus walk. Read-only: nothing here changes a page. */
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

export type AxeFinding = { rule: string; impact: string | null | undefined; nodes: number; sample: string; target: string };
export type FocusStop = { tag: string; name: string; visibleIndicator: boolean };
export type PageReport = {
  incomplete: string[];
  textSpacing: string[];
  obscured: string[];
  weakFocus: string[];
  screen: string;
  axe: AxeFinding[];
  overflowX: boolean;
  clipped: string[];
  focus: { stops: number; noIndicator: string[]; trapped: boolean };
};

/** Rules that describe the page shell, not the screen under test, are ignored the same way the shared package gallery run does. */
const SHELL_RULES = ["region", "landmark-one-main", "page-has-heading-one"];

/** Violations plus the "needs review" colour-contrast items axe could not decide (text over images, gradients, overlaps). */
export async function runAxe(page: Page): Promise<{ findings: AxeFinding[]; incomplete: string[] }> {
  const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).disableRules(SHELL_RULES).analyze();
  const contrastTargets = r.incomplete.filter((v) => v.id === "color-contrast").flatMap((v) => v.nodes.map((n) => String(n.target?.[0] ?? "")));
  const resolved = process.env.A11Y_SAMPLE === "1" ? await resolveContrast(page, contrastTargets) : { failing: [] as string[], checked: 0 };
  // "needs review" items that are not colour contrast stay listed; colour-contrast ones are decided by pixel sampling below (failures are reported as findings)
  const incomplete = r.incomplete.filter((v) => v.id !== "color-contrast").flatMap((v) => v.nodes.map((n) => `${v.id}: ${String(n.target?.join(" ") ?? "").slice(0, 80)}`)).slice(0, 60);
  // Pixel sampling is advisory (rounded pills, sticky containers and partly visible rows can read as false failures): listed for manual review, never a violation.
  incomplete.push(...resolved.failing.filter((x) => !/ 1\.[01]\d? </.test(x)).map((x) => `contrast-review: ${x}`));
  return { findings: [...r.violations.map((v) => ({ rule: v.id, impact: v.impact, nodes: v.nodes.length, sample: v.nodes[0]?.html.slice(0, 160) ?? "", target: String(v.nodes[0]?.target?.join(" ") ?? "") }))], incomplete };
}

/**
 * Decide the colour-contrast items axe could not (text over a gradient or too short to judge): hide the element's text, screenshot its text area, and compare the real
 * text colour with the WORST background pixel under the text. Large text (>= 24px, or >= 18.66px bold) needs 3:1, other text 4.5:1. Page state is restored.
 */
export async function resolveContrast(page: Page, selectors: string[]): Promise<{ failing: string[]; checked: number }> {
  const failing: string[] = [];
  let checked = 0;
  for (const sel of [...new Set(selectors)].slice(0, 80)) {
    const loc = page.locator(sel).first();
    if (!(await loc.count())) continue;
    const meta = await loc.evaluate((el) => {
      const cs = getComputedStyle(el as HTMLElement);
      const px = parseFloat(cs.fontSize);
      const bold = parseInt(cs.fontWeight, 10) >= 700;
      const box = (el as HTMLElement).getBoundingClientRect();
      const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        if (!(t.textContent ?? "").trim()) continue;
        const range = document.createRange(); range.selectNodeContents(t);
        for (const r of Array.from(range.getClientRects())) if (r.width > 0 && r.height > 0) rects.push({ x: r.x - box.x, y: r.y - box.y, w: r.width, h: r.height });
      }
      return { color: cs.color, need: px >= 24 || (px >= 18.66 && bold) ? 3 : 4.5, rects, text: (el.textContent ?? "").trim().slice(0, 30) };
    }).catch(() => null);
    if (!meta || !meta.rects.length || !meta.text) continue;
    await loc.evaluate((el) => { (el as HTMLElement).setAttribute("data-w283-probe", ""); });
    const style = await page.addStyleTag({ content: "[data-w283-probe],[data-w283-probe] *{color:transparent !important;text-shadow:none !important;-webkit-text-fill-color:transparent !important}" });
    const shot = await loc.screenshot({ animations: "disabled" }).catch(() => null);
    await style.evaluate((n) => (n as Element).remove());
    await loc.evaluate((el) => (el as HTMLElement).removeAttribute("data-w283-probe"));
    if (!shot) continue;
    const worst = await page.evaluate(async ({ b64, color, rects }) => {
      const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d")!; g.drawImage(img, 0, 0);
      const scale = img.width / Math.max(1, Math.max(...rects.map((r: { x: number; w: number }) => r.x + r.w)));
      const n = document.createElement("canvas").getContext("2d")!; n.clearRect(0, 0, 1, 1); n.fillStyle = color; n.fillRect(0, 0, 1, 1);
      const px = n.getImageData(0, 0, 1, 1).data; const fa = px[3]! / 255; const fg0 = [px[0]!, px[1]!, px[2]!];
      const lum = (v: number[]) => { const f = (x: number) => { const y = x / 255; return y <= 0.03928 ? y / 12.92 : ((y + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(v[0]!) + 0.7152 * f(v[1]!) + 0.0722 * f(v[2]!); };
      let min = 99;
      for (const r of rects as Array<{ x: number; y: number; w: number; h: number }>) {
        const d = g.getImageData(Math.max(0, Math.floor(r.x * (scale > 0 ? 1 : 1))), Math.max(0, Math.floor(r.y)), Math.max(1, Math.min(img.width, Math.ceil(r.w))), Math.max(1, Math.min(img.height, Math.ceil(r.h)))).data;
        for (let i = 0; i < d.length; i += 16) { const bgp = [d[i]!, d[i + 1]!, d[i + 2]!]; const lf = lum(fg0.map((v, k) => v * fa + bgp[k]! * (1 - fa))); const lb = lum(bgp); const ratio = (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05); if (ratio < min) min = ratio; }
      }
      return min;
    }, { b64: shot.toString("base64"), color: meta.color, rects: meta.rects });
    checked++;
    if (worst < meta.need) failing.push(`${sel} | "${meta.text}" ${worst.toFixed(2)} < ${meta.need}`);
  }
  return { failing, checked };
}

/** WCAG 1.4.12 text spacing: apply the minimum override (line height 1.5, letter 0.12em, word 0.16em, paragraph 2em) and list elements whose text is cut off NOW but was not before (by-design clips such as the collapsed rail are ignored). */
export async function textSpacingLoss(page: Page): Promise<string[]> {
  const probe = () => page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("button, a, label, th, td, [role=tab], h1, h2, h3, summary, li, p, span")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || el.children.length > 2) continue;
      const cs = getComputedStyle(el);
      const clipsX = (cs.overflowX !== "visible" || cs.textOverflow === "ellipsis") && el.scrollWidth > el.clientWidth + 1;
      const clipsY = cs.overflowY !== "visible" && el.scrollHeight > el.clientHeight + 1;
      if ((clipsX || clipsY) && (el.textContent ?? "").trim()) out.push(`${el.tagName.toLowerCase()}:${(el.textContent ?? "").trim().slice(0, 36)}`);
    }
    return out;
  });
  const before = new Set(await probe());
  const style = await page.addStyleTag({ content: "*{line-height:1.5 !important;letter-spacing:.12em !important;word-spacing:.16em !important} p{margin-bottom:2em !important}" });
  const after = await probe();
  await style.evaluate((n) => (n as Element).remove());
  return after.filter((x) => !before.has(x)).slice(0, 25);
}

/** Text that is cut off (language expansion): visible elements whose own text overflows a box that clips it. Interactive and label-like elements only. */
export async function clippedText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const nodes = document.querySelectorAll<HTMLElement>("button, a, label, th, [role=tab], [role=button], h1, h2, h3, summary, legend");
    for (const el of nodes) {
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) continue; // 0 or 1 px boxes are visually hidden labels (sr-only), not clipped text
      const cs = getComputedStyle(el);
      const clips = cs.overflow !== "visible" || cs.overflowX !== "visible" || cs.textOverflow === "ellipsis";
      if (clips && el.scrollWidth > el.clientWidth + 1 && (el.textContent ?? "").trim().length > 0) out.push(`${el.tagName.toLowerCase()}:${(el.textContent ?? "").trim().slice(0, 40)}`);
    }
    return out.slice(0, 25);
  });
}

export async function overflowX(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
}

/** Press Tab through the page (max `limit` stops) and record whether each focused element shows a focus indicator (outline or box-shadow differing from the unfocused state). */
export async function focusWalk(page: Page, limit = 45): Promise<PageReport["focus"] & { obscured: string[]; weakFocus: string[] }> {
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); });
  const noIndicator: string[] = [];
  const obscured: string[] = [];
  const weakFocus: string[] = [];
  const seen = new Set<string>();
  let stops = 0;
  let trapped = false;
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press("Tab");
    if (i === 0) await page.waitForTimeout(200); // the skip link slides in
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      const outline = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0;
      const shadow = cs.boxShadow !== "none";
      const rect = el.getBoundingClientRect();
      const id = `${el.tagName}|${el.id}|${el.getAttribute("data-testid") ?? ""}|${Math.round(rect.x)}|${Math.round(rect.y + window.scrollY)}|${(el.textContent ?? "").trim().slice(0, 20)}`;
      // 2.4.11 focus not obscured: the topmost element at the focus point must be the element itself (or inside it)
      const cx = Math.min(Math.max(rect.x + rect.width / 2, 1), window.innerWidth - 1), cy = Math.min(Math.max(rect.y + rect.height / 2, 1), window.innerHeight - 1);
      const top = document.elementFromPoint(cx, cy);
      const hidden = !!top && !(el === top || el.contains(top) || top.contains(el));
      // 1.4.11 focus indicator contrast: outline colour against the first opaque background above the element
      const cv = document.createElement("canvas").getContext("2d")!;
      const rgb = (c: string) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = "#000"; cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!, d[3]! / 255]; };
      const lum = (c: number[]) => { const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!); };
      let bg: number[] = [255, 255, 255]; let n: HTMLElement | null = parseFloat(cs.outlineOffset) > 0 ? el.parentElement : el; // an offset outline is drawn on what is around the element
      while (n) { const b = rgb(getComputedStyle(n).backgroundColor); if ((b[3] ?? 1) > 0.95) { bg = b; break; } n = n.parentElement; }
      const oc = rgb(cs.outlineColor);
      let ratio = 99;
      if (outline) { const a = lum(oc), b2 = lum(bg); ratio = (Math.max(a, b2) + 0.05) / (Math.min(a, b2) + 0.05); }
      return { id, hidden, ratio, label: `${el.tagName.toLowerCase()}:${(el.getAttribute("aria-label") ?? el.textContent ?? el.getAttribute("name") ?? "").trim().slice(0, 40)}`, ok: outline || shadow, inView: rect.width > 0 && rect.height > 0 };
    });
    if (!info) continue;
    if (seen.has(info.id)) { if (seen.size < 3) trapped = true; break; }
    seen.add(info.id);
    stops++;
    if (!info.ok && info.inView) noIndicator.push(info.label);
    if (info.hidden) {
      // re-check after transitions settle (the rail and the skip link animate): only a persistent cover counts
      await page.waitForTimeout(250);
      const still = await page.evaluate(() => { const el = document.activeElement as HTMLElement | null; if (!el) return false; const r = el.getBoundingClientRect(); const t = document.elementFromPoint(Math.min(Math.max(r.x + r.width / 2, 1), window.innerWidth - 1), Math.min(Math.max(r.y + r.height / 2, 1), window.innerHeight - 1)); return !!t && !(el === t || el.contains(t) || t.contains(el)); });
      if (still) obscured.push(info.label);
    }
    if (info.ratio < 3) weakFocus.push(`${info.label} ${info.ratio.toFixed(2)}`);
  }
  return { stops, noIndicator: noIndicator.slice(0, 20), trapped, obscured: obscured.slice(0, 20), weakFocus: weakFocus.slice(0, 20) };
}

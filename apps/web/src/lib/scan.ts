/**
 * Prescription scans travel inside the JSON body. The API used to refuse anything over its default 100 kB JSON bound, so a phone photo failed with
 * 413 PAYLOAD_TOO_LARGE after the pharmacist had typed the whole prescription. The two intake routes now accept 1 MB (SCAN_JSON_LIMIT in the API),
 * and photos are shrunk in the browser (longest side and JPEG quality stepped down) until the data URL fits the budget below; a PDF or an image
 * that still does not fit is refused next to the field, before anything is sent.
 */
export const SCAN_BUDGET_CHARS = 700_000; // leaves room for the rest of the prescription inside the 1 MB intake bound (and under a proxy's usual 1 MB)

export type ScanResult = { ok: true; dataUrl: string } | { ok: false; reason: "type" | "tooLarge" };

/** Steps tried in order: [longest side px, JPEG quality]. Readable handwriting survives 1000 px at 0.6. */
export const SCAN_STEPS: ReadonlyArray<readonly [number, number]> = [[1600, 0.72], [1300, 0.65], [1100, 0.6], [900, 0.55], [750, 0.5]];

export const fitsBudget = (dataUrl: string) => dataUrl.length <= SCAN_BUDGET_CHARS;
export const scaleTo = (w: number, h: number, max: number) => { const k = Math.min(1, max / Math.max(w, h)); return { w: Math.round(w * k), h: Math.round(h * k) }; };

const readDataUrl = (f: Blob) => new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fr.error); fr.readAsDataURL(f); });

export async function prepareScan(file: File): Promise<ScanResult> {
  if (!/^image\/|^application\/pdf$/.test(file.type)) return { ok: false, reason: "type" };
  if (file.type === "application/pdf") { const d = await readDataUrl(file); return fitsBudget(d) ? { ok: true, dataUrl: d } : { ok: false, reason: "tooLarge" }; }
  const raw = await readDataUrl(file);
  if (fitsBudget(raw)) return { ok: true, dataUrl: raw };
  const bmp = await createImageBitmap(file);
  try {
    for (const [max, q] of SCAN_STEPS) {
      const { w, h } = scaleTo(bmp.width, bmp.height, max);
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const ctx = c.getContext("2d"); if (!ctx) break;
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); ctx.drawImage(bmp, 0, 0, w, h);
      const d = c.toDataURL("image/jpeg", q);
      if (fitsBudget(d)) return { ok: true, dataUrl: d };
    }
  } finally { bmp.close(); }
  return { ok: false, reason: "tooLarge" };
}

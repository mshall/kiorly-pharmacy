import { qrSvg } from "@kiorly/barcode/qr";

/**
 * Print-ready SVG for a public portal URL (error correction M, 4-module quiet zone, default colours). From `@kiorly/barcode` with
 * `compat: "qrcode"`: byte-identical to the `qrcode` library output used before, pinned by `qr-golden`.
 */
export async function portalQrSvg(url: string): Promise<string> {
  return qrSvg(url, { ecc: "M", compat: "qrcode", margin: 4 });
}

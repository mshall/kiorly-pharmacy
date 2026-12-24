import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { portalUrls } from "./portal-urls";
import { portalQrSvg } from "../portal-qr";

/**
 * W392 golden symbol test for the passport portal QR: `golden.json` holds SHA-256 hashes of the SVG that the OLD inline `QRCode.toString` call produced
 * (default colours, level M, margin 4) for synthetic portal URLs in the real `publicQrUrl` shape, taken BEFORE the swap to `@kiorly/barcode`.
 */
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const golden = JSON.parse(readFileSync(join(__dirname, "golden.json"), "utf8")) as { svg: string[] };

describe("passport portal QR golden symbols (W392)", () => {
  const urls = portalUrls();
  it("corpus size is pinned", () => { assert.equal(urls.length, golden.svg.length); assert.ok(urls.length >= 150); });
  it("portalQrSvg equals the pre-swap output for every URL", async () => {
    for (let i = 0; i < urls.length; i += 1) assert.equal(sha256(await portalQrSvg(urls[i]!)), golden.svg[i], `svg #${i} ${urls[i]}`);
  });
});

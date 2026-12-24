import QRCode from "qrcode";

/** Print-ready SVG for a public portal URL (error correction M, 4-module quiet zone, default colours). */
export async function portalQrSvg(url: string): Promise<string> {
  return QRCode.toString(url, { type: "svg", errorCorrectionLevel: "M", margin: 4 });
}

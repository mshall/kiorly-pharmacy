import { Inject, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import { providerMalware } from "@kiorex/engines";
import { DomainError } from "../../common/errors";
import { ProviderHostService } from "./provider-host.service";

/**
 * E47 upload malware scanning through the shared provider host (@kiorex/engines malware_scan family). OFF by default: it runs only when
 * KX_PROVIDER_HOST_MALWARE=true AND PROVIDERS_MALWARE_SCAN_ENABLED is on AND the organisation chose a mode on /providers/host/settings/malware_scan.
 * When it runs it is FAIL-CLOSED: only CLEAN is stored; INFECTED, UNKNOWN, ERROR, a transport failure or an oversize file are refused (422 UPLOAD_QUARANTINED)
 * and nothing is written. File contents go only to the adapter the organisation configured (simulated = the engine fixture, no network). The audit row
 * written by the host carries the verdict, never the file or its name.
 */
@Injectable()
export class UploadScanService {
  constructor(@Inject(ProviderHostService) private readonly hostSvc: ProviderHostService) {}

  async active(orgId: string) { return process.env.KX_PROVIDER_HOST_MALWARE === "true" && (await this.hostSvc.enabled("malware_scan", orgId)); }

  /** Throws 422 UPLOAD_QUARANTINED unless the scanner says CLEAN. A no-op while scanning is off for this organisation. */
  async assertClean(orgId: string, filename: string, bytes: Buffer): Promise<{ scanned: boolean; verdict?: string }> {
    if (!(await this.active(orgId))) return { scanned: false };
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    let verdict: providerMalware.ScanResult;
    try {
      const r = await this.hostSvc.host.call(providerMalware.malwareFamily, { orgId }, "scan", (port) => port.scan({ filename, sizeBytes: bytes.length, sha256, bytes }), { readOnly: true });
      verdict = r.value;
    } catch {
      verdict = { verdict: "ERROR" };
    }
    if (!providerMalware.isSafeToStore(verdict)) throw new DomainError("UPLOAD_QUARANTINED", "The file did not pass the malware scan and was not stored", 422, { verdict: verdict.verdict });
    return { scanned: true, verdict: verdict.verdict };
  }
}

/** The bytes of a data: URL (for scanning before StorageAdapter.putDataUrl decodes it again). */
export const dataUrlBytes = (dataUrl: string) => Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");

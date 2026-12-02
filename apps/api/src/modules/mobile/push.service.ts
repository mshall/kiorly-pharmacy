import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { createHash } from "node:crypto";
import { providers } from "@kiorex/engines";
import { ProviderHostService } from "../../providers/host/provider-host.service";
import type { Prisma, StaffRole } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { adapterMode } from "../../platform/adapters/adapter-mode";
import { ProviderError, type FetchLike } from "../../providers/http";
import { validateProviderConfig } from "../../providers/provider-env";
import { sendPush } from "../../providers/push-provider";
import { MobileEntitlementService } from "./mobile-entitlement.service";

export type PushKind = "GENERAL" | "SAFETY" | "CLINICAL" | "OPS";
export interface PushInput {
  orgId: string; kind: PushKind; title: string; titleAr: string; body: string; bodyAr: string; data?: Record<string, unknown>;
  userIds?: string[]; roles?: StaffRole[]; branchId?: string | null;
  /** Upgrade requests go to the owner of a Basic org, so the plan check is skipped (OPS only; never set for business pushes). */
  allowUnentitled?: boolean;
}

/** Bilingual templates (rendered the same way in mock and real mode). */
export const PUSH_TEMPLATES = {
  "rx.awaiting": { kind: "CLINICAL", en: ["Prescription awaiting verification", "A new prescription is waiting in the verification queue."], ar: ["وصفة بانتظار المراجعة", "وصفة جديدة في طابور مراجعة الصيدلي."] },
  "order.received": { kind: "OPS", en: ["New Kiorex order", "Order {order} arrived. Respond within {minutes} minutes."], ar: ["طلب كيوريكس جديد", "وصل الطلب {order}. يرجى الرد خلال {minutes} دقيقة."] },
  "controlled.discrepancy": { kind: "SAFETY", en: ["Controlled-drug discrepancy", "{drug}: expected {expected}, counted {counted}. Countersign required."], ar: ["فرق في دواء مراقب", "{drug}: المتوقع {expected} والمعدود {counted}. مطلوب توقيع شاهد."] },
  "stock.expiry": { kind: "OPS", en: ["Expiry alert", "{drug} lot {lot} expires in {days} days ({qty} on hand)."], ar: ["تنبيه صلاحية", "{drug} تشغيلة {lot} تنتهي خلال {days} يوم (الكمية {qty})."] },
  "upgrade.request": { kind: "OPS", en: ["Staff asked to upgrade Kiorly", "A team member asked for the Kiorly staff app (Pro plan). Review your plan in Settings."], ar: ["طلب موظف ترقية كيورلي", "طلب أحد أعضاء الفريق تطبيق كيورلي للموظفين (باقة Pro). راجع باقتك من الإعدادات."] },
  "push.test": { kind: "GENERAL", en: ["Kiorly test", "Push notifications are working on this device."], ar: ["اختبار كيورلي", "الإشعارات تعمل على هذا الجهاز."] },
} as const;
export type PushTemplate = keyof typeof PUSH_TEMPLATES;
const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_m, k: string) => String(v[k] ?? `{${k}}`));
export function renderPush(t: PushTemplate, vars: Record<string, string | number> = {}) {
  const d = PUSH_TEMPLATES[t];
  return { kind: d.kind as PushKind, title: fill(d.en[0], vars), body: fill(d.en[1], vars), titleAr: fill(d.ar[0], vars), bodyAr: fill(d.ar[1], vars) };
}

/**
 * Push sender. PUSH_MODE=mock|real (default mock): the in-app inbox row (PushMessage) is the dev inbox and delivery to each registered device
 * is simulated (deliveredAt set). Real: FCM HTTP v1 + Expo push service (PUSH_FCM_SERVICE_ACCOUNT_JSON / PUSH_EXPO_ENABLED), or a custom gateway (PUSH_API_URL). Never throws into business flows.
 * SAFETY messages are sent for every plan (ADR-025); everything else only when the org holds mobile_staff_app.
 */
@Injectable()
export class PushService {
  private readonly log = new Logger(PushService.name);
  /** Test seam for the real push gateway. */
  static fetchImpl?: FetchLike;
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(MobileEntitlementService) private readonly ent: MobileEntitlementService, @Optional() @Inject(ProviderHostService) private readonly hostSvc?: ProviderHostService) {}

  /** Pharmacy decides per organisation (and behind KX_PROVIDER_HOST_PUSH, default OFF) whether push goes through the shared provider host; otherwise the existing sender is used unchanged. */
  private async useHost(orgId: string): Promise<boolean> { return process.env.KX_PROVIDER_HOST_PUSH === "true" && !!this.hostSvc && (await this.hostSvc.enabled("push", orgId)); }

  /** One push per device token through the host: stable idempotency key per (message, token) so a retry never double-sends; a dead token is returned, never thrown. */
  private async sendViaHost(orgId: string, msgs: Array<{ to: string; title: string; body: string; data?: Record<string, unknown>; channelId: string }>, messageKey: string): Promise<{ accepted: number; invalid: string[] }> {
    let accepted = 0; const invalid: string[] = [];
    for (const m of msgs) {
      const key = `push-${createHash("sha256").update(`${messageKey}|${m.to}`).digest("hex").slice(0, 32)}`;
      try {
        const r = await this.hostSvc!.host.call(providers.push.pushFamily, { orgId }, "send", (port) => port.send({ idempotencyKey: key, token: m.to, title: m.title, body: m.body, data: m.data }), { idempotencyKey: key });
        if (r.value.accepted) accepted++; else if (r.value.invalidToken) invalid.push(m.to);
      } catch (e) { this.log.warn(`host push failed for one device (${(e as { code?: string }).code ?? "error"})`); }
    }
    return { accepted, invalid };
  }

  /** Android channel id (created by the app, see kiorly src/lib/notificationChannels.ts). */
  static channelFor(kind: PushKind): string { return kind === "SAFETY" ? "safety" : kind === "CLINICAL" ? "clinical" : kind === "OPS" ? "ops" : "default"; }

  async send(i: PushInput): Promise<{ delivered: number }> {
    try {
      if (i.kind !== "SAFETY" && !i.allowUnentitled && !(await this.ent.evaluate(i.orgId)).enabled) return { delivered: 0 };
      const users = await this.prisma.staffUser.findMany({
        where: { orgId: i.orgId, active: true, ...(i.userIds ? { id: { in: i.userIds } } : {}), ...(i.roles ? { role: { in: i.roles } } : {}), ...(i.branchId ? { OR: [{ branchId: null }, { branchId: i.branchId }] } : {}) },
        select: { id: true },
      });
      if (!users.length) return { delivered: 0 };
      const mode = adapterMode("PUSH");
      if (mode === "real" && validateProviderConfig(process.env, ["PUSH"]).length) throw new ProviderError("NOT_CONFIGURED", "push credentials are not set (PUSH_MODE=real: PUSH_FCM_SERVICE_ACCOUNT_JSON and/or PUSH_EXPO_ENABLED, or PUSH_API_URL)");
      const now = new Date();
      await this.prisma.pushMessage.createMany({
        data: users.map((u) => ({ orgId: i.orgId, userId: u.id, kind: i.kind, title: i.title, titleAr: i.titleAr, body: i.body, bodyAr: i.bodyAr, data: (i.data ?? {}) as Prisma.InputJsonValue, provider: mode === "real" ? "push" : "mock", deliveredAt: mode === "real" ? null : now })),
      });
      if (await this.useHost(i.orgId)) {
        const tokens = (await this.prisma.mobileDevice.findMany({ where: { orgId: i.orgId, status: "ACTIVE", userId: { in: users.map((u) => u.id) }, pushToken: { not: null } }, select: { pushToken: true } })).map((d) => d.pushToken!).filter((t) => t && !t.startsWith("mock-"));
        const r = await this.sendViaHost(i.orgId, tokens.map((to) => ({ to, title: i.title, body: i.body, data: i.data, channelId: PushService.channelFor(i.kind) })), `${i.orgId}|${i.kind}|${i.title}|${now.getTime()}`);
        if (r.invalid.length) await this.prisma.mobileDevice.updateMany({ where: { orgId: i.orgId, pushToken: { in: r.invalid } }, data: { pushToken: null, pushProvider: null } });
      } else if (mode === "real") {
        // The inbox rows above are the in-app inbox; hand the same message to the push gateway for every registered device.
        const tokens = (await this.prisma.mobileDevice.findMany({ where: { orgId: i.orgId, status: "ACTIVE", userId: { in: users.map((u) => u.id) }, pushToken: { not: null } }, select: { pushToken: true } })).map((d) => d.pushToken!).filter((t) => t && !t.startsWith("mock-"));
        if (tokens.length) {
          const r = await sendPush(tokens.map((to) => ({ to, title: i.title, body: i.body, data: i.data, channelId: PushService.channelFor(i.kind) })), process.env, PushService.fetchImpl);
          if (r.invalid.length) await this.prisma.mobileDevice.updateMany({ where: { orgId: i.orgId, pushToken: { in: r.invalid } }, data: { pushToken: null, pushProvider: null } }); // dead token (uninstalled): stop pushing to it
        }
      }
      if (mode === "mock") {
        const devices = await this.prisma.mobileDevice.count({ where: { orgId: i.orgId, status: "ACTIVE", userId: { in: users.map((u) => u.id) }, pushToken: { not: null } } });
        this.log.debug(`[mock push] ${i.kind} "${i.title}" -> ${users.length} inbox(es), ${devices} device(s)`);
      }
      return { delivered: users.length };
    } catch (e) {
      this.log.warn(`push failed (ignored): ${(e as Error).message}`);
      return { delivered: 0 };
    }
  }

  sendTemplate(orgId: string, t: PushTemplate, vars: Record<string, string | number>, to: { roles?: StaffRole[]; userIds?: string[]; branchId?: string | null }, data: Record<string, unknown> = {}) {
    return this.send({ orgId, ...renderPush(t, vars), ...to, data: { template: t, ...data } });
  }
}

import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { CommsHubService } from "../../providers/comms/comms-hub.service";
import { PrismaService } from "../../prisma/prisma.service";
import { ProviderError, type FetchLike } from "../../providers/http";
import { messageProvider } from "../../providers/messaging-provider";
import { providerConfig } from "../../providers/provider-env";

/** Placeholder templates (TODO_NEEDS_HUMAN: approved WhatsApp/SMS/email template ids + legal wording; the template key is the provider template name). Same rendering path in mock and real. */
export const TEMPLATES: Record<string, { en: string; ar: string }> = {
  "feedback.invite": { en: "{pharmacy}: thank you for your visit. How did we do? Two quick questions: {link}", ar: "{pharmacy}: شكرًا لزيارتك. كيف كانت تجربتك؟ سؤالان سريعان: {link}" },
  "followup.medsync": { en: "{pharmacy}: your monthly medicines are due for collection on {date}. Reply REFILL and we will prepare them.", ar: "{pharmacy}: موعد استلام أدويتك الشهرية {date}. رد بكلمة تجديد وسنجهزها لك." },
  "report.scheduled": { en: "{pharmacy} report {from} to {to}: net sales {sales}, average basket {basket}, gross margin {margin}%, out of stock {stockouts}%. Open Reports in Kiorly Pharmacy for the branch comparison.", ar: "تقرير {pharmacy} من {from} إلى {to}: صافي المبيعات {sales}، متوسط الفاتورة {basket}، هامش الربح {margin}٪، نفاد المخزون {stockouts}٪. افتح التقارير في كيورلي فارمسي لمقارنة الفروع." },
  "shift.variance": { en: "Shift variance alert: branch {branch}, variance {variance} {currency} (threshold {threshold}).", ar: "تنبيه فرق الوردية: فرع {branch}، الفرق {variance} {currency} (الحد {threshold})." },
  "expiry.alert": { en: "Expiry alert: {drug} lot {lot} expires in {days} days ({qty} on hand).", ar: "تنبيه انتهاء صلاحية: {drug} تشغيلة {lot} تنتهي خلال {days} يوم (الكمية {qty})." },
  "recall.notice": { en: "RECALL: {drug} lot(s) {lots} blocked across all branches. Reason: {reason}", ar: "سحب: تم إيقاف {drug} التشغيلات {lots} في كل الفروع. السبب: {reason}" },
  "po.send": { en: "Purchase order {po} from Kiorly Pharmacy ({branch}). Lines: {lines}", ar: "أمر شراء {po} من كيورلي فارمسي ({branch}). البنود: {lines}" },
  "po.link": { en: "Purchase order {po} from {pharmacy} ({branch}). View it and accept, decline or propose changes: {url} (link valid until {until})", ar: "أمر شراء {po} من {pharmacy} ({branch}). اطّلع عليه واقبله أو ارفضه أو اقترح تعديلات: {url} (الرابط صالح حتى {until})" },
  "rx.refill_reminder": { en: "Refill reminder from {pharmacy}: your prescription {rx} is due for refill on {date}. Reply or visit us to collect it.", ar: "تذكير من {pharmacy}: موعد إعادة صرف الروشتة {rx} بتاريخ {date}. تفضل بزيارتنا لاستلامها." },
  "rfq.send": { en: "Request for quotation {rfq} from Kiorly Pharmacy ({branch}). Items: {lines}. Please reply with your prices by {due}.", ar: "طلب عرض سعر {rfq} من كيورلي فارمسي ({branch}). الأصناف: {lines}. يرجى الرد بالأسعار قبل {due}." },
  "order.ready": { en: "{pharmacy}: your order {order} is ready for {method}. Thank you.", ar: "{pharmacy}: طلبك {order} جاهز لـ{method}. شكراً لك." },
  "order.out_for_delivery": { en: "{pharmacy}: your order {order} is out for delivery. Thank you.", ar: "{pharmacy}: طلبك {order} في الطريق إليك. شكراً لك." },
  "receipt.email": { en: "{pharmacy}: receipt {receipt} on {date}. Total {total} {currency}. Thank you for your purchase.", ar: "{pharmacy}: إيصال {receipt} بتاريخ {date}. الإجمالي {total} {currency}. شكراً لشرائك." },
  "paylink.send": { en: "{pharmacy}: pay {amount} {currency} towards your account securely: {link}", ar: "{pharmacy}: ادفع {amount} {currency} لحسابك بأمان: {link}" },
  "paylink.receipt": { en: "{pharmacy}: we received your payment of {amount} {currency}. Remaining balance {balance} {currency}. Thank you.", ar: "{pharmacy}: استلمنا دفعتك بقيمة {amount} {currency}. الرصيد المتبقي {balance} {currency}. شكراً لك." },
  "order.inbox": { en: "New Kiorex order {order}: respond within {minutes} minutes.", ar: "طلب كيوريكس جديد {order}: يرجى الرد خلال {minutes} دقيقة." },
};

/** Email subjects (other channels ignore them). */
export const SUBJECTS: Record<string, { en: string; ar: string }> = {
  "feedback.invite": { en: "How did we do?", ar: "كيف كانت تجربتك؟" },
  "followup.medsync": { en: "Your medicines are due", ar: "موعد أدويتك" },
  "report.scheduled": { en: "{pharmacy} report", ar: "تقرير {pharmacy}" },
  "rx.refill_reminder": { en: "Prescription refill reminder", ar: "تذكير بإعادة صرف الروشتة" },
  "order.ready": { en: "Your order is ready", ar: "طلبك جاهز" },
  "order.out_for_delivery": { en: "Your order is out for delivery", ar: "طلبك في الطريق إليك" },
  "receipt.email": { en: "Your receipt {receipt}", ar: "إيصالك {receipt}" },
  "paylink.send": { en: "Pay your account balance", ar: "سداد رصيد حسابك" },
  "paylink.receipt": { en: "Payment received", ar: "تم استلام الدفع" },
  "po.send": { en: "Purchase order {po}", ar: "أمر شراء {po}" },
  "po.link": { en: "Purchase order {po}: please respond", ar: "أمر شراء {po}: يرجى الرد" },
  "rfq.send": { en: "Request for quotation {rfq}", ar: "طلب عرض سعر {rfq}" },
};

export function renderSubject(template: string, locale: "en" | "ar", vars: Record<string, string | number>): string {
  const t = SUBJECTS[template]?.[locale] ?? "Kiorly Pharmacy";
  return t.replace(/\{(\w+)\}/g, (_m, k: string) => String(vars[k] ?? `{${k}}`));
}

export function renderTemplate(template: string, locale: "en" | "ar", vars: Record<string, string | number>): string {
  const t = TEMPLATES[template];
  if (!t) throw new Error(`Unknown notification template: ${template}`);
  return t[locale].replace(/\{(\w+)\}/g, (_m, k: string) => String(vars[k] ?? `{${k}}`));
}

/** Supplier documents whose content the hub does not carry (contracts 1.33.0: notice only); the document keeps the existing supplier channel. */
const SUPPLIER_DOCUMENT_TEMPLATES = new Set(["po.send", "rfq.send"]);

export interface SendInput {
  orgId: string; channel: "WHATSAPP" | "SMS" | "EMAIL" | "PUSH"; recipient: string; template: string; locale?: "en" | "ar";
  vars?: Record<string, string | number>; refType?: string; refId?: string;
  /** Opaque recipient id for the hub (e.g. the supplier id); default: a hash of the contact. */
  recipientRef?: string;
}

/**
 * Notifications. SMS / EMAIL / WHATSAPP each have their own provider and switch (SMS_MODE / EMAIL_MODE / WHATSAPP_MODE; legacy MESSAGING_MODE is the default).
 * mock and real take the SAME path: render the template -> Notification row (QUEUED) -> provider.send (idempotency key = row id) -> SENT / FAILED with the mapped error;
 * delivery receipts then move it to DELIVERED via the signed webhook (POST /webhooks/providers/:kind). A provider failure is recorded, never thrown into the business flow.
 * PUSH channel rows are the in-app dev inbox only (real device push is PushService).
 */
@Injectable()
export class NotificationsService {
  private readonly log = new Logger(NotificationsService.name);
  /** Test seam: inject a fetch for the real HTTP providers. */
  static fetchImpl?: FetchLike;
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Optional() @Inject(CommsHubService) private readonly hub?: CommsHubService) {}

  async send(i: SendInput) {
    const locale = i.locale ?? "ar";
    const vars = i.vars ?? {};
    const body = renderTemplate(i.template, locale, vars);
    const kind = i.channel === "SMS" || i.channel === "EMAIL" || i.channel === "WHATSAPP" ? i.channel : null;
    const base = { orgId: i.orgId, channel: i.channel, recipient: i.recipient, template: i.template, locale, body, refType: i.refType, refId: i.refId };
    if (!kind) return this.prisma.notification.create({ data: { ...base, status: "SENT", sentAt: new Date(), provider: "mock" } });
    // ADR-101 seam (pharmacy.comms_via_hub, OFF by default): primary = the hub sends; shadow = legacy sends and the hub is asked what it would do (dryRun)
    const mode = this.hub ? await this.hub.route(i.orgId, i.template, kind).catch(() => null) : null;
    if (mode === "primary" && SUPPLIER_DOCUMENT_TEMPLATES.has(i.template)) {
      // the hub sends only a notice (org + document number, contracts 1.33.0); the purchase order / RFQ document itself still goes over the existing supplier
      // channel until a signed PO-view link exists in the contract. Two rows: the document (legacy) and the hub notice (tracked by its callbacks).
      const doc = await this.sendLegacy(i, kind, base, locale, vars, body);
      const notice = await this.prisma.notification.create({ data: { ...base, body: `[hub notice] ${i.template}`, status: "QUEUED", provider: "kiorex-hub" } });
      await this.hub!.enqueueFor({ id: notice.id, orgId: i.orgId, channel: kind, recipient: i.recipient, template: i.template, locale, recipientRef: i.recipientRef, refId: i.refId }, vars, false)
        .catch((e) => this.prisma.notification.update({ where: { id: notice.id }, data: { status: "FAILED", error: String((e as Error).message ?? "COMMS_FAILED").slice(0, 200) } }));
      return doc;
    }
    if (mode === "primary") {
      const row = await this.prisma.notification.create({ data: { ...base, status: "QUEUED", provider: "kiorex-hub" } });
      try { await this.hub!.enqueueFor({ id: row.id, orgId: i.orgId, channel: kind, recipient: i.recipient, template: i.template, locale, recipientRef: i.recipientRef, refId: i.refId }, vars, false); return row; }
      catch (e) {
        // the hub request could not be built (contract, template or recipient problem): never lose the message, send it the existing way and keep the reason
        const reason = String((e as Error).message ?? "COMMS_FAILED").slice(0, 120);
        this.log.warn(`comms primary build failed (${reason}); existing sender used`);
        await this.prisma.notification.delete({ where: { id: row.id } }).catch(() => undefined);
        const sent = await this.sendLegacy(i, kind, base, locale, vars, body);
        return this.prisma.notification.update({ where: { id: sent.id }, data: { error: `${sent.error ? `${sent.error}; ` : ""}hub fallback: ${reason}`.slice(0, 200) } });
      }
    }
    const legacy = await this.sendLegacy(i, kind, base, locale, vars, body);
    if (mode === "shadow") await this.hub!.enqueueFor({ id: legacy.id, orgId: i.orgId, channel: kind, recipient: i.recipient, template: i.template, locale, recipientRef: i.recipientRef, refId: i.refId }, vars, true).catch((e) => this.log.warn(`comms shadow enqueue failed (${String((e as Error).message).slice(0, 60)})`));
    return legacy;
  }

  private async sendLegacy(i: SendInput, kind: "SMS" | "EMAIL" | "WHATSAPP", base: { orgId: string; channel: SendInput["channel"]; recipient: string; template: string; locale: string; body: string; refType?: string; refId?: string }, locale: "en" | "ar", vars: Record<string, string | number>, body: string) {
    const provider = messageProvider(kind, process.env, NotificationsService.fetchImpl);
    const row = await this.prisma.notification.create({ data: { ...base, status: "QUEUED", provider: provider.name } });
    try {
      const cfg = providerConfig(kind);
      const r = await provider.send({ channel: kind, to: i.recipient, from: cfg.senderId, templateId: i.template, locale, subject: kind === "EMAIL" ? renderSubject(i.template, locale, vars) : undefined, text: body, params: vars, reference: row.id, idempotencyKey: row.id });
      return this.prisma.notification.update({ where: { id: row.id }, data: { status: "SENT", sentAt: new Date(), providerMessageId: r.providerMessageId, error: null } });
    } catch (e) {
      const code = e instanceof ProviderError ? e.code : "UNEXPECTED";
      this.log.warn(`${kind} send failed (${code}) for notification ${row.id}`);
      return this.prisma.notification.update({ where: { id: row.id }, data: { status: "FAILED", error: `${code}: ${e instanceof ProviderError ? e.message : "unexpected provider failure"}`.slice(0, 200) } });
    }
  }
}

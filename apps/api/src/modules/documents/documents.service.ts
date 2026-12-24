import { Inject, Injectable } from "@nestjs/common";
import { LINE_ORDER } from "../../common/line-order";
import { existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { pdfDocument } from "@kiorly/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, notFound } from "../../common/errors";
import { money } from "../../common/money";
import { SALE_LINE_ORDER } from "../../common/sale-line-order";
import type { AuthUser } from "../../auth/auth-user";

type Lang = "ar" | "en";
let cached: { path: string; font: pdfDocument.Font } | null = null;

/** The licensed Arabic-capable TrueType font (KX_PDF_FONT_PATH). Without it the server PDF is unavailable and the HTML print stays (S17 human/vendor item). */
export function pdfFont(env: NodeJS.ProcessEnv = process.env): pdfDocument.Font {
  const path = env.KX_PDF_FONT_PATH?.trim();
  if (!path || !existsSync(path)) throw new DomainError("PDF_FONT_NOT_CONFIGURED", "Server PDFs need the Arabic font file (KX_PDF_FONT_PATH); print from the browser meanwhile", 503);
  if (cached?.path === path) return cached.font;
  try { cached = { path, font: pdfDocument.parseTrueType(readFileSync(path)) }; } catch (e) { throw new DomainError("PDF_FONT_INVALID", `The configured font cannot be used (${(e as Error).message.slice(0, 80)})`, 503); }
  return cached.font;
}
const code = () => randomBytes(8).toString("base64url").replace(/[-_]/g, "").slice(0, 10).toUpperCase().padEnd(10, "X");
const fmtDate = (d: Date, lang: Lang) => new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: process.env.MARKET_TZ ?? "Africa/Cairo" }).format(d);

/**
 * S17 server documents on the shared engine (Arabic shaping, bidi, embedded font subset with ToUnicode, verification QR and seal footer): the sale
 * invoice and the patient's medication sheet as real PDFs. Each PDF is recorded by its content hash and gets a verification code; the public verify
 * page answers only whether it is genuine (pharmacy, document type, date), never its content. Tax numbers are printed as recorded (ADR-011: no filing).
 */
@Injectable()
export class DocumentsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private verifyBase(env: NodeJS.ProcessEnv = process.env) { return (env.PHARMACY_PUBLIC_WEB_URL?.trim() || "http://localhost:5173").replace(/\/+$/, ""); }

  private async seal(u: AuthUser, docType: string, refId: string, spec: pdfDocument.DocumentSpec) {
    pdfFont(); // no font, no PDF: nothing is recorded for a document that cannot be produced
    const hash = pdfDocument.documentHash(spec);
    const existing = await this.prisma.documentSeal.findUnique({ where: { orgId_docType_refId_documentHash: { orgId: u.orgId, docType, refId, documentHash: hash } } });
    const row = existing ?? await this.prisma.documentSeal.create({ data: { orgId: u.orgId, docType, refId, documentHash: hash, verificationCode: code(), createdBy: u.userId } });
    return { verificationCode: row.verificationCode, verifyUrl: `${this.verifyBase()}/verify/${row.verificationCode}` };
  }

  private render(spec: pdfDocument.DocumentSpec, seal: { verificationCode: string; verifyUrl: string }, lang: Lang, id: string) {
    const font = pdfFont();
    try {
      return pdfDocument.renderPdf(spec, font, { documentId: id, seal: { ...seal, labels: lang === "ar" ? { code: "رمز التحقق", verify: "تحقق من المستند", seal: "مستند صادر من كيورلي فارمسي" } : { code: "Verification code", verify: "Verify this document", seal: "Issued by Kiorly Pharmacy" } } });
    } catch (e) {
      if (e instanceof pdfDocument.DocumentError) throw new DomainError(e.code, e.message, 422);
      throw e;
    }
  }

  async saleInvoice(u: AuthUser, saleId: string, lang: Lang) {
    const sale = await this.prisma.sale.findFirst({ where: { id: saleId, orgId: u.orgId }, include: { lines: { orderBy: SALE_LINE_ORDER }, payments: true } });
    if (!sale) throw notFound("Sale", saleId);
    const [tenant, branch, drugs] = await Promise.all([
      this.prisma.tenant.findUniqueOrThrow({ where: { id: u.orgId }, select: { name: true, settings: true } }),
      this.prisma.branch.findUniqueOrThrow({ where: { id: sale.branchId }, select: { name: true, address: true, licenceNo: true, phone: true } }),
      this.prisma.drug.findMany({ where: { id: { in: sale.lines.map((l) => l.drugId) } }, select: { id: true, brandName: true, brandNameAr: true, strength: true } }),
    ]);
    const s = (tenant.settings ?? {}) as { taxNumber?: string; commercialRegister?: string; currency?: string };
    const ar = lang === "ar"; const dn = new Map(drugs.map((d) => [d.id, `${(ar && d.brandNameAr) || d.brandName} ${d.strength}`]));
    const L = (en: string, a: string) => (ar ? a : en);
    const spec: pdfDocument.DocumentSpec = {
      direction: ar ? "rtl" : "ltr", title: `${tenant.name} · ${L("Invoice", "فاتورة")} ${sale.receiptNo ?? ""}`.trim(), createdAt: new Date().toISOString(), pageSize: "A5",
      footerText: L("Prices include VAT where shown. Keep this invoice for returns.", "الأسعار شاملة ضريبة القيمة المضافة حيث تظهر. احتفظ بالفاتورة للمرتجعات."),
      blocks: [
        { kind: "title", text: `${tenant.name} · ${L("Invoice", "فاتورة")}` },
        { kind: "fields", rows: [[L("Branch", "الفرع"), branch.name], ...(branch.address ? [[L("Address", "العنوان"), branch.address] as [string, string]] : []), ...(branch.licenceNo ? [[L("Licence", "الترخيص"), branch.licenceNo] as [string, string]] : []), ...(s.taxNumber ? [[L("Tax number", "الرقم الضريبي"), s.taxNumber] as [string, string]] : []), ...(s.commercialRegister ? [[L("Commercial register", "السجل التجاري"), s.commercialRegister] as [string, string]] : []), [L("Receipt", "رقم الإيصال"), sale.receiptNo ?? sale.id.slice(-8)], [L("Date", "التاريخ"), fmtDate(sale.soldAt, lang)]] },
        { kind: "rule" },
        { kind: "table", columns: [L("Item", "الصنف"), L("Qty", "الكمية"), L("Price", "السعر"), L("Total", "الإجمالي")], widths: [0.52, 0.12, 0.18, 0.18], align: ["start", "end", "end", "end"], rows: sale.lines.map((l) => [dn.get(l.drugId) ?? l.drugId, String(l.quantity), money(l.unitPrice), money(Number(l.unitPrice) * l.quantity - Number(l.discount))]) },
        { kind: "fields", rows: [[L("Subtotal", "المجموع"), money(sale.subtotal)], ...(Number(sale.discountTotal) > 0 ? [[L("Discount", "الخصم"), money(sale.discountTotal)] as [string, string]] : []), [L("VAT included", "ضريبة القيمة المضافة المضمنة"), money(sale.vatTotal)], [L("Total", "الإجمالي"), `${money(sale.total)} ${s.currency ?? "EGP"}`], ...sale.payments.map((p) => [L(`Paid (${p.method.toLowerCase().replace(/_/g, " ")})`, `مدفوع (${PAY_AR[p.method] ?? p.method})`), money(p.amount)] as [string, string])] },
      ],
    };
    const seal = await this.seal(u, "SALE_INVOICE", sale.id, spec);
    await this.audit(u, "document.sale_invoice", sale.id, seal.verificationCode);
    return { pdf: this.render(spec, seal, lang, sale.id), name: `invoice-${sale.receiptNo ?? sale.id}.pdf` };
  }

  /** The patient's medication sheet for a dispensing: medicines, directions and the pharmacist's counselling notes, in the patient's language. */
  async medicationSheet(u: AuthUser, dispensingId: string, lang: Lang) {
    const d = await this.prisma.dispensing.findFirst({ where: { id: dispensingId, orgId: u.orgId }, include: { lines: { orderBy: LINE_ORDER } } });
    if (!d) throw notFound("Dispensing", dispensingId);
    if (!["SIGNED_OFF", "DISPENSED"].includes(d.status)) throw new DomainError("SHEET_NOT_READY", "The medication sheet prints after the pharmacist signs off", 409);
    const [tenant, rxLines, drugs, pharmacist] = await Promise.all([
      this.prisma.tenant.findUniqueOrThrow({ where: { id: u.orgId }, select: { name: true } }),
      d.prescriptionId ? this.prisma.prescriptionLine.findMany({ where: { prescriptionId: d.prescriptionId }, select: { drugId: true, directions: true } }) : Promise.resolve([]),
      this.prisma.drug.findMany({ where: { id: { in: d.lines.map((l) => l.drugId) } }, select: { id: true, brandName: true, brandNameAr: true, strength: true } }),
      d.pharmacistId ? this.prisma.staffUser.findUnique({ where: { id: d.pharmacistId }, select: { displayName: true } }) : Promise.resolve(null),
    ]);
    const ar = lang === "ar"; const L = (en: string, a: string) => (ar ? a : en);
    const name = (id: string) => { const x = drugs.find((y) => y.id === id); return x ? `${(ar && x.brandNameAr) || x.brandName} ${x.strength}` : id; };
    const spec: pdfDocument.DocumentSpec = {
      direction: ar ? "rtl" : "ltr", title: `${tenant.name} · ${L("Your medicines", "أدويتك")}`, createdAt: new Date().toISOString(), pageSize: "A5",
      footerText: L("Ask your pharmacist if anything is unclear. Keep medicines out of reach of children.", "اسأل الصيدلي عن أي شيء غير واضح. احفظ الأدوية بعيدًا عن متناول الأطفال."),
      blocks: [
        { kind: "title", text: `${tenant.name} · ${L("Your medicines", "أدويتك")}` },
        { kind: "table", columns: [L("Medicine", "الدواء"), L("Qty", "الكمية"), L("How to take", "طريقة الاستخدام")], widths: [0.38, 0.12, 0.5], align: ["start", "end", "start"], rows: d.lines.map((l) => [name(l.drugId), String(l.quantity), rxLines.find((r) => r.drugId === l.drugId)?.directions ?? L("As directed by your doctor", "حسب تعليمات الطبيب")]) },
        ...(d.counsellingNotes ? [{ kind: "heading" as const, text: L("Pharmacist's advice", "نصيحة الصيدلي") }, { kind: "paragraph" as const, text: d.counsellingNotes }] : []),
        { kind: "fields", rows: [[L("Pharmacist", "الصيدلي"), pharmacist?.displayName ?? "—"], [L("Date", "التاريخ"), fmtDate(d.signedOffAt ?? new Date(), lang)]] },
      ],
    };
    const seal = await this.seal(u, "MEDICATION_SHEET", d.id, spec);
    await this.audit(u, "document.medication_sheet", d.id, seal.verificationCode);
    return { pdf: this.render(spec, seal, lang, d.id), name: `medicines-${d.id.slice(-8)}.pdf` };
  }

  /** Public: is this a genuine document? Answers the pharmacy, the type and the date only. */
  async verify(codeIn: string) {
    const c = codeIn.trim().toUpperCase();
    if (!/^[A-Z0-9]{10}$/.test(c)) return { valid: false };
    const s = await this.prisma.documentSeal.findUnique({ where: { verificationCode: c } });
    if (!s) return { valid: false };
    const t = await this.prisma.tenant.findUnique({ where: { id: s.orgId }, select: { name: true } });
    return { valid: true, pharmacy: t?.name ?? null, docType: s.docType, issuedAt: s.createdAt.toISOString(), documentHash: s.documentHash };
  }

  private async audit(u: AuthUser, action: string, id: string, code: string) { await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action, entityType: "DocumentSeal", entityId: id, meta: { code } } }); }
}

const PAY_AR: Record<string, string> = { CASH: "نقدي", CARD: "بطاقة", INSTAPAY: "إنستاباي", FAWRY: "فوري", WALLET: "محفظة", CUSTOMER_CREDIT: "آجل", LOYALTY_POINTS: "نقاط", INSURANCE: "تأمين", KIORLY_PREPAID: "مدفوع مسبقًا" };

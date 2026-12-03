import { expect, test, type Page } from "@playwright/test";

/**
 * Public supplier order page (contracts 1.43.0) in English and Arabic (RTL). The API is stubbed at the network layer (the flag is launch-locked OFF on
 * the dev stack; the server side is covered by apps/api/test/supplier-order-link.e2e.test.ts): business data only, decline needs a reason, a proposal
 * sends only the changed lines and the date, the staff bearer token is never sent, and link errors show their own message.
 */
const TOKEN = `sl1${"A".repeat(22)}${"b".repeat(43)}`;
const VIEW = { reference: "PO-1042", documentKind: "PURCHASE_ORDER", buyer: { name: "Delta Pharmacy", phone: "+201000000000" }, linkStatus: "ACTIVE", expiresAt: "2026-12-10T10:00:00Z",
  requestedDeliveryDate: "2026-12-08", deliveryAddress: { name: "Main branch", line1: "12 Nile St" }, currency: "EGP", total: "200.00",
  lines: [{ lineId: "l1", description: "Amoxicillin 500 mg capsule 20", quantity: 10, unit: "pack", unitPrice: "10.00" }, { lineId: "l2", description: "Paracetamol 500 mg tablet 20", quantity: 4, unit: "pack", unitPrice: "25.00" }] };

async function stub(page: Page, view: object | { error: string; status: number }) {
  const posted: Array<{ body: Record<string, unknown>; auth?: string }> = [];
  await page.route(`**/api/v1/public/supplier-orders/${TOKEN}/responses`, async (r) => {
    const body = JSON.parse(r.request().postData() ?? "{}"); posted.push({ body, auth: r.request().headers()["authorization"] });
    await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: "RECORDED", response: { action: body.action, at: "2026-12-04T09:00:00Z", ...(body.reason ? { reason: body.reason } : {}), ...(body.action === "PROPOSE_CHANGES" ? { decision: "PENDING" } : {}) } }) });
  });
  await page.route(`**/api/v1/public/supplier-orders/${TOKEN}`, (r) => ("error" in view ? r.fulfill({ status: view.status, contentType: "application/json", body: JSON.stringify({ statusCode: view.status, code: view.error }) }) : r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(view) })));
  return posted;
}
const setLang = (page: Page, lang: "en" | "ar") => page.addInitScript((l) => { localStorage.setItem("kiorly.lang", l); localStorage.setItem("kiorly.token", "staff-session-token-must-not-leak"); }, lang);

for (const lang of ["en", "ar"] as const) {
  const T = lang === "ar"
    ? { title: "أمر شراء PO-1042", decline: "رفض", propose: "اقتراح تعديلات", send: "إرسال الرد", needReason: "يرجى ذكر سبب الرفض.", reason: "السبب (مطلوب)", recorded: "تم تسجيل ردك", newQty: "الكمية المقترحة", date: "تاريخ التسليم المقترح", expired: "انتهت صلاحية هذا الرابط. اطلب من الصيدلية رابطاً جديداً.", pending: "بانتظار موافقة الصيدلية" }
    : { title: "Purchase order PO-1042", decline: "Decline", propose: "Propose changes", send: "Send answer", needReason: "Please give a reason for declining.", reason: "Reason (required)", recorded: "Your answer was recorded", newQty: "Your quantity", date: "Proposed delivery date", expired: "This link has expired. Ask the pharmacy for a new one.", pending: "Waiting for the pharmacy's approval" };

  test(`supplier declines with a reason (${lang})`, async ({ page }) => {
    await setLang(page, lang); const posted = await stub(page, VIEW);
    await page.goto(`/supplier-orders/${TOKEN}`);
    await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    await expect(page.getByText(T.title)).toBeVisible(); await expect(page.getByText("Amoxicillin 500 mg capsule 20")).toBeVisible();
    await page.getByLabel(T.decline).check(); await page.getByRole("button", { name: T.send }).click();
    await expect(page.getByText(T.needReason)).toBeVisible(); expect(posted).toHaveLength(0);
    await page.getByLabel(T.reason).fill("Out of stock until January"); await page.getByRole("button", { name: T.send }).click();
    await expect(page.getByText(T.recorded)).toBeVisible();
    expect(posted).toHaveLength(1); expect(posted[0]!.body).toMatchObject({ action: "DECLINE", reason: "Out of stock until January" }); expect(posted[0]!.auth).toBeUndefined();
    expect(String(posted[0]!.body.idempotencyKey)).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
  });

  test(`supplier proposes a smaller quantity and a date (${lang})`, async ({ page }) => {
    await setLang(page, lang); const posted = await stub(page, VIEW);
    await page.goto(`/supplier-orders/${TOKEN}`);
    await page.getByLabel(T.propose).check();
    await page.getByLabel(`${T.newQty} Amoxicillin 500 mg capsule 20`).fill("6");
    await page.getByLabel(T.date).fill("2027-01-15");
    await page.getByRole("button", { name: T.send }).click();
    await expect(page.getByText(T.pending)).toBeVisible();
    expect(posted[0]!.body).toMatchObject({ action: "PROPOSE_CHANGES", lines: [{ lineId: "l1", quantity: 6 }], proposedDeliveryDate: "2027-01-15" });
  });

  test(`an expired link shows its own message (${lang})`, async ({ page }) => {
    await setLang(page, lang); await stub(page, { error: "LINK_EXPIRED", status: 410 });
    await page.goto(`/supplier-orders/${TOKEN}`);
    await expect(page.getByRole("alert")).toHaveText(T.expired);
  });
}

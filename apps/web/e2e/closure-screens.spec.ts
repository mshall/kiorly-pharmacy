import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { API, apiLogin, demo, login } from "./helpers";

/**
 * 2 Dec 2026 closure screens, in English and Arabic (RTL): the e-prescription partial-dispensing and three-way-match policies (Settings, audited on the server),
 * the three-way match of a received purchase order with a maker-checker acceptance by a second person (Purchasing), and the failed-events card (Settings, System).
 */
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

for (const lang of ["en", "ar"] as const) {
  test(`policies and failed events in ${lang}`, async ({ page, request }) => {
    await login(page, demo.owner, lang);
    await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    await page.goto("/settings?tab=regional");
    const partial = page.getByLabel(lang === "ar" ? "الصرف الجزئي للوصفات الإلكترونية" : "Partial dispensing of e-prescriptions");
    const match = page.getByLabel(lang === "ar" ? "المطابقة الثلاثية (الطلب والاستلام والفاتورة)" : "Three-way match (order, receipt, invoice)");
    await expect(partial).toBeVisible(); await expect(match).toBeVisible();
    await partial.selectOption("REASON_REQUIRED");
    await page.getByRole("button", { name: lang === "ar" ? "حفظ" : "Save", exact: true }).click();
    const token = await apiLogin(request, demo.owner);
    await expect.poll(async () => ((await (await request.get(`${API}/api/v1/settings`, { headers: { Authorization: `Bearer ${token}` } })).json()) as { settings: { erxPartialFill?: string } }).settings.erxPartialFill).toBe("REASON_REQUIRED");
    await partial.selectOption("ALLOW");
    await page.getByRole("button", { name: lang === "ar" ? "حفظ" : "Save", exact: true }).click();
    await page.goto("/settings?tab=system");
    await expect(page.getByText(lang === "ar" ? "أحداث إلى Kiorex لم تُرسل" : "Events to Kiorex that failed")).toBeVisible();
  });
}

test("three-way match: owner receives over the order price; a manager (second person) accepts the variance in Arabic", async ({ page, request }) => {
  const owner = await apiLogin(request, demo.owner);
  const h = { Authorization: `Bearer ${owner}` };
  const me = await (await request.get(`${API}/api/v1/auth/me`, { headers: h })).json() as { branches?: Array<{ id: string }>; branchId?: string | null };
  const branchId = me.branchId ?? me.branches?.[0]?.id;
  expect(branchId).toBeTruthy();
  const sup = await (await request.post(`${API}/api/v1/suppliers`, { headers: h, data: { name: `Match Supplier ${randomUUID().slice(0, 4)}`, phone: "01000000009", email: "match@example.test" } })).json() as { id: string };
  const drug = await (await request.post(`${API}/api/v1/catalogue/drugs`, { headers: h, data: { brandName: `Match-${randomUUID().slice(0, 4)}`, activeIngredient: `match-${randomUUID().slice(0, 4)}`, strength: "10 mg", dosageForm: "tablet", packSize: "10", price: "20.00" } })).json() as { id: string };
  const po = await (await request.post(`${API}/api/v1/purchase-orders`, { headers: h, data: { branchId, supplierId: sup.id, lines: [{ drugId: drug.id, qtyOrdered: 10, unitCost: "10.00" }] } })).json() as { id: string; poNumber: string };
  expect((await request.post(`${API}/api/v1/purchase-orders/${po.id}/send`, { headers: h, data: { via: "EMAIL" } })).ok()).toBeTruthy();
  const rc = await request.post(`${API}/api/v1/inventory/receipts`, { headers: h, data: { branchId, purchaseOrderId: po.id, supplierId: sup.id, invoiceTotal: "130.00", lines: [{ drugId: drug.id, lotNumber: `M-${randomUUID().slice(0, 4)}`, expiryDate: day(300), quantity: 10, unitCost: "12.00" }] } });
  expect(rc.ok(), await rc.text()).toBeTruthy();

  await login(page, demo.manager, "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.goto("/purchasing");
  await page.getByRole("tab", { name: /أوامر الشراء|طلبات الشراء|Purchase orders/ }).first().click();
  const row = page.getByRole("row").filter({ hasText: po.poNumber });
  await row.getByRole("button", { name: "المطابقة الثلاثية" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("توجد فروق")).toBeVisible();
  await dialog.getByLabel("لماذا يُقبل الفرق؟").fill("زيادة سعر المورد متفق عليها هاتفيًا");
  await dialog.getByRole("button", { name: "قبول الفرق" }).click();
  await expect(dialog.getByText("تم قبول الفرق", { exact: false }).first()).toBeVisible();
});

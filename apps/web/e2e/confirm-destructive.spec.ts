import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { API, apiLogin, demo, login } from "./helpers";

/** Destructive actions ask first (UX pass, 3 Dec 2026): cancelling a draft purchase order opens a dialog with focus on "Keep"; Escape keeps the order; confirming cancels it. EN and AR. */
for (const lang of ["en", "ar"] as const) {
  test(`cancel purchase order asks first (${lang})`, async ({ page, request }) => {
    const token = await apiLogin(request, demo.owner); const h = { Authorization: `Bearer ${token}` };
    const me = await (await request.get(`${API}/api/v1/auth/me`, { headers: h })).json() as { branches?: Array<{ id: string }>; branchId?: string | null };
    const branchId = me.branchId ?? me.branches?.[0]?.id;
    const sup = await (await request.post(`${API}/api/v1/suppliers`, { headers: h, data: { name: `Confirm Supplier ${randomUUID().slice(0, 4)}`, phone: "01000000009" } })).json() as { id: string };
    const drug = await (await request.post(`${API}/api/v1/catalogue/drugs`, { headers: h, data: { brandName: `Confirm-${randomUUID().slice(0, 4)}`, activeIngredient: `confirm-${randomUUID().slice(0, 4)}`, strength: "10 mg", dosageForm: "tablet", packSize: "10", price: "20.00" } })).json() as { id: string };
    const po = await (await request.post(`${API}/api/v1/purchase-orders`, { headers: h, data: { branchId, supplierId: sup.id, lines: [{ drugId: drug.id, qtyOrdered: 3, unitCost: "10.00" }] } })).json() as { id: string; poNumber: string };
    const status = async () => ((await (await request.get(`${API}/api/v1/purchase-orders/${po.id}`, { headers: h })).json()) as { status: string }).status;

    await login(page, demo.owner, lang);
    await page.goto("/purchasing");
    await page.getByRole("tab", { name: lang === "ar" ? /أوامر الشراء/ : /Purchase orders/ }).click();
    const row = page.getByRole("row").filter({ hasText: po.poNumber });
    await row.getByRole("button", { name: lang === "ar" ? "إلغاء" : "Cancel", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: lang === "ar" ? "إبقاء" : "Keep" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await status()).toBe("DRAFT");
    await row.getByRole("button", { name: lang === "ar" ? "إلغاء" : "Cancel", exact: true }).click();
    await page.getByTestId("confirm-action").click();
    await expect.poll(status).toBe("CANCELLED");
  });
}

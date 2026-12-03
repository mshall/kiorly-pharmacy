import { expect, test, type APIRequestContext } from "@playwright/test";
import { API, apiLogin, demo, login } from "./helpers";

/**
 * Per-journey validation and states (UX pass, 3 Dec 2026). Errors sit next to the field they are about, are announced (role=alert),
 * and nothing invalid is recorded. EN and AR.
 */
async function ensureShift(request: APIRequestContext) {
  const token = await apiLogin(request, demo.owner); const h = { Authorization: `Bearer ${token}` };
  const me = await (await request.get(`${API}/api/v1/auth/me`, { headers: h })).json() as { branches: Array<{ id: string; code: string }> };
  const branchId = me.branches.find((b) => b.code === "MAIN")!.id;
  const cur = await request.get(`${API}/api/v1/pos/shifts/current`, { params: { branchId }, headers: h });
  const body = await cur.text();
  if (!body || body === "null") await request.post(`${API}/api/v1/pos/shifts/open`, { headers: h, data: { branchId, openingFloat: "100.00" } });
}

for (const lang of ["en", "ar"] as const) {
  test(`POS payment amount is validated next to the field (${lang})`, async ({ page, request }) => {
    await ensureShift(request);
    await login(page, demo.owner, lang);
    await page.goto("/pos");
    await page.getByRole("list", { name: lang === "ar" ? "المنتجات" : "Products" }).getByRole("button").first().click();
    await page.keyboard.press("F9");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const amount = dialog.getByRole("textbox", { name: lang === "ar" ? "المبلغ" : "Amount" });
    await amount.fill("abc");
    await amount.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText(lang === "ar" ? "أكبر من صفر" : "above 0");
    await expect(amount).toHaveAttribute("aria-invalid", "true");
    await expect(dialog.getByRole("list", { name: lang === "ar" ? "المدفوعات المضافة" : "Payments added" })).toHaveCount(0);
    // typing clears the message; an empty amount takes the amount due
    await amount.fill("");
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await amount.press("Enter");
    await expect(dialog.getByRole("list", { name: lang === "ar" ? "المدفوعات المضافة" : "Payments added" }).getByRole("listitem")).toHaveCount(1);
    await expect(dialog.getByRole("button", { name: lang === "ar" ? /إتمام|إكمال/ : /Complete/ })).toBeEnabled();
  });
}

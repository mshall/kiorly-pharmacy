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

for (const lang of ["en", "ar"] as const) {
  test(`new prescription: needs a medicine, checks quantity, shrinks a large photo and saves (${lang})`, async ({ page }) => {
    const L = lang === "ar"
      ? { add: "روشتة جديدة", save: "حفظ الوصفة", patient: "اسم المريض", presc: "طبيب جديد", drug: "إضافة دواء", scan: "صورة أو مسح للوصفة", need: "دواءً واحدًا", qty: "عددًا صحيحًا", ready: "جاهز للإرسال" }
      : { add: "New prescription", save: "Save prescription", patient: "Patient name", presc: "New prescriber", drug: "Add a drug", scan: "Scan or photo of the prescription", need: "at least one medicine", qty: "whole number", ready: "ready to send" };
    await login(page, demo.pharmacist, lang);
    await page.goto("/rx");
    await page.getByRole("button", { name: L.add }).first().click();
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("textbox", { name: L.patient }).fill("Journey Patient");
    await dlg.getByRole("textbox", { name: L.presc }).fill("Dr Journey");
    await dlg.getByRole("button", { name: L.save }).click();
    await expect(dlg.getByRole("alert").filter({ hasText: L.need })).toBeVisible();

    // keyboard pick from the drug combobox
    const combo = dlg.getByRole("combobox", { name: L.drug });
    await combo.fill("Amo");
    await expect(dlg.getByRole("listbox", { name: L.drug }).getByRole("option").first()).toBeVisible();
    await combo.press("ArrowDown"); await combo.press("Enter");
    await expect(dlg.getByRole("alert").filter({ hasText: L.need })).toHaveCount(0);
    const qty = dlg.getByRole("spinbutton", { name: lang === "ar" ? "الكمية" : "Qty", exact: true });
    await qty.fill("0");
    await dlg.getByRole("button", { name: L.save }).click();
    await expect(dlg.getByText(L.qty).first()).toBeVisible();
    await expect(qty).toHaveAttribute("aria-invalid", "true");
    await qty.fill("2");

    // a 2400x1800 document-like photo (paper grain plus handwriting-like lines) is far above the API's 100 kB JSON bound; it is shrunk in the browser and the save goes through
    const png = await page.evaluate(() => {
      const c = document.createElement("canvas"); c.width = 2400; c.height = 1800; const x = c.getContext("2d")!;
      const d = x.createImageData(2400, 1800); let r = 7;
      for (let i = 0; i < d.data.length; i += 4) { r = (r * 1103515245 + 12345) & 0x7fffffff; const v = 236 + (r % 14); d.data[i] = v; d.data[i + 1] = v - 3; d.data[i + 2] = v - 8; d.data[i + 3] = 255; }
      x.putImageData(d, 0, 0); x.fillStyle = "#1d2a6b"; x.font = "56px serif";
      for (let line = 0; line < 22; line++) x.fillText(`Rx ${line + 1}: Amoxicillin 500 mg, one capsule three times daily for 7 days`, 120, 140 + line * 74);
      return c.toDataURL("image/png").split(",")[1]!;
    });
    const buf = Buffer.from(png, "base64");
    expect(buf.length).toBeGreaterThan(500_000);
    await dlg.getByLabel(L.scan).setInputFiles({ name: "rx-photo.png", mimeType: "image/png", buffer: buf });
    await expect(dlg.getByText(L.ready)).toBeVisible({ timeout: 20_000 });
    await dlg.getByRole("button", { name: L.save }).click();
    await expect(page).toHaveURL(/\/rx\/[0-9a-z-]+$/i, { timeout: 20_000 });
  });
}

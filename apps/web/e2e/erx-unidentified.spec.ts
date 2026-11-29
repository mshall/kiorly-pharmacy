import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { PARTNER_DEV_DEFAULTS, signWebhook, WEBHOOK_HEADERS } from "@kiorex/contracts";
import { API, demo, login } from "./helpers";

/** eRx follow-up: a free-text medicine with no ingredient shows "needs a pharmacist to identify the medicine"; the pharmacist identifies it from the catalogue (EN and AR/RTL). */
const KX = PARTNER_DEV_DEFAULTS.pharmacy;

async function sendFreeText(request: APIRequestContext, text: string) {
  const eventId = `ev_e2e_${randomUUID()}`;
  const body = JSON.stringify({ eventId, type: "PrescriptionIssued", aggregateType: "Prescription", aggregateId: `rx_${eventId}`, target: "KIOREX", occurredAt: new Date().toISOString(),
    data: { prescriptionId: `rx_${eventId}`, encounterId: "enc_e2e", clinicId: "clinic_e2e", patientRef: `sub_${eventId.slice(-10)}`, prescriberId: "clin_e2e_001", consentToken: "ct_e2e_consent_1", issuedAt: new Date().toISOString(), items: [{ activeIngredient: "", drugName: text, quantity: 2, quantitySource: "PRESCRIBER", dose: "1 capsule 3 times daily" }] } });
  const s = signWebhook({ secret: KX.webhookSecret, body, eventType: "PrescriptionIssued", eventId });
  const r = await request.post(`${API}/api/v1/webhooks/kiorex`, { headers: { ...s.headers, [WEBHOOK_HEADERS.clientKey]: KX.clientKey, "content-type": "application/json" }, data: body });
  expect(r.ok(), await r.text()).toBeTruthy();
  return ((await r.json()) as { prescriptionId: string }).prescriptionId;
}
async function axe(page: Page, include: string, name: string) {
  await page.waitForTimeout(600);
  const r = await new AxeBuilder({ page }).include(include).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${name}: ${v.id}`), JSON.stringify(bad.map((v) => ({ id: v.id, n: v.nodes.slice(0, 2).map((x) => x.html) })))).toEqual([]);
}

test.describe("eRx free-text medicine needs a pharmacist to identify it", () => {
  for (const lang of ["en", "ar"] as const) {
    test(`shows the notice, blocks validation, the pharmacist identifies it (${lang})`, async ({ page, request }) => {
      const rxId = await sendFreeText(request, "Amoxirex");
      await login(page, demo.pharmacist, lang);
      await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
      await page.goto(`/rx/${rxId}`);
      const box = page.getByTestId("rx-line-needs-id");
      await expect(box).toBeVisible({ timeout: 30_000 });
      await expect(box).toContainText(lang === "ar" ? "يحتاج إلى صيدلي لتحديد الدواء" : "Needs a pharmacist to identify the medicine");
      await axe(page, '[data-testid="rx-line-needs-id"]', `needs-id-${lang}`);
      await page.getByRole("button", { name: lang === "ar" ? "اعتماد الوصفة" : "Validate prescription" }).first().click();
      await expect(page.getByText(/free-text medicine with no ingredient/).first()).toBeVisible({ timeout: 30_000 });
      const select = box.getByRole("combobox");
      await expect.poll(async () => await select.locator("option").count(), { timeout: 30_000 }).toBeGreaterThan(1);
      await select.selectOption({ index: 1 });
      await box.getByRole("button", { name: lang === "ar" ? "تحديد الدواء" : "Identify the medicine" }).click();
      await expect(page.getByTestId("rx-line-identified")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("rx-line-identified")).toContainText(lang === "ar" ? "حدّده صيدلي" : "Identified by a pharmacist");
    });
  }
});

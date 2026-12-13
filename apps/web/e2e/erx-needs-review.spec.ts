import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { PARTNER_DEV_DEFAULTS, signWebhook, WEBHOOK_HEADERS } from "@kiorly/contracts";
import { API, apiLogin, demo, login, sendERx } from "./helpers";

/** eRx: the prescriber cancels after the pharmacy prepared a dispensing; the pharmacist reviews it in the Needs review queue (EN and AR/RTL). */
const KX = PARTNER_DEV_DEFAULTS.pharmacy;

async function cancelEvent(request: APIRequestContext, rxRef: string) {
  const eventId = `ev_e2e_${randomUUID()}`;
  const body = JSON.stringify({ eventId, type: "PrescriptionCancelled", aggregateType: "Prescription", aggregateId: rxRef, target: "KIOREX", occurredAt: new Date().toISOString(),
    data: { prescriptionId: rxRef, encounterId: "enc_e2e", clinicId: "clinic_e2e", patientRef: "pat_e2e_nr", version: 1, reasonCode: "SAFETY", cancelledAt: new Date().toISOString(), cancelledBy: { id: "clin_e2e_001" } } });
  const s = signWebhook({ secret: KX.webhookSecret, body, eventType: "PrescriptionCancelled", eventId });
  const r = await request.post(`${API}/api/v1/webhooks/kiorex`, { headers: { ...s.headers, [WEBHOOK_HEADERS.clientKey]: KX.clientKey, "content-type": "application/json" }, data: body });
  expect(r.ok(), await r.text()).toBeTruthy();
}

/** An e-Rx with one prepared (signed off, stock reserved) dispensing, then cancelled by the prescriber. */
async function cancelledWithOpenDispensing(request: APIRequestContext) {
  const token = await apiLogin(request, demo.pharmacist);
  const h = { Authorization: `Bearer ${token}` };
  const me = await (await request.get(`${API}/api/v1/auth/me`, { headers: h })).json();
  const branchId = me.branches.find((b: { code: string }) => b.code === "MAIN").id as string;
  const { prescriptionId } = await sendERx(request, "amoxicillin", "500 mg", 2);
  const rx = await (await request.get(`${API}/api/v1/prescriptions/${prescriptionId}`, { headers: h })).json();
  expect((await request.post(`${API}/api/v1/prescriptions/${prescriptionId}/validate`, { headers: h })).ok()).toBeTruthy();
  const stock = await (await request.get(`${API}/api/v1/inventory/stock`, { params: { q: "Amoxirex" }, headers: h })).json();
  const drugId = stock.items[0].drugId as string;
  const d = await request.post(`${API}/api/v1/dispensings`, { headers: h, data: { branchId, prescriptionId, items: [{ drugId, quantity: 1 }] } });
  expect(d.ok(), await d.text()).toBeTruthy();
  const dispensingId = (await d.json()).id as string;
  const so = await request.post(`${API}/api/v1/dispensings/${dispensingId}/signoff`, { headers: h, data: {} });
  expect(so.ok(), await so.text()).toBeTruthy();
  await cancelEvent(request, rx.sourceRxRef as string);
  return { prescriptionId, dispensingId, h };
}

async function axe(page: Page, include: string, name: string) {
  await page.waitForTimeout(800);
  const r = await new AxeBuilder({ page }).include(include).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${name}: ${v.id}`), JSON.stringify(bad.map((v) => ({ id: v.id, n: v.nodes.slice(0, 2).map((x) => x.html) })))).toEqual([]);
}

test.describe("eRx needs-review queue", () => {
  for (const lang of ["en", "ar"] as const) {
    test(`pharmacist reviews a withdrawn prescription: reason, state, release the reservation, resolve with a note (${lang})`, async ({ page, request }) => {
      const { prescriptionId, dispensingId, h } = await cancelledWithOpenDispensing(request);
      await login(page, demo.pharmacist, lang);
      await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
      await page.goto("/rx");
      await page.getByRole("tab", { name: lang === "ar" ? /تحتاج مراجعة/ : /Needs review/ }).click();
      const row = page.locator(`[data-testid="rx-review-row"][data-rx-id="${prescriptionId}"]`);
      await expect(row).toBeVisible({ timeout: 30_000 });
      await expect(row).toContainText(lang === "ar" ? "ألغاها الطبيب" : "Cancelled by the prescriber");
      await expect(row).toContainText(lang === "ar" ? "مخاوف تتعلق بالسلامة" : "Safety concern");
      await expect(row).toContainText(lang === "ar" ? "حرّر حجزه" : "release its reservation");
      await axe(page, '[data-testid="rx-review-tab"]', `queue-${lang}`);

      await row.getByTestId("rx-review-act").click();
      const modal = page.getByTestId("rx-review-modal");
      await expect(modal).toBeVisible();
      await expect(page.getByTestId("rx-review-open-row")).toHaveCount(1);
      const resolve = page.getByTestId("rx-review-resolve");
      await page.getByTestId("rx-review-note").fill(lang === "ar" ? "تم التواصل مع المريض" : "Patient called, nothing handed over");
      await expect(resolve).toBeDisabled(); // the reservation is still held
      await axe(page, '[data-testid="rx-review-modal"]', `modal-${lang}`);

      await page.getByTestId("rx-review-release").click();
      await expect(page.getByTestId("rx-review-open-row")).toHaveCount(0, { timeout: 30_000 });
      await expect(resolve).toBeEnabled();
      expect((await (await request.get(`${API}/api/v1/dispensings/${dispensingId}`, { headers: h })).json()).status).toBe("CANCELLED");
      await resolve.click();
      await expect(row).toHaveCount(0, { timeout: 30_000 });

      await page.getByTestId("rx-review-resolved-filter").click();
      const done = page.locator(`[data-testid="rx-review-row"][data-rx-id="${prescriptionId}"]`);
      await expect(done).toBeVisible();
      await expect(done).toContainText(lang === "ar" ? "تم التواصل مع المريض" : "Patient called, nothing handed over");
      await done.getByTestId("rx-review-open").click();
      await expect(page).toHaveURL(new RegExp(`/rx/${prescriptionId}$`));
      const banner = page.getByTestId("rx-lifecycle-banner");
      await expect(banner).toBeVisible();
      await expect(banner).toHaveAttribute("data-needs-review", "false");
      await expect(banner).toContainText(lang === "ar" ? "ألغى الطبيب هذه الروشتة" : "The prescriber cancelled this prescription");
    });
  }

  test("Rx detail shows the withdrawn banner with the review action while the flag is open (dark theme)", async ({ page, request }) => {
    const { prescriptionId } = await cancelledWithOpenDispensing(request);
    await page.addInitScript(() => { try { localStorage.setItem("kx-theme", "dark"); } catch { /* ignore */ } });
    await login(page, demo.pharmacist, "en");
    await page.goto(`/rx/${prescriptionId}`);
    const banner = page.getByTestId("rx-lifecycle-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute("data-needs-review", "true");
    await expect(page.getByTestId("rx-lifecycle-review")).toContainText("release its reservation");
    await axe(page, '[data-testid="rx-lifecycle-banner"]', "banner-dark");
    await page.getByTestId("rx-lifecycle-resolve-open").click();
    await expect(page.getByTestId("rx-review-modal")).toBeVisible();
  });
});

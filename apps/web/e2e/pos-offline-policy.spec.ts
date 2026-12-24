import { expect, test } from "@playwright/test";
import { demo, login } from "./helpers";

/** KUXF-05b POLICY-01 in a real browser: offline the till takes cash only, and the queued sale is ciphertext at rest in IndexedDB. */
test("POS offline: card and store credit are disabled, a cash sale is queued encrypted", async ({ page, context }) => {
  await login(page, demo.cashier);
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Point of sale" }).click();
  const open = page.getByRole("button", { name: "Open shift" });
  await page.waitForResponse((r) => r.url().includes("/pos/shifts/current")); // the Open shift button flashes while the shift is still loading
  if (await open.isVisible().catch(() => false)) { await open.click(); await page.getByLabel("Opening cash float").fill("200"); await page.getByRole("button", { name: "Confirm" }).click(); }
  await expect(page.getByText("Shift open")).toBeVisible();
  const firstItem = page.getByRole("list", { name: "Products" }).getByRole("button").first();
  await expect(firstItem).toBeVisible();

  await context.setOffline(true);
  await expect(page.getByTestId("online-status")).toHaveText("Offline");
  await firstItem.click();
  await page.getByRole("button", { name: "Pay", exact: true }).click();
  const methods = page.getByRole("group", { name: "Payment method" });
  for (const name of ["Card", "Customer credit"]) await expect(methods.getByRole("button", { name })).toBeDisabled();
  await expect(methods.getByRole("button", { name: "Cash" })).toBeEnabled();
  await page.getByRole("button", { name: "Add payment" }).click();
  await page.getByRole("button", { name: "Complete sale" }).click();
  await expect(page.getByText("Saved offline").first()).toBeVisible();

  const stored = await page.evaluate(() => new Promise<string | null>((resolve, reject) => {
    const r = indexedDB.open("kiorly-pos");
    r.onerror = () => reject(r.error);
    r.onsuccess = () => { const g = r.result.transaction("kv", "readonly").objectStore("kv").get("kiorly-pos-offline-queue-v1"); g.onsuccess = () => { r.result.close(); resolve((g.result as string | undefined) ?? null); }; g.onerror = () => reject(g.error); };
  }));
  expect(stored, "the queue is stored").not.toBeNull();
  expect(stored!.startsWith("kpv1:"), "sealed by the vault").toBe(true);
  expect(stored!).not.toContain("idempotencyKey");
  expect(stored!).not.toContain("drugId");
  await context.setOffline(false);
  await expect(page.getByText("sale(s) queued offline")).toBeHidden({ timeout: 30_000 });
});

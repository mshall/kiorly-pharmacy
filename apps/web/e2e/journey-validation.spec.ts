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

for (const lang of ["en", "ar"] as const) {
  test(`stock count: typed numbers are kept on submit, reject asks first; adjustment limits (${lang})`, async ({ page, request }) => {
    const token = await apiLogin(request, demo.owner); const h = { Authorization: `Bearer ${token}` };
    const me = await (await request.get(`${API}/api/v1/auth/me`, { headers: h })).json() as { branches: Array<{ id: string; code: string }> };
    const branchId = me.branches.find((b) => b.code === "MAIN")!.id;
    type C = { id: string; status: string; lines: Array<{ lotId: string; lotNumber: string; brandName: string; qtyExpected: number; qtyCounted: number | null }> };
    const getC = async (id: string) => (await (await request.get(`${API}/api/v1/inventory/counts/${id}`, { headers: h })).json()) as C;
    // start from a fresh count: close any count left open on this branch (count everything as expected, submit, reject: stock never changes)
    let res = await request.post(`${API}/api/v1/inventory/counts`, { headers: h, data: { branchId, type: "FULL" } });
    if (res.status() === 409) {
      const id = ((await res.json()) as { details?: { countId?: string } }).details!.countId!;
      const cur = await getC(id);
      if (cur.status === "OPEN") { await request.put(`${API}/api/v1/inventory/counts/${id}/lines`, { headers: h, data: { lines: cur.lines.map((l) => ({ lotId: l.lotId, qtyCounted: l.qtyExpected })) } }); await request.post(`${API}/api/v1/inventory/counts/${id}/submit`, { headers: h }); }
      await request.post(`${API}/api/v1/inventory/counts/${id}/reject`, { headers: h });
      res = await request.post(`${API}/api/v1/inventory/counts`, { headers: h, data: { branchId, type: "FULL" } });
    }
    expect(res.status()).toBe(201);
    const count = await getC(((await res.json()) as C).id);
    expect(count.lines.length).toBeGreaterThan(0);
    const last = count.lines[count.lines.length - 1]!;
    await request.put(`${API}/api/v1/inventory/counts/${count.id}/lines`, { headers: h, data: { lines: count.lines.slice(0, -1).map((l) => ({ lotId: l.lotId, qtyCounted: l.qtyExpected })) } });
    expect((await getC(count.id)).lines.filter((l) => l.qtyCounted == null).map((l) => l.lotId)).toEqual([last.lotId]);
    const status = async () => (await getC(count.id)).status;

    await login(page, demo.owner, lang);
    await page.goto("/inventory");
    await page.getByRole("tab", { name: lang === "ar" ? "الجرد" : "Stock counts" }).click();
    // starting a full count while one is open opens that count instead of an error
    await page.getByRole("button", { name: lang === "ar" ? "بدء جرد كامل" : "Start full count" }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    const inputs = dlg.getByRole("spinbutton");
    await expect(inputs).toHaveCount(count.lines.length);
    const lastInput = dlg.getByRole("spinbutton", { name: `${lang === "ar" ? "المعدود" : "Counted"}: ${last.brandName} ${last.lotNumber}`, exact: true });
    await lastInput.fill("-2");
    await expect(dlg.getByText(lang === "ar" ? "صفرًا أو أكثر" : "0 or more").first()).toBeVisible();
    await lastInput.fill(String(last.qtyExpected));
    await dlg.getByRole("button", { name: lang === "ar" ? "إرسال للاعتماد" : "Submit for approval" }).click(); // no Save first
    await expect.poll(status).toBe("PENDING_APPROVAL");
    await dlg.getByRole("button", { name: lang === "ar" ? "رفض الجرد" : "Reject count" }).click();
    await expect(page.getByTestId("confirm-action")).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await status()).toBe("PENDING_APPROVAL");
    await dlg.getByRole("button", { name: lang === "ar" ? "رفض الجرد" : "Reject count" }).click();
    await page.getByTestId("confirm-action").click();
    await expect.poll(status).toBe("REJECTED");
    await page.keyboard.press("Escape");

    // adjustment: removing more than the lot holds is refused next to the field; a valid change previews the result
    await page.getByRole("tab", { name: lang === "ar" ? "التشغيلات" : "Lots" }).click();
    await page.getByRole("button", { name: lang === "ar" ? "تسوية / تلف" : "Adjust / damage" }).first().click();
    const adj = page.getByRole("dialog");
    const qty = adj.getByRole("spinbutton", { name: lang === "ar" ? "تغيير الكمية (السالب يخصم)" : "Quantity change (negative removes stock)" });
    await qty.fill("-999999");
    await adj.getByRole("textbox", { name: lang === "ar" ? "السبب" : "Reason" }).fill("journey check");
    await adj.getByRole("button", { name: lang === "ar" ? "تأكيد" : "Confirm" }).click();
    await expect(adj.getByRole("alert")).toContainText(lang === "ar" ? "على الأكثر" : "at most");
    await qty.fill("-1");
    await expect(adj.getByText(lang === "ar" ? "الرصيد بعد التعديل" : "On hand after this")).toBeVisible();
  });
}

for (const lang of ["en", "ar"] as const) {
  test(`purchasing: supplier payment is checked and confirmed; min/max needs a sane range (${lang})`, async ({ page, request }) => {
    const token = await apiLogin(request, demo.owner); const h = { Authorization: `Bearer ${token}` };
    const name = `Journey Supplier ${lang} ${Date.now().toString(36)}`;
    const sup = await (await request.post(`${API}/api/v1/suppliers`, { headers: h, data: { name, phone: "01000000008" } })).json() as { id: string };
    const ledger = async () => ((await (await request.get(`${API}/api/v1/suppliers/${sup.id}/ledger`, { headers: h })).json()) as unknown[]).length;
    const A = lang === "ar" ? { ledger: "كشف الحساب", amt: "مبلغ الدفعة", pay: "تسجيل الدفعة", reorder: "اقتراحات إعادة الطلب", policy: "تحديد حد أدنى/أقصى لمنتج", min: "الحد الأدنى", bad: "أكبر من صفر", range: "الحد الأدنى عن الحد الأقصى", save: "حفظ" }
      : { ledger: "Ledger", amt: "Payment amount", pay: "Record payment", reorder: "Reorder suggestions", policy: "Set min/max for a product", min: "Minimum", bad: "above 0", range: "minimum not above the maximum", save: "Save" };
    await login(page, demo.owner, lang);
    await page.goto("/purchasing");
    await page.getByRole("row").filter({ hasText: name }).getByRole("button", { name: A.ledger }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("textbox", { name: A.amt }).fill("12,5x");
    await dlg.getByRole("button", { name: A.pay }).click();
    await expect(dlg.getByRole("alert").first()).toContainText(A.bad);
    await dlg.getByRole("textbox", { name: A.amt }).fill("25.50");
    await dlg.getByRole("button", { name: A.pay }).click();
    await expect(page.getByTestId("confirm-action")).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await ledger()).toBe(0);
    await dlg.getByRole("button", { name: A.pay }).click();
    await page.getByTestId("confirm-action").click();
    await expect.poll(ledger).toBe(1);
    await page.keyboard.press("Escape");

    await page.getByRole("tab", { name: A.reorder }).click();
    await page.getByRole("button", { name: A.policy }).click();
    const pol = page.getByRole("dialog");
    const combo = pol.getByRole("combobox");
    await combo.fill("Amo");
    await expect(pol.getByRole("option").first()).toBeVisible();
    await combo.press("ArrowDown"); await combo.press("Enter");
    await expect(pol.getByRole("combobox")).toHaveCount(0); // replaced by the chosen medicine
    await pol.getByRole("spinbutton", { name: A.min }).fill("30");
    await pol.getByRole("button", { name: A.save, exact: true }).click();
    await expect(pol.getByRole("alert")).toContainText(A.range);
  });
}

for (const lang of ["en", "ar"] as const) {
  test(`returns: choose the line and quantity, give a reason, confirm; credit: receive a payment (${lang})`, async ({ page, request }) => {
    await ensureShift(request);
    const token = await apiLogin(request, demo.owner); const h = { Authorization: `Bearer ${token}` };
    const me = await (await request.get(`${API}/api/v1/auth/me`, { headers: h })).json() as { branches: Array<{ id: string; code: string }> };
    const branchId = me.branches.find((b) => b.code === "MAIN")!.id;
    const bundle = await (await request.get(`${API}/api/v1/pos/offline-bundle`, { params: { branchId }, headers: h })).json() as { items: Array<{ id: string; available: number; rxOnly?: boolean; controlledSchedule?: string; coldChain?: boolean }> };
    const item = bundle.items.find((i) => i.available >= 5 && !i.rxOnly && (i.controlledSchedule ?? "NONE") === "NONE" && !i.coldChain)!;
    expect(item).toBeTruthy();
    // a credit customer with a 2-unit credit sale
    const cust = await (await request.post(`${API}/api/v1/customers`, { headers: h, data: { displayName: `Journey Credit ${lang} ${Date.now().toString(36)}`, phone: `0100${Math.floor(1e6 + Math.random() * 8e6)}` } })).json() as { id: string; displayName: string };
    await request.post(`${API}/api/v1/customers/${cust.id}/credit-account`, { headers: h, data: { creditLimit: "5000.00" } });
    const prof = await (await request.get(`${API}/api/v1/customers/${cust.id}`, { headers: h })).json() as { customerAccount: { id: string } };
    const quote = await (await request.post(`${API}/api/v1/pos/cart/quote`, { headers: h, data: { branchId, lines: [{ drugId: item.id, quantity: 2 }] } })).json() as { total: string };
    const sale = await (await request.post(`${API}/api/v1/pos/sales`, { headers: h, data: { branchId, idempotencyKey: `jv-${Date.now()}-${lang}`, lines: [{ drugId: item.id, quantity: 2 }], payments: [{ method: "CUSTOMER_CREDIT", amount: quote.total }], customerAccountId: prof.customerAccount.id, patientId: cust.id } })).json() as { sale: { id: string; receiptNo: string; status: string } };
    expect(sale.sale.status).toBe("COMPLETED");
    const saleStatus = async () => ((await (await request.get(`${API}/api/v1/pos/sales/${sale.sale.id}`, { headers: h })).json()) as { status: string }).status;

    const L = lang === "ar" ? { sales: "المبيعات", ret: "مرتجع", need: "صنفًا واحدًا", refund: /^استرداد/, account: "الآجل والموافقة", payAmt: "المبلغ المستلم", recv: "استلام دفعة", over: "أكبر من المستحق" }
      : { sales: "Sales", ret: "Return", need: "at least one item", refund: /^Refund /, account: "Credit & consent", payAmt: "Amount received", recv: "Receive payment", over: "more than the customer owes" };
    await login(page, demo.owner, lang);
    await page.goto("/pos");
    await page.getByRole("button", { name: L.sales, exact: true }).click();
    const hist = page.getByRole("dialog");
    await hist.getByRole("row").filter({ hasText: sale.sale.receiptNo }).getByRole("button", { name: L.ret, exact: true }).click();
    const ret = page.getByRole("dialog").filter({ hasText: sale.sale.receiptNo }).last();
    await ret.getByRole("button", { name: L.refund }).click();
    await expect(ret.getByRole("alert")).toContainText(L.need);
    await ret.getByRole("spinbutton").first().fill("1");
    await ret.getByRole("button", { name: L.refund }).click();
    await expect(page.getByTestId("confirm-action")).toBeVisible();
    await page.getByTestId("confirm-action").click();
    await expect.poll(saleStatus).toBe("PARTIALLY_RETURNED");
    await page.keyboard.press("Escape");

    // credit: what remains owed can be received, never more
    await page.goto("/customers");
    await page.getByRole("searchbox").fill(cust.displayName);
    await page.getByRole("row").filter({ hasText: cust.displayName }).click();
    await page.getByRole("tab", { name: L.account }).click();
    const cd = page.getByRole("dialog");
    await cd.getByRole("textbox", { name: L.payAmt }).fill("999999");
    await cd.getByRole("button", { name: L.recv }).click();
    await expect(cd.getByRole("alert").first()).toContainText(L.over);
    const owed = async () => Number(((await (await request.get(`${API}/api/v1/customers/${cust.id}`, { headers: h })).json()) as { customerAccount: { balance: string } }).customerAccount.balance);
    const before = await owed(); expect(before).toBeGreaterThan(0);
    await cd.getByRole("textbox", { name: L.payAmt }).fill("1.00");
    await cd.getByRole("button", { name: L.recv }).click();
    await page.getByTestId("confirm-action").click();
    await expect.poll(owed).toBeCloseTo(before - 1, 2);
  });
}

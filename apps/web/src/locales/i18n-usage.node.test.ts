import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const en = JSON.parse(readFileSync(join(root, "locales/en.json"), "utf8")) as Record<string, unknown>;
const get = (k: string): unknown => k.split(".").reduce<unknown>((o, p) => (o && typeof o === "object" ? (o as Record<string, unknown>)[p] : undefined), en);

const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) && !n.endsWith(".test.ts") ? [p] : []; });

describe("i18n usage", () => {
  it("every literal t('key') used in the UI exists in en.json (and therefore, by parity, in ar.json)", () => {
    const missing: string[] = [];
    // Quick-setup strings live in setup/setup-strings.ts and are merged at runtime (the shared locale files stay untouched): a `setup.<k>` key is covered by a `"<k>":` entry there.
    const setupSrc = readFileSync(join(root, "setup/setup-strings.ts"), "utf8");
    const growthSrc = readFileSync(join(root, "features/growth/growth-strings-data.ts"), "utf8"); // Growth strings: merged at runtime like Quick setup (GRW-P4-B1)
    const topbarSrc = readFileSync(join(root, "features/topbar/topbar-strings.ts"), "utf8"); // top bar strings: merged at runtime like SUB-01
    const twinlitSrc = readFileSync(join(root, "features/dashboard/twinlit-strings.ts"), "utf8"); // Twinlit overview strings: merged at runtime like the top bar
    const subSrc = readFileSync(join(root, "features/subscription/subscription-strings.ts"), "utf8"); // SUB-01 strings: merged at runtime like Quick setup
    const myWebsiteSrc = readFileSync(join(root, "features/my-website/my-website-strings.ts"), "utf8"); // "My Website" menu entry: merged at runtime like the top bar
    for (const f of walk(root)) for (const m of readFileSync(f, "utf8").matchAll(/\bt\("([a-zA-Z0-9_.-]+)"/g)) { if (m[1]!.startsWith("dashtw.") && twinlitSrc.includes(`"${m[1]!.slice(7)}":`)) continue; if (m[1]!.startsWith("growth.") && growthSrc.includes(`"${m[1]!.split(".").pop()}":`)) continue; if (m[1]!.startsWith("myWebsite.") && myWebsiteSrc.includes(`"${m[1]!.slice(10)}":`)) continue; if (m[1]!.startsWith("topbar.") && topbarSrc.includes(`"${m[1]!.slice(7)}":`)) continue; if (m[1]!.startsWith("sub.") && subSrc.includes(`"${m[1]!.slice(4)}":`)) continue; if (m[1]!.startsWith("setup.") && setupSrc.includes(`"${m[1]!.split(".").pop()}":`)) continue; if (get(m[1]!) === undefined) missing.push(`${f.replace(root, "")}: ${m[1]}`); }
    assert.deepEqual(missing, []);
  });

  it("dynamic key families cover every backend enum value", () => {
    const families: Record<string, string[]> = {
      lot: ["AVAILABLE", "RESERVED", "RECEIVED", "QUARANTINE", "RECALLED", "EXPIRED", "DISPENSED"],
      roles: ["OWNER", "PHARMACIST", "CASHIER", "BRANCH_MANAGER", "CHAIN_OPS", "ASSISTANT"],
      rxStatus: ["RECEIVED", "VALIDATING", "VALIDATED", "PARTIALLY_DISPENSED", "DISPENSED", "REJECTED", "CANCELLED", "EXPIRED", "TRANSFERRED_OUT", "SUPERSEDED"],
      rxSource: ["PAPER_SCAN", "KIORLY_E_RX", "KIORLY_UPLOAD", "MANUAL_ENTRY", "TRANSFER_IN"],
      dispStatus: ["DRAFT", "VALIDATED", "RESERVED", "SIGNED_OFF", "DISPENSED", "CANCELLED"],
      check: ["INTERACTION", "ALLERGY", "DUPLICATE_THERAPY", "DOSE_QUANTITY", "PRESCRIBER", "CONTROLLED_LIMIT", "DOSE_RANGE", "PREGNANCY_LACTATION", "RENAL_HEPATIC"],
      "promo.kind": ["PERCENT_OFF", "AMOUNT_OFF", "BUY_X_GET_Y", "BUNDLE_PRICE"], "promo.state": ["LIVE", "SCHEDULED", "ENDED", "EXHAUSTED", "OFF"], "pos.cashCat": ["FLOAT_TOP_UP", "OWNER_DEPOSIT", "OTHER_IN", "DELIVERY_COD", "PETTY_CASH", "BANK_DEPOSIT", "SUPPLIER_PAYMENT", "EXPENSE", "OWNER_WITHDRAWAL", "OTHER_OUT"],
      "inv.rc": ["DAMAGE", "THEFT", "LOSS", "FOUND", "COUNT_CORRECTION", "SAMPLE", "OTHER"], "inv.lk": ["SHELF", "FRIDGE", "SAFE", "BACKROOM", "DISPLAY", "QUARANTINE"], "inv.cls": ["FAST", "NORMAL", "SLOW", "DEAD"], "inv.tr": ["REQUESTED", "IN_TRANSIT", "RECEIVED", "CANCELLED"], "inv.mt": ["RECEIPT", "SALE", "DISPENSE", "RETURN_FROM_CUSTOMER", "RETURN_TO_SUPPLIER", "ADJUSTMENT", "EXPIRY_WRITE_OFF", "RECALL_WRITE_OFF", "TRANSFER_OUT", "TRANSFER_IN", "COUNT_VARIANCE"],
      "pur.rfqStatus": ["DRAFT", "SENT", "QUOTED", "AWARDED", "CLOSED", "CANCELLED"], "pur.ag": ["current", "d1_30", "d31_60", "d61_90", "d90_plus"], "fin.cat": ["RENT", "UTILITIES", "SALARIES", "MARKETING", "MAINTENANCE", "SUPPLIES", "TRANSPORT", "BANK_FEES", "INSURANCE", "OTHER"], "fin.pm": ["CASH", "CARD", "BANK", "OTHER"], claimStatus: ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "PAID", "IN_REVIEW", "PARTIALLY_APPROVED", "CANCELLED"],
      "ntf.kind": ["LOW_STOCK", "NEAR_EXPIRY", "EXPIRED_STOCK", "REFILLS_DUE", "RX_WAITING", "CONTROLLED_DISCREPANCY", "CLAIMS_OVERDUE", "SYNC_CONFLICTS", "COLD_CHAIN", "PO_OVERDUE", "SHIFT_OPEN", "RECALL_ACTIVE", "CREDIT_LIMIT", "SERIAL_SUSPECT", "CREDENTIAL_MISSING", "CREDENTIAL_EXPIRY", "REFILL_REQUEST", "COMPLAINT_OPENED", "STOREFRONT_ORDER", "PUBLIC_LOW_RATING"], "ntf.msg": ["LOW_STOCK", "NEAR_EXPIRY", "EXPIRED_STOCK", "REFILLS_DUE", "RX_WAITING", "CONTROLLED_DISCREPANCY", "CLAIMS_OVERDUE", "SYNC_CONFLICTS", "COLD_CHAIN", "PO_OVERDUE", "SHIFT_OPEN", "RECALL_ACTIVE", "CREDIT_LIMIT", "SERIAL_SUSPECT", "CREDENTIAL_MISSING", "CREDENTIAL_EXPIRY", "REFILL_REQUEST", "COMPLAINT_OPENED", "STOREFRONT_ORDER", "PUBLIC_LOW_RATING"], "ntf.sev": ["CRITICAL", "WARN", "INFO"], "set.pk": ["RECEIPT", "LABEL", "A4"], "set.exp.e": ["customers", "drugs", "stock", "sales", "prescriptions", "suppliers", "expenses", "audit", "controlled-register"],
      "ctl.kind": ["RECEIPT", "DISPENSE", "ADJUSTMENT", "COUNT_VARIANCE", "EXPIRY_WRITE_OFF", "RECALL_WRITE_OFF", "RETURN_TO_SUPPLIER", "RETURN_FROM_CUSTOMER", "TRANSFER_OUT", "TRANSFER_IN", "SALE"], "saf.kind": ["INTERACTION", "DOSE_RANGE", "PREGNANCY", "LACTATION", "RENAL", "HEPATIC"], "saf.sev": ["MINOR", "MODERATE", "MAJOR", "CONTRAINDICATED"],
      outcome: ["PASS", "WARN", "BLOCK", "OVERRIDDEN_BY_PHARMACIST"],
      "rxReview.reason": ["ERX_CANCELLED_AFTER_DISPENSE", "ERX_SUPERSEDED_AFTER_DISPENSE", "ERX_CANCELLED_AFTER_TRANSFER", "ERX_SUPERSEDED_AFTER_TRANSFER", "ERX_OPEN_DISPENSING_BLOCKED", "UNKNOWN"],
      "rxReview.issuer": ["ISSUED_IN_ERROR", "CLINICAL_CHANGE", "PATIENT_REQUEST", "SAFETY", "OTHER", "AMENDED", "UNKNOWN"],
      method: ["CASH", "CARD", "INSTAPAY", "FAWRY", "WALLET", "CUSTOMER_CREDIT", "KIORLY_PREPAID", "LOYALTY_POINTS"],
      saleStatus: ["OPEN", "COMPLETED", "VOIDED", "PARTIALLY_RETURNED", "RETURNED"],
      ordStatus: ["RECEIVED", "ACCEPTED", "PARTIALLY_ACCEPTED", "REJECTED", "READY", "OUT_FOR_DELIVERY", "DISPENSED", "CANCELLED", "EXPIRED"],
      poStatus: ["DRAFT", "SENT", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"],
      recallStatus: ["ACTIVE", "LIFTED"], countStatus: ["OPEN", "PENDING_APPROVAL", "APPROVED", "REJECTED"], ledger: ["INVOICE", "PAYMENT", "RETURN_CREDIT", "ADJUSTMENT"],
      "rep.names": ["sales-daily", "top-sellers", "stock-valuation", "expiry", "controlled-register", "supplier-balances", "vat-lines", "dispensing-log", "sales-by-cashier", "sales-by-hour", "payments-by-method", "returns", "discount-usage", "cash-close", "loyalty", "margin-by-product", "margin-by-category", "expenses", "price-changes", "near-expiry", "low-stock", "fast-slow-movers", "dead-stock", "stock-adjustments", "rx-volume", "pharmacist-performance", "safety-overrides", "refills-due", "supplier-aging", "cost-variance", "customer-receivables", "insurer-claims"], "rep.groups": ["SALES", "PROFIT", "STOCK", "CLINICAL", "PURCHASING", "RECEIVABLES"],
      z: ["salesCount", "grossSales", "vatTotal", "cashSales", "expectedCash", "countedCash", "variance"],
      sup: ["name", "phone", "email", "paymentTerms", "creditLimit"], inv: ["writeOff", "quarantine", "release"],
    };
    const missing = Object.entries(families).flatMap(([f, vals]) => vals.filter((v) => get(`${f}.${v}`) === undefined).map((v) => `${f}.${v}`));
    assert.deepEqual(missing, []);
  });

  it("backend error codes the UI should explain are translated", () => {
    for (const c of ["LOT_BLOCKED", "RX_REQUIRED", "SIGNOFF_REQUIRED", "PHARMACIST_REQUIRED", "INSUFFICIENT_STOCK", "SHIFT_REQUIRED", "PERMISSION_DENIED", "SAFETY_BLOCK_UNRESOLVED", "CONTROLLED_ID_REQUIRED", "RX_VALIDATION_REQUIRED", "NOT_A_DELIVERY_ORDER"]) assert.notEqual(get(`errors.codes.${c}`), undefined, c);
  });
});

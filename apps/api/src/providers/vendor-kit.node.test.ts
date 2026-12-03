import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { HttpMessageProvider } from "./messaging-provider";
import { providerConfig, validateProviderConfig, webhookSecretFor } from "./provider-env";
import { VENDOR_WEBHOOKS } from "./vendor-kit";
import { sendPush } from "./push-provider";
import { signMetaBody } from "./vendors/meta-whatsapp";
import { signTwilio } from "./vendors/twilio-sms";
import type { FetchLike } from "./http";

/** Native vendors through this repo's provider ports against recorded (faked) HTTP: only env selects them. */
interface Call { url: string; method: string; headers: Record<string, string>; body: string }
function fake(...replies: Array<{ status?: number; json?: unknown }>) {
  const calls: Call[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: String(init.body ?? "") });
    const r = replies.shift() ?? { json: {} };
    const buf = Buffer.from(JSON.stringify(r.json ?? {}));
    return { status: r.status ?? 200, headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? "application/json" : null) }, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
  };
  return { f, calls };
}
const META = { WHATSAPP_MODE: "real", WHATSAPP_PROVIDER: "meta", WHATSAPP_API_KEY: "EAAG_tok", WHATSAPP_SENDER_ID: "1055550001", WHATSAPP_WEBHOOK_SECRET: "app_secret_0123456789ab", WHATSAPP_VERIFY_TOKEN: "vt" };
const SES = { EMAIL_MODE: "real", EMAIL_PROVIDER: "ses", EMAIL_API_URL: "https://email.eu-central-1.amazonaws.com", EMAIL_API_KEY: "AKIAEXAMPLE:secretexample", EMAIL_FROM: "Kiorly <no-reply@kiorly.com>", EMAIL_WEBHOOK_SECRET: "sns_pw_0123456789abc" };
const TWILIO = { SMS_MODE: "real", SMS_PROVIDER: "twilio", SMS_API_KEY: "ACabc:authtoken0123456789", SMS_SENDER_ID: "KIORLY", SMS_WEBHOOK_PUBLIC_URL: "https://api.kiorly.com/api/v1/webhooks/providers/sms" };
/** Kiorly Pay WS5: PAYMENT real mode is the Kiorly Pay product API (no provider wire format, URL or key in the Pharmacy). */
const KPAY = { PAYMENT_MODE: "real", KIORLY_PAY_API_URL: "https://api.kiorex.test", KIORLY_PAY_PRODUCT_KEY: "pk_pharmacy", KIORLY_PAY_PRODUCT_SECRET: "pks_test_value", KIORLY_PAY_CALLBACK_SECRET: "cb_test_value" };
const withEnv = async (e: Record<string, string>, fn: () => Promise<void> | void) => { const prev = { ...process.env }; Object.assign(process.env, e); try { await fn(); } finally { for (const k of Object.keys(e)) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; } } };
const req = { to: "+201000000001", templateId: "BOOKING", locale: "en" as const, text: "Hello", idempotencyKey: "idem-1", reference: "ref-1" };

describe("startup validation for native vendors", () => {
  it("accepts complete configs with default vendor URLs and rejects incomplete ones by name", () => {
    for (const e of [META, SES, TWILIO, KPAY]) assert.deepEqual(validateProviderConfig(e), []);
    assert.ok(validateProviderConfig({ ...META, WHATSAPP_VERIFY_TOKEN: "" }).some((p) => p.includes("WHATSAPP_VERIFY_TOKEN")));
    assert.ok(validateProviderConfig({ ...SES, EMAIL_API_URL: "https://mail.example.com" }).some((p) => p.includes("amazonaws.com")));
    assert.ok(validateProviderConfig({ ...TWILIO, SMS_WEBHOOK_PUBLIC_URL: "" }).some((p) => p.includes("SMS_WEBHOOK_PUBLIC_URL")));
    assert.ok(validateProviderConfig({ ...KPAY, KIORLY_PAY_PRODUCT_SECRET: "" }).some((p) => p.includes("KIORLY_PAY_PRODUCT_SECRET")));
    assert.ok(validateProviderConfig({ ...KPAY, PAYMENT_PROVIDER: "paymob" }).some((p) => p.includes("PAYMENT_PROVIDER is set but the Pharmacy no longer calls a payment provider directly")));
    assert.ok(validateProviderConfig({ SMS_MODE: "real", SMS_PROVIDER: "nexmo" }).some((p) => p.includes("SMS_PROVIDER must be")));
    const leak = validateProviderConfig({ ...KPAY, KIORLY_PAY_PRODUCT_KEY: "", PAYMENT_API_KEY: "egy_sk_test" }).join("|");
    assert.ok(!leak.includes("egy_sk_test") && !leak.includes("pks_test_value"));
  });
  it("derives the webhook secret from the credential for Twilio", () => {
    assert.equal(webhookSecretFor("SMS", TWILIO), "authtoken0123456789");
  });
  it("PUSH real needs FCM / Expo credentials (no PUSH_API_URL required) and names only variables", () => {
    assert.ok(validateProviderConfig({ PUSH_MODE: "real" }).some((p) => p.includes("PUSH_FCM_SERVICE_ACCOUNT_JSON")));
    assert.deepEqual(validateProviderConfig({ PUSH_MODE: "real", PUSH_EXPO_ENABLED: "true" }), []);
  });
});

describe("messaging vendors", () => {
  it("Meta: approved template to /{phone-number-id}/messages", async () => {
    const t = fake({ json: { messages: [{ id: "wamid.1" }] } });
    const p = new HttpMessageProvider("WHATSAPP", providerConfig("WHATSAPP", META), t.f);
    await withEnv(META, async () => assert.deepEqual(await p.send({ ...req, channel: "WHATSAPP" }), { providerMessageId: "wamid.1", status: "SENT" }));
    assert.equal(t.calls[0].url, "https://graph.facebook.com/v21.0/1055550001/messages");
    assert.equal(t.calls[0].headers.authorization, "Bearer EAAG_tok");
    assert.equal(JSON.parse(t.calls[0].body).template.components[0].parameters[0].text, "Hello");
  });
  it("SES: SigV4-signed SendEmail", async () => {
    const t = fake({ json: { MessageId: "ses-1" } });
    const p = new HttpMessageProvider("EMAIL", providerConfig("EMAIL", SES), t.f);
    await withEnv(SES, async () => assert.equal((await p.send({ ...req, channel: "EMAIL", to: "a@b.co", subject: "Hi" })).providerMessageId, "ses-1"));
    assert.equal(t.calls[0].url, "https://email.eu-central-1.amazonaws.com/v2/email/outbound-emails");
    assert.match(t.calls[0].headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/\d{8}\/eu-central-1\/ses\/aws4_request/);
    assert.equal(JSON.parse(t.calls[0].body).Content.Simple.Subject.Data, "Hi");
  });
  it("Twilio: form body, basic auth, status callback", async () => {
    const t = fake({ status: 201, json: { sid: "SM1" } });
    const p = new HttpMessageProvider("SMS", providerConfig("SMS", TWILIO), t.f);
    await withEnv(TWILIO, async () => assert.equal((await p.send({ ...req, channel: "SMS" })).providerMessageId, "SM1"));
    assert.equal(t.calls[0].url, "https://api.twilio.com/2010-04-01/Accounts/ACabc/Messages.json");
    assert.equal(t.calls[0].headers["content-type"], "application/x-www-form-urlencoded");
    assert.deepEqual(Object.fromEntries(new URLSearchParams(t.calls[0].body)), { To: "+201000000001", Body: "Hello", From: "KIORLY", StatusCallback: TWILIO.SMS_WEBHOOK_PUBLIC_URL });
  });
});

describe("vendor webhooks verify with the vendor's own scheme and normalise to canonical events", () => {
  it("Meta / Twilio / SES (payments: Kiorly Pay callbacks have their own intake)", () => {
    const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ value: { statuses: [{ id: "wamid.1", status: "read", timestamp: "1700000000" }] } }] }] });
    const base = { rawBody: raw, query: {} };
    assert.ok(VENDOR_WEBHOOKS.meta.verify({ ...base, secret: "s", headers: { "x-hub-signature-256": signMetaBody("s", raw) } }));
    assert.ok(!VENDOR_WEBHOOKS.meta.verify({ ...base, secret: "s", headers: { "x-hub-signature-256": "sha256=00" } }));
    assert.deepEqual(VENDOR_WEBHOOKS.meta.parse(raw).map((e) => [e.type, e.providerRef]), [["message.read", "wamid.1"]]);
    const form = "MessageSid=SM1&MessageStatus=delivered";
    assert.ok(VENDOR_WEBHOOKS.twilio.verify({ secret: "tok", rawBody: form, query: {}, publicUrl: "https://x/cb", headers: { "x-twilio-signature": signTwilio("tok", "https://x/cb", form) } }));
    assert.equal(VENDOR_WEBHOOKS.twilio.parse(form)[0].type, "message.delivered");
    const sns = JSON.stringify({ Type: "Notification", Message: JSON.stringify({ eventType: "Bounce", mail: { messageId: "m1" }, bounce: { bounceType: "Permanent" } }) });
    assert.ok(VENDOR_WEBHOOKS.ses.verify({ ...base, secret: "pw", headers: { authorization: `Basic ${Buffer.from("u:pw").toString("base64")}` } }));
    assert.deepEqual(VENDOR_WEBHOOKS.ses.parse(sns).map((e) => [e.type, e.error]), [["message.failed", "SES_BOUNCE_PERMANENT"]]);
    void createHash; void createHmac;
  });
});

describe("push (FCM v1 / Expo)", () => {
  it("routes Expo tokens to exp.host and reports dead tokens", async () => {
    const t = fake({ json: { data: [{ status: "ok", id: "t1" }] } }, { json: { data: [{ status: "error", details: { error: "DeviceNotRegistered" } }] } });
    const env = { PUSH_MODE: "real", PUSH_EXPO_ENABLED: "true" };
    assert.deepEqual(await sendPush([{ to: "ExponentPushToken[a]", title: "T", body: "B", channelId: "safety" }], env, t.f), { accepted: 1, invalid: [] });
    assert.equal(t.calls[0].url, "https://exp.host/--/api/v2/push/send");
    assert.equal(JSON.parse(t.calls[0].body)[0].channelId, "safety");
    const r = await sendPush([{ to: "ExponentPushToken[b]", title: "T", body: "B" }, { to: "ExponentPushToken[c]", title: "T", body: "B" }], env, fake({ json: { data: [{ status: "ok", id: "x" }] } }, { json: { data: [{ status: "error", details: { error: "DeviceNotRegistered" } }] } }).f);
    assert.deepEqual(r, { accepted: 1, invalid: ["ExponentPushToken[c]"] });
  });
  it("mints an FCM OAuth token from a service account and sends v1 messages", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const sa = JSON.stringify({ project_id: "kiorly-prod", client_email: "fcm@kiorly-prod.iam.gserviceaccount.com", private_key: privateKey });
    const t = fake({ json: { access_token: "ya29", expires_in: 3600 } }, { json: { name: "projects/kiorly-prod/messages/1" } });
    assert.deepEqual(await sendPush([{ to: "fcm-native-token", title: "T", body: "B", channelId: "safety", data: { orderId: "ord-1", lotId: "L9", freeText: "patient has diabetes" } }], { PUSH_MODE: "real", PUSH_FCM_SERVICE_ACCOUNT_JSON: sa }, t.f), { accepted: 1, invalid: [] });
    assert.equal(t.calls[1].url, "https://fcm.googleapis.com/v1/projects/kiorly-prod/messages:send");
    assert.equal(JSON.parse(t.calls[1].body).message.android.notification.channel_id, "safety");
    const sent = JSON.parse(t.calls[1].body).message.data;
    assert.equal(sent.orderId, "ord-1"); assert.equal(sent.lotId, "L9"); // allow-listed id keys travel
    assert.equal(sent.freeText, undefined); // the shared sender drops free text: no health content ever reaches a push payload
  });
  it("mock mode never calls out", async () => { const t = fake(); assert.deepEqual(await sendPush([{ to: "x", title: "T", body: "B" }], {}, t.f), { accepted: 1, invalid: [] }); assert.equal(t.calls.length, 0); });
});

describe("provider status for /health", () => {
  it("reports mock by default and real + vendor + readiness without secrets", async () => {
    const { providerStatus } = await import("./provider-env");
    assert.ok(providerStatus({}).every((s) => s.mode === "mock" && s.vendor === "mock" && s.ready));
    const s = providerStatus({ ...META, ...KPAY, PUSH_MODE: "real" });
    assert.deepEqual(s.find((x) => x.provider === "whatsapp"), { provider: "whatsapp", mode: "real", vendor: "meta", ready: true });
    assert.deepEqual(s.find((x) => x.provider === "payment"), { provider: "payment", mode: "real", vendor: "kiorly-pay", ready: true });
    assert.equal(s.find((x) => x.provider === "push")!.ready, false);
    assert.ok(!JSON.stringify(s).includes("EAAG_tok"));
  });
});

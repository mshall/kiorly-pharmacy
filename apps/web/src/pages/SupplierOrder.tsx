import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, Card, Field, Input, Table, Td, Textarea } from "@/components/ui";
import { KiorlyBrandLockup, LanguageToggle, StatusChip } from "@/brand/ui-kit";
import { setLang } from "@/lib/i18n";
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from "@/lib/format";
import { buildAnswer, errorKey, newAnswerKey, type SupplierAction, type SupplierOrderView } from "./supplier-order.core";

/** No session: the token is the credential, so never send the staff bearer token here, and never pass the URL on as a referrer. */
async function call<T>(token: string, method: "GET" | "POST", body?: unknown): Promise<{ ok: true; data: T } | { ok: false; code?: string }> {
  try {
    const res = await fetch(`/api/v1/public/supplier-orders/${encodeURIComponent(token)}${method === "POST" ? "/responses" : ""}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, referrerPolicy: "no-referrer", credentials: "omit" });
    const j = await res.json().catch(() => ({}));
    return res.ok ? { ok: true, data: j as T } : { ok: false, code: (j as { code?: string }).code };
  } catch { return { ok: false }; }
}

/** Public, read-only supplier order page (contracts 1.43.0): business data only; accept, decline with a reason, or propose quantity and date changes. EN/AR, RTL. */
export function SupplierOrder() {
  const { token = "" } = useParams(); const { t } = useTranslation();
  const [view, setView] = useState<SupplierOrderView | null>(null); const [err, setErr] = useState<string | null>(null);
  const [action, setAction] = useState<SupplierAction>("ACCEPT"); const [reason, setReason] = useState(""); const [date, setDate] = useState(""); const [qty, setQty] = useState<Record<string, string>>({});
  const [formErr, setFormErr] = useState<string | null>(null); const [busy, setBusy] = useState(false); const key = useMemo(() => { void action; return newAnswerKey(); }, [action]); // a new answer key whenever the chosen action changes
  useEffect(() => {
    const m = document.createElement("meta"); m.name = "referrer"; m.content = "no-referrer"; document.head.appendChild(m);
    void call<SupplierOrderView>(token, "GET").then((r) => (r.ok ? setView(r.data) : setErr(errorKey(r.code))));
    return () => { m.remove(); };
  }, [token]);
  const submit = async () => {
    if (!view) return;
    const a = buildAnswer(action, { reason, date, qty }, view.lines, key);
    if (!a.ok) { setFormErr(a.error); return; }
    setBusy(true); setFormErr(null);
    const r = await call<{ status: string; response: SupplierOrderView["response"] }>(token, "POST", a.body);
    setBusy(false);
    if (r.ok) setView({ ...view, linkStatus: "RESPONDED", response: r.data.response }); else setFormErr(errorKey(r.code));
  };
  return (
    <main className="mx-auto max-w-3xl space-y-4 p-4" data-testid="supplier-order">
      <header className="flex items-center justify-between gap-2"><KiorlyBrandLockup /><LanguageToggle onChange={setLang} /></header>
      {err && <Card title={t("supLink.title")}><p role="alert">{t(err)}</p></Card>}
      {view && <>
        <Card title={`${t("supLink.title")} ${view.reference}`}>
          <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
            <div><dt className="text-muted-foreground">{t("supLink.buyer")}</dt><dd>{view.buyer.name}{view.buyer.phone ? ` · ${view.buyer.phone}` : ""}</dd></div>
            <div><dt className="text-muted-foreground">{t("supLink.deliverTo")}</dt><dd>{[view.deliveryAddress?.name, view.deliveryAddress?.line1, view.deliveryAddress?.city].filter(Boolean).join(", ")}</dd></div>
            <div><dt className="text-muted-foreground">{t("supLink.requestedDate")}</dt><dd>{view.requestedDeliveryDate ? fmtDate(view.requestedDeliveryDate) : "—"}</dd></div>
            <div><dt className="text-muted-foreground">{t("supLink.validUntil")}</dt><dd>{fmtDateTime(view.expiresAt)}</dd></div>
          </dl>
        </Card>
        <Card title={t("supLink.items")} className="p-0 [&>header]:px-4 [&>header]:pt-4">
          <Table head={[t("supLink.item"), t("supLink.qty"), t("supLink.unitPrice"), ...(view.linkStatus === "ACTIVE" && action === "PROPOSE_CHANGES" ? [t("supLink.newQty")] : [])]} numeric={[1, 2]}>
            {view.lines.map((l) => (
              <tr key={l.lineId}>
                <Td>{l.description}</Td><Td className="kx-num text-end">{fmtNum(l.quantity)} {l.unit ?? ""}</Td><Td className="kx-num text-end">{l.unitPrice ? fmtMoney(l.unitPrice) : "—"}</Td>
                {view.linkStatus === "ACTIVE" && action === "PROPOSE_CHANGES" && <Td><Input aria-label={`${t("supLink.newQty")} ${l.description}`} inputMode="numeric" className="w-24" value={qty[l.lineId] ?? ""} placeholder={String(l.quantity)} onChange={(e) => setQty({ ...qty, [l.lineId]: e.target.value })} /></Td>}
              </tr>))}
          </Table>
          {view.total && <p className="kx-num px-4 pb-4 text-end font-medium">{t("supLink.total")}: {fmtMoney(view.total)} {view.currency ?? ""}</p>}
        </Card>
        {view.response ? (
          <Card title={t("supLink.answered")}>
            <p data-testid="supplier-answer"><StatusChip tone={view.response.action === "DECLINE" ? "bad" : view.response.action === "ACCEPT" ? "good" : "warn"}>{t(`supLink.action.${view.response.action}`)}</StatusChip> {fmtDateTime(view.response.at)}</p>
            {view.response.reason && <p className="mt-2 text-sm">{view.response.reason}</p>}
            {view.response.decision && <p className="mt-2 text-sm">{t(`supLink.decision.${view.response.decision}`)}</p>}
          </Card>
        ) : (
          <Card title={t("supLink.yourAnswer")}>
            <fieldset className="flex flex-wrap gap-3" aria-label={t("supLink.yourAnswer")}>
              {(["ACCEPT", "DECLINE", "PROPOSE_CHANGES"] as const).map((a) => (
                <label key={a} className="flex items-center gap-1.5 text-sm"><input type="radio" name="action" checked={action === a} onChange={() => { setAction(a); setFormErr(null); }} />{t(`supLink.action.${a}`)}</label>))}
            </fieldset>
            {action === "PROPOSE_CHANGES" && <Field label={t("supLink.newDate")} className="mt-3">{(id) => <Input id={id} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>}
            {action !== "ACCEPT" && <Field label={t(action === "DECLINE" ? "supLink.reason" : "supLink.note")} className="mt-3">{(id) => <Textarea id={id} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>}
            {formErr && <p role="alert" className="mt-2 text-sm text-red-700">{t(formErr)}</p>}
            <Button className="mt-3" disabled={busy} onClick={() => void submit()}>{t("supLink.send")}</Button>
            <p className="mt-2 text-xs text-muted-foreground">{t("supLink.once")}</p>
          </Card>
        )}
      </>}
    </main>
  );
}

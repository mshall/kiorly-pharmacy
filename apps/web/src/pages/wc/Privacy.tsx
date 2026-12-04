import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useAction } from "@/lib/hooks";
import { download } from "@/lib/print";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, ListState, Modal, PageHeader, Select, Tabs, type Tone } from "@/components/ui";
import { CustomerPicker } from "@/components/pickers";
import type { Customer } from "@/lib/types";
import { fmtDate, fmtDateTime } from "@/lib/format";

interface Req { id: string; patientId: string; customer: string | null; kind: string; state: string; dueOn: string; extended: boolean; overdue: boolean; outcome: { fulfilled: string[]; withheld: Array<{ recordType: string; reason: string }> } | null }
const TONE: Record<string, Tone> = { RECEIVED: "info", IDENTITY_VERIFIED: "info", IN_PROGRESS: "warn", FULFILLED: "good", PARTIALLY_FULFILLED: "warn", REFUSED: "bad", WITHDRAWN: "neutral" };
const OPEN = ["RECEIVED", "IDENTITY_VERIFIED", "IN_PROGRESS"];

/** S19 data protection: customer data requests with deadlines, exports, erasure plans; retention periods and legal holds. */
export function Privacy() {
  const { t } = useTranslation(); const { can, flag } = useAuth();
  const [tab, setTab] = useState(flag("pharmacy.data_requests") ? "requests" : "retention");
  return (<>
    <PageHeader title={t("wc.prv.title")} subtitle={t("wc.prv.subtitle")} />
    <Tabs value={tab} onChange={setTab} tabs={[...(flag("pharmacy.data_requests") ? [{ id: "requests", label: t("wc.prv.tabRequests") }] : []), ...(can("settings.read") ? [{ id: "retention", label: t("wc.prv.tabRetention") }] : [])]} />
    <div className="mt-3">{tab === "requests" ? <Requests /> : <Retention />}</div>
  </>);
}

function Requests() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["data-requests"], queryFn: () => api<Req[]>("/data-requests") });
  const [cust, setCust] = useState<Customer | null>(null); const [kind, setKind] = useState("ACCESS");
  const [idFor, setIdFor] = useState<Req | null>(null); const [method, setMethod] = useState("");
  const [plan, setPlan] = useState<{ req: Req; erase: string[]; keep: Array<{ recordType: string; reason: string }> } | null>(null);
  const add = useAction(() => api("/data-requests", { body: { patientId: cust!.id, kind } }), ["data-requests"], { onDone: () => setCust(null) });
  const verify = useAction(() => api(`/data-requests/${idFor!.id}/move`, { body: { to: "IDENTITY_VERIFIED", identityMethod: method } }), ["data-requests"], { onDone: () => { setIdFor(null); setMethod(""); } });
  const move = useAction((v: { id: string; to: string; note?: string }) => api(`/data-requests/${v.id}/move`, { body: { to: v.to, note: v.note } }), ["data-requests"]);
  const extend = useAction((id: string) => api(`/data-requests/${id}/extend`, { body: { reason: "more time needed to collect the records" } }), ["data-requests"]);
  const erase = useAction((id: string) => api(`/data-requests/${id}/erase`, { method: "POST" }), ["data-requests"], { onDone: () => setPlan(null) });
  const openPlan = async (r: Req) => setPlan({ req: r, ...(await api<{ erase: string[]; keep: Array<{ recordType: string; reason: string }> }>(`/data-requests/${r.id}/erasure-plan`)) });
  return (<div className="space-y-4">
    <Card title={t("wc.prv.new")}><div className="grid gap-3 sm:grid-cols-3"><div className="sm:col-span-2"><CustomerPicker value={cust} onChange={setCust} /></div>
      <Field label={t("wc.prv.kind")}>{(id) => <Select id={id} value={kind} onChange={(e) => setKind(e.target.value)}>{["ACCESS", "PORTABILITY", "CORRECTION", "ERASURE", "OBJECTION"].map((k) => <option key={k} value={k}>{t(`wc.prv.k.${k}`)}</option>)}</Select>}</Field></div>
      <ErrorNote error={add.error} /><Button className="mt-3" disabled={!cust || add.isPending} onClick={() => add.mutate()}>{t("wc.prv.record")}</Button></Card>
    <ListState q={q} isEmpty={!q.data?.length} empty={<Card><Empty>{t("wc.prv.none")}</Empty></Card>} />
    <ul className="space-y-2">{q.data?.map((r) => <li key={r.id} className="rounded-xl border border-border bg-card p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2"><b>{r.customer ?? "—"}</b><Badge tone="neutral">{t(`wc.prv.k.${r.kind}`)}</Badge><Badge tone={TONE[r.state]}>{t(`wc.prv.st.${r.state}`)}</Badge>{OPEN.includes(r.state) && <span className={r.overdue ? "font-semibold text-[hsl(var(--danger-text))]" : "text-muted-foreground"}>{t(r.overdue ? "wc.prv.overdue" : "wc.prv.due", { date: fmtDate(r.dueOn) })}{r.extended ? ` · ${t("wc.prv.extended")}` : ""}</span>}</div>
      {r.outcome?.withheld.length ? <ul className="mt-1 list-disc ps-5 text-xs text-muted-foreground">{r.outcome.withheld.map((w) => <li key={w.recordType}>{t(`wc.prv.rt.${w.recordType}`)}: {w.reason}</li>)}</ul> : null}
      {OPEN.includes(r.state) && <div className="mt-2 flex flex-wrap gap-2">
        {r.state === "RECEIVED" && <Button size="sm" onClick={() => setIdFor(r)}>{t("wc.prv.verifyId")}</Button>}
        {r.state !== "RECEIVED" && ["ACCESS", "PORTABILITY"].includes(r.kind) && <Button size="sm" variant="outline" onClick={() => void download(`/data-requests/${r.id}/export`, `data-request-${r.id}.zip`)}><Download aria-hidden className="size-4" />{t("wc.prv.export")}</Button>}
        {r.state !== "RECEIVED" && r.kind === "ERASURE" && <Button size="sm" variant="outline" onClick={() => void openPlan(r)}>{t("wc.prv.plan")}</Button>}
        {r.state === "IN_PROGRESS" && r.kind !== "ERASURE" && <Button size="sm" variant="outline" onClick={() => move.mutate({ id: r.id, to: "FULFILLED", note: "completed" })}>{t("wc.prv.fulfilled")}</Button>}
        {!r.extended && <Button size="sm" variant="ghost" onClick={() => extend.mutate(r.id)}>{t("wc.prv.extend")}</Button>}
        <Button size="sm" variant="ghost" onClick={() => move.mutate({ id: r.id, to: "WITHDRAWN", note: "withdrawn by the customer" })}>{t("wc.prv.withdrawn")}</Button>
      </div>}
    </li>)}</ul>
    <Modal open={!!idFor} onClose={() => setIdFor(null)} title={t("wc.prv.verifyId")}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (method.trim().length >= 3) verify.mutate(); }}>
        <Field label={t("wc.prv.method")} hint={t("wc.prv.methodHint")}>{(id) => <Input id={id} value={method} onChange={(e) => setMethod(e.target.value)} />}</Field>
        <ErrorNote error={verify.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setIdFor(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={method.trim().length < 3}>{t("common.confirm")}</Button></div>
      </form>
    </Modal>
    <Modal open={!!plan} onClose={() => setPlan(null)} title={t("wc.prv.plan")}>
      {plan && <div className="space-y-3 text-sm"><p>{t("wc.prv.planErase", { n: plan.erase.length })}</p>
        {plan.keep.length > 0 && <><p>{t("wc.prv.planKeep")}</p><ul className="list-disc ps-5">{plan.keep.map((k, i) => <li key={i}>{t(`wc.prv.rt.${k.recordType}`)}: {k.reason}</li>)}</ul></>}
        <ErrorNote error={erase.error} />
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setPlan(null)}>{t("common.cancel")}</Button><Button onClick={() => erase.mutate(plan.req.id)} disabled={erase.isPending}>{t("wc.prv.execute")}</Button></div></div>}
    </Modal>
  </div>);
}

function Retention() {
  const { t } = useTranslation(); const { can } = useAuth();
  const q = useQuery({ queryKey: ["retention"], queryFn: () => api<{ recordTypes: string[]; rules: Array<{ recordType: string; months: number | null; basis: string }>; holds: Array<{ id: string; patientId: string | null; recordType: string | null; reason: string; placedAt: string; releasedAt: string | null }> }>("/retention") });
  const [rt, setRt] = useState("CUSTOMER_PROFILE"); const [months, setMonths] = useState(""); const [basis, setBasis] = useState(""); const [reason, setReason] = useState("");
  const setRule = useAction(() => api("/retention/rules", { body: { recordType: rt, months: months ? Number(months) : null, basis } }), ["retention"], { onDone: () => { setMonths(""); setBasis(""); } });
  const hold = useAction(() => api("/retention/holds", { body: { recordType: rt, reason } }), ["retention"], { onDone: () => setReason("") });
  const release = useAction((id: string) => api(`/retention/holds/${id}/release`, { method: "POST" }), ["retention"]);
  const monthsOk = !months || (/^\d{1,4}$/.test(months) && Number(months) >= 1);
  return (<div className="space-y-4">
    <Card title={t("wc.prv.rules")}><p className="mb-2 text-sm text-muted-foreground">{t("wc.prv.rulesHint")}</p>
      <ListState q={q} isEmpty={false} empty={null} />
      <ul className="mb-3 space-y-1 text-sm">{q.data?.recordTypes.map((x) => { const r = q.data!.rules.find((y) => y.recordType === x); return <li key={x} className="flex justify-between gap-2"><span>{t(`wc.prv.rt.${x}`)}</span><span className="text-muted-foreground">{r ? (r.months ? t("wc.prv.months", { n: r.months }) : t("wc.prv.forever")) + ` · ${r.basis}` : t("wc.prv.keepNoRule")}</span></li>; })}</ul>
      {can("settings.write") && <form className="grid gap-3 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); if (basis.trim().length >= 3 && monthsOk) setRule.mutate(); }}>
        <Field label={t("wc.prv.recordType")}>{(id) => <Select id={id} value={rt} onChange={(e) => setRt(e.target.value)}>{q.data?.recordTypes.map((x) => <option key={x} value={x}>{t(`wc.prv.rt.${x}`)}</option>)}</Select>}</Field>
        <Field label={t("wc.prv.monthsLabel")} hint={t("wc.prv.monthsHint")} error={monthsOk ? undefined : t("wc.prv.monthsBad")}>{(id) => <Input id={id} dir="ltr" inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value)} />}</Field>
        <Field label={t("wc.prv.basis")} hint={t("wc.prv.basisHint")}>{(id) => <Input id={id} value={basis} onChange={(e) => setBasis(e.target.value)} />}</Field>
        <div className="flex items-end"><Button type="submit" disabled={basis.trim().length < 3 || !monthsOk}>{t("common.save")}</Button></div>
        <div className="sm:col-span-4"><ErrorNote error={setRule.error} /></div>
      </form>}
    </Card>
    <Card title={t("wc.prv.holds")}>
      {can("settings.write") && <form className="mb-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (reason.trim().length >= 3) hold.mutate(); }}><Field label={t("wc.prv.holdReason")} className="min-w-64 flex-1">{(id) => <Input id={id} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field><Button type="submit" disabled={reason.trim().length < 3}>{t("wc.prv.placeHold", { type: t(`wc.prv.rt.${rt}`) })}</Button></form>}
      <ul className="space-y-1 text-sm">{q.data?.holds.filter((h) => !h.releasedAt).map((h) => <li key={h.id} className="flex flex-wrap items-center gap-2"><span className="flex-1">{h.recordType ? t(`wc.prv.rt.${h.recordType}`) : t("wc.prv.allTypes")} · {h.reason} · {fmtDateTime(h.placedAt)}</span>{can("settings.write") && <Button size="sm" variant="ghost" onClick={() => release.mutate(h.id)}>{t("wc.prv.release")}</Button>}</li>)}</ul>
    </Card>
  </div>);
}

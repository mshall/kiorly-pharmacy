import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Send, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useAction } from "@/lib/hooks";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, ListState, Modal, PageHeader, Select, Tabs, Textarea, type Tone } from "@/components/ui";
import { CustomerPicker, DrugPicker } from "@/components/pickers";
import type { Customer } from "@/lib/types";
import { drugName, fmtDate, fmtDateTime } from "@/lib/format";

/** P03 medication sync and adherence, S07 follow-ups, P04 refill requests, P05 clinical services: the customer-care work of the pharmacy. */
export function Care() {
  const { t } = useTranslation(); const { flag } = useAuth();
  const tabs = [flag("pharmacy.refill_requests") && { id: "refills", label: t("wc.care.tabRefills") }, flag("pharmacy.med_sync") && { id: "sync", label: t("wc.care.tabSync") }, flag("pharmacy.followup_reminders") && { id: "followups", label: t("wc.care.tabFollowups") }, flag("pharmacy.clinical_services") && { id: "services", label: t("wc.care.tabServices") }].filter(Boolean) as Array<{ id: string; label: string }>;
  const [tab, setTab] = useState(tabs[0]?.id ?? "refills");
  return (<>
    <PageHeader title={t("wc.care.title")} subtitle={t("wc.care.subtitle")} />
    <Tabs value={tab} onChange={setTab} tabs={tabs} />
    <div className="mt-3">{tab === "refills" ? <Refills /> : tab === "sync" ? <Sync /> : tab === "followups" ? <Followups /> : <Services />}</div>
  </>);
}

const RQ_TONE: Record<string, Tone> = { NEW: "info", PREPARING: "warn", READY: "good", COLLECTED: "neutral", CANCELLED: "neutral" };
const NEXT: Record<string, string> = { NEW: "PREPARING", PREPARING: "READY", READY: "COLLECTED" };
function Refills() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["refill-requests"], queryFn: () => api<Array<{ id: string; status: string; source: string; note: string | null; createdAt: string; patient: { displayName: string; phone: string | null } | null }>>("/refill-requests"), refetchInterval: 60_000 });
  const [cust, setCust] = useState<Customer | null>(null);
  const add = useAction(() => api("/refill-requests", { body: { patientId: cust!.id, source: "PHONE" } }), ["refill-requests"], { onDone: () => setCust(null) });
  const move = useAction((v: { id: string; to: string }) => api(`/refill-requests/${v.id}/move`, { body: { to: v.to } }), ["refill-requests"], { silent: true });
  return (<div className="space-y-3">
    <Card><div className="flex flex-wrap items-end gap-2"><div className="min-w-64 flex-1"><CustomerPicker value={cust} onChange={setCust} label={t("wc.care.phoneRequest")} /></div><Button disabled={!cust || add.isPending} onClick={() => add.mutate()}>{t("wc.care.addRequest")}</Button></div></Card>
    <ListState q={q} isEmpty={!q.data?.length} empty={<Card><Empty>{t("wc.care.noRequests")}</Empty></Card>} />
    <ul className="space-y-2">{q.data?.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3 text-sm"><span className="flex-1"><b dir="auto">{r.patient?.displayName ?? "—"}</b> <span className="text-muted-foreground" dir="ltr">{r.patient?.phone ?? ""}</span> · {t(`wc.care.src.${r.source}`)} · {fmtDateTime(r.createdAt)}{r.note && <span className="block text-xs text-muted-foreground" dir="auto">“{r.note}”</span>}</span><Badge tone={RQ_TONE[r.status]}>{t(`wc.care.rs.${r.status}`)}</Badge>{NEXT[r.status] && <Button size="sm" onClick={() => move.mutate({ id: r.id, to: NEXT[r.status]! })}>{t(`wc.care.to.${NEXT[r.status]}`)}</Button>}<Button size="sm" variant="ghost" onClick={() => move.mutate({ id: r.id, to: "CANCELLED" })}>{t("common.cancel")}</Button></li>)}</ul>
  </div>);
}

interface PlanRow { id: string; customer: string | null; items: number; nextSyncOn: string; daysToSync: number; late: boolean }
function Sync() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["med-sync"], queryFn: () => api<PlanRow[]>("/med-sync/plans") });
  const adh = useQuery({ queryKey: ["med-sync-adherence"], queryFn: () => api<Array<{ planId: string; patient: { displayName: string }; drug: { brandName: string; brandNameAr: string | null } | null; pdc: number }>>("/med-sync/adherence") });
  const [open, setOpen] = useState(false); const [detail, setDetail] = useState<string | null>(null);
  return (<div className="grid gap-4 lg:grid-cols-2">
    <Card title={t("wc.care.plans")} actions={<Button size="sm" onClick={() => setOpen(true)}><Plus aria-hidden className="size-4" />{t("wc.care.newPlan")}</Button>} className="p-0">
      <ListState q={q} isEmpty={!q.data?.length} empty={<Empty hint={t("wc.care.noPlansHint")}>{t("wc.care.noPlans")}</Empty>} />
      <ul className="divide-y divide-border">{q.data?.map((p) => <li key={p.id}><button className="flex w-full flex-wrap items-center gap-2 p-3 text-start text-sm hover:bg-muted" onClick={() => setDetail(p.id)}><span className="flex-1"><b dir="auto">{p.customer}</b> · {t("wc.care.medicines", { n: p.items })}</span><span className={p.late ? "font-semibold text-[hsl(var(--danger-text))]" : ""}>{p.late ? t("wc.care.late") : t("wc.care.syncIn", { n: p.daysToSync, date: fmtDate(p.nextSyncOn) })}</span></button></li>)}</ul>
    </Card>
    <Card title={t("wc.care.adherence")} className="p-0"><p className="px-3 pt-2 text-xs text-muted-foreground">{t("wc.care.adherenceHint")}</p>
      <ListState q={adh} isEmpty={!adh.data?.length} empty={<Empty>{t("wc.care.allAdherent")}</Empty>} />
      <ul className="divide-y divide-border">{adh.data?.map((a, i) => <li key={i} className="flex justify-between gap-2 p-3 text-sm"><span dir="auto">{a.patient.displayName} · {drugName(a.drug)}</span><Badge tone={a.pdc < 50 ? "bad" : "warn"}>{a.pdc}%</Badge></li>)}</ul></Card>
    {open && <NewPlan onClose={() => setOpen(false)} />}
    {detail && <PlanDetail id={detail} onClose={() => setDetail(null)} />}
  </div>);
}

function NewPlan({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [cust, setCust] = useState<Customer | null>(null); const [first, setFirst] = useState(""); const [cycle, setCycle] = useState("30");
  const [items, setItems] = useState<Array<{ drug: { id: string; brandName: string; brandNameAr?: string | null }; daily: string }>>([]);
  const ok = !!cust && !!first && items.length > 0 && items.every((i) => Number(i.daily) > 0) && /^\d+$/.test(cycle) && Number(cycle) >= 7 && Number(cycle) <= 120;
  const save = useAction(() => api("/med-sync/plans", { body: { patientId: cust!.id, firstSyncOn: first, cycleDays: Number(cycle), items: items.map((i) => ({ drugId: i.drug.id, dailyUnits: Number(i.daily) })) } }), ["med-sync"], { onDone: onClose });
  return (<Modal open onClose={onClose} title={t("wc.care.newPlan")} wide>
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ok) save.mutate(); }}>
      <CustomerPicker value={cust} onChange={setCust} />
      <div className="grid gap-3 sm:grid-cols-2"><Field label={t("wc.care.firstSync")}>{(id) => <Input id={id} type="date" value={first} onChange={(e) => setFirst(e.target.value)} />}</Field><Field label={t("wc.care.cycle")} hint={t("wc.care.cycleHint")}>{(id) => <Input id={id} dir="ltr" inputMode="numeric" value={cycle} onChange={(e) => setCycle(e.target.value)} />}</Field></div>
      <DrugPicker label={t("wc.care.addMedicine")} onPick={(d) => setItems((x) => x.some((y) => y.drug.id === d.id) ? x : [...x, { drug: d, daily: "1" }])} />
      <ul className="space-y-2">{items.map((it, k) => <li key={it.drug.id} className="flex items-end gap-2"><span className="flex-1 text-sm" dir="auto">{drugName(it.drug)}</span><Field label={t("wc.care.daily")}>{(id) => <Input id={id} className="w-24" dir="ltr" inputMode="decimal" value={it.daily} onChange={(e) => setItems((x) => x.map((y, j) => (j === k ? { ...y, daily: e.target.value } : y)))} />}</Field><Button type="button" size="sm" variant="ghost" aria-label={t("common.remove")} onClick={() => setItems((x) => x.filter((_, j) => j !== k))}><Trash2 aria-hidden className="size-4" /></Button></li>)}</ul>
      <ErrorNote error={save.error} />
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" disabled={!ok || save.isPending}>{t("common.save")}</Button></div>
    </form>
  </Modal>);
}

function PlanDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["med-sync", id], queryFn: () => api<{ patient: { displayName: string }; nextSyncOn: string; daysToSync: number; cycleDays: number; items: Array<{ id: string; drug: { brandName: string; brandNameAr: string | null; strength: string } | null; dailyUnits: number; alignUnits: number; cycleUnits: number; pdc: number | null }> }>(`/med-sync/plans/${id}`) });
  const done = useAction(() => api(`/med-sync/plans/${id}/collected`, { method: "POST" }), ["med-sync"], { onDone: onClose });
  const stop = useAction(() => api(`/med-sync/plans/${id}/stop`, { method: "POST" }), ["med-sync"], { onDone: onClose });
  return (<Modal open onClose={onClose} title={q.data?.patient.displayName ?? ""} wide>
    <ListState q={q} isEmpty={false} empty={null} />
    {q.data && <div className="space-y-3 text-sm"><p>{t("wc.care.syncIn", { n: q.data.daysToSync, date: fmtDate(q.data.nextSyncOn) })} · {t("wc.care.everyDays", { n: q.data.cycleDays })}</p>
      <table className="w-full text-sm"><thead><tr className="text-muted-foreground"><th className="text-start">{t("wc.care.medicine")}</th><th className="text-end">{t("wc.care.today")}</th><th className="text-end">{t("wc.care.perCycle")}</th><th className="text-end">{t("wc.care.pdc")}</th></tr></thead>
        <tbody>{q.data.items.map((i) => <tr key={i.id}><td dir="auto">{drugName(i.drug)}</td><td className="text-end tabular-nums">{i.alignUnits}</td><td className="text-end tabular-nums">{i.cycleUnits}</td><td className="text-end">{i.pdc === null ? "—" : `${i.pdc}%`}</td></tr>)}</tbody></table>
      <p className="text-xs text-muted-foreground">{t("wc.care.todayHint")}</p>
      <div className="flex justify-between gap-2"><Button variant="ghost" onClick={() => stop.mutate()}>{t("wc.care.stop")}</Button><Button onClick={() => done.mutate()} disabled={done.isPending}>{t("wc.care.collected")}</Button></div></div>}
  </Modal>);
}

const DUE_TONE: Record<string, Tone> = { UPCOMING: "info", DUE: "warn", OVERDUE: "bad", LAPSED: "neutral" };
function Followups() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["followups"], queryFn: () => api<Array<{ subjectRef: string; customer: string | null; dueOn: string; status: string; attempts: number }>>("/followups/due") });
  const run = useAction(() => api<{ sent: number; skipped: unknown[] }>("/followups/run", { method: "POST" }), ["followups"], { silent: true });
  const outcome = useAction((v: { subjectRef: string; dueOn: string; outcome: string }) => api("/followups/outcomes", { body: v }), ["followups"]);
  return (<div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2"><Button onClick={() => run.mutate()} disabled={run.isPending}><Send aria-hidden className="size-4" />{t("wc.care.sendDue")}</Button>{run.data && <span role="status" className="text-sm">{t("wc.care.sent", { sent: run.data.sent, skipped: run.data.skipped.length })}</span>}</div>
    <Card className="p-0"><ListState q={q} isEmpty={!q.data?.length} empty={<Empty>{t("wc.care.nothingDue")}</Empty>} />
      <ul className="divide-y divide-border">{q.data?.map((d) => <li key={d.subjectRef + d.dueOn} className="flex flex-wrap items-center gap-2 p-3 text-sm"><span className="flex-1"><b dir="auto">{d.customer}</b> · {fmtDate(d.dueOn)} · {t("wc.care.attempts", { n: d.attempts })}</span><Badge tone={DUE_TONE[d.status]}>{t(`wc.care.ds.${d.status}`)}</Badge>
        <Select aria-label={t("wc.care.outcome")} className="w-auto" value="" onChange={(e) => e.target.value && outcome.mutate({ subjectRef: d.subjectRef, dueOn: d.dueOn, outcome: e.target.value })}><option value="">{t("wc.care.outcome")}</option>{["BOOKED", "DECLINED", "NO_RESPONSE", "UNREACHABLE"].map((o) => <option key={o} value={o}>{t(`wc.care.oc.${o}`)}</option>)}</Select></li>)}</ul></Card>
  </div>);
}

function Services() {
  const { t } = useTranslation(); const { me } = useAuth();
  const [cust, setCust] = useState<Customer | null>(null); const [kind, setKind] = useState("BLOOD_PRESSURE");
  const [v, setV] = useState<Record<string, string>>({}); const [notes, setNotes] = useState(""); const [follow, setFollow] = useState("");
  const q = useQuery({ queryKey: ["services", cust?.id], queryFn: () => api<Array<{ id: string; kind: string; values: Record<string, unknown>; notes: string | null; recordedAt: string; customer: string | null; pharmacist: string | null }>>("/services", { query: { patientId: cust?.id } }) });
  const values = (): Record<string, unknown> => kind === "BLOOD_PRESSURE" ? { systolic: Number(v.systolic), diastolic: Number(v.diastolic), ...(v.pulse ? { pulse: Number(v.pulse) } : {}) } : kind === "GLUCOSE" ? { mgdl: Number(v.mgdl), timing: v.timing ?? "RANDOM" } : kind === "MEDICATION_REVIEW" ? { medicinesReviewed: Number(v.meds), issues: (v.issues ?? "").split("\n").filter(Boolean), actions: (v.actions ?? "").split("\n").filter(Boolean) } : { topics: (v.topics ?? "").split(",").map((x) => x.trim()).filter(Boolean) };
  const save = useAction(() => api("/services", { body: { patientId: cust!.id, kind, values: values(), notes: notes || undefined, followUpOn: follow || undefined } }), ["services"], { onDone: () => { setV({}); setNotes(""); setFollow(""); } });
  const f = (k: string, label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => <Field key={k} label={label}>{(id) => <Input id={id} dir="ltr" value={v[k] ?? ""} onChange={(e) => setV((x) => ({ ...x, [k]: e.target.value }))} {...extra} />}</Field>;
  return (<div className="space-y-3">
    <Card title={t("wc.care.record")}>
      {!me?.user.isPharmacist && <p className="mb-2 text-sm text-muted-foreground">{t("wc.care.pharmacistOnly")}</p>}
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (cust) save.mutate(); }}>
        <CustomerPicker value={cust} onChange={setCust} />
        <Field label={t("wc.care.kind")}>{(id) => <Select id={id} value={kind} onChange={(e) => { setKind(e.target.value); setV({}); }}>{["BLOOD_PRESSURE", "GLUCOSE", "MEDICATION_REVIEW", "COUNSELLING"].map((k) => <option key={k} value={k}>{t(`wc.care.sk.${k}`)}</option>)}</Select>}</Field>
        <div className="grid gap-3 sm:grid-cols-3">
          {kind === "BLOOD_PRESSURE" && [f("systolic", t("wc.care.systolic"), { inputMode: "numeric" }), f("diastolic", t("wc.care.diastolic"), { inputMode: "numeric" }), f("pulse", t("wc.care.pulse"), { inputMode: "numeric" })]}
          {kind === "GLUCOSE" && [f("mgdl", t("wc.care.mgdl"), { inputMode: "numeric" }), <Field key="timing" label={t("wc.care.timing")}>{(id) => <Select id={id} value={v.timing ?? "RANDOM"} onChange={(e) => setV((x) => ({ ...x, timing: e.target.value }))}>{["FASTING", "RANDOM", "POST_MEAL"].map((x) => <option key={x} value={x}>{t(`wc.care.tm.${x}`)}</option>)}</Select>}</Field>]}
          {kind === "MEDICATION_REVIEW" && f("meds", t("wc.care.medsReviewed"), { inputMode: "numeric" })}
          {kind === "COUNSELLING" && f("topics", t("wc.care.topics"))}
        </div>
        {kind === "MEDICATION_REVIEW" && <div className="grid gap-3 sm:grid-cols-2"><Field label={t("wc.care.issues")} hint={t("wc.care.onePerLine")}>{(id) => <Textarea id={id} value={v.issues ?? ""} onChange={(e) => setV((x) => ({ ...x, issues: e.target.value }))} />}</Field><Field label={t("wc.care.actions")} hint={t("wc.care.onePerLine")}>{(id) => <Textarea id={id} value={v.actions ?? ""} onChange={(e) => setV((x) => ({ ...x, actions: e.target.value }))} />}</Field></div>}
        <div className="grid gap-3 sm:grid-cols-2"><Field label={t("common.note")}>{(id) => <Textarea id={id} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field><Field label={t("wc.care.followUp")}>{(id) => <Input id={id} type="date" value={follow} onChange={(e) => setFollow(e.target.value)} />}</Field></div>
        <ErrorNote error={save.error} />
        <Button type="submit" disabled={!cust || save.isPending}>{t("common.save")}</Button>
      </form>
    </Card>
    <Card className="p-0"><ListState q={q} isEmpty={!q.data?.length} empty={<Empty>{t("wc.care.noServices")}</Empty>} />
      <ul className="divide-y divide-border">{q.data?.map((s) => <li key={s.id} className="p-3 text-sm"><b dir="auto">{s.customer}</b> · {t(`wc.care.sk.${s.kind}`)} · {fmtDateTime(s.recordedAt)} · {s.pharmacist}<div className="text-xs text-muted-foreground" dir="ltr">{Object.entries(s.values).filter(([, x]) => x !== undefined && x !== null && !(Array.isArray(x) && !x.length)).map(([k, x]) => `${k}: ${Array.isArray(x) ? x.join("; ") : String(x)}`).join(" · ")}</div>{s.notes && <div className="text-xs" dir="auto">{s.notes}</div>}</li>)}</ul></Card>
  </div>);
}

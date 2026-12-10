import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { useAction, useForm } from "@/lib/hooks";
import { download } from "@/lib/print";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, ListState, Modal, PageHeader, Select, Table, Tabs, Td, parseAmount, type Tone } from "@/components/ui";
import { DrugPicker } from "@/components/pickers";
import { drugName, fmtDate, fmtDateTime, fmtMoney, todayIso } from "@/lib/format";
import type { PayerRow } from "@/pages/pos/InsuranceTender";

interface Plan { id: string; code: string; name: string; coverageBps: number; copay: string; annualLimit: string | null; active: boolean }
interface Payer extends Omit<PayerRow, "plans"> { code: string; kind: string; currency: string; plans: Plan[] }
interface Claim { id: string; status: string; memberRef: string; amountClaimed: string; patientCopay: string; approvedAmount: string | null; paidAmount: string; rejectionCode: string | null; batchId: string | null; resubmissionOf: string | null; createdAt: string; items: Array<{ drugId: string; quantity: number; amountMinor: number }> | null }
interface Batch { id: string; reference: string; periodFrom: string; periodTo: string; claimCount: number; total: string; createdAt: string }
const CLAIM_TONE: Record<string, Tone> = { DRAFT: "neutral", SUBMITTED: "info", IN_REVIEW: "info", APPROVED: "good", PARTIALLY_APPROVED: "warn", REJECTED: "bad", PAID: "good", CANCELLED: "neutral" };

/** S06/P07: insurers and TPAs, plans, formulary with contracted prices, claim batches, the payer's answers and denials. */
export function Insurance() {
  const { t } = useTranslation();
  const [tab, setTab] = useState("queues");
  const payers = useQuery({ queryKey: ["insurance-payers"], queryFn: () => api<Payer[]>("/insurance/payers") });
  return (<>
    <PageHeader title={t("wc.ins.title")} subtitle={t("wc.ins.subtitle")} />
    <Tabs value={tab} onChange={setTab} tabs={[{ id: "queues", label: t("wc.ins.tabQueues") }, { id: "payers", label: t("wc.ins.tabPayers") }, { id: "claims", label: t("wc.ins.tabClaims") }, { id: "denials", label: t("wc.ins.tabDenials") }]} />
    <div className="mt-3">{tab === "queues" ? <Queues /> : tab === "payers" ? <Payers q={payers} /> : tab === "claims" ? <Claims payers={payers.data ?? []} /> : <Denials />}</div>
  </>);
}

interface Queues { summary: Array<{ name: string; count: number; openMinor: Record<string, number> }>; queues: Record<string, Array<{ id: string; payerRef: string; status: string; since: string; ageDays: number; currency?: string; openMinor?: number }>> }
function Queues() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["insurance-queues"], queryFn: () => api<Queues>("/insurance/queues") });
  return (<>
    <ListState q={q} isEmpty={!!q.data && q.data.summary.every((s) => !s.count)} empty={<Card><Empty>{t("wc.ins.queuesEmpty")}</Empty></Card>} />
    <div className="grid gap-3 lg:grid-cols-2">{q.data?.summary.filter((s) => s.count).map((s) => <Card key={s.name} title={<span className="flex flex-wrap items-center gap-2">{t(`wc.ins.q.${s.name}`)}<Badge tone="neutral">{s.count}</Badge>{Object.entries(s.openMinor).map(([cur, v]) => <span key={cur} className="text-sm text-muted-foreground">{fmtMoney(v / 100, cur)}</span>)}</span>}>
      <ul className="space-y-1 text-sm">{q.data!.queues[s.name]!.slice(0, 20).map((e) => <li key={e.id} className="flex flex-wrap justify-between gap-2"><span>{e.payerRef} · <span dir="ltr">{e.since}</span> · {t("wc.ins.ageDays", { n: e.ageDays })}</span>{e.currency ? <span dir="ltr">{fmtMoney((e.openMinor ?? 0) / 100, e.currency)}</span> : null}</li>)}</ul>
    </Card>)}</div>
  </>);
}

function Payers({ q }: { q: ReturnType<typeof useQuery<Payer[]>> }) {
  const { t } = useTranslation();
  const [newPayer, setNewPayer] = useState(false); const [planFor, setPlanFor] = useState<Payer | null>(null); const [formFor, setFormFor] = useState<Payer | null>(null);
  const [p, , bindP, resetP] = useForm({ code: "", name: "", kind: "INSURER", mode: "MANUAL" });
  const [pl, , bindPl, resetPl] = useForm({ code: "", name: "", coverage: "80", copay: "", limit: "" });
  const addPayer = useAction(() => api("/insurance/payers", { body: p }), ["insurance-payers"], { onDone: () => { setNewPayer(false); resetP(); } });
  const covOk = /^\d{1,3}$/.test(pl.coverage) && Number(pl.coverage) <= 100;
  const addPlan = useAction(() => api(`/insurance/payers/${planFor!.id}/plans`, { body: { code: pl.code, name: pl.name, coverageBps: Number(pl.coverage) * 100, copay: pl.copay ? String(parseAmount(pl.copay) ?? 0) : undefined, annualLimit: pl.limit ? String(parseAmount(pl.limit) ?? "") : undefined } }), ["insurance-payers"], { onDone: () => { setPlanFor(null); resetPl(); } });
  return (<>
    <div className="mb-3 flex justify-end"><Button onClick={() => setNewPayer(true)}><Plus aria-hidden className="size-4" />{t("wc.ins.newPayer")}</Button></div>
    <ListState q={q} isEmpty={!q.data?.length} empty={<Card><Empty hint={t("wc.ins.noPayersHint")}>{t("wc.ins.noPayers")}</Empty></Card>} />
    <div className="grid gap-3 lg:grid-cols-2">{q.data?.map((py) => <Card key={py.id} title={<span className="flex flex-wrap items-center gap-2">{py.name}<Badge tone="neutral">{py.code}</Badge><Badge tone={py.mode === "MOCK" ? "info" : "neutral"}>{t(`wc.ins.mode.${py.mode}`)}</Badge>{!py.active && <Badge tone="bad">{t("wc.ins.inactive")}</Badge>}</span>} actions={<div className="flex gap-1"><Button size="sm" variant="outline" onClick={() => setPlanFor(py)}>{t("wc.ins.addPlan")}</Button><Button size="sm" variant="outline" onClick={() => setFormFor(py)}>{t("wc.ins.formulary")}</Button></div>}>
      {!py.plans.length ? <p className="text-sm text-muted-foreground">{t("wc.ins.noPlans")}</p> : <ul className="space-y-1 text-sm">{py.plans.map((x) => <li key={x.id} className="flex flex-wrap justify-between gap-2"><span>{x.name} <span className="text-muted-foreground" dir="ltr">({x.code})</span></span><span className="tabular-nums">{t("wc.ins.planLine", { coverage: x.coverageBps / 100, copay: fmtMoney(x.copay), limit: x.annualLimit ? fmtMoney(x.annualLimit) : t("wc.ins.noLimit") })}</span></li>)}</ul>}
    </Card>)}</div>
    <Modal open={newPayer} onClose={() => setNewPayer(false)} title={t("wc.ins.newPayer")}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (/^[A-Za-z0-9_-]{2,20}$/.test(p.code) && p.name.trim().length >= 2) addPayer.mutate(); }}>
        <Field label={t("wc.ins.code")} hint={t("wc.ins.codeHint")} error={p.code && !/^[A-Za-z0-9_-]{2,20}$/.test(p.code) ? t("wc.ins.codeHint") : undefined}>{(id) => <Input id={id} dir="ltr" {...bindP("code")} required />}</Field>
        <Field label={t("wc.ins.name")}>{(id) => <Input id={id} {...bindP("name")} required />}</Field>
        <Field label={t("wc.ins.kind")}>{(id) => <Select id={id} {...bindP("kind")}><option value="INSURER">{t("wc.ins.kindINSURER")}</option><option value="TPA">{t("wc.ins.kindTPA")}</option></Select>}</Field>
        <Field label={t("wc.ins.modeLabel")} hint={t("wc.ins.modeHint")}>{(id) => <Select id={id} {...bindP("mode")}><option value="MANUAL">{t("wc.ins.mode.MANUAL")}</option><option value="MOCK">{t("wc.ins.mode.MOCK")}</option></Select>}</Field>
        <ErrorNote error={addPayer.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setNewPayer(false)}>{t("common.cancel")}</Button><Button type="submit" disabled={addPayer.isPending}>{t("common.save")}</Button></div>
      </form>
    </Modal>
    <Modal open={!!planFor} onClose={() => setPlanFor(null)} title={t("wc.ins.addPlan")}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (covOk && pl.name.trim().length >= 2 && pl.code) addPlan.mutate(); }}>
        <Field label={t("wc.ins.code")}>{(id) => <Input id={id} dir="ltr" {...bindPl("code")} required />}</Field>
        <Field label={t("wc.ins.name")}>{(id) => <Input id={id} {...bindPl("name")} required />}</Field>
        <Field label={t("wc.ins.coverage")} hint={t("wc.ins.coverageHint")} error={covOk ? undefined : t("wc.ins.coverageBad")}>{(id) => <Input id={id} dir="ltr" inputMode="numeric" {...bindPl("coverage")} />}</Field>
        <Field label={t("wc.ins.copay")}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" {...bindPl("copay")} />}</Field>
        <Field label={t("wc.ins.limit")} hint={t("wc.ins.limitHint")}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" {...bindPl("limit")} />}</Field>
        <ErrorNote error={addPlan.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setPlanFor(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={addPlan.isPending}>{t("common.save")}</Button></div>
      </form>
    </Modal>
    {formFor && <Formulary payer={formFor} onClose={() => setFormFor(null)} />}
  </>);
}

function Formulary({ payer, onClose }: { payer: Payer; onClose: () => void }) {
  const { t } = useTranslation();
  const rows = useQuery({ queryKey: ["insurance-formulary", payer.id], queryFn: () => api<Array<{ id: string; drugId: string; planId: string | null; status: string; contractedPrice: string | null; validFrom: string; validTo: string | null; drug: { brandName: string; brandNameAr: string | null; strength: string } | null }>>(`/insurance/payers/${payer.id}/formulary`) });
  const [drug, setDrug] = useState<{ id: string; brandName: string; brandNameAr?: string | null } | null>(null);
  const [f, , bind] = useForm({ status: "COVERED", price: "", planId: "", from: todayIso() });
  const priceOk = f.status === "EXCLUDED" || parseAmount(f.price) !== null;
  const save = useAction(() => api(`/insurance/payers/${payer.id}/formulary`, { body: { drugId: drug!.id, status: f.status, contractedPrice: f.status === "EXCLUDED" ? undefined : String(parseAmount(f.price)), planId: f.planId || undefined, validFrom: f.from } }), ["insurance-formulary"], { onDone: () => setDrug(null) });
  return (<Modal open onClose={onClose} title={`${t("wc.ins.formulary")} · ${payer.name}`} wide>
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (drug && priceOk) save.mutate(); }}>
      <div className="sm:col-span-2">{drug ? <p className="text-sm">{drugName(drug)} <Button size="sm" variant="ghost" type="button" onClick={() => setDrug(null)}>{t("common.change")}</Button></p> : <DrugPicker label={t("wc.ins.medicine")} onPick={(d) => setDrug(d)} />}</div>
      <Field label={t("wc.ins.coverStatus")}>{(id) => <Select id={id} {...bind("status")}>{["COVERED", "PREAUTH", "EXCLUDED"].map((s) => <option key={s} value={s}>{t(`wc.ins.fs.${s}`)}</option>)}</Select>}</Field>
      <Field label={t("wc.ins.contracted")} error={f.price && !priceOk ? t("wc.dlv.amountBad") : undefined}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" {...bind("price")} disabled={f.status === "EXCLUDED"} />}</Field>
      <Field label={t("wc.ins.plan")}>{(id) => <Select id={id} {...bind("planId")}><option value="">{t("wc.ins.allPlans")}</option>{payer.plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>}</Field>
      <Field label={t("wc.ins.validFrom")}>{(id) => <Input id={id} type="date" {...bind("from")} />}</Field>
      <div className="sm:col-span-2"><ErrorNote error={save.error} /></div>
      <div className="flex justify-end sm:col-span-2"><Button type="submit" disabled={!drug || !priceOk || save.isPending}>{t("common.save")}</Button></div>
    </form>
    <div className="mt-4"><ListState q={rows} isEmpty={!rows.data?.length} empty={<Empty>{t("wc.ins.noFormulary")}</Empty>} />
      {!!rows.data?.length && <Table dense head={[t("wc.ins.medicine"), t("wc.ins.plan"), t("wc.ins.coverStatus"), t("wc.ins.contracted"), t("wc.ins.validFrom"), t("wc.ins.validTo")]}>{rows.data.map((r) => <tr key={r.id}><Td dir="auto">{r.drug ? drugName(r.drug) : r.drugId}</Td><Td>{r.planId ? payer.plans.find((p) => p.id === r.planId)?.name ?? "—" : t("wc.ins.allPlans")}</Td><Td><Badge tone={r.status === "EXCLUDED" ? "bad" : r.status === "PREAUTH" ? "warn" : "good"}>{t(`wc.ins.fs.${r.status}`)}</Badge></Td><Td className="tabular-nums">{r.contractedPrice ? fmtMoney(r.contractedPrice) : "—"}</Td><Td>{fmtDate(r.validFrom)}</Td><Td>{r.validTo ? fmtDate(r.validTo) : "—"}</Td></tr>)}</Table>}
    </div>
  </Modal>);
}

function Claims({ payers }: { payers: Payer[] }) {
  const { t } = useTranslation();
  const [payerId, setPayerId] = useState(""); const [status, setStatus] = useState("");
  const claims = useQuery({ queryKey: ["insurance-claims", payerId, status], queryFn: () => api<Claim[]>("/insurance/claims", { query: { payerId: payerId || undefined, status: status || undefined } }) });
  const batches = useQuery({ queryKey: ["insurance-batches", payerId], queryFn: () => api<Batch[]>("/insurance/batches", { query: { payerId: payerId || undefined } }) });
  const [b, , bindB] = useForm({ from: todayIso().slice(0, 8) + "01", to: todayIso(), reference: "" });
  const batch = useAction(() => api("/insurance/batches", { body: { payerId, periodFrom: b.from, periodTo: b.to, reference: b.reference } }), ["insurance-claims", "insurance-batches"]);
  const mock = useAction((id: string) => api(`/insurance/batches/${id}/mock-adjudicate`, { method: "POST" }), ["insurance-claims"]);
  const [answer, setAnswer] = useState<Claim | null>(null); const [approved, setApproved] = useState<string[]>([]); const [code, setCode] = useState("");
  const adjudicate = useAction(() => api(`/insurance/claims/${answer!.id}/adjudicate`, { body: { approved: approved.map((a) => String(parseAmount(a) ?? 0)), rejectionCode: code || undefined } }), ["insurance-claims"], { onDone: () => setAnswer(null) });
  const [appealOf, setAppealOf] = useState<Claim | null>(null); const [reason, setReason] = useState("");
  const appeals = useQuery({ queryKey: ["insurance-appeals", appealOf?.id], enabled: !!appealOf, queryFn: () => api<{ id: string; reason: string; filedAt: string; outcome: string | null }[]>(`/insurance/claims/${appealOf!.id}/appeals`) });
  const fileAppeal = useAction(() => api(`/insurance/claims/${appealOf!.id}/appeals`, { body: { reason } }), ["insurance-appeals", "insurance-claims"], { onDone: () => setReason("") });
  const decide = useAction((v: { id: string; outcome: string }) => api(`/insurance/appeals/${v.id}/decide`, { body: { outcome: v.outcome } }), ["insurance-appeals", "insurance-claims"]);
  const openAppeal = appeals.data?.find((a) => !a.outcome);
  const resubmit = useAction((id: string) => api(`/insurance/claims/${id}/resubmit`, { body: {} }), ["insurance-claims"]);
  const payer = payers.find((p) => p.id === payerId);
  return (<div className="space-y-4">
    <div className="flex flex-wrap gap-2">
      <Select aria-label={t("wc.ins.payer")} value={payerId} onChange={(e) => setPayerId(e.target.value)} className="w-auto"><option value="">{t("wc.ins.allPayers")}</option>{payers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
      <Select aria-label={t("wc.dlv.status")} value={status} onChange={(e) => setStatus(e.target.value)} className="w-auto"><option value="">{t("common.all")}</option>{Object.keys(CLAIM_TONE).map((s) => <option key={s} value={s}>{t(`claimStatus.${s}`)}</option>)}</Select>
    </div>
    {payer && <Card title={t("wc.ins.newBatch")}>
      <form className="grid gap-3 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); if (b.reference.trim().length >= 2 && b.from <= b.to) batch.mutate(); }}>
        <Field label={t("wc.ins.from")}>{(id) => <Input id={id} type="date" {...bindB("from")} />}</Field>
        <Field label={t("wc.ins.to")}>{(id) => <Input id={id} type="date" {...bindB("to")} />}</Field>
        <Field label={t("wc.ins.reference")} hint={t("wc.ins.referenceHint")}>{(id) => <Input id={id} dir="ltr" {...bindB("reference")} />}</Field>
        <div className="flex items-end"><Button type="submit" disabled={batch.isPending || b.reference.trim().length < 2}>{t("wc.ins.submitBatch")}</Button></div>
        <div className="sm:col-span-4"><ErrorNote error={batch.error} /></div>
      </form>
    </Card>}
    {!!batches.data?.length && <Card title={t("wc.ins.batches")} className="p-0"><ul className="divide-y divide-border">{batches.data.map((x) => <li key={x.id} className="flex flex-wrap items-center gap-2 p-3 text-sm"><span className="flex-1"><b dir="ltr">{x.reference}</b> · {fmtDate(x.periodFrom)} – {fmtDate(x.periodTo)} · {t("wc.ins.batchLine", { n: x.claimCount, total: fmtMoney(x.total) })}</span><Button size="sm" variant="outline" onClick={() => void download(`/insurance/batches/${x.id}/file`, `${x.reference}.csv`)}><Download aria-hidden className="size-4" />{t("wc.ins.file")}</Button>{payers.find((p) => p.id === payerId)?.mode === "MOCK" && <Button size="sm" variant="outline" onClick={() => mock.mutate(x.id)}>{t("wc.ins.mockAnswer")}</Button>}</li>)}</ul></Card>}
    <Card className="p-0">
      <ListState q={claims} isEmpty={!claims.data?.length} empty={<Empty hint={t("wc.ins.noClaimsHint")}>{t("wc.ins.noClaims")}</Empty>} />
      {!!claims.data?.length && <Table dense hideOnPhone={[0, 3]} head={[t("wc.dlv.created"), t("wc.ins.member"), t("wc.ins.claimed"), t("wc.ins.copayPaid"), t("wc.ins.approved"), t("wc.dlv.status"), ""]}>
        {claims.data.map((c) => <tr key={c.id}><Td>{fmtDateTime(c.createdAt)}</Td><Td dir="ltr">{c.memberRef}</Td><Td className="tabular-nums">{fmtMoney(c.amountClaimed)}</Td><Td className="tabular-nums">{fmtMoney(c.patientCopay)}</Td><Td className="tabular-nums">{c.approvedAmount ? fmtMoney(c.approvedAmount) : "—"}</Td>
          <Td><Badge tone={CLAIM_TONE[c.status]}>{t(`claimStatus.${c.status}`)}</Badge>{c.rejectionCode && <div className="text-xs text-muted-foreground" dir="ltr">{c.rejectionCode}</div>}</Td>
          <Td>{["REJECTED", "PARTIALLY_APPROVED"].includes(c.status) && <Button size="sm" variant="ghost" onClick={() => { setAppealOf(c); setReason(""); }}>{t("wc.ins.appeals")}</Button>}{["SUBMITTED", "IN_REVIEW"].includes(c.status) && <Button size="sm" variant="outline" onClick={() => { setAnswer(c); setApproved((c.items ?? []).map((i) => (i.amountMinor / 100).toFixed(2))); setCode(""); }}>{t("wc.ins.recordAnswer")}</Button>}{c.status === "REJECTED" && <Button size="sm" variant="outline" onClick={() => resubmit.mutate(c.id)}>{t("wc.ins.correct")}</Button>}</Td></tr>)}
      </Table>}
    </Card>
    <Modal open={!!appealOf} onClose={() => setAppealOf(null)} title={t("wc.ins.appeals")}>
      <ul className="mb-3 space-y-1 text-sm">{appeals.data?.map((a) => <li key={a.id}>{fmtDateTime(a.filedAt)} · {a.reason} · {t(`wc.ins.appeal.${a.outcome ?? "OPEN"}`)}</li>)}</ul>
      {openAppeal ? <div className="flex flex-wrap gap-2">{["UPHELD", "OVERTURNED", "WITHDRAWN"].map((outcome) => <Button key={outcome} size="sm" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ id: openAppeal.id, outcome })}>{t(`wc.ins.appeal.${outcome}`)}</Button>)}</div>
        : <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); fileAppeal.mutate(); }}><Field label={t("wc.ins.appealReason")}>{(id) => <Input id={id} required minLength={5} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field><div className="flex justify-end"><Button type="submit" disabled={fileAppeal.isPending}>{t("wc.ins.fileAppeal")}</Button></div></form>}
      <ErrorNote error={fileAppeal.error ?? decide.error} />
    </Modal>
    <Modal open={!!answer} onClose={() => setAnswer(null)} title={t("wc.ins.recordAnswer")}>
      {answer && <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); adjudicate.mutate(); }}>
        {(answer.items ?? []).map((i, k) => <Field key={k} label={t("wc.ins.approvedFor", { n: k + 1, claimed: fmtMoney(i.amountMinor / 100) })}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" value={approved[k] ?? ""} onChange={(e) => setApproved((a) => a.map((x, j) => (j === k ? e.target.value : x)))} />}</Field>)}
        <Field label={t("wc.ins.rejectionCode")} hint={t("wc.ins.rejectionCodeHint")}>{(id) => <Input id={id} dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} />}</Field>
        <ErrorNote error={adjudicate.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setAnswer(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={adjudicate.isPending}>{t("common.save")}</Button></div>
      </form>}
    </Modal>
  </div>);
}

function Denials() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["insurance-denials"], queryFn: () => api<Array<{ payerId: string; payer: string; rejected: { count: number; amount: string; byCode: Record<string, { count: number; amount: string }> }; partial: { count: number; denied: string }; shortPaid: { count: number; short: string }; outstanding: string }>>("/insurance/denials") });
  return (<Card className="p-0"><ListState q={q} isEmpty={!q.data?.length} empty={<Empty>{t("wc.ins.noPayers")}</Empty>} />
    {!!q.data?.length && <Table head={[t("wc.ins.payer"), t("wc.ins.rejected"), t("wc.ins.partial"), t("wc.ins.short"), t("wc.ins.outstanding")]}>{q.data.map((d) => <tr key={d.payerId}><Td>{d.payer}{Object.entries(d.rejected.byCode).map(([k, v]) => <div key={k} className="text-xs text-muted-foreground"><span dir="ltr">{k}</span>: {v.count} · {fmtMoney(v.amount)}</div>)}</Td><Td className="tabular-nums">{d.rejected.count} · {fmtMoney(d.rejected.amount)}</Td><Td className="tabular-nums">{d.partial.count} · {fmtMoney(d.partial.denied)}</Td><Td className="tabular-nums">{d.shortPaid.count} · {fmtMoney(d.shortPaid.short)}</Td><Td className="tabular-nums">{fmtMoney(d.outstanding)}</Td></tr>)}</Table>}
  </Card>);
}

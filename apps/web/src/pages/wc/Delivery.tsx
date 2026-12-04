import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, MapPin, Phone, Plus, Route, XCircle } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useAction, useForm } from "@/lib/hooks";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, ListState, Modal, PageHeader, Select, Table, Tabs, Td, Textarea, parseAmount, type Tone } from "@/components/ui";
import { fmtDateTime, fmtMoney } from "@/lib/format";

interface Order { id: string; number: string; recipientName: string; phone: string; address: string; area: string | null; lat: number | null; lng: number | null; codAmount: string; codCollected: string | null; status: string; runId: string | null; sequence: number | null; requiresCode: boolean; failedReason: string | null; createdAt: string }
interface Run { id: string; status: string; driver: string | null; planBasis: string; plannedMinutes: number | null; codExpected: string | null; codCounted: string | null; variance: string | null; counts: Record<string, number>; createdAt: string }
const ST_TONE: Record<string, Tone> = { NEW: "info", ASSIGNED: "neutral", OUT_FOR_DELIVERY: "warn", DELIVERED: "good", FAILED: "bad", CANCELLED: "neutral" };
const RUN_TONE: Record<string, Tone> = { OPEN: "info", OUT: "warn", RETURNED: "neutral", RECONCILED: "good" };
const hhmm = (s: string): number | undefined => { const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim()); if (!m) return undefined; const v = Number(m[1]) * 60 + Number(m[2]); return v <= 1440 ? v : undefined; };

/** P02 home delivery: orders, driver runs (S25 suggested order), the driver's phone view and cash-on-delivery reconciliation. */
export function Delivery() {
  const { t } = useTranslation(); const { can } = useAuth();
  const manage = can("delivery.manage");
  const [tab, setTab] = useState(manage ? "orders" : "mine");
  return (<>
    <PageHeader title={t("wc.dlv.title")} subtitle={t("wc.dlv.subtitle")} />
    <Tabs value={tab} onChange={setTab} tabs={[...(manage ? [{ id: "orders", label: t("wc.dlv.tabOrders") }, { id: "runs", label: t("wc.dlv.tabRuns") }] : []), { id: "mine", label: t("wc.dlv.tabMine") }]} />
    <div className="mt-3">{tab === "orders" ? <Orders /> : tab === "runs" ? <Runs /> : <MyRun />}</div>
  </>);
}

function Orders() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false); const [status, setStatus] = useState("NEW"); const [code, setCode] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["delivery-orders", status], queryFn: () => api<Order[]>("/delivery/orders", { query: { status: status || undefined } }) });
  const [f, , bind, reset] = useForm({ recipientName: "", phone: "", address: "", area: "", cod: "", from: "", to: "", notes: "", requireCode: "no" });
  const codOk = !f.cod || parseAmount(f.cod) !== null || f.cod.trim() === "0";
  const winOk = (!f.from && !f.to) || (hhmm(f.from) !== undefined && hhmm(f.to) !== undefined && hhmm(f.from)! < hhmm(f.to)!);
  const valid = f.recipientName.trim().length >= 2 && /^\+?[0-9 ]{7,20}$/.test(f.phone.trim()) && f.address.trim().length >= 5 && codOk && winOk;
  const create = useAction(() => api<{ handoverCode: string | null }>("/delivery/orders", { method: "POST", body: { recipientName: f.recipientName, phone: f.phone, address: f.address, area: f.area || undefined, notes: f.notes || undefined, codAmount: f.cod ? String(parseAmount(f.cod) ?? 0) : "0", windowFrom: hhmm(f.from), windowTo: hhmm(f.to), requireCode: f.requireCode === "yes" } }), ["delivery-orders"], { onDone: (r) => { setOpen(false); reset(); setCode(r.handoverCode); } });
  const cancel = useAction((id: string) => api(`/delivery/orders/${id}/cancel`, { method: "POST", body: { reason: "cancelled by staff" } }), ["delivery-orders"]);
  const retry = useAction((id: string) => api(`/delivery/orders/${id}/retry`, { method: "POST" }), ["delivery-orders"]);
  return (<>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <Select aria-label={t("wc.dlv.status")} value={status} onChange={(e) => setStatus(e.target.value)} className="w-auto"><option value="">{t("common.all")}</option>{["NEW", "ASSIGNED", "OUT_FOR_DELIVERY", "DELIVERED", "FAILED", "CANCELLED"].map((s) => <option key={s} value={s}>{t(`wc.dlv.st.${s}`)}</option>)}</Select>
      <Button onClick={() => setOpen(true)}><Plus aria-hidden className="size-4" />{t("wc.dlv.new")}</Button>
    </div>
    {code && <p role="status" className="mb-3 rounded-lg border border-border bg-muted p-3 text-sm">{t("wc.dlv.codeOnce")} <b dir="ltr" className="font-mono text-lg">{code}</b></p>}
    <Card className="p-0">
      <ListState q={q} isEmpty={!q.data?.length} empty={<Empty hint={t("wc.dlv.emptyHint")}>{t("wc.dlv.empty")}</Empty>} />
      {!!q.data?.length && <Table dense hideOnPhone={[2, 4]} head={[t("wc.dlv.number"), t("wc.dlv.recipient"), t("wc.dlv.address"), t("wc.dlv.cod"), t("wc.dlv.created"), t("wc.dlv.status"), ""]}>
        {q.data.map((o) => <tr key={o.id}><Td dir="ltr" className="font-mono text-xs">{o.number}</Td><Td dir="auto">{o.recipientName}<div className="text-xs text-muted-foreground" dir="ltr">{o.phone}</div></Td><Td dir="auto" className="max-w-xs text-sm">{o.address}</Td><Td className="tabular-nums">{Number(o.codAmount) > 0 ? fmtMoney(o.codAmount) : t("wc.dlv.prepaid")}</Td><Td>{fmtDateTime(o.createdAt)}</Td><Td><Badge tone={ST_TONE[o.status]}>{t(`wc.dlv.st.${o.status}`)}</Badge>{o.failedReason && <div className="text-xs text-muted-foreground">{o.failedReason}</div>}</Td>
          <Td>{["NEW", "ASSIGNED"].includes(o.status) && <Button size="sm" variant="ghost" onClick={() => cancel.mutate(o.id)}>{t("common.cancel")}</Button>}{o.status === "FAILED" && <Button size="sm" variant="outline" onClick={() => retry.mutate(o.id)}>{t("wc.dlv.retry")}</Button>}</Td></tr>)}
      </Table>}
    </Card>
    <Modal open={open} onClose={() => setOpen(false)} title={t("wc.dlv.new")} wide>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (valid) create.mutate(); }}>
        <Field label={t("wc.dlv.recipient")}>{(id) => <Input id={id} {...bind("recipientName")} required />}</Field>
        <Field label={t("wc.dlv.phone")} error={f.phone && !/^\+?[0-9 ]{7,20}$/.test(f.phone.trim()) ? t("wc.dlv.phoneBad") : undefined}>{(id) => <Input id={id} dir="ltr" inputMode="tel" {...bind("phone")} required />}</Field>
        <Field label={t("wc.dlv.address")} className="sm:col-span-2">{(id) => <Textarea id={id} {...bind("address")} required />}</Field>
        <Field label={t("wc.dlv.area")}>{(id) => <Input id={id} {...bind("area")} />}</Field>
        <Field label={t("wc.dlv.codField")} hint={t("wc.dlv.codHint")} error={codOk ? undefined : t("wc.dlv.amountBad")}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" {...bind("cod")} />}</Field>
        <Field label={t("wc.dlv.from")} hint="HH:MM" error={winOk ? undefined : t("wc.dlv.windowBad")}>{(id) => <Input id={id} dir="ltr" placeholder="10:00" {...bind("from")} />}</Field>
        <Field label={t("wc.dlv.to")} hint="HH:MM">{(id) => <Input id={id} dir="ltr" placeholder="13:00" {...bind("to")} />}</Field>
        <Field label={t("wc.dlv.requireCode")} hint={t("wc.dlv.requireCodeHint")}>{(id) => <Select id={id} {...bind("requireCode")}><option value="no">{t("wc.common.no")}</option><option value="yes">{t("wc.common.yes")}</option></Select>}</Field>
        <Field label={t("common.note")}>{(id) => <Input id={id} {...bind("notes")} />}</Field>
        <div className="sm:col-span-2"><ErrorNote error={create.error} /></div>
        <div className="flex justify-end gap-2 sm:col-span-2"><Button type="button" variant="ghost" onClick={() => setOpen(false)}>{t("common.cancel")}</Button><Button type="submit" disabled={!valid || create.isPending}>{t("common.save")}</Button></div>
      </form>
    </Modal>
  </>);
}

function Runs() {
  const { t } = useTranslation();
  const runs = useQuery({ queryKey: ["delivery-runs"], queryFn: () => api<Run[]>("/delivery/runs") });
  const fresh = useQuery({ queryKey: ["delivery-orders", "NEW"], queryFn: () => api<Order[]>("/delivery/orders", { query: { status: "NEW" } }) });
  const drivers = useQuery({ queryKey: ["delivery-drivers"], queryFn: () => api<Array<{ id: string; displayName: string }>>("/delivery/drivers") });
  const [driver, setDriver] = useState(""); const [picked, setPicked] = useState<string[]>([]);
  const [rec, setRec] = useState<Run | null>(null); const [counted, setCounted] = useState("");
  const create = useAction(() => api<{ unplanned: Array<{ id: string; reason: string }> }>("/delivery/runs", { method: "POST", body: { driverId: driver, orderIds: picked } }), ["delivery-runs", "delivery-orders"], { onDone: () => setPicked([]) });
  const reconcile = useAction(() => api<{ variance: string }>(`/delivery/runs/${rec!.id}/reconcile`, { method: "POST", body: { countedCash: counted.trim() === "0" ? "0" : String(parseAmount(counted) ?? "") } }), ["delivery-runs"], { onDone: () => { setRec(null); setCounted(""); } });
  const countedOk = counted.trim() === "0" || parseAmount(counted) !== null;
  return (<div className="grid gap-4 lg:grid-cols-2">
    <Card title={t("wc.dlv.buildRun")}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (driver && picked.length) create.mutate(); }}>
        <Field label={t("wc.dlv.driver")}>{(id) => <Select id={id} value={driver} onChange={(e) => setDriver(e.target.value)}><option value="">{t("wc.dlv.chooseDriver")}</option>{drivers.data?.map((d) => <option key={d.id} value={d.id}>{d.displayName}</option>)}</Select>}</Field>
        <fieldset><legend className="mb-1 text-sm font-medium">{t("wc.dlv.pickOrders")}</legend>
          <ListState q={fresh} isEmpty={!fresh.data?.length} empty={<Empty>{t("wc.dlv.noNew")}</Empty>} />
          <ul className="max-h-72 space-y-1 overflow-y-auto">{fresh.data?.map((o) => <li key={o.id}><label className="flex min-h-11 items-center gap-2 rounded-lg border border-border px-2 text-sm"><input type="checkbox" checked={picked.includes(o.id)} onChange={(e) => setPicked((p) => e.target.checked ? [...p, o.id] : p.filter((x) => x !== o.id))} /><span dir="auto" className="flex-1">{o.recipientName} · {o.area ?? o.address.slice(0, 40)}</span>{o.lat == null && <Badge tone="neutral">{t("wc.dlv.noLocation")}</Badge>}</label></li>)}</ul>
        </fieldset>
        <ErrorNote error={create.error} />
        {create.data?.unplanned.length ? <p className="text-xs text-muted-foreground">{t("wc.dlv.unplanned", { n: create.data.unplanned.length })}</p> : null}
        <Button type="submit" disabled={!driver || !picked.length || create.isPending}><Route aria-hidden className="size-4" />{t("wc.dlv.createRun", { n: picked.length })}</Button>
      </form>
    </Card>
    <Card title={t("wc.dlv.tabRuns")} className="p-0">
      <ListState q={runs} isEmpty={!runs.data?.length} empty={<Empty>{t("wc.dlv.noRuns")}</Empty>} />
      <ul className="divide-y divide-border">{runs.data?.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-2 p-3 text-sm">
        <div className="min-w-0 flex-1"><b>{r.driver ?? "—"}</b> <Badge tone={RUN_TONE[r.status]}>{t(`wc.dlv.run.${r.status}`)}</Badge> <Badge tone="neutral">{t(`wc.dlv.basis.${r.planBasis}`)}</Badge>
          <div className="text-xs text-muted-foreground">{fmtDateTime(r.createdAt)} · {Object.entries(r.counts).map(([s, n]) => `${t(`wc.dlv.st.${s}`)} ${n}`).join(" · ")}</div>
          {r.status === "RECONCILED" && <div className="text-xs">{t("wc.dlv.reconciled", { expected: fmtMoney(r.codExpected), counted: fmtMoney(r.codCounted), variance: fmtMoney(r.variance) })}</div>}</div>
        {["OUT", "RETURNED"].includes(r.status) && <Button size="sm" onClick={() => setRec(r)}>{t("wc.dlv.reconcile")}</Button>}</li>)}</ul>
    </Card>
    <Modal open={!!rec} onClose={() => setRec(null)} title={t("wc.dlv.reconcile")}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (countedOk) reconcile.mutate(); }}>
        <Field label={t("wc.dlv.counted")} hint={t("wc.dlv.countedHint")} error={counted && !countedOk ? t("wc.dlv.amountBad") : undefined}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} />}</Field>
        <ErrorNote error={reconcile.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setRec(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={!counted || !countedOk || reconcile.isPending}>{t("common.confirm")}</Button></div>
      </form>
    </Modal>
  </div>);
}

function MyRun() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["delivery-my-run"], queryFn: () => api<{ run: { id: string; status: string }; orders: Order[] } | null>("/delivery/my-run") });
  const [hand, setHand] = useState<Order | null>(null); const [fail, setFail] = useState<Order | null>(null);
  const [who, setWho] = useState(""); const [code, setCode] = useState(""); const [cash, setCash] = useState(""); const [reason, setReason] = useState("");
  const start = useAction(() => api(`/delivery/runs/${q.data!.run.id}/start`, { method: "POST" }), ["delivery-my-run"]);
  const deliver = useAction(() => api(`/delivery/orders/${hand!.id}/deliver`, { method: "POST", body: { receivedBy: who, code: code || undefined, codCollected: Number(hand!.codAmount) > 0 ? hand!.codAmount : undefined } }), ["delivery-my-run"], { onDone: () => { setHand(null); setWho(""); setCode(""); setCash(""); } });
  const failIt = useAction(() => api(`/delivery/orders/${fail!.id}/fail`, { method: "POST", body: { reason } }), ["delivery-my-run"], { onDone: () => { setFail(null); setReason(""); } });
  const open = useMemo(() => q.data?.orders.filter((o) => o.status === "OUT_FOR_DELIVERY") ?? [], [q.data]);
  const cashOk = !hand || Number(hand.codAmount) === 0 || cash.trim() === hand.codAmount || parseAmount(cash) === Number(hand.codAmount);
  return (<>
    <ListState q={q} isEmpty={!q.data} empty={<Card><Empty hint={t("wc.dlv.noRunHint")}>{t("wc.dlv.noRun")}</Empty></Card>} />
    {q.data && <>
      {q.data.run.status === "OPEN" && <Button className="mb-3 w-full sm:w-auto" onClick={() => start.mutate()} disabled={start.isPending}>{t("wc.dlv.start")}</Button>}
      <ol className="space-y-3">{q.data.orders.map((o) => <li key={o.id}><Card>
        <div className="flex items-start gap-3"><span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-sm font-bold text-primary-foreground">{o.sequence}</span>
          <div className="min-w-0 flex-1 space-y-1"><div className="flex flex-wrap items-center gap-2"><b dir="auto">{o.recipientName}</b><Badge tone={ST_TONE[o.status]}>{t(`wc.dlv.st.${o.status}`)}</Badge></div>
            <p dir="auto" className="text-sm">{o.address}</p>
            <p className="text-sm">{Number(o.codAmount) > 0 ? t("wc.dlv.collect", { amount: fmtMoney(o.codAmount) }) : t("wc.dlv.prepaid")}{o.requiresCode && ` · ${t("wc.dlv.needsCode")}`}</p>
            <div className="flex flex-wrap gap-2 pt-1"><a className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-input px-3 text-sm" href={`tel:${o.phone.replace(/\s/g, "")}`}><Phone aria-hidden className="size-4" />{t("wc.dlv.call")}</a>
              {o.lat != null && o.lng != null && <a className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-input px-3 text-sm" href={`geo:${o.lat},${o.lng}?q=${o.lat},${o.lng}`}><MapPin aria-hidden className="size-4" />{t("wc.dlv.map")}</a>}
              {o.status === "OUT_FOR_DELIVERY" && <><Button onClick={() => setHand(o)}><CheckCircle2 aria-hidden className="size-4" />{t("wc.dlv.delivered")}</Button><Button variant="outline" onClick={() => setFail(o)}><XCircle aria-hidden className="size-4" />{t("wc.dlv.failed")}</Button></>}</div></div></div>
      </Card></li>)}</ol>
      {q.data.run.status === "OUT" && !open.length && <p role="status" className="mt-3 text-sm">{t("wc.dlv.allDone")}</p>}
    </>}
    <Modal open={!!hand} onClose={() => setHand(null)} title={t("wc.dlv.delivered")}>
      {hand && <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (who.trim().length >= 2 && cashOk) deliver.mutate(); }}>
        <Field label={t("wc.dlv.receivedBy")}>{(id) => <Input id={id} value={who} onChange={(e) => setWho(e.target.value)} required minLength={2} />}</Field>
        {hand.requiresCode && <Field label={t("wc.dlv.code")} hint={t("wc.dlv.codeHint")}>{(id) => <Input id={id} dir="ltr" inputMode="numeric" maxLength={4} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required />}</Field>}
        {Number(hand.codAmount) > 0 && <Field label={t("wc.dlv.cashCollected", { amount: fmtMoney(hand.codAmount) })} error={cash && !cashOk ? t("wc.dlv.cashExact") : undefined}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} required />}</Field>}
        <ErrorNote error={deliver.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setHand(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={deliver.isPending || who.trim().length < 2 || (hand.requiresCode && code.length !== 4) || !cashOk || (Number(hand.codAmount) > 0 && !cash)}>{t("common.confirm")}</Button></div>
      </form>}
    </Modal>
    <Modal open={!!fail} onClose={() => setFail(null)} title={t("wc.dlv.failed")}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (reason.trim().length >= 3) failIt.mutate(); }}>
        <Field label={t("wc.ser.reason")}>{(id) => <Input id={id} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} />}</Field>
        <ErrorNote error={failIt.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setFail(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={failIt.isPending || reason.trim().length < 3}>{t("common.confirm")}</Button></div>
      </form>
    </Modal>
  </>);
}

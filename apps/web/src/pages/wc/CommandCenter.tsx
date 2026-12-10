import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { RefreshCw } from "lucide-react";
import { Card as KitCard, CardLabel } from "@/brand/cards/Cards";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useAction } from "@/lib/hooks";
import { Planning } from "./Planning";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, ListState, Modal, PageHeader, Segmented, Select, Table, Tabs, Td } from "@/components/ui";
import { fmtDate, fmtDateTime, fmtMoney, fmtNum, todayIso } from "@/lib/format";

type L = { en: string; ar: string };
interface Metric { id: string; label: L; formula: L; basis: L; source: string[]; unit: "MONEY" | "PERCENT" | "DAYS" | "COUNT"; currency: string | null; value: string | null; kind: "ACTUAL" | "ESTIMATE"; period: { from: string; to: string } | null; freshness: string | null; scope: "ORGANISATION" | "BRANCH"; computedAt: string }
interface MetricDetail extends Metric { totalRows: number; page: number; pageSize: number; rows: Array<{ ref: string; refType: string; label: string; at: string | null; amount: string }> }
/** Shapes of the shared Financial Intelligence contract (@kiorex/engines fi-*): money in integer minor units. */
interface Ref { sourceType: string; sourceId: string }
interface FiMetric { id: string; label: string; status: "OK" | "INSUFFICIENT_DATA" | "UNSUPPORTED"; valueMinor: number | null; currency: string; nature: "ACTUAL" | "ESTIMATED"; formula: string; basis: string; completenessBps: number; freshAsOf: string | null; notes: string[]; sources: Ref[] }
interface Action { id: string; ruleId: string; title: L; link: string; status: string; version: number; facts: string[]; recommendation: string | null; evidence: Ref[]; currency: string | null; estimatedImpactMinor: number | null; realisedMinor: number | null; assigneeId: string | null; executorId: string | null; recommenderId: string | null; createdAt: string; dueAt: string | null; escalationLevel: number }
interface ActionList { currency: string; userId: string; permissions: string[]; value: { openEstimatedMinor: number; verifiedRealisedMinor: number; verifiedCount: number; awaitingVerificationCount: number }; items: Action[] }
interface Forecast { basis: string; items: Array<{ drugId: string; brandName: string; brandNameAr: string | null; strength: string; status: string; historyDays: number; censoredDays: number; selected: string | null; scores: Array<{ method: string; wape: number | null }>; forecastRange: { low: number; high: number } | null; forecastUnits: number | null }>; horizonDays: number }
interface Profit { rows: Array<{ key: string; label: string; units: number; revenue: string; cost: string; margin: string; marginPct: number | null }> }
interface Prices { items: Array<{ drugId: string; brandName: string; potentialSaving: string; suppliers: Array<{ supplierId: string; supplier: string; quantity: number; averageCost: string; lastCost: string; lastReceivedAt: string }> }> }

const back = (days: number) => new Date(Date.parse(todayIso()) - days * 86_400_000).toISOString().slice(0, 10);
const useLang = () => (useTranslation().i18n.language === "ar" ? "ar" : "en") as keyof L;

function show(m: Metric, t: (k: string) => string) {
  if (m.value === null) return t("cc.noData");
  if (m.unit === "MONEY") return fmtMoney(m.value);
  if (m.unit === "PERCENT") return `${fmtNum(Number(m.value))}%`;
  return `${fmtNum(Number(m.value))} ${t("cc.days")}`;
}

const minorUnits = (currency: string) => (["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"].includes(currency) ? 1000 : 100);
const major = (minor: number, currency: string) => fmtMoney((minor / minorUnits(currency)).toFixed(2));

/** The shared money figures. A figure the records cannot support says so instead of showing zero. */
function Statement({ from, to }: { from: string; to: string }) {
  const { t } = useTranslation(); const lang = useLang(); const { branchId } = useAuth();
  const [open, setOpen] = useState<FiMetric | null>(null);
  const q = useQuery({ queryKey: ["cc-statement", branchId, from, to, lang], queryFn: () => api<{ sections: { howIsBusiness: FiMetric[] } }>("/fi/command-center", { query: { branchId, from, to, locale: lang } }) });
  return <section aria-label={t("cc.statement")} className="space-y-2">
    <h2 className="font-semibold">{t("cc.statement")}</h2>
    <ListState q={q} isEmpty={false} empty={null} />
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {q.data?.sections.howIsBusiness.map((m, i) => <li key={m.id} className="flex min-w-0 flex-col">
        <KitCard index={i} className="flex-1">
          <CardLabel tag={m.status === "OK" && <Badge tone={m.nature === "ACTUAL" ? "good" : "warn"}>{t(`cc.kind.${m.nature === "ACTUAL" ? "ACTUAL" : "ESTIMATE"}`)}</Badge>}>{m.label}</CardLabel>
          <p className="kx-num text-2xl font-semibold">{m.valueMinor === null ? <span className="text-base text-muted-foreground">{t(`cc.status.${m.status}`)}</span> : major(m.valueMinor, m.currency)}</p>
          <Button size="sm" variant="ghost" className="mt-auto self-start" onClick={() => setOpen(m)} aria-label={`${t("cc.details")}: ${m.label}`}>{t("cc.details")}</Button>
        </KitCard>
      </li>)}
    </ul>
    {q.data?.sections.howIsBusiness[0] && <Planning from={from} to={to} currency={q.data.sections.howIsBusiness[0].currency} unit={minorUnits(q.data.sections.howIsBusiness[0].currency)} />}
    {open && <Modal open wide onClose={() => setOpen(null)} title={open.label}>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">{t("cc.formula")}</dt><dd dir="ltr">{open.formula}</dd>
        <dt className="text-muted-foreground">{t("cc.basis")}</dt><dd dir="ltr">{open.basis}</dd>
        <dt className="text-muted-foreground">{t("cc.date")}</dt><dd>{fmtDate(from)} – {fmtDate(to)} · {open.currency}</dd>
        <dt className="text-muted-foreground">{t("cc.freshness")}</dt><dd>{open.freshAsOf ? fmtDate(open.freshAsOf) : t("cc.noRecords")}</dd>
        <dt className="text-muted-foreground">{t("cc.completeness")}</dt><dd className="kx-num">{fmtNum(open.completenessBps / 100)}%</dd>
      </dl>
      {open.notes.map((n) => <p key={n} className="mt-2 text-sm text-warning-foreground" dir="ltr">{n}</p>)}
      <h3 className="mt-3 text-sm font-medium">{t("cc.source")} ({fmtNum(open.sources.length)})</h3>
      <ul className="font-mono text-xs" dir="ltr">{open.sources.slice(0, 50).map((r) => <li key={`${r.sourceType}:${r.sourceId}`}>{r.sourceType} {r.sourceId}</li>)}</ul>
    </Modal>}
  </section>;
}

function Overview({ from, to }: { from: string; to: string }) {
  const { t } = useTranslation(); const lang = useLang(); const { branchId } = useAuth();
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["cc-metrics", branchId, from, to], queryFn: () => api<{ metrics: Metric[] }>("/intelligence/metrics", { query: { branchId, from, to } }) });
  return <div className="space-y-4">
    <Statement from={from} to={to} />
    <h2 className="font-semibold">{t("cc.operations")}</h2>
    <ListState q={q} isEmpty={!q.data?.metrics.length} empty={<Card><Empty>{t("cc.noData")}</Empty></Card>} />
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {q.data?.metrics.map((m, i) => <li key={m.id} className="flex min-w-0 flex-col">
        <KitCard index={i} className="flex-1">
          <CardLabel tag={<Badge tone={m.kind === "ACTUAL" ? "good" : "warn"}>{t(`cc.kind.${m.kind}`)}</Badge>}>{m.label[lang]}</CardLabel>
          <p className="kx-num text-2xl font-semibold">{show(m, t)}</p>
          <p className="text-xs text-muted-foreground">{m.period ? `${fmtDate(m.period.from)} – ${fmtDate(m.period.to)}` : t("cc.asOfNow")} · {t(`cc.scope.${m.scope}`)}</p>
          <Button size="sm" variant="ghost" className="mt-auto self-start" onClick={() => setOpen(m.id)} aria-label={`${t("cc.details")}: ${m.label[lang]}`}>{t("cc.details")}</Button>
        </KitCard>
      </li>)}
    </ul>
    {open && <Detail id={open} from={from} to={to} onClose={() => setOpen(null)} />}
  </div>;
}

function Detail({ id, from, to, onClose }: { id: string; from: string; to: string; onClose: () => void }) {
  const { t } = useTranslation(); const lang = useLang(); const { branchId } = useAuth();
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ["cc-metric", id, branchId, from, to, page], queryFn: () => api<MetricDetail>(`/intelligence/metrics/${id}`, { query: { branchId, from, to, page } }) });
  const m = q.data;
  return <Modal open wide onClose={onClose} title={m ? m.label[lang] : t("cc.details")}>
    <ListState q={q} isEmpty={false} empty={null} />
    {m && <div className="space-y-3">
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">{t("cc.value")}</dt><dd className="kx-num font-semibold">{show(m, t)} {m.currency ?? ""} · {t(`cc.kind.${m.kind}`)}</dd>
        <dt className="text-muted-foreground">{t("cc.formula")}</dt><dd>{m.formula[lang]}</dd>
        <dt className="text-muted-foreground">{t("cc.basis")}</dt><dd>{m.basis[lang]}</dd>
        <dt className="text-muted-foreground">{t("cc.source")}</dt><dd dir="ltr" className="font-mono text-xs">{m.source.join(", ")}</dd>
        <dt className="text-muted-foreground">{t("cc.freshness")}</dt><dd>{m.freshness ? fmtDateTime(m.freshness) : t("cc.noRecords")}</dd>
      </dl>
      <Table dense numeric={[2]} head={[t("cc.record"), t("cc.date"), t("cc.amount")]} empty={!m.rows.length ? <Empty>{t("cc.noRecords")}</Empty> : null}>
        {m.rows.map((r) => <tr key={`${r.refType}:${r.ref}`}><Td>{r.label}</Td><Td>{r.at ? fmtDate(r.at) : "—"}</Td><Td className="kx-num text-end">{fmtMoney(r.amount)}</Td></tr>)}
      </Table>
      {m.totalRows > m.pageSize && <div className="flex items-center justify-between gap-2 text-sm">
        <Button size="sm" variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>{t("cc.prev")}</Button>
        <span className="kx-num">{page} / {Math.ceil(m.totalRows / m.pageSize)}</span>
        <Button size="sm" variant="outline" disabled={page * m.pageSize >= m.totalRows} onClick={() => setPage(page + 1)}>{t("cc.next")}</Button>
      </div>}
    </div>}
  </Modal>;
}

const CLOSED = ["VERIFIED", "DISMISSED", "COMPENSATED"];
/** The next command of the shared state machine for each state, and the permission it needs. */
const NEXT: Record<string, [string, string]> = {
  DETECTED: ["investigate", "fi.action.investigate"], INVESTIGATING: ["analyze", "fi.action.investigate"], ANALYZED: ["recommend", "fi.action.investigate"], RECOMMENDED: ["approve", "fi.action.approve"],
  APPROVED: ["assign", "fi.action.assign"], ASSIGNED: ["start", "fi.action.execute"], EXECUTING: ["complete", "fi.action.execute"], EXECUTED: ["measure", "fi.action.execute"], MEASURED: ["verify", "fi.action.verify"],
};
const NEEDS_FORM = ["analyze", "recommend", "assign", "measure", "dismiss"];

function Actions() {
  const { t } = useTranslation(); const lang = useLang(); const { branchId } = useAuth();
  const [form, setForm] = useState<{ item: Action; type: string } | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const q = useQuery({ queryKey: ["cc-actions", branchId], queryFn: () => api<ActionList>("/fi/actions", { query: { branchId } }) });
  const staff = useQuery({ queryKey: ["staff"], enabled: form?.type === "assign", retry: false, queryFn: () => api<Array<{ id: string; displayName: string }>>("/staff") });
  const refresh = useAction(() => api<{ notChecked: string[] }>("/fi/actions/refresh", { method: "POST", query: { branchId } }), ["cc-actions"], { ok: t("cc.checked") });
  const close = () => { setForm(null); setValues({}); };
  const send = useAction(({ item, command }: { item: Action; command: object }) => api(`/fi/actions/${item.id}/commands`, { body: { command, expectedVersion: item.version } }), ["cc-actions"], { onDone: close });
  const data = q.data;
  const commandFor = (item: Action, type: string) => {
    const minor = (v: string) => Math.round(Number(v) * minorUnits(data!.currency));
    switch (type) {
      case "analyze": return { type, facts: [values.text], causes: [values.cause] };
      case "recommend": return { type, recommendation: values.text };
      case "assign": return { type, assigneeId: values.assignee || data!.userId, dueAt: values.due || undefined };
      case "complete": return { type, evidence: item.evidence };
      case "measure": return { type, measurement: { method: values.text, direction: "DECREASE", baselineMinor: minor(values.before!), observedMinor: minor(values.after!), currency: data!.currency, sources: item.evidence } };
      case "dismiss": return { type, reason: values.text };
      default: return { type };
    }
  };
  const act = (item: Action, type: string) => (NEEDS_FORM.includes(type) ? setForm({ item, type }) : send.mutate({ item, command: commandFor(item, type) }));
  const field = (key: string, label: string, props: Record<string, unknown> = {}) => <Field label={label}>{(id) => <Input id={id} required value={values[key] ?? ""} onChange={(e) => setValues({ ...values, [key]: e.target.value })} {...props} />}</Field>;
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      {data ? <p className="text-sm">{t("cc.openEstimate")} <strong className="kx-num">{major(data.value.openEstimatedMinor, data.currency)}</strong> · {t("cc.verifiedValue")} <strong className="kx-num">{major(data.value.verifiedRealisedMinor, data.currency)}</strong></p> : <span />}
      <Button onClick={() => refresh.mutate()} disabled={refresh.isPending}><RefreshCw aria-hidden className="size-4" />{t("cc.checkNow")}</Button>
    </div>
    <p className="text-sm text-muted-foreground">{t("cc.actionsHint")}</p>
    {!!refresh.data?.notChecked.length && <p className="text-xs text-muted-foreground">{t("cc.notChecked")} <span dir="ltr" className="font-mono">{refresh.data.notChecked.join(", ")}</span></p>}
    <ErrorNote error={send.error} />
    <ListState q={q} isEmpty={!data?.items.length} empty={<Card><Empty hint={t("cc.noActionsHint")}>{t("cc.noActions")}</Empty></Card>} />
    <ul className="space-y-2">
      {data?.items.map((a) => {
        const next = NEXT[a.status];
        const mayNext = !!next && data.permissions.includes(next[1]) && (a.status !== "ASSIGNED" || a.assigneeId === data.userId) && (a.status !== "EXECUTING" || a.executorId === data.userId) && (a.status !== "RECOMMENDED" || a.recommenderId !== data.userId) && (a.status !== "MEASURED" || a.executorId !== data.userId);
        return <li key={a.id}><KitCard size="dense" critical>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="font-semibold">{a.title[lang]}</h2>
              {a.facts.map((f) => <p key={f} className="break-words text-sm" dir="ltr">{f}</p>)}
              {a.recommendation && <p className="text-sm">{a.recommendation}</p>}
              <p className="text-xs text-muted-foreground">{t("cc.since")} {fmtDate(a.createdAt)}{a.dueAt ? ` · ${t("cc.due")} ${fmtDate(a.dueAt)}` : ""}</p>
            </div>
            <div className="flex flex-col items-end gap-1">
              <Badge tone={a.status === "VERIFIED" ? "good" : CLOSED.includes(a.status) ? "neutral" : a.status === "DETECTED" ? "warn" : "info"}>{t(`cc.st.${a.status}`)}</Badge>
              {a.estimatedImpactMinor !== null && <span className="kx-num text-sm">{major(a.estimatedImpactMinor, a.currency ?? data.currency)} <small className="text-muted-foreground">{t("cc.atStake")}</small></span>}
              {a.realisedMinor !== null && <span className="kx-num text-sm font-semibold">{major(a.realisedMinor, a.currency ?? data.currency)} <small className="text-muted-foreground">{t("cc.verifiedValue")}</small></span>}
            </div>
          </div>
          {!CLOSED.includes(a.status) && <div className="mt-2 flex flex-wrap gap-2">
            <Link to={a.link} className="inline-flex min-h-8 items-center rounded-lg border border-border px-3 text-sm font-medium">{t("cc.goDoIt")}</Link>
            {mayNext && <Button size="sm" onClick={() => act(a, next[0])} disabled={send.isPending}>{t(`cc.cmd.${next[0]}`)}</Button>}
            {data.permissions.includes("fi.action.approve") && ["DETECTED", "INVESTIGATING", "ANALYZED", "RECOMMENDED", "APPROVED", "ASSIGNED"].includes(a.status) && <Button size="sm" variant="ghost" onClick={() => act(a, "dismiss")}>{t("cc.cmd.dismiss")}</Button>}
          </div>}
        </KitCard></li>;
      })}
    </ul>
    <Modal open={!!form} onClose={close} title={form ? t(`cc.cmd.${form.type}`) : ""}>
      {form && <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); send.mutate({ item: form.item, command: commandFor(form.item, form.type) }); }}>
        {form.type === "analyze" && <>{field("text", t("cc.observed"))}{field("cause", t("cc.cause"))}</>}
        {form.type === "recommend" && field("text", t("cc.recommendation"))}
        {form.type === "dismiss" && field("text", t("cc.reason"))}
        {form.type === "assign" && <>
          <Field label={t("cc.assignee")}>{(id) => <Select id={id} value={values.assignee ?? ""} onChange={(e) => setValues({ ...values, assignee: e.target.value })}><option value="">{t("cc.me")}</option>{staff.data?.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}</Select>}</Field>
          {field("due", t("cc.due"), { type: "date", required: false })}
        </>}
        {form.type === "measure" && <>{field("text", t("cc.measureMethod"))}{field("before", t("cc.before"), { type: "number", min: 0, step: "0.01" })}{field("after", t("cc.after"), { type: "number", min: 0, step: "0.01" })}</>}
        <ErrorNote error={send.error} />
        <Button type="submit" disabled={send.isPending}>{t(`cc.cmd.${form.type}`)}</Button>
      </form>}
    </Modal>
  </div>;
}

function ForecastTab() {
  const { t } = useTranslation(); const lang = useLang(); const { branchId } = useAuth();
  const q = useQuery({ queryKey: ["cc-forecast", branchId], queryFn: () => api<Forecast>("/intelligence/forecast-evaluation", { query: { branchId } }) });
  const wape = (r: Forecast["items"][number], m: string) => { const v = r.scores.find((s) => s.method === m)?.wape; return v == null ? "—" : `${Math.round(v * 100)}%`; };
  const methods = ["NAIVE", "MOVING_AVERAGE_7", "MOVING_AVERAGE_28", "WEEKDAY_AVERAGE_4"];
  return <div className="space-y-3">
    <p className="text-sm text-muted-foreground">{t("cc.forecastHint")}</p>
    <ListState q={q} isEmpty={!q.data?.items.length} empty={<Card><Empty>{t("cc.noRecords")}</Empty></Card>} />
    {!!q.data?.items.length && <Card className="p-0"><Table dense numeric={[1, 2, 3, 4, 5, 6]} head={[t("cc.medicine"), ...methods.map((m) => t(`cc.method.${m}`)), t("cc.noStockDays"), t("cc.expected", { days: q.data.horizonDays })]}>
      {q.data.items.map((r) => <tr key={r.drugId}><Td><span className="font-medium">{lang === "ar" && r.brandNameAr ? r.brandNameAr : r.brandName}</span> <small className="text-muted-foreground">{r.strength}</small></Td>
        {methods.map((m) => <Td key={m} className={`kx-num text-end ${r.selected === m ? "font-bold underline" : ""}`}>{wape(r, m)}{r.selected === m ? <span className="sr-only"> {t("cc.chosen")}</span> : null}</Td>)}
        <Td className="kx-num text-end">{fmtNum(r.censoredDays)}</Td><Td className="kx-num text-end">{r.forecastUnits === null ? t("cc.tooLittle") : <>{fmtNum(r.forecastUnits)}{r.forecastRange ? <span className="block text-xs text-muted-foreground" dir="ltr">{fmtNum(r.forecastRange.low)}–{fmtNum(r.forecastRange.high)}</span> : null}</>}</Td></tr>)}
    </Table></Card>}
  </div>;
}

function ProfitTab({ from, to }: { from: string; to: string }) {
  const { t } = useTranslation(); const { branchId } = useAuth(); const [by, setBy] = useState<"sku" | "basket" | "branch">("sku");
  const q = useQuery({ queryKey: ["cc-profit", branchId, from, to, by], queryFn: () => api<Profit>("/intelligence/profitability", { query: { branchId, from, to, by } }) });
  return <div className="space-y-3">
    <Segmented<"sku" | "basket" | "branch"> label={t("cc.tab.profit")} value={by} onChange={setBy} options={[{ id: "sku", label: t("cc.bySku") }, { id: "basket", label: t("cc.byBasket") }, { id: "branch", label: t("cc.byBranch") }]} />
    <p className="text-sm text-muted-foreground">{t("cc.profitHint")}</p>
    <ListState q={q} isEmpty={!q.data?.rows.length} empty={<Card><Empty>{t("cc.noRecords")}</Empty></Card>} />
    {!!q.data?.rows.length && <Card className="p-0"><Table dense numeric={[1, 2, 3, 4]} head={[t("cc.record"), t("cc.revenue"), t("cc.cost"), t("cc.margin"), "%"]}>
      {q.data.rows.map((r) => <tr key={r.key}><Td>{r.label}</Td><Td className="kx-num text-end">{fmtMoney(r.revenue)}</Td><Td className="kx-num text-end">{fmtMoney(r.cost)}</Td><Td className="kx-num text-end font-semibold">{fmtMoney(r.margin)}</Td><Td className="kx-num text-end">{r.marginPct === null ? "—" : `${r.marginPct}%`}</Td></tr>)}
    </Table></Card>}
  </div>;
}

function PricesTab() {
  const { t } = useTranslation(); const { branchId } = useAuth();
  const q = useQuery({ queryKey: ["cc-prices", branchId], queryFn: () => api<Prices>("/intelligence/supplier-prices", { query: { branchId } }) });
  return <div className="space-y-3">
    <p className="text-sm text-muted-foreground">{t("cc.pricesHint")}</p>
    <ListState q={q} isEmpty={!q.data?.items.length} empty={<Card><Empty>{t("cc.noRecords")}</Empty></Card>} />
    {q.data?.items.map((i) => <Card key={i.drugId} title={i.brandName} actions={Number(i.potentialSaving) > 0 ? <Badge tone="warn">{t("cc.saving")} {fmtMoney(i.potentialSaving)} · {t("cc.kind.ESTIMATE")}</Badge> : undefined}>
      <Table dense numeric={[1, 2, 3]} head={[t("cc.supplier"), t("cc.lastCost"), t("cc.avgCost"), t("cc.units"), t("cc.date")]}>
        {i.suppliers.map((s) => <tr key={s.supplierId}><Td>{s.supplier}</Td><Td className="kx-num text-end font-semibold">{fmtMoney(s.lastCost)}</Td><Td className="kx-num text-end">{fmtMoney(s.averageCost)}</Td><Td className="kx-num text-end">{fmtNum(s.quantity)}</Td><Td>{fmtDate(s.lastReceivedAt)}</Td></tr>)}
      </Table>
    </Card>)}
  </div>;
}

/** Executive Command Center: figures with their formula and source records, items to act on, forecast accuracy, profitability and supplier prices. */
export function CommandCenter() {
  const { t } = useTranslation(); const { can } = useAuth();
  const money = can("finance.read");
  const [tab, setTab] = useState(money ? "overview" : "actions");
  const [from, setFrom] = useState(back(29)); const [to, setTo] = useState(todayIso());
  const tabs = [...(money ? [{ id: "overview", label: t("cc.tab.overview") }] : []), { id: "actions", label: t("cc.tab.actions") }, ...(can("forecast.read") ? [{ id: "forecast", label: t("cc.tab.forecast") }] : []), ...(money ? [{ id: "profit", label: t("cc.tab.profit") }, { id: "prices", label: t("cc.tab.prices") }] : [])];
  return <>
    <PageHeader title={t("cc.title")} subtitle={t("cc.subtitle")} />
    <Tabs tabs={tabs} value={tab} onChange={setTab} />
    {(tab === "overview" || tab === "profit") && <div className="my-3 flex flex-wrap gap-3">
      <Field label={t("cc.from")}>{(id) => <Input id={id} type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />}</Field>
      <Field label={t("cc.to")}>{(id) => <Input id={id} type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />}</Field>
    </div>}
    <div className="mt-3">
      {tab === "overview" && <Overview from={from} to={to} />}
      {tab === "actions" && <Actions />}
      {tab === "forecast" && <ForecastTab />}
      {tab === "profit" && <ProfitTab from={from} to={to} />}
      {tab === "prices" && <PricesTab />}
    </div>
  </>;
}

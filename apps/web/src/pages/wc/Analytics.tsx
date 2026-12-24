import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useAction } from "@/lib/hooks";
import { download } from "@/lib/print";
import { Button, Card, Empty, ErrorNote, Field, Input, ListState, PageHeader, Select, Table, Td } from "@/components/ui";
import { fmtDateTime, fmtMoney, fmtNum, todayIso } from "@/lib/format";

interface Def { id: string; label: { en: string; ar: string }; unit: string; numerator: string; denominator: string }
interface Val { id: string; group: string; numerator: number; denominator: number; value: number | null }
interface R { definitions: Def[]; branches: Array<{ id: string; name: string }>; values: Val[] }
const back = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

/** S09 management analytics: every KPI per branch side by side (with its numerator and denominator), spreadsheet export, report e-mails. */
export function Analytics() {
  const { t, i18n } = useTranslation(); const { can } = useAuth();
  const [from, setFrom] = useState(back(29)); const [to, setTo] = useState(todayIso());
  const ok = from <= to;
  const q = useQuery({ queryKey: ["analytics", from, to], queryFn: () => api<R>("/analytics/kpis", { query: { from, to } }), enabled: ok });
  const show = (d: Def, v: Val | undefined) => (!v || v.value === null ? t("wc.ana.noData") : d.unit === "MINOR" ? fmtMoney(v.value / 100) : d.unit === "PERCENT" ? `${fmtNum(v.value)}%` : fmtNum(v.value));
  const groups = [...(q.data?.branches ?? []).map((b) => ({ id: b.id, name: b.name })), ...((q.data?.branches.length ?? 0) > 1 ? [{ id: "all", name: t("wc.ana.all") }] : [])];
  return (<>
    <PageHeader title={t("wc.ana.title")} subtitle={t("wc.ana.subtitle")} actions={<><Button variant="outline" disabled={!ok} onClick={() => void download("/analytics/export", `kpis-${from}-${to}.xlsx`, { from, to, format: "xlsx", locale: i18n.language })}><Download aria-hidden className="size-4" />XLSX</Button><Button variant="outline" disabled={!ok} onClick={() => void download("/analytics/export", `kpis-${from}-${to}.csv`, { from, to, format: "csv", locale: i18n.language })}><Download aria-hidden className="size-4" />CSV</Button></>} />
    <Card className="mb-4"><div className="flex flex-wrap items-end gap-3">
      <Field label={t("wc.ana.from")}>{(id) => <Input id={id} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}</Field>
      <Field label={t("wc.ana.to")} error={ok ? undefined : t("wc.ana.periodBad")}>{(id) => <Input id={id} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
      <div className="flex flex-wrap gap-1">{[[6, "7"], [29, "30"], [89, "90"]].map(([d, l]) => <Button key={l} size="sm" variant="ghost" onClick={() => { setFrom(back(Number(d))); setTo(todayIso()); }}>{t("wc.ana.lastDays", { n: l })}</Button>)}</div>
    </div></Card>
    <Card className="p-0">
      <ListState q={q} isEmpty={!q.data} empty={<Empty>{t("wc.ana.noData")}</Empty>} />
      {q.data && <Table head={[t("wc.ana.kpi"), ...groups.map((g) => g.name)]} numeric={groups.map((_, i) => i + 1)}>
        {q.data.definitions.map((d) => <tr key={d.id}><Td><div className="font-medium">{i18n.language === "ar" ? d.label.ar : d.label.en}</div><div className="text-xs text-muted-foreground">{t("wc.ana.formula", { n: d.numerator, d: d.denominator })}</div></Td>
          {groups.map((g) => { const v = q.data!.values.find((x) => x.id === d.id && x.group === g.id); return <Td key={g.id} className="text-end tabular-nums">{show(d, v)}</Td>; })}</tr>)}
      </Table>}
    </Card>
    {can("finance.read") && <LedgerExport />}
    {can("settings.write") && <Schedules />}
  </>);
}

function Schedules() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["analytics-schedules"], queryFn: () => api<Array<{ id: string; frequency: string; recipients: string[]; active: boolean; nextRunAt: string; lastRunAt: string | null }>>("/analytics/schedules") });
  const [freq, setFreq] = useState("MONTHLY"); const [emails, setEmails] = useState(""); const [locale, setLocale] = useState("ar");
  const list = emails.split(/[,\s]+/).map((e) => e.trim()).filter(Boolean);
  const valid = list.length > 0 && list.length <= 10 && list.every((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  const add = useAction(() => api("/analytics/schedules", { body: { frequency: freq, recipients: list, locale } }), ["analytics-schedules"], { onDone: () => setEmails("") });
  const stop = useAction((id: string) => api(`/analytics/schedules/${id}`, { method: "DELETE" }), ["analytics-schedules"]);
  return (<Card className="mt-4" title={t("wc.ana.schedules")}>
    <p className="mb-3 text-sm text-muted-foreground">{t("wc.ana.schedulesHint")}</p>
    <form className="grid gap-3 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); if (valid) add.mutate(); }}>
      <Field label={t("wc.ana.frequency")}>{(id) => <Select id={id} value={freq} onChange={(e) => setFreq(e.target.value)}><option value="WEEKLY">{t("wc.ana.weekly")}</option><option value="MONTHLY">{t("wc.ana.monthly")}</option></Select>}</Field>
      <Field label={t("wc.ana.recipients")} hint={t("wc.ana.recipientsHint")} className="sm:col-span-2" error={emails && !valid ? t("wc.ana.recipientsBad") : undefined}>{(id) => <Input id={id} dir="ltr" value={emails} onChange={(e) => setEmails(e.target.value)} />}</Field>
      <Field label={t("wc.ana.language")}>{(id) => <Select id={id} value={locale} onChange={(e) => setLocale(e.target.value)}><option value="ar">العربية</option><option value="en">English</option></Select>}</Field>
      <div className="sm:col-span-4"><ErrorNote error={add.error} /><Button type="submit" disabled={!valid || add.isPending}>{t("wc.ana.addSchedule")}</Button></div>
    </form>
    <ul className="mt-3 divide-y divide-border">{q.data?.filter((s) => s.active).map((s) => <li key={s.id} className="flex flex-wrap items-center gap-2 py-2 text-sm"><span className="flex-1">{t(s.frequency === "WEEKLY" ? "wc.ana.weekly" : "wc.ana.monthly")} · <span dir="ltr">{s.recipients.join(", ")}</span> · {t("wc.ana.next", { at: fmtDateTime(s.nextRunAt) })}</span><Button size="sm" variant="ghost" aria-label={t("wc.ana.stop")} onClick={() => stop.mutate(s.id)}><Trash2 aria-hidden className="size-4" /></Button></li>)}</ul>
  </Card>);
}

/** S18: the uniform accountant export (same columns in every Kiorly product), one branch and month; records only. */
function LedgerExport() {
  const { t } = useTranslation(); const { me } = useAuth();
  const [month, setMonth] = useState(todayIso().slice(0, 7)); const [branchId, setBranchId] = useState(me?.branches[0]?.id ?? "");
  const q = useQuery({ queryKey: ["ledger", month, branchId], queryFn: () => api<{ rows: number; totals: Record<string, { netMinor: number; vatMinor: number; grossMinor: number }>; problems: string[] }>("/accounting/export", { query: { month, branchId } }), enabled: /^\d{4}-\d{2}$/.test(month) && !!branchId });
  return (<Card className="mt-4" title={t("wc.ana.ledger")}>
    <p className="mb-3 text-sm text-muted-foreground">{t("wc.ana.ledgerHint")}</p>
    <div className="flex flex-wrap items-end gap-3">
      <Field label={t("wc.ana.month")}>{(id) => <Input id={id} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />}</Field>
      <Field label={t("wc.ana.branch")}>{(id) => <Select id={id} value={branchId} onChange={(e) => setBranchId(e.target.value)}>{me?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
      <Button variant="outline" disabled={!q.data} onClick={() => void download("/accounting/export.csv", `ledger-${month}.csv`, { month, branchId })}><Download aria-hidden className="size-4" />CSV</Button>
    </div>
    <ListState q={q} isEmpty={false} empty={null} />
    {q.data && <div className="mt-3 text-sm"><p>{t("wc.ana.ledgerRows", { n: q.data.rows })}</p>
      <ul className="mt-1 space-y-1">{Object.entries(q.data.totals).map(([k, v]) => <li key={k} dir="ltr" className="tabular-nums">{k}: net {(v.netMinor / 100).toFixed(2)} · VAT {(v.vatMinor / 100).toFixed(2)} · gross {(v.grossMinor / 100).toFixed(2)}</li>)}</ul>
      {q.data.problems.length > 0 && <div role="alert" className="mt-2 rounded-lg bg-[hsl(var(--warning)/0.12)] p-2"><p className="font-medium">{t("wc.ana.ledgerProblems")}</p><ul className="list-disc ps-5 text-xs" dir="ltr">{q.data.problems.slice(0, 10).map((p, i) => <li key={i}>{p}</li>)}</ul></div>}</div>}
  </Card>);
}

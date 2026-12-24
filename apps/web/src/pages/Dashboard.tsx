import { MarketplaceHomeCard } from "@/pages/KiorlyFrontDoor";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronRight, PackagePlus, ShoppingCart } from "lucide-react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { buttonClass, ErrorNote, PageHeader } from "@/components/ui";
import { StatCard } from "@/brand/ui-kit";
import { fmtMoney, fmtNum } from "@/lib/format";
import type { Dashboard as D } from "@/lib/types";
import { ChartCard, Columns, HBars } from "@/components/charts";
import { TwinlitPanel } from "@/features/dashboard/TwinlitPanel";

function Tile({ to, label, value, tone }: { to: string; label: string; value: string | number; tone?: "bad" | "warn" | "good" }) {
  return (
    <Link to={to} className="block rounded-xl transition-transform duration-150 hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2">
      <StatCard label={label} value={value} tone={tone ?? "neutral"} className="h-full hover:border-primary/40" />
    </Link>
  );
}

export function Dashboard() {
  const { t } = useTranslation();
  const { branchId, me, can } = useAuth();
  const q = useQuery({ queryKey: ["dashboard", branchId], queryFn: () => api<D>("/dashboard", { query: { branchId } }), enabled: !!branchId, refetchInterval: 30_000 });
  const d = q.data;
  const ops = useQuery({ queryKey: ["ops-center", branchId], queryFn: () => api<{ items: Array<{ id: string; severity: string; count: number; route: string; hidden: boolean; mandatory: boolean }> }>("/dashboard/command-center", { query: { branchId } }), enabled: !!branchId, refetchInterval: 60_000 });
  const [customize, setCustomize] = useState(false);
  const all = ops.data?.items ?? [];
  const waiting = all.filter((i) => i.count > 0 && !i.hidden);
  const opsLabel = (id: string) => t(`dash.ops.${id.replace(/\./g, "_")}`);
  const hiddenIds = all.filter((i) => i.hidden).map((i) => i.id);
  const save = async (order: string[], hidden: string[]) => { await api("/dashboard/command-center/layout", { method: "PUT", query: { branchId }, body: { order, hidden } }); await ops.refetch(); };
  const move = (at: number, by: number) => { const order = all.map((i) => i.id); [order[at], order[at + by]] = [order[at + by]!, order[at]!]; return save(order, hiddenIds); };
  return (
    <>
      <PageHeader title={t("dash.title")} subtitle={me?.tenant.name} actions={<>
        {can("inventory.receive") && <Link to="/receiving" className={buttonClass({ variant: "outline" })}><PackagePlus aria-hidden className="size-4" />{t("nav.receiving")}</Link>}
        {can("pos.sell") && <Link to="/pos" className={buttonClass()}><ShoppingCart aria-hidden className="size-4" />{t("dash.newSale")}</Link>}
      </>} />
      <MarketplaceHomeCard />
      {q.isLoading && <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <div key={i} className="kx-skeleton h-24 rounded-xl" />)}</div>}
      <ErrorNote error={q.error} />
      {d && (
        <div className="space-y-6">
          {(d.syncConflicts > 0 || d.expiredInStock > 0 || d.blockedLots > 0) && (
            <ul aria-label={t("dash.attention")} className="space-y-2">
              {d.expiredInStock > 0 && <li><Link to="/inventory" className="flex items-center justify-between gap-3 rounded-xl border border-[hsl(var(--danger-text)/0.3)] bg-[hsl(var(--danger-text)/0.08)] px-4 py-3 text-sm font-medium text-[hsl(var(--danger-text))]"><span className="flex items-center gap-3"><AlertTriangle aria-hidden className="size-4 shrink-0" />{t("dash.attnExpired", { count: d.expiredInStock })}</span><ChevronRight aria-hidden="true" className="size-4 shrink-0 rtl:rotate-180" /></Link></li>}
              {d.syncConflicts > 0 && <li><Link to="/pos" className="flex items-center justify-between gap-3 rounded-xl border border-[hsl(var(--danger-text)/0.3)] bg-[hsl(var(--danger-text)/0.08)] px-4 py-3 text-sm font-medium text-[hsl(var(--danger-text))]"><span className="flex items-center gap-3"><AlertTriangle aria-hidden className="size-4 shrink-0" />{t("dash.attnConflicts", { count: d.syncConflicts })}</span><ChevronRight aria-hidden="true" className="size-4 shrink-0 rtl:rotate-180" /></Link></li>}
              {d.blockedLots > 0 && <li><Link to="/inventory" className="flex items-center justify-between gap-3 rounded-xl border border-[hsl(var(--warning)/0.4)] bg-[hsl(var(--warning)/0.1)] px-4 py-3 text-sm font-medium text-[hsl(var(--warning))]"><span className="flex items-center gap-3"><AlertTriangle aria-hidden className="size-4 shrink-0" />{t("dash.attnBlocked", { count: d.blockedLots })}</span><ChevronRight aria-hidden="true" className="size-4 shrink-0 rtl:rotate-180" /></Link></li>}
            </ul>
          )}
          {all.length > 0 && <section aria-labelledby="dash-ops">
            <div className="mb-3 flex items-center justify-between gap-3"><h2 id="dash-ops" className="text-sm font-semibold text-muted-foreground">{t("dash.grpOps")}</h2>
              <button type="button" className={buttonClass({ variant: "outline" })} aria-expanded={customize} onClick={() => setCustomize(!customize)}>{customize ? t("dash.layoutDone") : t("dash.layoutCustomize")}</button></div>
            {customize && <ul className="mb-3 divide-y rounded-xl border p-2">
              {all.map((i, at) => <li key={i.id} className="flex flex-wrap items-center gap-2 py-1 text-sm"><span className="flex-1">{opsLabel(i.id)}</span>
                <button type="button" className={buttonClass({ variant: "outline" })} disabled={at === 0} aria-label={`${t("dash.layoutUp")}: ${opsLabel(i.id)}`} onClick={() => move(at, -1)}>↑</button>
                <button type="button" className={buttonClass({ variant: "outline" })} disabled={at === all.length - 1} aria-label={`${t("dash.layoutDown")}: ${opsLabel(i.id)}`} onClick={() => move(at, 1)}>↓</button>
                {i.mandatory ? <span className="text-muted-foreground">{t("dash.layoutAlways")}</span> : <button type="button" className={buttonClass({ variant: "outline" })} onClick={() => save(all.map((x) => x.id), i.hidden ? hiddenIds.filter((x) => x !== i.id) : [...hiddenIds, i.id])}>{i.hidden ? t("dash.layoutShow") : t("dash.layoutHide")}</button>}</li>)}
              <li className="py-1"><button type="button" className={buttonClass({ variant: "outline" })} onClick={() => save([], [])}>{t("dash.layoutRestore")}</button></li>
            </ul>}
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{waiting.map((i) => <Tile key={i.id} to={i.route} label={opsLabel(i.id)} value={fmtNum(i.count)} tone={i.severity === "CRITICAL" ? "bad" : i.severity === "HIGH" ? "warn" : undefined} />)}</div></section>}
          <TwinlitPanel snap={d} />
          <section aria-labelledby="dash-sales"><h2 id="dash-sales" className="mb-3 text-sm font-semibold text-muted-foreground">{t("dash.grpSales")}</h2>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              <Tile to="/pos" label={t("dash.todaySales")} value={fmtMoney(d.today.salesTotal)} tone="good" />
              <Tile to="/pos" label={t("dash.salesCount")} value={fmtNum(d.today.salesCount)} />
              {d.openShift ? <Tile to="/pos" label={t("dash.shift")} value={t("dash.shiftOpen")} tone="good" /> : <Tile to="/pos" label={t("dash.shift")} value={t("dash.shiftClosed")} tone="warn" />}
            </div></section>
          {d.finance && <section aria-labelledby="dash-fin"><h2 id="dash-fin" className="mb-3 text-sm font-semibold text-muted-foreground">{t("fin.title")}</h2>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><Tile to="/finance" label={t("fin.revenueNet")} value={fmtMoney(d.finance.revenueNet)} tone="good" /><Tile to="/finance" label={t("fin.grossMargin")} value={fmtMoney(d.finance.grossMargin)} /><Tile to="/finance" label={t("fin.receivables")} value={fmtMoney(d.finance.receivables)} /><Tile to="/finance" label={t("fin.payables")} value={fmtMoney(d.finance.payables)} /></div></section>}
          {(d.salesTrend?.length ?? 0) > 0 && <div className="grid gap-4 lg:grid-cols-2"><ChartCard title={t("dash.trend7")} subtitle={t("dash.trend7Hint")}><Columns ariaLabel={t("dash.trend7")} format={(n) => String(Math.round(n))} data={d.salesTrend.map((x) => ({ label: x.day.slice(5), value: Number(x.total) }))} /></ChartCard>
            <ChartCard title={t("dash.topSellers")} subtitle={t("dash.trend7Hint")}><HBars ariaLabel={t("dash.topSellers")} format={(n) => String(Math.round(n))} rows={d.topSellers.map((x) => ({ label: x.brandName, value: x.qty }))} /></ChartCard></div>}
          <section aria-labelledby="dash-disp"><h2 id="dash-disp" className="mb-3 text-sm font-semibold text-muted-foreground">{t("dash.grpDispensing")}</h2>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              <Tile to="/rx" label={t("dash.rxQueue")} value={fmtNum(d.rxQueue)} tone={d.rxQueue ? "warn" : undefined} />
              <Tile to="/rx" label={t("dash.rxVerification")} value={fmtNum(d.rxVerification ?? 0)} tone={d.rxVerification ? "warn" : undefined} />
              {(d.refillsDue ?? 0) > 0 && <Tile to="/rx" label={t("dash.refillsDue")} value={fmtNum(d.refillsDue)} />}
              {(d.controlledDiscrepancies ?? 0) > 0 && <Tile to="/controlled" label={t("dash.ctlDisc")} value={fmtNum(d.controlledDiscrepancies)} tone="bad" />}
              <Tile to="/rx" label={t("dash.awaitingSignoff")} value={fmtNum(d.awaitingSignoff)} tone={d.awaitingSignoff ? "warn" : undefined} />
              {d.kiorlyOrdersPending !== null && can("orders.read") && <Tile to="/orders" label={t("dash.kiorlyOrders")} value={fmtNum(d.kiorlyOrdersPending)} tone={d.kiorlyOrdersPending ? "warn" : undefined} />}
            </div></section>
          <section aria-labelledby="dash-stock"><h2 id="dash-stock" className="mb-3 text-sm font-semibold text-muted-foreground">{t("dash.grpStock")}</h2>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Tile to="/inventory" label={t("dash.blockedLots")} value={fmtNum(d.blockedLots)} tone={d.blockedLots ? "bad" : undefined} />
              <Tile to="/inventory" label={t("dash.expiring30")} value={fmtNum(d.expiring30)} tone={d.expiring30 ? "warn" : undefined} />
              <Tile to="/inventory" label={t("dash.expiredInStock")} value={fmtNum(d.expiredInStock)} tone={d.expiredInStock ? "bad" : undefined} />
              <Tile to="/purchasing" label={t("dash.lowStock")} value={fmtNum(d.lowStock)} tone={d.lowStock ? "warn" : undefined} />
              {d.syncConflicts > 0 && <Tile to="/pos" label={t("dash.syncConflicts")} value={fmtNum(d.syncConflicts)} tone="bad" />}
            </div></section>
        </div>
      )}
    </>
  );
}

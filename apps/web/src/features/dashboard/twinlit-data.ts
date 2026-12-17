/**
 * Builds the options for the licensed Twinlit dashboard from the pharmacy's own figures. Nothing here is invented: every number is read from
 * `/dashboard` and `/dashboard/trend`, a day without sales is a real zero, and what cannot be known is left out rather than guessed.
 */
export type DashSnapshot = {
  rxQueue: number; rxVerification?: number; awaitingSignoff: number; refillsDue?: number; blockedLots: number; expiring30: number;
  expiredInStock: number; lowStock: number; syncConflicts: number; controlledDiscrepancies?: number;
};
export type DashTrend = { days: number; labels: string[]; sales: number[]; previous: number[]; counts: number[] };
type T = (key: string, vars?: Record<string, string | number>) => string;

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const EMPTY = { title: "", badge: "", items: [] as never[] };

export function twinlitOptions(snap: DashSnapshot, trend: DashTrend, t: T, lang: string, currency: string, scheme: "light" | "dark" = "light"): Record<string, unknown> {
  const nf = lang === "ar" ? "ar-EG" : lang === "fr" ? "fr-FR" : lang === "es" ? "es-ES" : "en-GB";
  const total = sum(trend.sales), before = sum(trend.previous);
  const day = new Intl.DateTimeFormat(nf, { day: "numeric", month: "short", timeZone: "UTC" });
  const labels = trend.labels.map((d) => day.format(new Date(`${d}T00:00:00Z`)));
  const delta = before > 0 ? `${total >= before ? "+" : "−"}${Math.round((Math.abs(total - before) / before) * 100)}%` : "–";
  const n = (v: number) => v.toLocaleString(nf);
  const money = (v: number) => v.toLocaleString(nf, { maximumFractionDigits: 0 });
  const critical = snap.expiredInStock + snap.blockedLots + snap.syncConflicts + (snap.controlledDiscrepancies ?? 0);
  const rows: [string, number][] = ([
    ["dash.rxQueue", snap.rxQueue], ["dash.rxVerification", snap.rxVerification ?? 0], ["dash.awaitingSignoff", snap.awaitingSignoff],
    ["dash.refillsDue", snap.refillsDue ?? 0], ["dash.expiring30", snap.expiring30], ["dash.lowStock", snap.lowStock],
  ] as [string, number][]).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]);
  const kpi = {
    title: t("dashtw.salesPerDay"), value: total, locale: nf, decimals: 0, suffix: ` ${currency}`, delta, good: total >= before,
    note: t("dashtw.vsPrevious", { n: trend.days }), series: trend.sales, compare: trend.previous, compareLabel: t("dashtw.previousDays", { n: trend.days }), labels,
    breakdown: [[t("dashtw.today"), `${money(trend.sales.at(-1) ?? 0)} ${currency}`, "blue"], [t("dashtw.yesterday"), `${money(trend.sales.at(-2) ?? 0)} ${currency}`, "violet"]],
  };
  const alert = { title: t("dashtw.attention"), big: String(critical), unit: t("dashtw.open"), line: t("dashtw.attentionLine", { a: snap.expiredInStock, b: snap.blockedLots, c: snap.syncConflicts }), action: "" };
  const feed = { title: t("dashtw.waiting"), items: rows.map(([k, c]) => ({ icon: "ClipboardList", color: "t1", title: t(k), sub: t("dashtw.items"), time: n(c) })) };
  const insight = { title: t("dashtw.sentence"), parts: [[n(snap.expiring30), "blue"], t("dashtw.andLow"), [n(snap.lowStock), "violet"], t("dashtw.tail")] };
  const both = <X,>(x: X) => ({ work: x, life: x });
  return {
    note: t("dashtw.note"), label: t("dashtw.label"), live: false, single: true, side: "life", scheme, hide: ["night", "rings", "range", "sleep"],
    accent: { life: "#3730A3", work: "#3730A3" },
    ui: { work: t("dashtw.label"), life: t("dashtw.label"), side: t("dashtw.label"), widget: t("dashtw.widget"), range: t("dashtw.range"), chart: t("dashtw.chart") },
    data: {
      greeting: both({ title: t("dashtw.label"), sub: t("dashtw.note") }),
      kpi: both(kpi), alert: both(alert), feed: both(feed), insight: both(insight),
      // present only because the dashboard expects every slot's data; these slots are hidden and never shown
      gauge: both({ title: "", value: 0, label: t("dashtw.gauge"), action: "", stats: [], status: [] }),
      rings: both(EMPTY), range: both({ title: "", value: 0, unit: "", min: 0, max: 1, decimals: 0, note: "" }),
      sleep: { title: "", bed: 0, score: 0, stages: [{ k: "", tone: "t1" }, { k: "", tone: "t1" }, { k: "", tone: "t1" }, { k: "", tone: "t1" }], segs: [[0, 0, 1]] },
    },
  };
}

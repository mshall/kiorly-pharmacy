import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Send } from "lucide-react";
import { api } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { Badge, Button, Card, Empty, Field, Input, ListState, PageHeader, type Tone } from "@/components/ui";
import { fmtDateTime, fmtNum } from "@/lib/format";

interface Ticket { id: string; state: string; source: string; summary: string | null; openedAt: string; breach: "ACK" | "RESOLVE" | null; customer: { displayName: string; phone: string | null } | null }
const TONE: Record<string, Tone> = { OPEN: "bad", ACKNOWLEDGED: "warn", RESOLVED: "good", CLOSED: "neutral" };

/** S08: what customers say (NPS, satisfaction, comments) and the complaint desk with deadlines. */
export function Feedback() {
  const { t } = useTranslation();
  const sum = useQuery({ queryKey: ["feedback-summary"], queryFn: () => api<{ invited: number; responses: number; nps: { nps: number | null; promoters: number; passives: number; detractors: number }; csatBps: number | null; comments: Array<{ at: string; text: string; low: boolean }> }>("/feedback/summary") });
  const tickets = useQuery({ queryKey: ["complaints"], queryFn: () => api<Ticket[]>("/feedback/complaints") });
  const invite = useAction(() => api<{ sent: number }>("/feedback/invite", { method: "POST" }), ["feedback-summary"], { silent: true });
  const [note, setNote] = useState<Record<string, string>>({});
  const move = useAction((v: { id: string; to: string }) => api(`/feedback/complaints/${v.id}/move`, { body: { to: v.to, note: note[v.id] || undefined } }), ["complaints"]);
  const pub = useQuery({ queryKey: ["public-ratings"], queryFn: () => api<Array<{ ratingId: string; branch: string | null; average: number; count: number; dimensions: Record<string, number>; updatedAt: string }>>("/feedback/public-ratings") });
  const s = sum.data;
  return (<>
    <PageHeader title={t("wc.fb.title")} subtitle={t("wc.fb.subtitle")} actions={<Button variant="outline" onClick={() => invite.mutate()} disabled={invite.isPending}><Send aria-hidden className="size-4" />{t("wc.fb.invite")}</Button>} />
    {invite.data && <p role="status" className="mb-3 text-sm">{t("wc.fb.invited", { n: invite.data.sent })}</p>}
    <div className="mb-4 grid gap-3 sm:grid-cols-4">
      {[[t("wc.fb.nps"), s?.nps.nps == null ? "—" : fmtNum(s.nps.nps)], [t("wc.fb.csat"), s?.csatBps == null ? "—" : `${fmtNum(s.csatBps / 100)}%`], [t("wc.fb.responses"), s ? `${s.responses} / ${s.invited}` : "—"], [t("wc.fb.open"), String(tickets.data?.filter((x) => x.state !== "RESOLVED").length ?? "—")]].map(([k, v]) => <Card key={k}><div className="text-xs text-muted-foreground">{k}</div><div className="mt-1 text-2xl font-bold tabular-nums">{v}</div></Card>)}
    </div>
    {!!pub.data?.length && <Card className="mb-4" title={t("wc.fb.publicTitle")}><ul className="space-y-2 text-sm">{pub.data.map((r) => <li key={r.ratingId} className="flex flex-wrap items-center gap-2"><b>{r.branch ?? t("wc.fb.allBranches")}</b><span className="tabular-nums">{"★".repeat(Math.round(r.average))} {r.average.toFixed(2)} · {t("wc.fb.reviews", { n: r.count })}</span><span className="text-xs text-muted-foreground">{Object.entries(r.dimensions).map(([k, v]) => `${t(`wc.fb.dim.${k}`, k)} ${v.toFixed(1)}`).join(" · ")}</span></li>)}</ul><p className="mt-2 text-xs text-muted-foreground">{t("wc.fb.publicHint")}</p></Card>}
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title={t("wc.fb.complaints")} className="p-0"><ListState q={tickets} isEmpty={!tickets.data?.length} empty={<Empty>{t("wc.fb.noComplaints")}</Empty>} />
        <ul className="divide-y divide-border">{tickets.data?.map((c) => <li key={c.id} className="space-y-2 p-3 text-sm"><div className="flex flex-wrap items-center gap-2"><b dir="auto">{c.customer?.displayName ?? "—"}</b><span dir="ltr" className="text-muted-foreground">{c.customer?.phone}</span><Badge tone={TONE[c.state]}>{t(`wc.fb.st.${c.state}`)}</Badge>{c.breach && <Badge tone="bad">{t(`wc.fb.breach.${c.breach}`)}</Badge>}<span className="text-xs text-muted-foreground">{fmtDateTime(c.openedAt)}</span></div>
          {c.summary && <p dir="auto">“{c.summary}”</p>}
          <div className="flex flex-wrap items-end gap-2">{c.state !== "RESOLVED" && <Field label={t("wc.fb.note")} className="min-w-48 flex-1">{(id) => <Input id={id} value={note[c.id] ?? ""} onChange={(e) => setNote((x) => ({ ...x, [c.id]: e.target.value }))} />}</Field>}
            {c.state === "OPEN" && <Button size="sm" variant="outline" onClick={() => move.mutate({ id: c.id, to: "ACKNOWLEDGED" })}>{t("wc.fb.ack")}</Button>}
            {c.state !== "RESOLVED" && <Button size="sm" disabled={!note[c.id]?.trim()} onClick={() => move.mutate({ id: c.id, to: "RESOLVED" })}>{t("wc.fb.resolve")}</Button>}
            {c.state === "RESOLVED" && <><Button size="sm" variant="outline" onClick={() => move.mutate({ id: c.id, to: "CLOSED" })}>{t("wc.fb.close")}</Button><Button size="sm" variant="ghost" onClick={() => move.mutate({ id: c.id, to: "OPEN" })}>{t("wc.fb.reopen")}</Button></>}</div></li>)}</ul></Card>
      <Card title={t("wc.fb.comments")} className="p-0"><ListState q={sum} isEmpty={!s?.comments.length} empty={<Empty>{t("wc.fb.noComments")}</Empty>} />
        <ul className="divide-y divide-border">{s?.comments.map((c, i) => <li key={i} className="p-3 text-sm"><span dir="auto">{c.text}</span> {c.low && <Badge tone="warn">{t("wc.fb.low")}</Badge>}<div className="text-xs text-muted-foreground">{fmtDateTime(c.at)}</div></li>)}</ul></Card>
    </div>
  </>);
}

/** S08: the old public survey link. Ratings are now given on the one Kiorly review page, so this page only says so (nothing is collected here). */
export function FeedbackPublic() {
  const { t } = useTranslation();
  return (<main className="mx-auto max-w-lg p-4 pt-10"><Card><h1 className="mb-2 text-lg font-semibold">{t("wc.fb.movedTitle")}</h1><p className="text-sm">{t("wc.fb.moved")}</p></Card></main>);
}

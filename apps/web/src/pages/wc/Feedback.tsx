import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Send } from "lucide-react";
import { api } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, ListState, PageHeader, Textarea, type Tone } from "@/components/ui";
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
  const s = sum.data;
  return (<>
    <PageHeader title={t("wc.fb.title")} subtitle={t("wc.fb.subtitle")} actions={<Button variant="outline" onClick={() => invite.mutate()} disabled={invite.isPending}><Send aria-hidden className="size-4" />{t("wc.fb.invite")}</Button>} />
    {invite.data && <p role="status" className="mb-3 text-sm">{t("wc.fb.invited", { n: invite.data.sent })}</p>}
    <div className="mb-4 grid gap-3 sm:grid-cols-4">
      {[[t("wc.fb.nps"), s?.nps.nps == null ? "—" : fmtNum(s.nps.nps)], [t("wc.fb.csat"), s?.csatBps == null ? "—" : `${fmtNum(s.csatBps / 100)}%`], [t("wc.fb.responses"), s ? `${s.responses} / ${s.invited}` : "—"], [t("wc.fb.open"), String(tickets.data?.filter((x) => x.state !== "RESOLVED").length ?? "—")]].map(([k, v]) => <Card key={k}><div className="text-xs text-muted-foreground">{k}</div><div className="mt-1 text-2xl font-bold tabular-nums">{v}</div></Card>)}
    </div>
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

/** S08 public survey page (link from the invitation message). */
export function FeedbackPublic() {
  const { token = "" } = useParams(); const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ["public-feedback", token], queryFn: async () => { const r = await fetch(`/api/v1/public/feedback/${encodeURIComponent(token)}`); const b = await r.json(); if (!r.ok) throw Object.assign(new Error(b.message), { code: b.code }); return b as { pharmacy: string; questions: Array<{ id: string; kind: string; required: boolean; label: { en: string; ar: string } }> }; }, retry: false });
  const [a, setA] = useState<Record<string, number | string>>({}); const [done, setDone] = useState(false); const [err, setErr] = useState<unknown>(null);
  const send = async () => { setErr(null); const r = await fetch(`/api/v1/public/feedback/${encodeURIComponent(token)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: a }) }); if (r.ok) setDone(true); else setErr(new Error((await r.json()).message)); };
  const L = (l: { en: string; ar: string }) => (i18n.language === "ar" ? l.ar : l.en);
  const missing = q.data?.questions.some((x) => x.required && a[x.id] === undefined);
  return (<main className="mx-auto max-w-lg p-4 pt-10">
    {done ? <Card><p className="text-center text-lg font-semibold">{t("wc.fb.thanks")}</p></Card> : q.isError ? <Card><p className="text-center">{t("wc.fb.linkProblem")}</p></Card> : q.data && <Card title={q.data.pharmacy}>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); if (!missing) void send(); }}>
        {q.data.questions.map((x) => <fieldset key={x.id}><legend className="mb-2 font-medium">{L(x.label)}{x.required ? " *" : ""}</legend>
          {x.kind === "NPS" && <div className="flex flex-wrap gap-1" dir="ltr">{Array.from({ length: 11 }, (_, n) => <label key={n} className={`grid size-11 cursor-pointer place-items-center rounded-lg border ${a[x.id] === n ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}><input type="radio" className="sr-only" name={x.id} checked={a[x.id] === n} onChange={() => setA((v) => ({ ...v, [x.id]: n }))} />{n}</label>)}</div>}
          {x.kind === "RATING_5" && <div className="flex gap-1" dir="ltr">{[1, 2, 3, 4, 5].map((n) => <label key={n} className={`grid size-11 cursor-pointer place-items-center rounded-lg border ${a[x.id] === n ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}><input type="radio" className="sr-only" name={x.id} checked={a[x.id] === n} onChange={() => setA((v) => ({ ...v, [x.id]: n }))} />{"★".repeat(n)}</label>)}</div>}
          {x.kind === "TEXT" && <Textarea aria-label={L(x.label)} value={String(a[x.id] ?? "")} onChange={(e) => setA((v) => ({ ...v, [x.id]: e.target.value }))} maxLength={2000} />}
        </fieldset>)}
        <ErrorNote error={err} />
        <Button type="submit" size="lg" className="w-full" disabled={missing}>{t("wc.fb.send")}</Button>
      </form></Card>}
  </main>);
}

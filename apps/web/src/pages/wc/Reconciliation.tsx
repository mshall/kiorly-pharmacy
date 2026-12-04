import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, CheckCheck, FileUp, Link2, Unlink, Wand2 } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useAction } from "@/lib/hooks";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, ListState, Modal, PageHeader, Select, Table, Td, type Tone } from "@/components/ui";
import { fmtDate, fmtDateTime, fmtMoney } from "@/lib/format";

interface Row { id: string; filename: string | null; from: string; to: string; lines: number; createdAt: string; state: "OPEN" | "PREPARED" | "CLOSED" }
interface Line { id: string; lineNo: number; date: string; amount: string; reference: string; description: string; state: "UNMATCHED" | "MATCHED" | "IGNORED"; salePaymentId: string | null; matchKind: string | null; ignoreReason: string | null }
interface Detail { id: string; filename: string | null; from: string; to: string; state: Row["state"]; summary: { total: number; matched: number; ignored: number; unmatched: number; credits: string }; close: { preparedBy: string; preparedAt: string; approvedBy: string | null; approvedAt: string | null; matched: number; ignored: number; matchedTotal: string } | null; lines: Line[] }
interface OpenPay { id: string; method: string; amount: string; reference: string | null; paidAt: string; receiptNo: string | null }
const STATE_TONE: Record<string, Tone> = { OPEN: "warn", PREPARED: "info", CLOSED: "good", UNMATCHED: "warn", MATCHED: "good", IGNORED: "neutral" };

/** E32 bank reconciliation: import a statement, match its credits to card, InstaPay, Fawry and wallet payments, then close with a second person. */
export function Reconciliation() {
  const [open, setOpen] = useState<string | null>(null);
  return open ? <Statement id={open} onBack={() => setOpen(null)} /> : <Statements onOpen={setOpen} />;
}

function Statements({ onOpen }: { onOpen: (id: string) => void }) {
  const { t } = useTranslation(); const { branchId } = useAuth();
  const q = useQuery({ queryKey: ["recon", branchId], queryFn: () => api<Row[]>(`/reconciliation/statements${branchId ? `?branchId=${branchId}` : ""}`) });
  const [file, setFile] = useState<File | null>(null);
  const imp = useAction(async () => { const csv = await file!.text(); return api<{ id: string }>("/reconciliation/statements", { body: { csv, filename: file!.name, branchId: branchId ?? undefined } }); }, ["recon"], { onDone: (r: { id: string }) => { setFile(null); onOpen(r.id); } });
  return (<>
    <PageHeader title={t("wc.rec.title")} subtitle={t("wc.rec.subtitle")} />
    <Card className="mb-4" title={t("wc.rec.import")}>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); if (file) imp.mutate(); }}>
        <Field label={t("wc.rec.file")} hint={t("wc.rec.fileHint")} className="min-w-64 flex-1">{(id) => <Input id={id} type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}</Field>
        <Button type="submit" disabled={!file || imp.isPending}><FileUp aria-hidden className="size-4" />{t("wc.rec.importBtn")}</Button>
      </form>
      <ErrorNote error={imp.error} />
    </Card>
    <ListState q={q} isEmpty={!q.data?.length} empty={<Card><Empty hint={t("wc.rec.emptyHint")}>{t("wc.rec.empty")}</Empty></Card>} />
    {!!q.data?.length && <Card><Table head={[t("wc.rec.period"), t("wc.rec.fileCol"), t("wc.rec.lines"), t("wc.rec.state"), ""]} numeric={[2]} hideOnPhone={[1]}>
      {q.data.map((s) => <tr key={s.id}><Td>{fmtDate(s.from)} – {fmtDate(s.to)}</Td><Td>{s.filename ?? "—"}</Td><Td>{s.lines}</Td><Td><Badge tone={STATE_TONE[s.state]}>{t(`wc.rec.st.${s.state}`)}</Badge></Td><Td><Button size="sm" variant="outline" onClick={() => onOpen(s.id)}>{t("wc.rec.open")}</Button></Td></tr>)}
    </Table></Card>}
  </>);
}

function Statement({ id, onBack }: { id: string; onBack: () => void }) {
  const { t } = useTranslation(); const { can, me } = useAuth();
  const key = ["recon", id];
  const q = useQuery({ queryKey: key, queryFn: () => api<Detail>(`/reconciliation/statements/${id}`) });
  const [matching, setMatching] = useState<Line | null>(null);
  const [ignoring, setIgnoring] = useState<Line | null>(null);
  const [choice, setChoice] = useState(""); const [reason, setReason] = useState("");
  const pays = useQuery({ queryKey: [...key, "pays"], queryFn: () => api<OpenPay[]>(`/reconciliation/statements/${id}/open-payments`), enabled: !!matching });
  const auto = useAction(() => api<{ matched: number }>(`/reconciliation/statements/${id}/auto-match`, { method: "POST" }), ["recon"], { ok: t("wc.rec.autoDone") });
  const match = useAction(() => api(`/reconciliation/lines/${matching!.id}/match`, { body: { salePaymentId: choice } }), ["recon"], { onDone: () => { setMatching(null); setChoice(""); } });
  const ignore = useAction(() => api(`/reconciliation/lines/${ignoring!.id}/ignore`, { body: { reason } }), ["recon"], { onDone: () => { setIgnoring(null); setReason(""); } });
  const unmatch = useAction((lineId: string) => api(`/reconciliation/lines/${lineId}/unmatch`, { method: "POST" }), ["recon"]);
  const prepare = useAction(() => api(`/reconciliation/statements/${id}/prepare-close`, { method: "POST" }), ["recon"], { ok: t("wc.rec.prepared") });
  const approve = useAction(() => api(`/reconciliation/statements/${id}/approve-close`, { method: "POST" }), ["recon"], { ok: t("wc.rec.approved") });
  const d = q.data; const closed = d?.state === "CLOSED";
  const mine = d?.close?.preparedBy === me?.user.id;
  const candidates = (pays.data ?? []).filter((p) => matching && p.amount === matching.amount);
  return (<>
    <PageHeader title={t("wc.rec.statement")} subtitle={d ? `${fmtDate(d.from)} – ${fmtDate(d.to)}${d.filename ? ` · ${d.filename}` : ""}` : undefined}
      actions={<Button variant="ghost" onClick={onBack}><ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />{t("wc.rec.back")}</Button>} />
    <ListState q={q} isEmpty={false} empty={null} />
    {d && <>
      <Card className="mb-4">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Badge tone={STATE_TONE[d.state]}>{t(`wc.rec.st.${d.state}`)}</Badge>
          <span>{t("wc.rec.sum", { matched: d.summary.matched, ignored: d.summary.ignored, unmatched: d.summary.unmatched })}</span>
          <span className="text-muted-foreground">{t("wc.rec.credits", { amount: fmtMoney(d.summary.credits) })}</span>
          <span className="flex-1" />
          {!closed && <Button variant="outline" onClick={() => auto.mutate()} disabled={auto.isPending || !d.summary.unmatched}><Wand2 aria-hidden className="size-4" />{t("wc.rec.auto")}</Button>}
          {!closed && <Button onClick={() => prepare.mutate()} disabled={prepare.isPending || d.summary.unmatched > 0}>{t(d.close ? "wc.rec.prepareAgain" : "wc.rec.prepare")}</Button>}
          {d.state === "PREPARED" && can("finance.reconcile.approve") && <Button onClick={() => approve.mutate()} disabled={approve.isPending || mine} title={mine ? t("wc.rec.notOwn") : undefined}><CheckCheck aria-hidden className="size-4" />{t("wc.rec.approve")}</Button>}
        </div>
        {d.close && <p className="mt-2 text-sm text-muted-foreground">{closed ? t("wc.rec.closedAt", { at: fmtDateTime(d.close.approvedAt), total: fmtMoney(d.close.matchedTotal) }) : t("wc.rec.preparedAt", { at: fmtDateTime(d.close.preparedAt), total: fmtMoney(d.close.matchedTotal) })}{d.state === "PREPARED" && mine ? ` · ${t("wc.rec.notOwn")}` : ""}</p>}
        <ErrorNote error={auto.error ?? prepare.error ?? approve.error ?? unmatch.error} />
      </Card>
      <Card><Table head={["#", t("wc.rec.date"), t("wc.rec.reference"), t("wc.rec.amount"), t("wc.rec.state"), ""]} numeric={[3]} hideOnPhone={[0, 2]} dense>
        {d.lines.map((l) => <tr key={l.id}>
          <Td>{l.lineNo}</Td><Td>{fmtDate(l.date)}</Td><Td><span dir="ltr">{l.reference || "—"}</span>{l.description && <span className="block text-xs text-muted-foreground">{l.description}</span>}</Td>
          <Td><span dir="ltr">{fmtMoney(l.amount)}</span></Td>
          <Td><Badge tone={STATE_TONE[l.state]}>{t(`wc.rec.st.${l.state}`)}</Badge>{l.matchKind && <span className="ms-1 text-xs text-muted-foreground">{t(`wc.rec.kind.${l.matchKind}`)}</span>}{l.ignoreReason && <span className="block text-xs text-muted-foreground">{l.ignoreReason}</span>}</Td>
          <Td>{!closed && (l.state === "UNMATCHED"
            ? <div className="flex flex-wrap gap-1">{Number(l.amount) > 0 && <Button size="sm" variant="outline" onClick={() => setMatching(l)}><Link2 aria-hidden className="size-4" />{t("wc.rec.match")}</Button>}<Button size="sm" variant="ghost" onClick={() => setIgnoring(l)}>{t("wc.rec.ignore")}</Button></div>
            : <Button size="sm" variant="ghost" onClick={() => unmatch.mutate(l.id)}><Unlink aria-hidden className="size-4" />{t("wc.rec.reopen")}</Button>)}</Td>
        </tr>)}
      </Table></Card>
    </>}
    <Modal open={!!matching} onClose={() => setMatching(null)} title={t("wc.rec.matchTitle", { amount: matching ? fmtMoney(matching.amount) : "" })}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (choice) match.mutate(); }}>
        {pays.isSuccess && !candidates.length ? <p className="text-sm text-muted-foreground">{t("wc.rec.noCandidates")}</p>
          : <Field label={t("wc.rec.payment")} hint={t("wc.rec.paymentHint")}>{(fid) => <Select id={fid} value={choice} onChange={(e) => setChoice(e.target.value)} required><option value="">—</option>{candidates.map((p) => <option key={p.id} value={p.id}>{`${fmtDateTime(p.paidAt)} · ${t(`method.${p.method}`, p.method)} · ${p.receiptNo ?? ""} ${p.reference ?? ""}`}</option>)}</Select>}</Field>}
        <ErrorNote error={match.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setMatching(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={!choice || match.isPending}>{t("wc.rec.match")}</Button></div>
      </form>
    </Modal>
    <Modal open={!!ignoring} onClose={() => setIgnoring(null)} title={t("wc.rec.ignoreTitle")}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (reason.trim().length >= 3) ignore.mutate(); }}>
        <Field label={t("wc.rec.reason")} hint={t("wc.rec.reasonHint")}>{(fid) => <Input id={fid} value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={300} required />}</Field>
        <ErrorNote error={ignore.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setIgnoring(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={reason.trim().length < 3 || ignore.isPending}>{t("wc.rec.ignore")}</Button></div>
      </form>
    </Modal>
  </>);
}

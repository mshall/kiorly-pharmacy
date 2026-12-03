import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useAction } from "@/lib/hooks";
import { Badge, Button, Empty, ErrorNote, Field, Modal, Spinner, Table, Td, Textarea, ListState } from "@/components/ui";
import { fmtDateTime } from "@/lib/format";
import type { Page, Rx } from "@/lib/types";
import { canResolve, dispensedTotals, issuerReasonKey, noteValid, reviewReasonKey, showsLifecycleBanner, type ReviewRow } from "@/pages/rx-review.core";

const stateKey = (s: string | null) => (s === "CANCELLED" ? "rxReview.stateCancelled" : s === "SUPERSEDED" ? "rxReview.stateSuperseded" : "rxReview.stateNone");

/** Resolve dialog: the open dispensings are listed with an explicit "release reservation" button each; the note then clears the flag. */
export function ReviewResolveModal({ row, onClose }: { row: ReviewRow | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { can } = useAuth();
  const [note, setNote] = useState("");
  const done = () => { setNote(""); onClose(); };
  const release = useAction((id: string) => api(`/dispensings/${id}/cancel`, { body: { reason: "eRx withdrawn by the prescriber: reservation released from the needs-review queue" } }), ["rx-review", "rx", "dispensings-for-rx", "dispensing"], { ok: t("rxReview.released") });
  const resolve = useAction(() => api(`/prescriptions/${row!.id}/review/resolve`, { body: { note: note.trim() } }), ["rx-review", "rx", "rx-queue"], { ok: t("rxReview.resolvedToast"), onDone: done });
  // keep the row fresh after a release: re-read the queue row
  const fresh = useQuery({ queryKey: ["rx-review", "row", row?.id], queryFn: async () => (await api<Page<ReviewRow>>("/prescriptions/needs-review", { query: { pageSize: 100 } })).items.find((x) => x.id === row!.id) ?? row, enabled: !!row, initialData: row ?? undefined, staleTime: 0 });
  const cur = fresh.data ?? row;
  if (!row || !cur) return null;
  const mayAct = can("rx.validate");
  return (
    <Modal open onClose={done} title={t("rxReview.resolveTitle")}>
      <div className="space-y-3" data-testid="rx-review-modal">
        <p className="text-sm">{t(reviewReasonKey(cur.reviewReason))}</p>
        {cur.openDispensings.length > 0 ? (
          <div className="space-y-2" data-testid="rx-review-open">
            <p className="text-sm font-medium">{t("rxReview.openHeading")}</p>
            <p className="text-xs text-muted-foreground">{t("rxReview.openHint")}</p>
            <ul className="space-y-1.5">
              {cur.openDispensings.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-sm" data-testid="rx-review-open-row">
                  <span>{t(`dispStatus.${d.status}`)} · <span className="kx-num">{d.quantity}</span></span>
                  {can("dispense.create") && <Button size="sm" variant="outline" disabled={release.isPending} onClick={() => release.mutate(d.id)} data-testid="rx-review-release">{t("rxReview.release")}</Button>}
                </li>
              ))}
            </ul>
          </div>
        ) : <p className="text-sm text-muted-foreground">{t("rxReview.noneOpen")}</p>}
        <Field label={t("rxReview.note")}>{(id) => <Textarea id={id} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} data-testid="rx-review-note" />}</Field>
        <p className="text-xs text-muted-foreground">{t("rxReview.noteHint")}</p>
        <ErrorNote error={release.error || resolve.error} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={done}>{t("common.cancel")}</Button>
          <Button disabled={!mayAct || !canResolve(cur) || !noteValid(note) || resolve.isPending} onClick={() => resolve.mutate()} data-testid="rx-review-resolve">{t("rxReview.resolve")}</Button>
        </div>
      </div>
    </Modal>
  );
}

function Detail({ r }: { r: ReviewRow }) {
  const { t } = useTranslation();
  const tot = dispensedTotals(r);
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      <div>{t("rxReview.dispensedOf", { dispensed: tot.dispensed, prescribed: tot.prescribed })}</div>
      {r.openDispensings.length > 0 && <div className="font-medium text-foreground">{t("rxReview.openCount", { count: r.openDispensings.length })}</div>}
    </div>
  );
}

export function ReviewTab() {
  const { t } = useTranslation(); const nav = useNavigate(); const { branchId } = useAuth();
  const [resolved, setResolved] = useState(false); const [sel, setSel] = useState<ReviewRow | null>(null);
  const q = useQuery({ queryKey: ["rx-review", branchId, resolved], queryFn: () => api<Page<ReviewRow>>("/prescriptions/needs-review", { query: { branchId, resolved, pageSize: 50 } }), enabled: !!branchId, refetchInterval: 20_000 });
  return (
    <div className="space-y-3" data-testid="rx-review-tab">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t("rxReview.intro")}</p>
        <div className="flex gap-2" role="group" aria-label={t("rxReview.filter")}>
          <Button size="sm" variant={resolved ? "outline" : "primary"} aria-pressed={!resolved} onClick={() => setResolved(false)} data-testid="rx-review-open-filter">{t("rxReview.filterOpen")}</Button>
          <Button size="sm" variant={resolved ? "primary" : "outline"} aria-pressed={resolved} onClick={() => setResolved(true)} data-testid="rx-review-resolved-filter">{t("rxReview.filterResolved")}</Button>
        </div>
      </div>
      <ErrorNote error={q.error} />
      {q.isLoading ? <Spinner /> : (
        <Table head={[t("rx.patient"), t("rxReview.why"), t("rxReview.state"), t("rxReview.dispensedCol"), ""]} empty={<ListState q={q} isEmpty={!q.data?.items.length} empty={<Empty>{resolved ? t("rxReview.emptyResolved") : t("rxReview.empty")}</Empty>} />}>
          {q.data?.items.map((r) => (
            <tr key={r.id} data-testid="rx-review-row" data-rx-id={r.id}>
              <Td className="font-medium">{r.patient?.displayName ?? "—"}</Td>
              <Td>{t(reviewReasonKey(r.reviewReason))}{resolved && r.reviewNote ? <div className="text-xs text-muted-foreground">{t("rxReview.resolvedNote", { note: r.reviewNote })}</div> : null}</Td>
              <Td><Badge tone={r.erxState === "CANCELLED" ? "bad" : "warn"}>{t(stateKey(r.erxState))}</Badge>{issuerReasonKey(r.erxReasonCode) && <div className="mt-0.5 text-xs text-muted-foreground">{t(issuerReasonKey(r.erxReasonCode)!)}</div>}{r.erxStateAt && <div className="text-xs text-muted-foreground">{fmtDateTime(r.erxStateAt)}</div>}</Td>
              <Td><Detail r={r} /></Td>
              <Td className="text-end"><div className="flex justify-end gap-2"><Button size="sm" variant="outline" onClick={() => nav(`/rx/${r.id}`)} data-testid="rx-review-open">{t("rxReview.openRx")}</Button>{!resolved && <Button size="sm" onClick={() => setSel(r)} data-testid="rx-review-act">{t("rxReview.review")}</Button>}</div></Td>
            </tr>
          ))}
        </Table>
      )}
      {sel && <ReviewResolveModal row={sel} onClose={() => setSel(null)} />}
    </div>
  );
}

/** Banner on the Rx detail screen for a prescription the issuer withdrew. */
export function LifecycleBanner({ rx }: { rx: Rx }) {
  const { t } = useTranslation(); const { can } = useAuth();
  const [open, setOpen] = useState(false);
  const row = useQuery({ queryKey: ["rx-review", "detail", rx.id], queryFn: async () => (await api<Page<ReviewRow>>("/prescriptions/needs-review", { query: { pageSize: 100 } })).items.find((x) => x.id === rx.id) ?? null, enabled: !!rx.needsReview });
  if (!showsLifecycleBanner(rx)) return null;
  return (
    <div role="alert" className="mb-4 flex flex-wrap items-start gap-3 rounded-xl border border-[hsl(var(--warning)/0.4)] bg-[hsl(var(--warning)/0.1)] p-3" data-testid="rx-lifecycle-banner" data-needs-review={rx.needsReview ? "true" : "false"}>
      <AlertTriangle aria-hidden className="mt-0.5 size-5 shrink-0 text-[hsl(var(--warning))]" />
      <div className="min-w-0 flex-1 space-y-0.5 text-sm">
        <p className="font-semibold">{t(rx.erxState === "SUPERSEDED" ? "rxReview.bannerSuperseded" : "rxReview.bannerCancelled")}</p>
        {issuerReasonKey(rx.erxReasonCode) && <p>{t("rxReview.issuerReason", { reason: t(issuerReasonKey(rx.erxReasonCode)!) })}</p>}
        {rx.needsReview ? <p data-testid="rx-lifecycle-review">{t(reviewReasonKey(rx.reviewReason))}</p> : rx.reviewResolvedAt ? <p className="text-muted-foreground">{t("rxReview.resolvedNote", { note: rx.reviewNote ?? "" })}</p> : null}
      </div>
      {rx.needsReview && can("rx.validate") && row.data && <Button size="sm" onClick={() => setOpen(true)} data-testid="rx-lifecycle-resolve-open">{t("rxReview.review")}</Button>}
      {open && row.data && <ReviewResolveModal row={row.data} onClose={() => setOpen(false)} />}
    </div>
  );
}

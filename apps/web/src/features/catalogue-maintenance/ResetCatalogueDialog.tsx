import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Check, Download, Loader2, ShieldCheck, Trash2 } from "lucide-react";
import { api, fetchBlob } from "@/lib/api";
import { useToast } from "@/lib/toast";
import { Button, ErrorNote, Modal } from "@/components/ui";
import { daysLeft, resetConfirmOk, type ResetSummary } from "./maintenance.logic";

export const RESET_QUERY = ["catalogue-reset-summary"] as const;
export const useResetSummary = (enabled = true, fresh = false) => useQuery({ queryKey: RESET_QUERY, queryFn: () => api<ResetSummary>("/catalogue/reset/summary"), enabled, staleTime: 15_000, ...(fresh ? { refetchOnMount: "always" as const } : {}) });

/** Undo of a reset (shared by the dialog's toast and the banner of the Catalogue page). */
export function useUndoReset() {
  const { t } = useTranslation(); const qc = useQueryClient(); const toast = useToast();
  return useMutation({
    mutationFn: (batchId: string) => api<{ restored: number; conflicts: number }>(`/catalogue/reset/${batchId}/undo`, { method: "POST", body: {} }),
    onSuccess: (r) => { toast(t("catm.undo.done", { count: r.restored }) + (r.conflicts ? ` ${t("catm.undo.conflicts", { count: r.conflicts })}` : "")); void qc.invalidateQueries({ queryKey: RESET_QUERY }); void qc.invalidateQueries({ queryKey: ["drugs"] }); void qc.invalidateQueries({ queryKey: ["price-book"] }); },
    onError: () => toast(t("catm.undo.failed"), "err"),
  });
}

const Stat = ({ n, label, tone }: { n: number; label: string; tone?: "bad" }) => (
  <li className="flex items-baseline justify-between gap-3 rounded-lg bg-muted/50 px-3 py-2"><span className="text-sm">{label}</span><span className={`kx-num text-lg font-semibold ${tone === "bad" ? "text-[hsl(var(--danger-text))]" : ""}`}>{n.toLocaleString()}</span></li>
);

/** Reset of the pharmacy's own medicine catalogue: live summary, what is kept, backup first, typed confirmation, undo for N days (soft delete). The body mounts only while open, so its state starts clean every time. */
export function ResetCatalogueDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  return <Modal open={open} onClose={onClose} title={t("catm.reset.title")} wide><ResetBody onClose={onClose} /></Modal>;
}

function ResetBody({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation(); const qc = useQueryClient(); const toast = useToast(); const undo = useUndoReset();
  const sum = useResetSummary(true, true); const s = sum.data;
  const [typed, setTyped] = useState(""); const [backedUp, setBackedUp] = useState(false); const [dlBusy, setDlBusy] = useState(false); const [dlErr, setDlErr] = useState(false);
  const inputId = useId(); const hintId = useId(); const word = t("catm.reset.word");
  const run = useMutation({
    mutationFn: () => api<{ batchId: string; archived: number; undoUntil: string }>("/catalogue/reset", { body: { confirmText: typed } }),
    onSuccess: (r) => {
      onClose();
      toast(t("catm.reset.done", { count: r.archived, days: s?.retentionDays ?? 30 }), "ok", { ms: 15_000, action: { label: t("catm.undo.action"), onClick: () => undo.mutate(r.batchId) } });
      void qc.invalidateQueries({ queryKey: RESET_QUERY }); void qc.invalidateQueries({ queryKey: ["drugs"] }); void qc.invalidateQueries({ queryKey: ["price-book"] }); void qc.invalidateQueries({ queryKey: ["stock"] });
    },
  });
  const downloadBackup = async () => {
    setDlBusy(true); setDlErr(false);
    try { const b = await fetchBlob("/catalogue/reset/backup.csv"); const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = `catalogue-backup-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000); setBackedUp(true); } catch { setDlErr(true); } finally { setDlBusy(false); }
  };
  const valid = !!s && s.canReset && resetConfirmOk(typed, s.pharmacyName, ["RESET", "إعادة تعيين"]);
  const prot = s?.protected;
  return (
      <div className="space-y-5" data-testid="reset-dialog">
        <div className="flex items-start gap-3 rounded-xl border border-[hsl(var(--danger-text)/0.35)] bg-[hsl(var(--danger-text)/0.08)] p-4" role="alert">
          <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-[hsl(var(--danger-text)/0.16)] text-[hsl(var(--danger-text))]"><AlertTriangle className="size-5" /></span>
          <div className="space-y-1"><p className="font-semibold">{t("catm.reset.headline")}</p><p className="text-sm text-muted-foreground">{t("catm.reset.lead", { days: s?.retentionDays ?? 30 })}</p></div>
        </div>
        {sum.isLoading && <p className="text-sm text-muted-foreground" role="status"><Loader2 aria-hidden className="me-2 inline size-4 animate-spin" />{t("catm.reset.loading")}</p>}
        <ErrorNote error={sum.error} />
        {s && (
          <div className="grid gap-4 md:grid-cols-2" data-testid="reset-summary">
            <section aria-labelledby={`${inputId}-rm`} className="space-y-2"><h3 id={`${inputId}-rm`} className="flex items-center gap-2 text-sm font-semibold text-[hsl(var(--danger-text))]"><Trash2 aria-hidden className="size-4" />{t("catm.reset.removed")}</h3>
              <ul className="space-y-1.5"><Stat tone="bad" n={s.remove.items} label={t("catm.reset.items")} /><Stat n={s.remove.own} label={t("catm.reset.own")} /><Stat n={s.remove.adopted} label={t("catm.reset.adopted")} /><Stat n={s.remove.priceEntries} label={t("catm.reset.prices")} /><Stat n={s.remove.packUnits + s.remove.reorderPolicies} label={t("catm.reset.packs")} /></ul></section>
            <section aria-labelledby={`${inputId}-kp`} className="space-y-2"><h3 id={`${inputId}-kp`} className="flex items-center gap-2 text-sm font-semibold text-[hsl(var(--success))]"><ShieldCheck aria-hidden className="size-4" />{t("catm.reset.kept")}</h3>
              <ul className="space-y-1.5"><Stat n={s.kept.stockLots} label={t("catm.reset.keptStock")} /><Stat n={s.kept.stockMovements} label={t("catm.reset.keptMovements")} /><Stat n={s.kept.sales + s.kept.dispensings} label={t("catm.reset.keptSales")} /><Stat n={s.kept.purchaseOrders} label={t("catm.reset.keptPo")} /><Stat n={s.kept.nationalListItems} label={t("catm.reset.keptList")} /></ul>
              <p className="text-xs text-muted-foreground">{t("catm.reset.keptNote")}</p></section>
          </div>
        )}
        {prot && prot.items > 0 && (
          <div className="rounded-xl border border-[hsl(var(--warning)/0.4)] bg-[hsl(var(--warning)/0.1)] p-4 text-sm" data-testid="reset-protected">
            <p className="font-semibold">{t("catm.reset.protectedTitle", { count: prot.items })}</p>
            <p className="mt-1 text-muted-foreground">{t("catm.reset.protectedBody")}</p>
            <ul className="mt-2 list-disc ps-5">{prot.stock > 0 && <li>{t("catm.reset.pStock", { count: prot.stock })}</li>}{prot.orders > 0 && <li>{t("catm.reset.pOrders", { count: prot.orders })}</li>}{prot.purchaseOrders > 0 && <li>{t("catm.reset.pPo", { count: prot.purchaseOrders })}</li>}{prot.prescriptions > 0 && <li>{t("catm.reset.pRx", { count: prot.prescriptions })}</li>}</ul>
          </div>
        )}
        {s && !s.canReset && <p className="rounded-lg bg-muted p-3 text-sm" role="status" data-testid="reset-nothing">{t("catm.reset.nothing")}</p>}
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-border p-3">
          <Button variant="outline" onClick={() => void downloadBackup()} disabled={dlBusy || !s} data-testid="reset-backup">{dlBusy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : backedUp ? <Check aria-hidden className="size-4" /> : <Download aria-hidden className="size-4" />}{t("catm.reset.backup")}</Button>
          <p className="min-w-0 flex-1 text-xs text-muted-foreground" role="status">{backedUp ? t("catm.reset.backupDone") : dlErr ? t("catm.reset.backupFailed") : t("catm.reset.backupHint")}</p>
        </div>
        <form onSubmit={(e) => { e.preventDefault(); if (valid && !run.isPending) run.mutate(); }} className="space-y-3">
          <div className="space-y-1.5">
            <label htmlFor={inputId} className="block text-sm font-medium">{t("catm.reset.typeLabel", { word })}</label>
            <p id={hintId} className="text-xs text-muted-foreground">{t("catm.reset.typeHint")} <bdi className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground" data-testid="reset-name">{s?.pharmacyName ?? "…"}</bdi></p>
            <input id={inputId} dir="auto" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby={hintId} aria-invalid={typed !== "" && !valid} value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="reset-confirm" className="min-h-11 w-full rounded-lg border border-input bg-background px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
          </div>
          <ErrorNote error={run.error} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="ghost" onClick={onClose} disabled={run.isPending}>{t("common.cancel")}</Button>
            <Button type="submit" variant="danger" disabled={!valid || run.isPending} aria-busy={run.isPending} data-testid="reset-submit">{run.isPending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Trash2 aria-hidden className="size-4" />}{run.isPending ? t("catm.reset.working") : t("catm.reset.submit", { count: s?.remove.items ?? 0 })}</Button>
          </div>
        </form>
      </div>
  );
}

/** Banner on the Catalogue page while a reset can still be undone. */
export function UndoBanner({ batch }: { batch: ResetSummary["batches"][number] }) {
  const { t } = useTranslation(); const undo = useUndoReset();
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[hsl(var(--warning)/0.4)] bg-[hsl(var(--warning)/0.1)] px-4 py-3 text-sm" role="status" data-testid="reset-undo-banner">
      <span>{t("catm.undo.banner", { count: batch.itemCount, date: new Date(batch.createdAt).toLocaleDateString(document.documentElement.lang || undefined), days: daysLeft(batch.expiresAt) })}</span>
      <Button size="sm" variant="outline" disabled={undo.isPending} onClick={() => undo.mutate(batch.id)} data-testid="reset-undo">{undo.isPending && <Loader2 aria-hidden className="size-3.5 animate-spin" />}{t("catm.undo.action")}</Button>
    </div>
  );
}

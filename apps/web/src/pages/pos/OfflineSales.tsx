import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/lib/toast";
import { fmtMoney } from "@/lib/format";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { discardFailedPosSale, flushPosQueue, parkedPosSales, reportPosTombstones, type PosOp, type PosTombstone } from "@/lib/pos-offline-core";
import { posQueue, posTombstones } from "@/lib/pos-offline-store";

/**
 * Offline sales the server parked or refused (KUXF-05b). They stay on this device and are shown here until a person resolves them:
 * "Check again" re-sends the same sale (same idempotency key, so it can never charge twice) once a manager has decided; a sale a manager discarded
 * can be removed from the device after a confirmation. Nothing disappears silently.
 */
export function ParkedSales({ ops, owner, tombstones = [], askApproval, onChanged }: { ops: readonly PosOp[]; owner: string; tombstones?: readonly PosTombstone[]; askApproval: (message: string) => Promise<{ email: string; password: string } | null>; onChanged: () => void }) {
  const { t } = useTranslation(); const toast = useToast(); const confirm = useConfirm(); const qc = useQueryClient(); const { can } = useAuth();
  const parked = parkedPosSales(ops);
  if (!parked.length && !tombstones.length) return null;
  const recheck = async (id: string) => {
    const q = posQueue();
    await q.resolve(id, "retry");
    try {
      await flushPosQueue(q, owner, (body) => api("/pos/sync", { body }));
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
    } catch { /* offline: the sale simply stays where it is */ }
    onChanged();
  };
  /** A refused sale the cashier cannot fix: a manager approves, the server records the final decision, and only then does the sale leave the till (an encrypted copy stays until a sync reports it). */
  const discard = async (id: string) => {
    const approval = can("pos.refund_approve") ? undefined : await askApproval(t("pos.discardFailedApproval"));
    if (!can("pos.refund_approve") && !approval) return;
    if (!(await confirm({ title: t("pos.discardFailedTitle"), body: t("pos.discardFailedBody"), confirmLabel: t("pos.discardFailed") }))) return;
    try {
      await discardFailedPosSale(posQueue(), posTombstones(), owner, id, "failed offline sale discarded at the till", (body) => api<{ discarded: boolean }>("/pos/sync/discard-failed", { body }), approval ?? undefined);
      toast(t("pos.discardFailedDone"));
    } catch { toast(t("pos.discardFailedError"), "err"); }
    try { await reportPosTombstones(posTombstones(), owner, (body) => api("/pos/sync", { body })); } catch { /* offline: the encrypted copy stays until the next sync */ }
    onChanged();
  };
  const remove = async (id: string) => {
    if (!(await confirm({ title: t("pos.parkedRemoveTitle"), body: t("pos.parkedRemoveBody"), confirmLabel: t("pos.parkedRemove") }))) return;
    const ok = await posQueue().resolve(id, "discard", { confirmClinical: true });
    if (ok) toast(t("pos.parkedRemoved")); onChanged();
  };
  if (!parked.length) return (
    <section aria-label={t("pos.discardedKeptTitle")} data-testid="pos-discarded-kept" className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">{t("pos.discardedKept", { count: tombstones.length })}</section>
  );
  return (
    <section role="alert" aria-label={t("pos.parkedTitle")} className="space-y-2 rounded-lg border border-[hsl(var(--danger-text)/0.3)] bg-[hsl(var(--danger-text)/0.08)] p-3 text-sm">
      <h2 className="font-semibold">{t("pos.parkedTitle", { count: parked.length })}</h2>
      <p className="text-muted-foreground">{t("pos.parkedHelp")}</p>
      <ul className="divide-y divide-border">
        {parked.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0"><div className="font-medium">{p.label} · {fmtMoney(p.total)}</div><div className="text-xs text-muted-foreground">{p.final ? t("pos.parkedDiscarded") : p.status === "failed" ? t("pos.parkedFailed") : t("pos.parkedWaitingManager")} · {p.reason}</div></div>
            {p.final ? <Button size="sm" variant="outline" onClick={() => void remove(p.id)}>{t("pos.parkedRemove")}</Button> : (
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => void recheck(p.id)}>{t("pos.parkedCheck")}</Button>
                {p.status === "failed" && <Button size="sm" variant="outline" data-testid="pos-discard-failed" onClick={() => void discard(p.id)}>{t("pos.discardFailed")}</Button>}
              </div>
            )}
          </li>
        ))}
      </ul>
      {tombstones.length > 0 && <p className="text-xs text-muted-foreground" data-testid="pos-discarded-kept">{t("pos.discardedKept", { count: tombstones.length })}</p>}
    </section>
  );
}

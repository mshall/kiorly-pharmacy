import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/lib/toast";
import { fmtMoney } from "@/lib/format";
import { api } from "@/lib/api";
import { flushPosQueue, parkedPosSales, type PosOp } from "@/lib/pos-offline-core";
import { posQueue } from "@/lib/pos-offline-store";

/**
 * Offline sales the server parked or refused (KUXF-05b). They stay on this device and are shown here until a person resolves them:
 * "Check again" re-sends the same sale (same idempotency key, so it can never charge twice) once a manager has decided; a sale a manager discarded
 * can be removed from the device after a confirmation. Nothing disappears silently.
 */
export function ParkedSales({ ops, owner, onChanged }: { ops: readonly PosOp[]; owner: string; onChanged: () => void }) {
  const { t } = useTranslation(); const toast = useToast(); const confirm = useConfirm(); const qc = useQueryClient();
  const parked = parkedPosSales(ops);
  if (!parked.length) return null;
  const recheck = async (id: string) => {
    const q = posQueue();
    await q.resolve(id, "retry");
    try {
      await flushPosQueue(q, owner, (body) => api("/pos/sync", { body }));
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
    } catch { /* offline: the sale simply stays where it is */ }
    onChanged();
  };
  const remove = async (id: string) => {
    if (!(await confirm({ title: t("pos.parkedRemoveTitle"), body: t("pos.parkedRemoveBody"), confirmLabel: t("pos.parkedRemove") }))) return;
    const ok = await posQueue().resolve(id, "discard", { confirmClinical: true });
    if (ok) toast(t("pos.parkedRemoved")); onChanged();
  };
  return (
    <section role="alert" aria-label={t("pos.parkedTitle")} className="space-y-2 rounded-lg border border-[hsl(var(--danger-text)/0.3)] bg-[hsl(var(--danger-text)/0.08)] p-3 text-sm">
      <h2 className="font-semibold">{t("pos.parkedTitle", { count: parked.length })}</h2>
      <p className="text-muted-foreground">{t("pos.parkedHelp")}</p>
      <ul className="divide-y divide-border">
        {parked.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0"><div className="font-medium">{p.label} · {fmtMoney(p.total)}</div><div className="text-xs text-muted-foreground">{p.final ? t("pos.parkedDiscarded") : p.status === "failed" ? t("pos.parkedFailed") : t("pos.parkedWaitingManager")} · {p.reason}</div></div>
            {p.final ? <Button size="sm" variant="outline" onClick={() => void remove(p.id)}>{t("pos.parkedRemove")}</Button> : <Button size="sm" variant="outline" onClick={() => void recheck(p.id)}>{t("pos.parkedCheck")}</Button>}
          </li>
        ))}
      </ul>
    </section>
  );
}

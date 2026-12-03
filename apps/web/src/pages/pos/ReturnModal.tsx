import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, newKey } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { Button, ErrorNote, Field, Input, ListState, Modal, Segmented, Table, Td, cn } from "@/components/ui";
import { useConfirm } from "@/components/confirm";
import { drugName, fmtMoney } from "@/lib/format";
import { useToast } from "@/lib/toast";
import type { Sale } from "@/lib/types";
import { lineRefund, restockable } from "@/pages/pos/return-rules";

type Approval = { email: string; password: string };
interface FullSale extends Omit<Sale, "lines"> {
  customerAccountId?: string | null;
  lines: Array<Sale["lines"][number] & { drug?: { brandName: string; brandNameAr: string | null; strength: string; rxOnly?: boolean; controlledSchedule?: string; coldChain?: boolean } }>;
  returns?: Array<{ saleLineId: string | null; quantity: number }>;
}
const REASONS = ["changedMind", "wrongItem", "damaged", "other"] as const;
const REFUNDABLE = ["CASH", "CARD", "INSTAPAY", "FAWRY", "WALLET", "CUSTOMER_CREDIT"] as const;


/**
 * Return some or all items of a sale (E30: one idempotency key per attempt, so a lost answer or a double tap never refunds twice).
 * Staff who hold pos.refund_approve confirm the refund; everyone else gets a manager's approval. Lines that cannot go back to stock
 * (prescription-only, controlled, cold-chain) are shown but not selectable, with the reason.
 */
export function ReturnModal({ saleId, onClose, askApproval }: { saleId: string | null; onClose: () => void; askApproval: (message: string) => Promise<Approval | null> }) {
  const { t } = useTranslation(); const { can } = useAuth(); const qc = useQueryClient(); const toast = useToast(); const confirm = useConfirm();
  const q = useQuery({ queryKey: ["sale", saleId], queryFn: () => api<FullSale>(`/pos/sales/${saleId}`), enabled: !!saleId });
  const [qty, setQty] = useState<Record<string, string>>({}); const [reason, setReason] = useState<(typeof REASONS)[number]>("changedMind"); const [note, setNote] = useState("");
  const [method, setMethod] = useState<string>(""); const [tried, setTried] = useState(false); const [key] = useState(newKey);
  const sale = q.data;
  const rows = useMemo(() => (sale?.lines ?? []).map((l) => {
    const back = (sale?.returns ?? []).filter((r) => r.saleLineId === l.id).reduce((a, r) => a + r.quantity, 0);
    return { l, max: Math.max(0, l.quantity - back), ok: restockable(l.drug) };
  }), [sale]);
  const methods = useMemo(() => {
    const paid = new Set((sale?.payments ?? []).map((p) => p.method));
    return REFUNDABLE.filter((m) => m === "CASH" || paid.has(m)).filter((m) => m !== "CUSTOMER_CREDIT" || !!sale?.customerAccountId);
  }, [sale]);
  const chosen = method || (methods.length === 1 ? methods[0]! : (sale?.payments.find((p) => (methods as readonly string[]).includes(p.method))?.method ?? "CASH"));
  const bad = (r: (typeof rows)[number]) => { const v = (qty[r.l.id] ?? "").trim(); return v !== "" && (!/^\d+$/.test(v) || Number(v) > r.max); };
  const picked = rows.filter((r) => r.ok && !bad(r) && Number(qty[r.l.id] ?? 0) > 0);
  const refund = picked.reduce((a, r) => a + lineRefund(r.l, Number(qty[r.l.id])), 0);
  const reasonText = reason === "other" ? note.trim() : `${t(`pos.ret.reasons.${reason}`)}${note.trim() ? `: ${note.trim()}` : ""}`;
  const err = rows.some(bad) ? undefined : !picked.length ? t("pos.ret.needLine") : reasonText.length < 3 ? t("pos.ret.needReason") : undefined;
  const run = useMutation({
    mutationFn: (approval?: Approval) => api<{ refund: string }>(`/pos/sales/${saleId}/returns`, { body: { lines: picked.map((r) => ({ saleLineId: r.l.id, quantity: Number(qty[r.l.id]) })), reason: reasonText, refundMethod: chosen, approval, idempotencyKey: key } }),
    onSuccess: (r) => { toast(t("pos.ret.done", { amount: fmtMoney(r.refund) })); void qc.invalidateQueries({ queryKey: ["sales-shift"] }); void qc.invalidateQueries({ queryKey: ["sale", saleId] }); void qc.invalidateQueries({ queryKey: ["dashboard"] }); onClose(); },
  });
  const submit = async () => {
    setTried(true);
    if (err || rows.some(bad)) return;
    const amount = fmtMoney(refund);
    if (can("pos.refund_approve")) { if (await confirm({ title: t("pos.confirmRefund.title", { amount, method: t(`method.${chosen}`) }), body: t("pos.confirmRefund.body"), confirmLabel: t("pos.confirmRefund.action"), danger: false })) run.mutate(undefined); return; }
    const a = await askApproval(t("pos.refundApproval")); if (a) run.mutate(a);
  };
  const anyReturnable = rows.some((r) => r.ok && r.max > 0);
  return (
    <Modal open={!!saleId} onClose={onClose} title={sale?.receiptNo ? `${t("pos.ret.title")} · ${sale.receiptNo}` : t("pos.ret.title")} wide>
      <ListState q={q} isEmpty={false} empty={null} />
      {sale && <div className="space-y-4">
        {!anyReturnable ? <p className="rounded-lg bg-muted p-3 text-sm">{t("pos.ret.nothing")}</p> : <>
          <div className="flex justify-end"><Button size="sm" variant="outline" onClick={() => setQty(Object.fromEntries(rows.filter((r) => r.ok && r.max > 0).map((r) => [r.l.id, String(r.max)])))}>{t("pos.ret.all")}</Button></div>
          <Table dense numeric={[1, 2, 3]} head={[t("common.product"), t("pos.ret.sold"), t("pos.ret.returnable"), t("pos.ret.qty")]}>
            {rows.map((r) => <tr key={r.l.id} className={cn(!r.ok && "opacity-80")}>
              <Td><div className="font-medium">{r.l.drug ? drugName(r.l.drug) : r.l.drugId.slice(-6)} <bdi className="text-xs text-muted-foreground">{r.l.drug?.strength}</bdi></div>{!r.ok && <p className="text-xs text-muted-foreground">{t("pos.ret.notRestockable")}</p>}</Td>
              <Td className="kx-num text-end">{r.l.quantity}</Td><Td className="kx-num text-end">{r.max}</Td>
              <Td className="text-end">{r.ok && r.max > 0 ? <><Input aria-label={`${t("pos.ret.qty")}: ${r.l.drug ? drugName(r.l.drug) : ""}`} type="number" inputMode="numeric" className="ms-auto w-20 text-end" placeholder="0" aria-invalid={bad(r)} value={qty[r.l.id] ?? ""} onChange={(e) => setQty({ ...qty, [r.l.id]: e.target.value })} />{bad(r) && <p className="mt-1 text-xs text-danger">{t("pos.ret.qtyInvalid", { max: r.max })}</p>}</> : "—"}</Td></tr>)}
          </Table>
          <div className="space-y-2"><span className="block text-sm font-medium" id="ret-reason">{t("pos.ret.reason")}</span><Segmented label={t("pos.ret.reason")} value={reason} onChange={setReason} options={REASONS.map((r) => ({ id: r, label: t(`pos.ret.reasons.${r}`) }))} /></div>
          <Field label={t("pos.ret.note")} hint={reason === "other" ? t("pos.ret.noteHint") : undefined}>{(id) => <Input id={id} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
          {methods.length > 1 && <div className="space-y-2"><span className="block text-sm font-medium">{t("pos.ret.method")}</span><Segmented label={t("pos.ret.method")} value={chosen} onChange={setMethod} options={methods.map((m) => ({ id: m, label: t(`method.${m}`) }))} /></div>}
          <div className="flex items-baseline justify-between rounded-xl bg-muted p-4" aria-live="polite"><span className="text-sm font-medium">{t("pos.ret.total")}{methods.length === 1 && ` · ${t(`method.${chosen}`)}`}</span><span className="kx-num text-2xl font-bold">{fmtMoney(refund)}</span></div>
          {tried && err && <p role="alert" className="text-sm text-danger">{err}</p>}
          <ErrorNote error={run.error} />
          <Button size="lg" className="w-full" disabled={run.isPending} onClick={() => void submit()}>{t("pos.ret.submit", { amount: fmtMoney(refund) })}</Button>
        </>}
      </div>}
    </Modal>
  );
}

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { Button, ErrorNote, Field, Input, Select } from "@/components/ui";
import { fmtMoney } from "@/lib/format";

export interface PayerRow { id: string; name: string; mode: string; active: boolean; plans: Array<{ id: string; name: string; active: boolean }> }
interface QuoteR { total: string; payerShare: string; patientShare: string; eligibilityUsable: boolean; lines: Array<{ drugId: string; covered: boolean; problems: string[] }> }

/** P07 at the till: choose insurer, plan and member number; the server computes the insurer's share (the sale recomputes it). */
export function InsuranceTender({ patientId, lines, onAdd }: { patientId: string; lines: Array<{ drugId: string; quantity: number; unitPrice: string }>; onAdd: (p: { amount: string; insurance: { payerId: string; planId: string; memberRef: string } }) => void }) {
  const { t } = useTranslation();
  const payers = useQuery({ queryKey: ["insurance-payers"], queryFn: () => api<PayerRow[]>("/insurance/payers") });
  const [payerId, setPayerId] = useState(""); const [planId, setPlanId] = useState(""); const [member, setMember] = useState("");
  const [q, setQ] = useState<QuoteR | null>(null); const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const live = payers.data?.filter((p) => p.active) ?? [];
  const plans = live.find((p) => p.id === payerId)?.plans.filter((p) => p.active) ?? [];
  const calc = async () => { setBusy(true); setErr(null); setQ(null); try { setQ(await api<QuoteR>("/insurance/quote", { body: { patientId, payerId, planId, memberRef: member.trim(), lines } })); } catch (e) { setErr(e); } finally { setBusy(false); } };
  const ready = !!payerId && !!planId && member.trim().length >= 2;
  return (<div className="space-y-3 rounded-xl border border-border p-3">
    <div className="grid gap-3 sm:grid-cols-3">
      <Field label={t("wc.ins.payer")}>{(id) => <Select id={id} value={payerId} onChange={(e) => { setPayerId(e.target.value); setPlanId(""); setQ(null); }}><option value="">—</option>{live.map((p) => <option key={p.id} value={p.id}>{p.name}{p.mode === "MOCK" ? ` (${t("wc.ins.mock")})` : ""}</option>)}</Select>}</Field>
      <Field label={t("wc.ins.plan")}>{(id) => <Select id={id} value={planId} onChange={(e) => { setPlanId(e.target.value); setQ(null); }} disabled={!payerId}><option value="">—</option>{plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>}</Field>
      <Field label={t("wc.ins.member")}>{(id) => <Input id={id} dir="ltr" value={member} onChange={(e) => { setMember(e.target.value); setQ(null); }} />}</Field>
    </div>
    {!live.length && payers.isSuccess && <p className="text-sm text-muted-foreground">{t("wc.ins.noPayers")}</p>}
    <Button variant="outline" onClick={calc} disabled={!ready || busy}>{t("wc.ins.calculate")}</Button>
    <ErrorNote error={err} />
    {q && <div aria-live="polite" className="space-y-2 text-sm">
      {!q.eligibilityUsable && <p className="text-[hsl(var(--danger-text))]">{t("wc.ins.notEligible")}</p>}
      <p>{t("wc.ins.split", { payer: fmtMoney(q.payerShare), patient: fmtMoney(q.patientShare) })}</p>
      {q.lines.some((l) => l.problems.length) && <ul className="list-disc ps-5 text-xs text-muted-foreground">{[...new Set(q.lines.flatMap((l) => l.problems))].map((p) => <li key={p}>{t(`wc.ins.problem.${p}`)}</li>)}</ul>}
      <Button disabled={Number(q.payerShare) <= 0} onClick={() => onAdd({ amount: q.payerShare, insurance: { payerId, planId, memberRef: member.trim() } })}>{t("wc.ins.addShare", { amount: fmtMoney(q.payerShare) })}</Button>
    </div>}
  </div>);
}

import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScanLine, ShieldAlert } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useAction } from "@/lib/hooks";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, ListState, Modal, PageHeader, SearchInput, Segmented, Table, Td, Toolbar, type Tone } from "@/components/ui";
import { fmtDate, fmtDateTime } from "@/lib/format";

interface Pack { id: string; gtin: string; serial: string; lot: string; expiry: string; state: string; verification: string; verifiedVia: string; receivedAt: string; dispensedAt: string | null; drug: { brandName: string; brandNameAr: string | null; strength: string } | null }
const STATE_TONE: Record<string, Tone> = { IN_STOCK: "good", RECEIVED: "neutral", DISPENSED: "info", RETURNED: "warn", QUARANTINED: "warn", DESTROYED: "bad" };
const VER_TONE: Record<string, Tone> = { NOT_CHECKED: "neutral", VERIFIED_MOCK: "info", VERIFIED: "good", FAILED: "bad" };
type Mode = "receive" | "dispense";
type Act = "return" | "restock" | "quarantine" | "destroy";
const ACTIONS: Record<string, Act[]> = { IN_STOCK: ["quarantine", "destroy"], DISPENSED: ["return"], RETURNED: ["restock", "quarantine", "destroy"], QUARANTINED: ["restock", "destroy"] };

/** P01 track and trace: scan GS1 DataMatrix packs in at receipt and out at dispensing; the list shows every pack's state. */
export function Serials() {
  const { t, i18n } = useTranslation(); const { can } = useAuth();
  const [mode, setMode] = useState<Mode>(can("inventory.receive") ? "receive" : "dispense");
  const [scan, setScan] = useState(""); const [state, setState] = useState(""); const [q, setQ] = useState("");
  const [last, setLast] = useState<{ ok: boolean; text: string; pack?: Pack } | null>(null);
  const [act, setAct] = useState<{ pack: Pack; action: Act } | null>(null); const [reason, setReason] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const list = useQuery({ queryKey: ["serials", state, q], queryFn: () => api<{ items: Pack[]; counts: Record<string, number>; adapter: string }>("/serials", { query: { state: state || undefined, q: q || undefined } }) });
  const submit = useAction((code: string) => api<{ pack: Pack }>(`/serials/${mode}`, { method: "POST", body: { scan: code } }), ["serials"], {
    silent: true, onDone: (r) => { setLast({ ok: true, text: t(mode === "receive" ? "wc.ser.received" : "wc.ser.dispensed"), pack: r.pack }); setScan(""); input.current?.focus(); },
  });
  const move = useAction(() => api(`/serials/${act!.pack.id}/${act!.action}`, { method: "POST", body: { reason } }), ["serials"], { onDone: () => { setAct(null); setReason(""); } });
  const name = (p: Pack) => p.drug ? `${(i18n.language === "ar" && p.drug.brandNameAr) || p.drug.brandName} ${p.drug.strength}` : t("wc.ser.unknownDrug");
  const onScan = (e: React.FormEvent) => { e.preventDefault(); const code = scan.trim(); if (code.length < 4) return; setLast(null); submit.mutate(code, { onError: () => { setLast({ ok: false, text: "" }); input.current?.select(); } }); };
  const counts = list.data?.counts ?? {};
  return (<>
    <PageHeader title={t("wc.ser.title")} subtitle={t("wc.ser.subtitle")} />
    <Card className="mb-4">
      <form onSubmit={onScan} className="space-y-3">
        <Segmented label={t("wc.ser.mode")} value={mode} onChange={(m) => { setMode(m); setLast(null); input.current?.focus(); }} options={[...(can("inventory.receive") ? [{ id: "receive" as const, label: t("wc.ser.modeReceive") }] : []), ...(can("dispense.create") ? [{ id: "dispense" as const, label: t("wc.ser.modeDispense") }] : [])]} />
        <Field label={t("wc.ser.scanLabel")} hint={t("wc.ser.scanHint")}>{(id) => <div className="flex gap-2"><Input id={id} ref={input} dir="ltr" autoComplete="off" spellCheck={false} value={scan} onChange={(e) => setScan(e.target.value)} className="font-mono" /><Button type="submit" disabled={submit.isPending || scan.trim().length < 4}><ScanLine aria-hidden className="size-4" />{t("wc.ser.record")}</Button></div>}</Field>
      </form>
      <div aria-live="polite" className="mt-3">
        {submit.error ? <ErrorNote error={submit.error} /> : null}
        {last?.ok && last.pack && <p className="rounded-lg border border-[hsl(var(--success,142_60%_35%)/0.3)] bg-[hsl(var(--success,142_60%_35%)/0.08)] p-3 text-sm"><b>{last.text}</b> {name(last.pack)} · <span dir="ltr">{last.pack.serial}</span> · <Badge tone={STATE_TONE[last.pack.state]}>{t(`wc.ser.state.${last.pack.state}`)}</Badge> <Badge tone={VER_TONE[last.pack.verification]}>{t(`wc.ser.ver.${last.pack.verification}`)}</Badge></p>}
      </div>
      {list.data?.adapter === "none" && <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground"><ShieldAlert aria-hidden className="size-4" />{t("wc.ser.noNational")}</p>}
    </Card>
    <Toolbar>
      <Segmented label={t("wc.ser.filter")} value={state} onChange={setState} options={[{ id: "", label: t("common.all") }, ...["IN_STOCK", "DISPENSED", "RETURNED", "QUARANTINED", "DESTROYED"].map((s) => ({ id: s, label: t(`wc.ser.state.${s}`), count: counts[s] ?? 0 }))]} />
      <SearchInput label={t("wc.ser.search")} value={q} onChange={(e) => setQ(e.target.value)} />
    </Toolbar>
    <Card className="mt-3 p-0">
      <ListState q={list} isEmpty={!list.data?.items.length} empty={<Empty hint={t("wc.ser.emptyHint")}>{t("wc.ser.empty")}</Empty>} />
      {!!list.data?.items.length && <Table dense hideOnPhone={[2, 3, 5]} head={[t("wc.ser.medicine"), t("wc.ser.serial"), t("wc.ser.lot"), t("wc.ser.expiry"), t("wc.ser.stateCol"), t("wc.ser.verification"), ""]}>
        {list.data.items.map((p) => <tr key={p.id}>
          <Td dir="auto">{name(p)}<div className="text-xs text-muted-foreground" dir="ltr">{p.gtin}</div></Td>
          <Td dir="ltr" className="font-mono text-xs">{p.serial}</Td><Td dir="ltr">{p.lot}</Td><Td>{fmtDate(p.expiry)}</Td>
          <Td><Badge tone={STATE_TONE[p.state]}>{t(`wc.ser.state.${p.state}`)}</Badge>{p.dispensedAt && <div className="text-xs text-muted-foreground">{fmtDateTime(p.dispensedAt)}</div>}</Td>
          <Td><Badge tone={VER_TONE[p.verification]}>{t(`wc.ser.ver.${p.verification}`)}</Badge></Td>
          <Td><div className="flex flex-wrap gap-1">{(ACTIONS[p.state] ?? []).filter((a) => can(a === "return" ? "pos.refund_approve" : "inventory.quarantine")).map((a) => <Button key={a} size="sm" variant="outline" onClick={() => setAct({ pack: p, action: a })}>{t(`wc.ser.act.${a}`)}</Button>)}</div></Td>
        </tr>)}
      </Table>}
    </Card>
    <Modal open={!!act} onClose={() => setAct(null)} title={act ? t(`wc.ser.act.${act.action}`) : ""}>
      {act && <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (reason.trim().length >= 3) move.mutate(); }}>
        <p className="text-sm">{name(act.pack)} · <span dir="ltr">{act.pack.serial}</span></p>
        <Field label={t("wc.ser.reason")} error={reason && reason.trim().length < 3 ? t("wc.common.min3") : undefined}>{(id) => <Input id={id} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={300} />}</Field>
        <ErrorNote error={move.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setAct(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={move.isPending || reason.trim().length < 3}>{t("common.confirm")}</Button></div>
      </form>}
    </Modal>
  </>);
}

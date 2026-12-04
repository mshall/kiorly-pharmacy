import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, ListState, PageHeader, type Tone } from "@/components/ui";
import { drugName, fmtDateTime, fmtMoney } from "@/lib/format";

const TONE: Record<string, Tone> = { NEW: "info", READY: "good", COLLECTED: "neutral", CANCELLED: "neutral" };
const NEXT: Record<string, string> = { NEW: "READY", READY: "COLLECTED" };

/** P06 staff queue of click-and-collect orders (launch-locked OFF until NH-PH-004). */
export function StorefrontOrders() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["storefront"], queryFn: () => api<Array<{ id: string; number: string; customerName: string; phone: string; total: string; status: string; createdAt: string; lines: Array<{ drugId: string; quantity: number }> }>>("/storefront/orders"), refetchInterval: 60_000 });
  const move = useAction((v: { id: string; to: string }) => api(`/storefront/orders/${v.id}/move`, { body: { to: v.to } }), ["storefront"], { silent: true });
  return (<><PageHeader title={t("wc.shop.title")} subtitle={t("wc.shop.subtitle")} />
    <ListState q={q} isEmpty={!q.data?.length} empty={<Card><Empty>{t("wc.shop.none")}</Empty></Card>} />
    <ul className="space-y-2">{q.data?.map((o) => <li key={o.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3 text-sm"><span className="flex-1"><b dir="ltr">{o.number}</b> · <span dir="auto">{o.customerName}</span> · <span dir="ltr">{o.phone}</span> · {t("wc.shop.items", { n: o.lines.length })} · {fmtMoney(o.total)} · {fmtDateTime(o.createdAt)}</span><Badge tone={TONE[o.status]}>{t(`wc.shop.st.${o.status}`)}</Badge>{NEXT[o.status] && <Button size="sm" onClick={() => move.mutate({ id: o.id, to: NEXT[o.status]! })}>{t(`wc.shop.to.${NEXT[o.status]}`)}</Button>}<Button size="sm" variant="ghost" onClick={() => move.mutate({ id: o.id, to: "CANCELLED" })}>{t("common.cancel")}</Button></li>)}</ul></>);
}

/** P06 public shop page for one branch: OTC items, order for collection, pay at the counter. */
export function Shop() {
  const { branchId = "" } = useParams(); const { t } = useTranslation();
  const [term, setTerm] = useState(""); const [cart, setCart] = useState<Record<string, number>>({}); const [name, setName] = useState(""); const [phone, setPhone] = useState("");
  const [done, setDone] = useState<{ number: string; total: string } | null>(null); const [err, setErr] = useState<unknown>(null);
  const q = useQuery({ queryKey: ["shop", branchId, term], queryFn: async () => { const r = await fetch(`/api/v1/public/storefront/${encodeURIComponent(branchId)}?q=${encodeURIComponent(term)}`); const b = await r.json(); if (!r.ok) throw new Error(b.message); return b as { pharmacy: string; branch: { name: string; address: string | null; phone: string | null }; items: Array<{ id: string; brandName: string; brandNameAr: string | null; strength: string; price: string }> }; }, retry: false });
  const lines = Object.entries(cart).filter(([, n]) => n > 0).map(([drugId, quantity]) => ({ drugId, quantity }));
  const total = lines.reduce((a, l) => a + Number(q.data?.items.find((i) => i.id === l.drugId)?.price ?? 0) * l.quantity, 0);
  const ok = lines.length > 0 && name.trim().length >= 2 && /^\+?[0-9 ]{7,20}$/.test(phone.trim());
  const send = async () => { setErr(null); const r = await fetch(`/api/v1/public/storefront/${encodeURIComponent(branchId)}/orders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ customerName: name, phone, lines }) }); const b = await r.json(); if (r.ok) setDone(b); else setErr(new Error(b.message)); };
  return (<main className="mx-auto max-w-2xl p-4">
    {q.isError ? <Card><p className="text-center">{t("wc.shop.closed")}</p></Card> : done ? <Card><p className="text-center text-lg font-semibold">{t("wc.shop.thanks", { number: done.number, total: fmtMoney(done.total) })}</p></Card> : q.data && <>
      <h1 className="mb-1 text-2xl font-bold">{q.data.pharmacy}</h1><p className="mb-4 text-sm text-muted-foreground">{q.data.branch.name}{q.data.branch.address ? ` · ${q.data.branch.address}` : ""}</p>
      <p className="mb-3 rounded-lg bg-muted p-3 text-sm">{t("wc.shop.notice")}</p>
      <Field label={t("wc.shop.search")}>{(id) => <Input id={id} value={term} onChange={(e) => setTerm(e.target.value)} />}</Field>
      <ul className="my-3 divide-y divide-border rounded-xl border border-border">{q.data.items.map((i) => <li key={i.id} className="flex items-center gap-2 p-3 text-sm"><span className="flex-1" dir="auto">{drugName(i)} {i.strength}</span><span className="tabular-nums">{fmtMoney(i.price)}</span><Button size="sm" variant="outline" aria-label={t("wc.shop.less")} onClick={() => setCart((c) => ({ ...c, [i.id]: Math.max((c[i.id] ?? 0) - 1, 0) }))}>−</Button><span className="w-6 text-center tabular-nums">{cart[i.id] ?? 0}</span><Button size="sm" variant="outline" aria-label={t("wc.shop.more")} onClick={() => setCart((c) => ({ ...c, [i.id]: Math.min((c[i.id] ?? 0) + 1, 10) }))}>+</Button></li>)}{!q.data.items.length && <li className="p-3"><Empty>{t("wc.shop.empty")}</Empty></li>}</ul>
      <Card title={t("wc.shop.yourOrder", { total: fmtMoney(total) })}><form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (ok) void send(); }}>
        <Field label={t("wc.shop.name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />}</Field>
        <Field label={t("wc.shop.phone")}>{(id) => <Input id={id} dir="ltr" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />}</Field>
        <div className="sm:col-span-2"><ErrorNote error={err} /><Button type="submit" size="lg" className="w-full" disabled={!ok}>{t("wc.shop.place")}</Button></div>
      </form></Card></>}
  </main>);
}

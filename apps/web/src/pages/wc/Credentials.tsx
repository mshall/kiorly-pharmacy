import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BadgeCheck, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useAction, useForm } from "@/lib/hooks";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, ListState, Modal, PageHeader, Select, Segmented, type Tone } from "@/components/ui";
import { fmtDate } from "@/lib/format";

interface Cred { id: string; kind: string; issuer: string; number: string; status: string; effectiveStatus: string; expiresOn: string | null; verifiedBy: string | null }
interface Staff { id: string; displayName: string; role: string; signoff: { allowed: boolean; reasons: string[]; expiresOn: string | null } | null; credentials: Cred[] }
const TONE: Record<string, Tone> = { VERIFIED: "good", UNVERIFIED: "warn", EXPIRED: "bad", SUSPENDED: "bad", REVOKED: "bad" };
const KINDS = ["PROFESSIONAL_LICENCE", "SYNDICATE_REGISTRATION", "SPECIALTY_CERTIFICATE", "CPR_BLS", "OTHER"];

/** S12: staff licences and certificates; pharmacist sign-off needs a verified, in-date licence (WARN or ENFORCE per pharmacy). */
export function Credentials() {
  const { t } = useTranslation(); const { me, flag } = useAuth();
  const q = useQuery({ queryKey: ["credentials"], queryFn: () => api<{ enforcement: "WARN" | "ENFORCE"; staff: Staff[] }>("/credentials") });
  const [add, setAdd] = useState<Staff | null>(null);
  const [f, , bind, reset] = useForm({ kind: "PROFESSIONAL_LICENCE", issuer: "", number: "", issuedOn: "", expiresOn: "" });
  const create = useAction(() => api("/credentials", { body: { staffId: add!.id, kind: f.kind, issuer: f.issuer, number: f.number, issuedOn: f.issuedOn || undefined, expiresOn: f.expiresOn || undefined } }), ["credentials"], { onDone: () => { setAdd(null); reset(); } });
  const verify = useAction((id: string) => api(`/credentials/${id}/verify`, { method: "POST" }), ["credentials"]);
  const mode = useAction((m: string) => api("/settings", { method: "PATCH", body: { credentialEnforcement: m } }), ["credentials"]);
  const scan = useAction(() => api<{ raised: number }>("/credentials/scan", { method: "POST" }), ["alerts"], { ok: t("wc.crd.scanned") });
  const datesOk = !f.issuedOn || !f.expiresOn || f.issuedOn <= f.expiresOn;
  return (<>
    <PageHeader title={t("wc.crd.title")} subtitle={t("wc.crd.subtitle")} actions={flag("pharmacy.credential_alerts") ? <Button variant="outline" onClick={() => scan.mutate()} disabled={scan.isPending}>{t("wc.crd.scan")}</Button> : undefined} />
    {q.data && <Card className="mb-4"><div className="flex flex-wrap items-center gap-3"><Segmented label={t("wc.crd.mode")} value={q.data.enforcement} onChange={(m) => mode.mutate(m)} options={[{ id: "WARN", label: t("wc.crd.warn") }, { id: "ENFORCE", label: t("wc.crd.enforce") }]} /><p className="text-sm text-muted-foreground">{t(q.data.enforcement === "ENFORCE" ? "wc.crd.enforceHint" : "wc.crd.warnHint")}</p></div></Card>}
    <ListState q={q} isEmpty={!q.data?.staff.length} empty={<Card><Empty>{t("wc.crd.noStaff")}</Empty></Card>} />
    <div className="grid gap-3 lg:grid-cols-2">{q.data?.staff.map((s) => <Card key={s.id} title={<span className="flex flex-wrap items-center gap-2">{s.displayName}<Badge tone="neutral">{t(`roles.${s.role}`)}</Badge>{s.signoff && <Badge tone={s.signoff.allowed ? "good" : "bad"}>{t(s.signoff.allowed ? "wc.crd.canSign" : "wc.crd.cannotSign")}</Badge>}</span>} actions={<Button size="sm" variant="outline" onClick={() => setAdd(s)}><Plus aria-hidden className="size-4" />{t("wc.crd.add")}</Button>}>
      {!s.credentials.length ? <p className="text-sm text-muted-foreground">{t("wc.crd.none")}</p> : <ul className="space-y-2 text-sm">{s.credentials.map((c) => <li key={c.id} className="flex flex-wrap items-center gap-2"><span className="flex-1">{t(`wc.crd.kind.${c.kind}`)} · <span dir="ltr">{c.number}</span> · {c.issuer}{c.expiresOn && <> · {t("wc.crd.expires", { date: fmtDate(c.expiresOn) })}</>}</span><Badge tone={TONE[c.effectiveStatus]}>{t(`wc.crd.st.${c.effectiveStatus}`)}</Badge>{c.effectiveStatus === "UNVERIFIED" && s.id !== me?.user.id && <Button size="sm" onClick={() => verify.mutate(c.id)}><BadgeCheck aria-hidden className="size-4" />{t("wc.crd.verify")}</Button>}</li>)}</ul>}
    </Card>)}</div>
    <Modal open={!!add} onClose={() => setAdd(null)} title={`${t("wc.crd.add")} · ${add?.displayName ?? ""}`}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (f.issuer.trim().length >= 2 && f.number.trim().length >= 2 && datesOk) create.mutate(); }}>
        <Field label={t("wc.crd.kindLabel")}>{(id) => <Select id={id} {...bind("kind")}>{KINDS.map((k) => <option key={k} value={k}>{t(`wc.crd.kind.${k}`)}</option>)}</Select>}</Field>
        <Field label={t("wc.crd.issuer")} hint={t("wc.crd.issuerHint")}>{(id) => <Input id={id} {...bind("issuer")} required />}</Field>
        <Field label={t("wc.crd.number")}>{(id) => <Input id={id} dir="ltr" {...bind("number")} required />}</Field>
        <Field label={t("wc.crd.issuedOn")}>{(id) => <Input id={id} type="date" {...bind("issuedOn")} />}</Field>
        <Field label={t("wc.crd.expiresOn")} error={datesOk ? undefined : t("wc.crd.datesBad")}>{(id) => <Input id={id} type="date" {...bind("expiresOn")} />}</Field>
        <ErrorNote error={create.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setAdd(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={create.isPending}>{t("common.save")}</Button></div>
      </form>
    </Modal>
  </>);
}

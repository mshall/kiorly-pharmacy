import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, ListState, Modal, PageHeader, Select, Tabs, Textarea, type Tone } from "@/components/ui";
import { CustomerPicker } from "@/components/pickers";
import type { Customer } from "@/lib/types";
import { fmtDateTime } from "@/lib/format";

type L = { en: string; ar: string };
interface FormField { id: string; kind: string; label: L; required?: boolean; options?: Array<{ value: string; en: string; ar: string }> }
interface Template { id: string; templateRef: string; version: number; kind: string; title: L; fields: FormField[]; requiresSignature: boolean; status: string; legalReviewRef: string | null; publishedAt: string | null }
interface Submission { id: string; templateRef: string; templateVersion: number; patientId: string; patientName: string | null; channel: string; answers: Record<string, unknown>; submittedAt: string; reviewedAt: string | null; signature: { signerName: string } | null; changed: Array<{ field: string; before: unknown; after: unknown }> }
const ST_TONE: Record<string, Tone> = { DRAFT: "neutral", PUBLISHED: "good", RETIRED: "warn" };
const KINDS = ["TEXT", "LONG_TEXT", "NUMBER", "DATE", "YES_NO", "SINGLE_CHOICE", "MULTI_CHOICE", "SECTION"];
const loc = (l: L, lang: string) => (lang === "ar" ? l.ar : l.en);

/** S03 digital forms (KVF forms): the pharmacy's own intake, consent and questionnaire forms, filled by staff or by the customer on the counter tablet. */
export function Forms() {
  const { t } = useTranslation();
  const [tab, setTab] = useState("fill");
  return (<>
    <PageHeader title={t("wc.frm.title")} subtitle={t("wc.frm.subtitle")} />
    <Tabs value={tab} onChange={setTab} tabs={[{ id: "fill", label: t("wc.frm.tabFill") }, { id: "review", label: t("wc.frm.tabReview") }, { id: "templates", label: t("wc.frm.tabTemplates") }]} />
    <div className="mt-3">{tab === "fill" ? <Fill /> : tab === "review" ? <Review /> : <Templates />}</div>
  </>);
}

function Fill() {
  const { t, i18n } = useTranslation();
  const forms = useQuery({ queryKey: ["form-templates", "PUBLISHED"], queryFn: () => api<Template[]>("/forms/templates", { query: { status: "PUBLISHED" } }) });
  const [cust, setCust] = useState<Customer | null>(null); const [formId, setFormId] = useState(""); const [kiosk, setKiosk] = useState(false);
  const form = forms.data?.find((f) => f.id === formId);
  return (<div className="space-y-3">
    <Card><div className="grid gap-3 sm:grid-cols-2">
      <CustomerPicker value={cust} onChange={setCust} />
      <Field label={t("wc.frm.form")}>{(id) => <Select id={id} value={formId} onChange={(e) => setFormId(e.target.value)}><option value="">—</option>{forms.data?.map((f) => <option key={f.id} value={f.id}>{loc(f.title, i18n.language)} (v{f.version})</option>)}</Select>}</Field>
    </div>
      <ListState q={forms} isEmpty={!forms.data?.length} empty={<p className="mt-2 text-sm text-muted-foreground">{t("wc.frm.noPublished")}</p>} />
      {cust && form && <div className="mt-3 flex gap-2"><Button onClick={() => setKiosk(true)}>{t("wc.frm.handTablet")}</Button></div>}
    </Card>
    {cust && form && !kiosk && <FillForm form={form} patientId={cust.id} channel="STAFF" onDone={() => setFormId("")} />}
    {cust && form && kiosk && <div className="fixed inset-0 z-50 overflow-y-auto bg-background p-4 sm:p-8" role="dialog" aria-modal="true" aria-label={loc(form.title, i18n.language)}><div className="mx-auto max-w-2xl"><FillForm form={form} patientId={cust.id} channel="KIOSK" onDone={() => { setKiosk(false); setFormId(""); }} onCancel={() => setKiosk(false)} large /></div></div>}
  </div>);
}

function FillForm({ form, patientId, channel, onDone, onCancel, large }: { form: Template; patientId: string; channel: "STAFF" | "KIOSK"; onDone: () => void; onCancel?: () => void; large?: boolean }) {
  const { t, i18n } = useTranslation();
  const [a, setA] = useState<Record<string, unknown>>({}); const [signer, setSigner] = useState(""); const [minor, setMinor] = useState(false); const [guardian, setGuardian] = useState("");
  const pad = useRef<HTMLCanvasElement>(null); const [drawn, setDrawn] = useState(false);
  const submit = useAction(() => api("/forms/submissions", { body: { templateId: form.id, patientId, channel, answers: Object.fromEntries(Object.entries(a).filter(([, v]) => v !== "" && v !== undefined)), patientIsMinor: minor || undefined, ...(form.requiresSignature ? { signature: { by: minor ? "GUARDIAN" : "PATIENT", signerName: signer, guardianRef: minor ? guardian || undefined : undefined, data: drawn ? pad.current!.toDataURL("image/png") : `typed:${signer}` } } : {}) } }), ["form-submissions"], { ok: t("wc.frm.thanks"), onDone });
  const draw = (e: React.PointerEvent<HTMLCanvasElement>) => { if (e.buttons !== 1) return; const c = pad.current!; const r = c.getBoundingClientRect(); const x = c.getContext("2d")!; x.fillStyle = getComputedStyle(c).color; x.beginPath(); x.arc(((e.clientX - r.left) * c.width) / r.width, ((e.clientY - r.top) * c.height) / r.height, 2, 0, Math.PI * 2); x.fill(); setDrawn(true); };
  const missing = form.fields.filter((f) => f.required && !["SECTION", "SIGNATURE"].includes(f.kind) && (a[f.id] === undefined || a[f.id] === "" || (Array.isArray(a[f.id]) && !(a[f.id] as unknown[]).length)));
  const sigOk = !form.requiresSignature || (signer.trim().length >= 2 && (!minor || guardian.trim().length >= 2));
  const txt = large ? "text-lg" : "";
  return (<Card title={loc(form.title, i18n.language)}>
    <form className={`space-y-4 ${txt}`} onSubmit={(e) => { e.preventDefault(); if (!missing.length && sigOk) submit.mutate(); }}>
      {form.fields.map((f) => { const label = `${loc(f.label, i18n.language)}${f.required ? " *" : ""}`; const set = (v: unknown) => setA((x) => ({ ...x, [f.id]: v }));
        if (f.kind === "SECTION") return <h3 key={f.id} className="pt-2 font-semibold">{loc(f.label, i18n.language)}</h3>;
        if (f.kind === "SIGNATURE") return null;
        if (f.kind === "YES_NO") return <fieldset key={f.id}><legend className="mb-1 font-medium">{label}</legend><div className="flex gap-2">{[true, false].map((v) => <label key={String(v)} className="flex min-h-11 items-center gap-2 rounded-lg border border-border px-4"><input type="radio" name={f.id} checked={a[f.id] === v} onChange={() => set(v)} />{t(v ? "wc.common.yes" : "wc.common.no")}</label>)}</div></fieldset>;
        if (f.kind === "SINGLE_CHOICE" || f.kind === "MULTI_CHOICE") return <fieldset key={f.id}><legend className="mb-1 font-medium">{label}</legend><div className="flex flex-wrap gap-2">{f.options?.map((o) => { const multi = f.kind === "MULTI_CHOICE"; const cur = (a[f.id] as string[] | string | undefined); const on = multi ? (cur as string[] | undefined)?.includes(o.value) : cur === o.value; return <label key={o.value} className="flex min-h-11 items-center gap-2 rounded-lg border border-border px-4"><input type={multi ? "checkbox" : "radio"} name={f.id} checked={!!on} onChange={(e) => set(multi ? (e.target.checked ? [...((cur as string[]) ?? []), o.value] : ((cur as string[]) ?? []).filter((x) => x !== o.value)) : o.value)} />{i18n.language === "ar" ? o.ar : o.en}</label>; })}</div></fieldset>;
        return <Field key={f.id} label={label}>{(id) => f.kind === "LONG_TEXT" ? <Textarea id={id} value={String(a[f.id] ?? "")} onChange={(e) => set(e.target.value)} /> : <Input id={id} type={f.kind === "DATE" ? "date" : f.kind === "NUMBER" ? "number" : "text"} value={String(a[f.id] ?? "")} onChange={(e) => set(f.kind === "NUMBER" ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value)} />}</Field>; })}
      {form.requiresSignature && <fieldset className="space-y-2 rounded-xl border border-border p-3"><legend className="px-1 font-medium">{t("wc.frm.signature")}</legend>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={minor} onChange={(e) => setMinor(e.target.checked)} />{t("wc.frm.minor")}</label>
        <Field label={minor ? t("wc.frm.guardianName") : t("wc.frm.signerName")}>{(id) => <Input id={id} value={signer} onChange={(e) => setSigner(e.target.value)} />}</Field>
        {minor && <Field label={t("wc.frm.guardianRef")} hint={t("wc.frm.guardianRefHint")}>{(id) => <Input id={id} value={guardian} onChange={(e) => setGuardian(e.target.value)} />}</Field>}
        <p className="text-sm text-muted-foreground">{t("wc.frm.signHere")}</p>
        <canvas ref={pad} width={600} height={160} onPointerMove={draw} onPointerDown={draw} className="h-40 w-full touch-none rounded-lg border border-input bg-card text-foreground" aria-label={t("wc.frm.signHere")} />
        <Button type="button" size="sm" variant="ghost" onClick={() => { pad.current!.getContext("2d")!.clearRect(0, 0, 600, 160); setDrawn(false); }}>{t("wc.frm.clear")}</Button>
      </fieldset>}
      {missing.length > 0 && <p className="text-sm text-muted-foreground">{t("wc.frm.missing", { n: missing.length })}</p>}
      <ErrorNote error={submit.error} />
      <div className="flex justify-end gap-2">{onCancel && <Button type="button" variant="ghost" onClick={onCancel}>{t("common.cancel")}</Button>}<Button type="submit" size={large ? "lg" : undefined} disabled={!!missing.length || !sigOk || submit.isPending}>{t("wc.frm.submit")}</Button></div>
    </form>
  </Card>);
}

function Review() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["form-submissions", "unreviewed"], queryFn: () => api<Submission[]>("/forms/submissions", { query: { unreviewed: "true" } }) });
  const review = useAction((id: string) => api(`/forms/submissions/${id}/review`, { method: "POST" }), ["form-submissions"], { silent: true });
  const show = (v: unknown) => (v === undefined || v === null ? "—" : Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? t(v ? "wc.common.yes" : "wc.common.no") : String(v));
  return (<><ListState q={q} isEmpty={!q.data?.length} empty={<Card><Empty>{t("wc.frm.nothingToReview")}</Empty></Card>} />
    <ul className="space-y-3">{q.data?.map((s) => <li key={s.id}><Card title={<span>{s.patientName ?? "—"} · <span dir="ltr">{s.templateRef}</span> v{s.templateVersion}</span>} actions={<Button size="sm" onClick={() => review.mutate(s.id)}>{t("wc.frm.markReviewed")}</Button>}>
      <p className="text-xs text-muted-foreground">{fmtDateTime(s.submittedAt)} · {t(`wc.frm.channel.${s.channel}`)}{s.signature ? ` · ${t("wc.frm.signedBy", { name: s.signature.signerName })}` : ""}</p>
      {s.changed.length ? <ul className="mt-2 space-y-1 text-sm">{s.changed.map((c) => <li key={c.field} className="rounded-md bg-[hsl(var(--warning)/0.12)] px-2 py-1"><b dir="ltr">{c.field}</b>: {show(c.before)} → {show(c.after)}</li>)}</ul> : <p className="mt-2 text-sm">{t("wc.frm.noChanges")}</p>}
    </Card></li>)}</ul></>);
}

function Templates() {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ["form-templates"], queryFn: () => api<Template[]>("/forms/templates") });
  const [edit, setEdit] = useState(false); const [pub, setPub] = useState<Template | null>(null); const [ref, setRef] = useState("");
  const publish = useAction(() => api(`/forms/templates/${pub!.id}/publish`, { body: { legalReviewRef: ref || undefined } }), ["form-templates"], { onDone: () => { setPub(null); setRef(""); } });
  const retire = useAction((id: string) => api(`/forms/templates/${id}/retire`, { method: "POST" }), ["form-templates"]);
  return (<>
    <div className="mb-3 flex justify-end"><Button onClick={() => setEdit(true)}><Plus aria-hidden className="size-4" />{t("wc.frm.new")}</Button></div>
    <p className="mb-3 text-sm text-muted-foreground">{t("wc.frm.wordingNote")}</p>
    <ListState q={q} isEmpty={!q.data?.length} empty={<Card><Empty>{t("wc.frm.noForms")}</Empty></Card>} />
    <ul className="space-y-2">{q.data?.map((f) => <li key={f.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3 text-sm"><span className="flex-1"><b>{loc(f.title, i18n.language)}</b> <span className="text-muted-foreground" dir="ltr">{f.templateRef} v{f.version}</span> <Badge tone={ST_TONE[f.status]}>{t(`wc.frm.st.${f.status}`)}</Badge> <Badge tone="neutral">{t(`wc.frm.kind.${f.kind}`)}</Badge>{f.requiresSignature && <Badge tone="info">{t("wc.frm.signed")}</Badge>}</span>
      {f.status === "DRAFT" && <Button size="sm" onClick={() => setPub(f)}>{t("wc.frm.publish")}</Button>}{f.status === "PUBLISHED" && <Button size="sm" variant="outline" onClick={() => retire.mutate(f.id)}>{t("wc.frm.retire")}</Button>}</li>)}</ul>
    {edit && <Builder onClose={() => setEdit(false)} />}
    <Modal open={!!pub} onClose={() => setPub(null)} title={t("wc.frm.publish")}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); publish.mutate(); }}>
        {pub?.requiresSignature && <Field label={t("wc.frm.legalRef")} hint={t("wc.frm.legalRefHint")}>{(id) => <Input id={id} value={ref} onChange={(e) => setRef(e.target.value)} required />}</Field>}
        <p className="text-sm">{t("wc.frm.publishNote")}</p>
        <ErrorNote error={publish.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setPub(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={publish.isPending || (!!pub?.requiresSignature && ref.trim().length < 2)}>{t("wc.frm.publish")}</Button></div>
      </form>
    </Modal>
  </>);
}

function Builder({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [ref, setRef] = useState(""); const [kind, setKind] = useState("QUESTIONNAIRE"); const [title, setTitle] = useState<L>({ en: "", ar: "" }); const [sign, setSign] = useState(false);
  const [fields, setFields] = useState<Array<FormField & { opts: string }>>([{ id: "q1", kind: "YES_NO", label: { en: "", ar: "" }, required: true, opts: "" }]);
  const upd = (i: number, p: Partial<FormField & { opts: string }>) => setFields((fs) => fs.map((f, k) => (k === i ? { ...f, ...p } : f)));
  const body = () => ({ templateRef: ref, kind, title, requiresSignature: kind === "CONSENT" || sign, fields: fields.map(({ opts, ...f }) => ({ ...f, ...(f.kind.endsWith("CHOICE") ? { options: opts.split("\n").map((l) => l.split("|").map((x) => x.trim())).filter((p) => p[0]).map(([value, en, ar]) => ({ value: value!, en: en || value!, ar: ar || en || value! })) } : {}) })) });
  const create = useAction(() => api("/forms/templates", { body: body() }), ["form-templates"], { onDone: onClose });
  const refOk = /^[a-z0-9_-]{2,40}$/.test(ref);
  return (<Modal open onClose={onClose} title={t("wc.frm.new")} wide>
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (refOk) create.mutate(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("wc.frm.ref")} hint={t("wc.frm.refHint")} error={ref && !refOk ? t("wc.frm.refHint") : undefined}>{(id) => <Input id={id} dir="ltr" value={ref} onChange={(e) => setRef(e.target.value)} />}</Field>
        <Field label={t("wc.frm.kindLabel")}>{(id) => <Select id={id} value={kind} onChange={(e) => setKind(e.target.value)}>{["INTAKE", "CONSENT", "QUESTIONNAIRE", "MEDICAL_HISTORY"].map((k) => <option key={k} value={k}>{t(`wc.frm.kind.${k}`)}</option>)}</Select>}</Field>
        <Field label={t("wc.frm.titleEn")}>{(id) => <Input id={id} dir="ltr" value={title.en} onChange={(e) => setTitle({ ...title, en: e.target.value })} />}</Field>
        <Field label={t("wc.frm.titleAr")}>{(id) => <Input id={id} dir="rtl" value={title.ar} onChange={(e) => setTitle({ ...title, ar: e.target.value })} />}</Field>
      </div>
      {kind !== "CONSENT" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sign} onChange={(e) => setSign(e.target.checked)} />{t("wc.frm.needsSignature")}</label>}
      <ol className="space-y-2">{fields.map((f, i) => <li key={i} className="grid gap-2 rounded-lg border border-border p-2 sm:grid-cols-6">
        <Input aria-label={t("wc.frm.fieldId")} dir="ltr" value={f.id} onChange={(e) => upd(i, { id: e.target.value })} />
        <Select aria-label={t("wc.frm.fieldKind")} value={f.kind} onChange={(e) => upd(i, { kind: e.target.value })}>{KINDS.map((k) => <option key={k} value={k}>{t(`wc.frm.fk.${k}`)}</option>)}</Select>
        <Input aria-label={t("wc.frm.labelEn")} placeholder={t("wc.frm.labelEn")} dir="ltr" className="sm:col-span-2" value={f.label.en} onChange={(e) => upd(i, { label: { ...f.label, en: e.target.value } })} />
        <Input aria-label={t("wc.frm.labelAr")} placeholder={t("wc.frm.labelAr")} dir="rtl" className="sm:col-span-2" value={f.label.ar} onChange={(e) => upd(i, { label: { ...f.label, ar: e.target.value } })} />
        {f.kind.endsWith("CHOICE") && <Textarea aria-label={t("wc.frm.options")} placeholder={t("wc.frm.optionsHint")} className="sm:col-span-5" dir="ltr" value={f.opts} onChange={(e) => upd(i, { opts: e.target.value })} />}
        <div className="flex items-center gap-2 sm:col-span-6"><label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={!!f.required} onChange={(e) => upd(i, { required: e.target.checked })} />{t("wc.frm.required")}</label><Button type="button" size="sm" variant="ghost" aria-label={t("common.remove")} onClick={() => setFields((fs) => fs.filter((_, k) => k !== i))} disabled={fields.length === 1}><Trash2 aria-hidden className="size-4" /></Button></div>
      </li>)}</ol>
      <Button type="button" variant="outline" onClick={() => setFields((fs) => [...fs, { id: `q${fs.length + 1}`, kind: "TEXT", label: { en: "", ar: "" }, opts: "" }])}><Plus aria-hidden className="size-4" />{t("wc.frm.addField")}</Button>
      <ErrorNote error={create.error} />
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" disabled={!refOk || create.isPending}>{t("wc.frm.saveDraft")}</Button></div>
    </form>
  </Modal>);
}

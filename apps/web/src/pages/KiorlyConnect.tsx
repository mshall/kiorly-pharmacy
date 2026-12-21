import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { AlertCircle, CheckCircle2, Clock, Lock, RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { Button, Card, ErrorNote, Input } from "@/components/ui";
import { EnrolmentCodeField } from "./EnrolmentCodeField";

type StepStatus = "done" | "action_needed" | "waiting_kiorly" | "blocked";
interface Step { key: string; status: StepStatus; optional?: boolean; link?: string; detail?: Record<string, unknown> }
interface ProviderPolicy {
  policyVersion: string;
  operatingMode: string;
  documents: Array<{ key: string; kind: string; required: boolean }>;
  credentials: Array<{ key: string; kind: string; required: boolean; registry?: string }>;
  risk: { tier: string; forceManualReview: boolean };
  straightThroughEligible: boolean;
  productionVerificationRequired: true;
}
interface Connect { legacy: boolean; status: string; progress: number; canRequest: boolean; enrolmentCodeRequired?: boolean; steps: Step[]; termsVersion: string; payoutLabel: string | null; terms: { at: string } | null; licenceDocument: unknown; clientKey: string | null; credentials?: { clientKey: string; clientSecret: string; webhookSecret: string }; providerPolicy?: ProviderPolicy }
const ICON = { done: CheckCircle2, action_needed: AlertCircle, waiting_kiorly: Clock, blocked: Lock } as const;
const TONE = { done: "text-emerald-700 dark:text-emerald-400", action_needed: "text-amber-700 dark:text-amber-400", waiting_kiorly: "text-sky-700 dark:text-sky-400", blocked: "text-muted-foreground" } as const;
const KEY = ["kiorly-connect"];
interface BranchRow { id: string; name: string; licenceNo: string | null; optedIn: boolean; openingHours: Record<string, string[]> | null; deliveryRadiusKm: string; latitude: string | null; longitude: string | null }
const STD_HOURS = Object.fromEntries(["sat", "sun", "mon", "tue", "wed", "thu"].map((d) => [d, ["09:00", "23:00"]]));

/** Branch opt-in, hours, map pin and licence number: the regular Kiorly-orders settings are blocked while the pharmacy is standalone, so they are edited here. */
function BranchEditor({ onSaved }: { onSaved: () => void }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["kiorly-connect", "branches"], queryFn: () => api<BranchRow[]>("/kiorly-connect/branches") });
  return <div className="mt-3 space-y-3" data-testid="connect-branches">{(q.data ?? []).map((b) => <BranchForm key={b.id} b={b} onSaved={onSaved} />)}<span className="sr-only">{t("kiorlyConnect.branch.title")}</span></div>;
}
function BranchForm({ b, onSaved }: { b: BranchRow; onSaved: () => void }) {
  const { t } = useTranslation(); const qc = useQueryClient();
  const [f, setF] = useState({ optedIn: b.optedIn, licenceNo: b.licenceNo ?? "", radius: b.deliveryRadiusKm, lat: b.latitude ?? "", lng: b.longitude ?? "", hours: !!b.openingHours });
  const save = useAction(() => api<BranchRow[]>(`/kiorly-connect/branches/${b.id}`, { method: "PUT", body: { optedIn: f.optedIn, licenceNo: f.licenceNo, deliveryRadiusKm: f.radius || undefined, latitude: f.lat || undefined, longitude: f.lng || undefined, ...(f.hours ? { openingHours: STD_HOURS } : {}) } }), [], { ok: t("kiorlyConnect.branch.saved"), onDone: () => { void qc.invalidateQueries({ queryKey: ["kiorly-connect"] }); onSaved(); } });
  return (
    <div className="grid gap-2 rounded-xl border p-3 text-sm sm:grid-cols-2" data-testid={`connect-branch-${b.id}`}>
      <b className="sm:col-span-2" dir="auto">{b.name}</b>
      <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" checked={f.optedIn} onChange={(e) => setF({ ...f, optedIn: e.target.checked })} data-testid="branch-optin" />{t("kiorlyConnect.branch.optIn")}</label>
      <label className="grid gap-1"><span className="text-xs text-muted-foreground">{t("kiorlyConnect.branch.licenceNo")}</span><Input value={f.licenceNo} onChange={(e) => setF({ ...f, licenceNo: e.target.value })} dir="ltr" /></label>
      <label className="grid gap-1"><span className="text-xs text-muted-foreground">{t("kiorlyConnect.branch.radius")}</span><Input value={f.radius} onChange={(e) => setF({ ...f, radius: e.target.value })} dir="ltr" inputMode="decimal" /></label>
      <label className="grid gap-1"><span className="text-xs text-muted-foreground">{t("kiorlyConnect.branch.lat")}</span><Input value={f.lat} onChange={(e) => setF({ ...f, lat: e.target.value })} dir="ltr" inputMode="decimal" /></label>
      <label className="grid gap-1"><span className="text-xs text-muted-foreground">{t("kiorlyConnect.branch.lng")}</span><Input value={f.lng} onChange={(e) => setF({ ...f, lng: e.target.value })} dir="ltr" inputMode="decimal" /></label>
      <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" checked={f.hours} onChange={(e) => setF({ ...f, hours: e.target.checked })} />{t("kiorlyConnect.branch.hours")}</label>
      <Button variant="outline" disabled={save.isPending} onClick={() => save.mutate(undefined)} data-testid="branch-save">{t("kiorlyConnect.branch.save")}</Button>
    </div>
  );
}

/** Connect to Kiorly (ADR-040): checklist computed by the API from real state. Secrets from a rotation are shown once, from memory only. */
export function KiorlyConnect() {
  const { t } = useTranslation(); const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api<Connect>("/kiorly-connect"), refetchInterval: (s) => (s.state.data?.status === "REQUESTED" ? 15000 : false) });
  const [code, setCode] = useState(""); const [label, setLabel] = useState(""); const [creds, setCreds] = useState<Connect["credentials"]>(); const file = useRef<HTMLInputElement>(null);
  const onData = (d: Connect) => { qc.setQueryData(KEY, d); if (d.credentials) setCreds(d.credentials); };
  const terms = useAction((v: string) => api<Connect>("/kiorly-connect/terms", { method: "PUT", body: { version: v } }), [], { onDone: onData });
  const payout = useAction((v: string) => api<Connect>("/kiorly-connect/payout", { method: "PUT", body: { label: v } }), [], { ok: t("kiorlyConnect.payout.saved"), onDone: onData });
  const upload = useAction((f: File) => f.arrayBuffer().then((b) => api<Connect>("/kiorly-connect/licence", { method: "POST", body: { name: f.name, contentBase64: btoa(String.fromCharCode(...new Uint8Array(b))) } })), [], { ok: t("kiorlyConnect.licenceUpload.uploaded"), onDone: onData });
  const request = useAction((rotate: boolean) => api<Connect>("/kiorly-connect/request", { method: "POST", body: { rotate, ...(code.trim() ? { enrolmentCode: code.trim() } : {}) } }), [], { ok: t("kiorlyConnect.requested"), onDone: (r: Connect) => { setCode(""); onData(r); } });
  const rotate = useAction(() => api<Connect>("/kiorly-connect/request", { method: "POST", body: { rotate: true } }), [], { onDone: onData }); // no "request sent" toast: the secrets card says what happened
  const refresh = useAction(() => api<Connect>("/kiorly-connect/refresh", { method: "POST" }), [], { onDone: onData, silent: true });
  const d = q.data;
  return (
    <div className="space-y-4" data-testid="kiorly-connect">
      <div><h1 className="text-xl font-semibold">{t("kiorlyConnect.title")}</h1><p className="text-sm text-muted-foreground">{t("kiorlyConnect.subtitle")}</p></div>
      <ErrorNote error={q.error || terms.error || payout.error || upload.error || request.error || rotate.error} />
      {d?.legacy ? <Card><p data-testid="connect-legacy">{t("kiorlyConnect.legacy")}</p></Card> : null}
      {d && !d.legacy ? (
        <>
          <div role="progressbar" aria-valuenow={d.progress} aria-valuemin={0} aria-valuemax={100} aria-label={t("kiorlyConnect.progress")} data-testid="connect-progress">
            <div className="mb-1 flex justify-between text-sm"><span>{t("kiorlyConnect.progress")} · <b data-testid="connect-status">{t(`kiorlyConnect.status.${d.status}`)}</b></span><b>{d.progress}%</b></div>
            <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${d.progress}%` }} /></div>
          </div>
          {["CHANGES_REQUESTED", "REJECTED", "PAUSED"].includes(d.status) ? <p role="status" className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-3 text-sm" data-testid="connect-decision">{t(`kiorlyConnect.decision.${d.status}`)}</p> : null}
          {d.providerPolicy ? (
            <Card data-testid="connect-provider-policy">
              <p className="text-sm font-medium">{t("kiorlyConnect.policy.title")}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t("kiorlyConnect.policy.hint")}</p>
              <p className="mt-2 text-xs" dir="ltr">{t("kiorlyConnect.policy.risk", { tier: d.providerPolicy.risk.tier })} · {d.providerPolicy.operatingMode}</p>
              <p className="mt-1 text-xs text-muted-foreground" dir="ltr">{t("kiorlyConnect.policy.credentials")}: {d.providerPolicy.credentials.filter((c) => c.required).map((c) => c.registry ? `${c.key}(${c.registry})` : c.key).join(", ")}</p>
              <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">{t("kiorlyConnect.policy.govHuman")}</p>
            </Card>
          ) : null}
          <ol className="space-y-3" data-testid="connect-steps">
            {d.steps.map((s, i) => { const Icon = ICON[s.status]; const dt = s.detail ?? {}; return (
              <li key={s.key} data-testid={`connect-step-${s.key}`} data-status={s.status} className="rounded-2xl border bg-card p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${TONE[s.status]}`} aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2"><b>{i + 1}. {t(`kiorlyConnect.step.${s.key}.title`)}</b><span className={`text-xs font-medium ${TONE[s.status]}`}>{t(`kiorlyConnect.state.${s.status}`)}</span></div>
                    <p className="text-sm text-muted-foreground">{t(`kiorlyConnect.step.${s.key}.hint`)}</p>
                    {s.key === "branch_optin" ? <p className="text-xs text-muted-foreground">{t("kiorlyConnect.detail.branches", dt)}</p> : null}
                    {s.key === "catalogue" ? <p className="text-xs text-muted-foreground">{t("kiorlyConnect.detail.priced", dt)}</p> : null}
                    {s.key === "hours_delivery" && Number(dt.missing) > 0 ? <p className="text-xs">{t("kiorlyConnect.detail.missing", dt)}</p> : null}
                  </div>
                  {s.link && s.status === "action_needed" && !["payout", "terms", "request", "branch_optin", "hours_delivery", "licence"].includes(s.key) ? <Link className="rounded-md border px-3 py-1.5 text-sm" to={s.link}>{t("kiorlyConnect.fix")}</Link> : null}
                  {s.key === "request" && (s.status === "action_needed" || s.status === "waiting_kiorly") ? <Button disabled={!d.canRequest || request.isPending || (!!d.enrolmentCodeRequired && !code.trim())} onClick={() => request.mutate(false)} data-testid="connect-request">{t("kiorlyConnect.request")}</Button> : null}
                </div>
                {s.key === "request" && d.enrolmentCodeRequired && d.canRequest ? <EnrolmentCodeField value={code} onChange={setCode} /> : null}
                {s.key === "branch_optin" || s.key === "hours_delivery" ? (s.key === "branch_optin" ? <BranchEditor onSaved={() => void qc.invalidateQueries({ queryKey: KEY })} /> : null) : null}
                {s.key === "licence" && s.status !== "done" ? <div className="mt-3"><input ref={file} type="file" accept=".pdf,.png,.jpg,.jpeg" className="sr-only" aria-label={t("kiorlyConnect.licenceUpload.choose")} data-testid="connect-licence-input" onChange={(e) => e.target.files?.[0] && upload.mutate(e.target.files[0])} /><Button variant="outline" onClick={() => file.current?.click()}>{t("kiorlyConnect.licenceUpload.choose")}</Button></div> : null}
                {s.key === "payout" ? <div className="mt-3 flex flex-wrap gap-2"><Input aria-label={t("kiorlyConnect.payout.label")} placeholder={t("kiorlyConnect.payout.label")} className="max-w-xs" value={label || d.payoutLabel || ""} onChange={(e) => setLabel(e.target.value)} data-testid="connect-payout" /><Button variant="outline" disabled={!label.trim() || payout.isPending} onClick={() => payout.mutate(label)}>{t("kiorlyConnect.payout.save")}</Button></div> : null}
                {s.key === "terms" ? (d.terms ? <p className="mt-2 text-sm text-emerald-700 dark:text-emerald-400" data-testid="connect-terms-done">{t("kiorlyConnect.terms.accepted")}</p> : <div className="mt-3"><p className="mb-2 text-sm">{t("kiorlyConnect.terms.body", { version: d.termsVersion })}</p><Button variant="outline" disabled={terms.isPending} onClick={() => terms.mutate(d.termsVersion)} data-testid="connect-accept">{t("kiorlyConnect.terms.accept")}</Button></div>) : null}
              </li>); })}
          </ol>
          {d.status === "APPROVED" ? <Card title={t("kiorlyConnect.passport.title")}><p className="mb-2 text-sm">{t("kiorlyConnect.passport.body")}</p><div className="flex flex-wrap gap-2"><Link className="rounded-md border px-3 py-1.5 text-sm" to="/settings">{t("kiorlyConnect.passport.set")}</Link><Link className="rounded-md border px-3 py-1.5 text-sm" to="/settings">{t("kiorlyConnect.passport.invite")}</Link><Button variant="outline" disabled={rotate.isPending} onClick={() => rotate.mutate(undefined)} data-testid="connect-rotate">{t("kiorlyConnect.rotate")}</Button></div></Card> : null}
          {creds ? <Card title={t("kiorlyConnect.rotated")}><dl className="space-y-1 text-sm" dir="ltr" data-testid="connect-secrets"><dt>{t("kiorlyConnect.clientKey")}</dt><dd><code>{creds.clientKey}</code></dd><dt>{t("kiorlyConnect.clientSecret")}</dt><dd><code>{creds.clientSecret}</code></dd><dt>{t("kiorlyConnect.webhookSecret")}</dt><dd><code>{creds.webhookSecret}</code></dd></dl><p className="mt-2 text-xs text-muted-foreground">{t("kiorlyConnect.secretsOnce")}</p><Button className="mt-2" variant="outline" onClick={() => setCreds(undefined)}>{t("kiorlyConnect.dismiss")}</Button></Card> : null}
          {["REQUESTED", "CHANGES_REQUESTED", "REJECTED", "PAUSED"].includes(d.status) ? <Button variant="ghost" onClick={() => refresh.mutate(undefined)} disabled={refresh.isPending}><RefreshCw aria-hidden="true" className="h-4 w-4" />{t("kiorlyConnect.refresh")}</Button> : null}
        </>
      ) : null}
    </div>
  );
}

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ScanLine } from "lucide-react";
import { api } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select, Spinner, Textarea } from "@/components/ui";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { cleanScan, overallFromVerdicts, overallTone, VERDICT_KEYS, verdictTone, type Overall, type Verdict, type VerdictKey } from "@/lib/erx-view";

interface Line { id: string; lineNo: number | null; name: string; nameAr: string | null; strength: string | null; dosageForm: string | null; directions: string | null; controlled: boolean; substitutionPermission: string | null; authorisedQty: number; dispensedQty: number; reservedQty: number; remainingQty: number; remainingBasis: "LEDGER" | "THIS_PHARMACY_ONLY" }
interface View {
  prescription: { id: string; source: string; status: string; issuedAt: string; validUntil: string | null };
  prescriber: { name: string | null; licenceNo: string | null; facility: string | null; licenceVerified: boolean | null; specialty: string | null };
  panel: { verdicts: Record<VerdictKey, { verdict: Verdict; reason: string }>; overall: Overall };
  lines: Line[]; entitlementState: "OFF" | "NOT_REGISTERED" | "UNAVAILABLE" | "OK";
  history: { id: string; status: string; at: string; partialReason: string | null }[];
  alerts: { id: string; kind: string; outcome: string; detail: unknown }[];
  clarifications: { id: string; reasonCode: string; status: string; note: string | null; requestedAt: string }[];
  duplicateCheck: { status: string }; disclosure: { en: string; ar: string };
}
const REASONS = ["UNCLEAR_DOSE", "UNCLEAR_QUANTITY", "INTERACTION_CONCERN", "ALLERGY_CONCERN", "SUBSTITUTION_REQUEST", "LEGIBILITY", "OTHER"];

export function ErxWorkstation() {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const { id } = useParams();
  const [scan, setScan] = useState(""); const [err, setErr] = useState<string | null>(null);
  const open = async () => {
    setErr(null);
    try { const r = await api<{ prescriptionId: string }>("/erx-workstation/lookup", { query: { scan: cleanScan(scan) } }); nav(`/rx/workstation/${r.prescriptionId}`); } catch { setErr(t("erx.notFound")); }
  };
  const camera = async () => {
    const BD = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect(v: HTMLVideoElement): Promise<{ rawValue: string }[]> } }).BarcodeDetector;
    if (!BD) return;
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    const v = document.createElement("video"); v.srcObject = stream; await v.play();
    const det = new BD({ formats: ["qr_code"] });
    for (let i = 0; i < 100; i++) { const r = await det.detect(v).catch(() => []); if (r[0]) { setScan(r[0].rawValue); break; } await new Promise((s) => setTimeout(s, 300)); }
    stream.getTracks().forEach((x) => x.stop());
  };
  return (
    <div className="space-y-4">
      <PageHeader title={t("erx.title")} />
      <Card>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void open(); }}>
          <div className="min-w-64 flex-1"><Field label={t("erx.scanLabel")}>{(fid) => <Input id={fid} dir="ltr" value={scan} onChange={(e) => setScan(e.target.value)} />}</Field></div>
          <Button type="submit" disabled={!scan.trim()}>{t("erx.scanBtn")}</Button>
          <Button type="button" variant="outline" onClick={() => void camera()}><ScanLine size={16} aria-hidden /> {t("erx.scanCamera")}</Button>
        </form>
        {err && <div className="mt-2"><ErrorNote error={new Error(err)} /></div>}
      </Card>
      {id && <Detail id={id} lang={i18n.language} />}
    </div>
  );
}

function Detail({ id, lang }: { id: string; lang: string }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["erx-ws", id], queryFn: () => api<View>(`/erx-workstation/${id}`) });
  const [reason, setReason] = useState("UNCLEAR_DOSE"); const [note, setNote] = useState("");
  const send = useAction(() => api(`/erx-workstation/${id}/clarifications`, { method: "POST", body: { reasonCode: reason, note: note || undefined } }), ["erx-ws"], { ok: t("erx.saved"), onDone: () => { setNote(""); void q.refetch(); } });
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorNote error={q.error ?? new Error(t("erx.notFound"))} />;
  const v = q.data; const ar = lang.startsWith("ar");
  const overall = overallFromVerdicts(v.panel.verdicts);
  return (
    <div className="space-y-4">
      <Card>
        <div className="mb-2 flex flex-wrap items-center gap-2" role="status">
          <Badge tone={overallTone(overall)}>{t(`erx.overall.${overall}`)}</Badge>
          <Badge tone={v.entitlementState === "UNAVAILABLE" ? "bad" : "neutral"}>{t(`erx.entitlement.${v.entitlementState}`)}</Badge>
        </div>
        <h3 className="mb-2 font-semibold">{t("erx.verdictTitle")}</h3>
        <ul className="grid gap-2 sm:grid-cols-2">
          {VERDICT_KEYS.map((k) => { const e = v.panel.verdicts[k] ?? { verdict: "UNKNOWN" as Verdict, reason: "" }; return (
            <li key={k} className="flex items-start justify-between gap-2 rounded-lg border p-2">
              <span><span className="font-medium">{t(`erx.verdict.${k}`)}</span><span className="block text-xs text-muted-foreground">{e.reason}</span></span>
              <Badge tone={verdictTone(e.verdict)}>{t(`erx.verdictState.${e.verdict}`)}</Badge>
            </li>); })}
        </ul>
      </Card>
      <Card>
        <h3 className="mb-2 font-semibold">{t("erx.prescriber")}</h3>
        <p>{v.prescriber.name} {v.prescriber.specialty ? `· ${v.prescriber.specialty}` : ""}</p>
        <p className="text-sm">{t("erx.licence")}: <bdi>{v.prescriber.licenceNo ?? "—"}</bdi> · <Badge tone={v.prescriber.licenceVerified ? "good" : "warn"}>{v.prescriber.licenceVerified ? t("erx.licenceVerified") : t("erx.licenceUnknown")}</Badge></p>
        {v.prescriber.facility && <p className="text-sm">{t("erx.facility")}: {v.prescriber.facility}</p>}
        <p className="text-xs text-muted-foreground">{fmtDate(v.prescription.issuedAt)} → {fmtDate(v.prescription.validUntil)}</p>
      </Card>
      <Card>
        <h3 className="mb-2 font-semibold">{t("erx.lines")}</h3>
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr className="text-start"><th className="text-start">{t("erx.lines")}</th><th className="text-start">{t("erx.authorised")}</th><th className="text-start">{t("erx.dispensed")}</th><th className="text-start">{t("erx.reserved")}</th><th className="text-start">{t("erx.remaining")}</th><th className="text-start">{t("erx.substitution")}</th></tr></thead>
          <tbody>{v.lines.map((l) => (
            <tr key={l.id} className="border-t">
              <td>{ar && l.nameAr ? l.nameAr : l.name} <bdi>{l.strength}</bdi> {l.controlled && <Badge tone="warn">{t("erx.controlled")}</Badge>}<span className="block text-xs text-muted-foreground"><bdi>{l.directions}</bdi></span></td>
              <td>{l.authorisedQty}</td><td>{l.dispensedQty}</td><td>{l.reservedQty}</td>
              <td><b>{l.remainingQty}</b><span className="block text-xs text-muted-foreground">{l.remainingBasis === "LEDGER" ? t("erx.basisLedger") : t("erx.basisLocal")}</span></td>
              <td>{l.substitutionPermission === "ALLOWED" ? t("erx.subAllowed") : l.substitutionPermission === "NOT_ALLOWED" ? t("erx.subNotAllowed") : t("erx.subUnknown")}</td>
            </tr>))}</tbody>
        </table></div>
      </Card>
      <Card>
        <h3 className="mb-2 font-semibold">{t("erx.alerts")}</h3>
        {v.alerts.length === 0 ? <p className="text-sm">{t("erx.noAlerts")}</p> : <ul className="space-y-1">{v.alerts.map((a) => <li key={a.id}><Badge tone={a.outcome === "BLOCK" ? "bad" : "warn"}>{a.outcome}</Badge> {a.kind}</li>)}</ul>}
        <h3 className="mb-1 mt-3 font-semibold">{t("erx.duplicate")}</h3>
        <p className="text-sm"><Badge tone="warn">{v.duplicateCheck.status === "UNAVAILABLE" ? t("erx.duplicateUnavailable") : v.duplicateCheck.status}</Badge></p>
        <p className="mt-1 text-xs text-muted-foreground">{ar ? v.disclosure.ar : v.disclosure.en}</p>
      </Card>
      <Card>
        <h3 className="mb-2 font-semibold">{t("erx.clarify")}</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label={t("erx.clarifyReason")}>{(fid) => <Select id={fid} value={reason} onChange={(e) => setReason(e.target.value)}>{REASONS.map((r) => <option key={r} value={r}>{t(`erx.reason.${r}`)}</option>)}</Select>}</Field>
          <Field label={t("erx.clarifyNote")}>{(fid) => <Textarea id={fid} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        </div>
        <Button className="mt-2" onClick={() => send.mutate()} disabled={send.isPending}>{t("erx.clarifySend")}</Button>
        <h4 className="mb-1 mt-3 text-sm font-medium">{t("erx.clarifyOpen")}</h4>
        {v.clarifications.length === 0 ? <p className="text-sm">{t("erx.clarifyNone")}</p> : <ul className="text-sm">{v.clarifications.map((c) => <li key={c.id}>{t(`erx.reason.${c.reasonCode}`, c.reasonCode)} · {c.status} · {fmtDateTime(c.requestedAt)}</li>)}</ul>}
      </Card>
      <Card>
        <h3 className="mb-1 font-semibold">{t("erx.actions")}</h3>
        <p className="mb-2 text-sm">{t("erx.pharmacistOnly")}</p>
        <Link to={`/rx/${v.prescription.id}`} className="underline">{t("erx.openDispense")}</Link>
        {v.history.length > 0 && <><h4 className="mb-1 mt-3 text-sm font-medium">{t("erx.history")}</h4><ul className="text-sm">{v.history.map((h) => <li key={h.id}>{h.status} · {fmtDateTime(h.at)}</li>)}</ul></>}
      </Card>
    </div>
  );
}

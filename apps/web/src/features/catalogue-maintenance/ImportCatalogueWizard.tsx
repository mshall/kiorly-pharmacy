import { useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowLeft, ArrowRight, Check, Download, FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { api, ApiError, newKey, uploadFile } from "@/lib/api";
import { download } from "@/lib/print";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import { Badge, Button, ErrorNote, Modal, Select } from "@/components/ui";
import { canApply, errorReportCsv, IMPORT_MODES, missingMapping, progressPct, setMapping, STEPS, willWrite, type ColumnMapping, type ImportMode, type PreviewResult, type RunView, type Step } from "./maintenance.logic";
import { RESET_QUERY } from "./ResetCatalogueDialog";

const FIELD_LABEL: Record<string, string> = { brandName: "cat.brand", brandNameAr: "cat.brandAr", activeIngredient: "cat.ingredient", strength: "cat.strength", dosageForm: "cat.form", packSize: "cat.pack", gtin: "cat.barcode", manufacturer: "catm.f.manufacturer", price: "cat.price", category: "cat.category", edaRegNo: "catm.f.edaRegNo", supplierCode: "catm.f.supplierCode", rxOnly: "catm.f.rxOnly", otc: "catm.f.otc", coldChain: "cat.coldChain", controlledSchedule: "cat.schedule", baseUnit: "catm.f.baseUnit" };
const REQUIRED = new Set(["brandName", "activeIngredient", "dosageForm", "packSize"]);

/** Import of the pharmacy's own catalogue from CSV or Excel: file and mode, column mapping, dry run review, chunked apply with progress. Replaces the older supplier-file dialog (same engine). */
export function ImportCatalogueWizard({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation(); const [busy, setBusy] = useState(false);
  return <Modal open={open} onClose={busy ? () => undefined : onClose} title={t("catm.imp.title")} wide><WizardBody onClose={onClose} onBusy={setBusy} /></Modal>;
}

function WizardBody({ onClose, onBusy }: { onClose: () => void; onBusy: (b: boolean) => void }) {
  const { t } = useTranslation(); const { can } = useAuth(); const qc = useQueryClient(); const toast = useToast();
  const [step, setStep] = useState<Step>("file"); const [file, setFile] = useState<File | null>(null); const [mode, setMode] = useState<ImportMode>("ADD_AND_UPDATE");
  const [mapping, setMap] = useState<ColumnMapping | undefined>(undefined); const [skipInvalid, setSkipInvalid] = useState(false); const [ack, setAck] = useState(false);
  const [key, setKey] = useState(newKey); const [run, setRun] = useState<RunView | undefined>(); const [done, setDone] = useState<RunView | undefined>(); const [tplErr, setTplErr] = useState(false);
  const mappingQuery = (m: ColumnMapping | undefined): Record<string, string> => (m ? { mapping: JSON.stringify(m) } : {});

  const preview = useMutation({ mutationFn: (v: { f: File; mode: ImportMode; mapping?: ColumnMapping }) => uploadFile<PreviewResult>("/catalogue/import/preview", v.f, { mode: v.mode, ...mappingQuery(v.mapping) }) });
  const p = preview.data;

  // a new file, mode or mapping is a new import: a new idempotency key (a retry of the SAME confirm keeps it)
  const rerun = (f: File | null, m: ImportMode, map: ColumnMapping | undefined) => { setKey(newKey()); setAck(false); setSkipInvalid(false); if (f) preview.mutate({ f, mode: m, mapping: map }); };
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const changeMapping = (field: string, col: number | null) => { const next = setMapping(mapping ?? p?.mapping ?? {}, field, col); setMap(next); clearTimeout(timer.current); timer.current = setTimeout(() => rerun(file, mode, next), 350); };

  const missing = useMemo(() => (p ? missingMapping(mode, p.mapping) : []), [p, mode]);
  const apply = useMutation({
    onMutate: () => onBusy(true), onSettled: () => onBusy(false),
    mutationFn: async () => {
      const poll = setInterval(() => { void api<RunView>(`/catalogue/import/runs/by-key/${encodeURIComponent(key)}`).then((r) => { if (r.status !== "NONE") setRun(r); }).catch(() => undefined); }, 700);
      try { return await uploadFile<RunView>("/catalogue/import/apply", file!, { mode, skipInvalid: String(skipInvalid), ...mappingQuery(mapping ?? p?.mapping) }, { "Idempotency-Key": key }); } finally { clearInterval(poll); }
    },
    onSuccess: (r) => { setDone(r); setRun(r); toast(t("catm.imp.done", { created: r.created, updated: r.updated })); for (const k of ["drugs", "price-book", "categories"]) void qc.invalidateQueries({ queryKey: [k] }); void qc.invalidateQueries({ queryKey: RESET_QUERY }); },
  });

  const downloadReport = () => {
    if (!p) return;
    const csv = errorReportCsv(p.issues, { row: t("catm.imp.colRow"), severity: t("catm.imp.colSeverity"), code: t("catm.imp.colCode"), message: t("catm.imp.colMessage") });
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })); a.download = `import-errors-${(p.fileName || "file").replace(/\.[^.]+$/, "")}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
  const tpl = (format: "csv" | "xlsx") => { setTplErr(false); void download("/catalogue/import/template", `catalogue-import-template.${format}`, { format }).catch(() => setTplErr(true)); };
  const modes = IMPORT_MODES.filter((m) => m !== "REPLACE" || can("catalogue.reset"));
  const stepIdx = STEPS.indexOf(step);
  const err = preview.error ?? (apply.error instanceof ApiError ? apply.error : apply.error);
  const ok = canApply(p, { skipInvalid, replaceAck: ack, pending: apply.isPending || preview.isPending, missing });

  return (
      <div className="space-y-5" data-testid="import-wizard">
        <ol className="flex items-center gap-2 text-xs sm:text-sm" aria-label={t("catm.imp.steps")}>
          {STEPS.map((s, i) => <li key={s} className="flex flex-1 items-center gap-2" aria-current={s === step ? "step" : undefined}><span className={`grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold ${i < stepIdx || done ? "bg-primary text-primary-foreground" : i === stepIdx ? "bg-accent text-accent-foreground ring-2 ring-primary" : "bg-muted text-muted-foreground"}`}>{i < stepIdx || done ? <Check aria-hidden className="size-3.5" /> : i + 1}</span><span className={i === stepIdx ? "font-semibold" : "text-muted-foreground"}>{t(`catm.imp.step.${s}`)}</span>{i < STEPS.length - 1 && <span aria-hidden className="h-px flex-1 bg-border" />}</li>)}
        </ol>

        {done ? (
          <div className="space-y-3 text-center" data-testid="import-done" role="status">
            <span aria-hidden className="mx-auto grid size-12 place-items-center rounded-full bg-[hsl(var(--success)/0.15)] text-[hsl(var(--success))]"><Check className="size-6" /></span>
            <h3 className="text-lg font-semibold">{t("catm.imp.doneTitle")}</h3>
            <ul className="mx-auto grid max-w-md grid-cols-2 gap-2 text-sm"><li className="rounded-lg bg-muted/50 p-2"><b className="kx-num">{done.created}</b> {t("catm.imp.created")}</li><li className="rounded-lg bg-muted/50 p-2"><b className="kx-num">{done.updated}</b> {t("catm.imp.updated")}</li><li className="rounded-lg bg-muted/50 p-2"><b className="kx-num">{done.unchanged}</b> {t("catm.imp.unchanged")}</li><li className="rounded-lg bg-muted/50 p-2"><b className="kx-num">{done.skipped}</b> {t("catm.imp.skipped")}</li></ul>
            {done.replayed && <p className="text-xs text-muted-foreground">{t("catm.imp.replayed")}</p>}
            {!!done.skippedInvalid && <p className="text-xs text-muted-foreground">{t("catm.imp.skippedInvalid", { count: done.skippedInvalid })}</p>}
            {done.resetBatchId && <p className="text-xs text-muted-foreground">{t("catm.imp.replaceUndo")}</p>}
            <Button onClick={onClose} data-testid="import-close">{t("common.close")}</Button>
          </div>
        ) : apply.isPending ? (
          <div className="space-y-3 py-4" data-testid="import-progress" role="status" aria-live="polite">
            <p className="flex items-center gap-2 font-medium"><Loader2 aria-hidden className="size-4 animate-spin" />{t("catm.imp.importing")}</p>
            <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPct(run)} aria-label={t("catm.imp.progress")} className="h-3 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${Math.max(4, progressPct(run))}%` }} /></div>
            <p className="kx-num text-sm text-muted-foreground">{t("catm.imp.progressText", { done: run?.processedRows ?? 0, total: run?.totalRows ?? p?.validRows ?? 0 })}</p>
            <p className="text-xs text-muted-foreground">{t("catm.imp.keepOpen")}</p>
          </div>
        ) : step === "file" ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">{t("catm.imp.intro")}</p>
            <fieldset className="space-y-2"><legend className="mb-1 text-sm font-semibold">{t("catm.imp.modeTitle")}</legend>
              <div className="grid gap-2 sm:grid-cols-2">{modes.map((m) => (
                // eslint-disable-next-line jsx-a11y/label-has-associated-control -- the text is a translated expression inside the label
                <label key={m} className={`flex cursor-pointer gap-3 rounded-xl border p-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent/50 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring ${m === "REPLACE" ? "border-[hsl(var(--danger-text)/0.4)]" : "border-border"}`}>
                  <input type="radio" name="import-mode" value={m} checked={mode === m} onChange={() => { setMode(m); rerun(file, m, mapping); }} className="mt-1 size-4 accent-[hsl(var(--primary))]" data-testid={`mode-${m}`} />
                  <span><b className="block">{t(`catm.imp.mode.${m}`)}</b><span className="text-muted-foreground">{t(`catm.imp.mode.${m}Hint`)}</span></span>
                </label>))}</div>
            </fieldset>
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-border p-3">
              <FileSpreadsheet aria-hidden className="size-5 text-muted-foreground" /><span className="me-auto text-sm">{t("catm.imp.template")}</span>
              <Button size="sm" variant="outline" onClick={() => tpl("csv")} data-testid="tpl-csv"><Download aria-hidden className="size-3.5" />CSV</Button>
              <Button size="sm" variant="outline" onClick={() => tpl("xlsx")} data-testid="tpl-xlsx"><Download aria-hidden className="size-3.5" />Excel</Button>
            </div>
            {tplErr && <p className="text-sm text-[hsl(var(--danger-text))]" role="alert">{t("errors.network")}</p>}
            <label aria-label={t("catm.imp.choose")} className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-border p-6 text-center text-sm hover:bg-muted/40 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring">
              <Upload aria-hidden className="size-6 text-muted-foreground" /><span className="font-medium">{file ? <bdi>{file.name}</bdi> : t("catm.imp.choose")}</span><span className="text-xs text-muted-foreground">{t("catm.imp.limits", { rows: (p?.limits.maxRows ?? 10000).toLocaleString(), mb: Math.round((p?.limits.maxBytes ?? 5242880) / 1048576) })}</span>
              <input type="file" accept=".csv,.tsv,.txt,.xlsx" className="sr-only" data-testid="import-file" onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); setMap(undefined); preview.reset(); rerun(f, mode, undefined); }} />
            </label>
            {preview.isPending && <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 aria-hidden className="size-4 animate-spin" />{t("catm.imp.checking")}</p>}
            <ErrorNote error={preview.error} />
            {p && !preview.isPending && <p className="text-sm" role="status" data-testid="import-file-ok">{t("catm.imp.fileRead", { rows: p.rowCount, columns: p.headers.length })}</p>}
            <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button disabled={!p || preview.isPending} onClick={() => setStep("columns")} data-testid="import-next">{t("catm.imp.next")}<ArrowRight aria-hidden className="size-4 rtl:rotate-180" /></Button></div>
          </div>
        ) : step === "columns" && p ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">{t("catm.imp.mapIntro")}</p>
            {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard-scrollable region (axe scrollable-region-focusable) */}
            <div className="overflow-x-auto rounded-xl border border-border" tabIndex={0} role="region" aria-label={t("catm.imp.mapTitle")}>
              <table className="w-full min-w-[34rem] text-sm"><thead className="bg-muted/50 text-xs text-muted-foreground"><tr><th scope="col" className="px-3 py-2 text-start">{t("catm.imp.field")}</th><th scope="col" className="px-3 py-2 text-start">{t("catm.imp.column")}</th><th scope="col" className="px-3 py-2 text-start">{t("catm.imp.example")}</th></tr></thead>
                <tbody>{p.fields.map((f) => { const col = p.mapping[f]; const need = mode !== "UPDATE_EXISTING" && REQUIRED.has(f); return (
                  <tr key={f} className="border-t border-border/70"><th scope="row" className="px-3 py-2 text-start font-medium">{t(FIELD_LABEL[f] ?? f)}{need && <span className="ms-1 text-[hsl(var(--danger-text))]" aria-label={t("catm.imp.required")}>*</span>}</th>
                    <td className="px-3 py-1.5"><Select aria-label={t(FIELD_LABEL[f] ?? f)} value={col === undefined ? "" : String(col)} onChange={(e) => changeMapping(f, e.target.value === "" ? null : Number(e.target.value))} data-testid={`map-${f}`}><option value="">{t("catm.imp.notMapped")}</option>{p.headers.map((h, i) => <option key={i} value={i}>{h || `#${i + 1}`}</option>)}</Select></td>
                    <td className="px-3 py-2 text-xs text-muted-foreground"><bdi>{col === undefined ? "" : p.sampleRows.map((r) => r[col]).filter(Boolean).slice(0, 2).join(" · ")}</bdi></td></tr>); })}</tbody></table>
            </div>
            {mode === "UPDATE_EXISTING" && <p className="text-xs text-muted-foreground">{t("catm.imp.keyHint")}</p>}
            {missing.length > 0 && <p className="flex items-start gap-2 rounded-lg bg-[hsl(var(--warning)/0.12)] p-3 text-sm" role="alert" data-testid="map-missing"><AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />{missing.includes("key") ? t("catm.imp.missingKey") : t("catm.imp.missingFields", { fields: missing.map((f) => t(FIELD_LABEL[f] ?? f)).join(", ") })}</p>}
            {p.unmapped.length > 0 && <p className="text-xs text-muted-foreground">{t("catm.imp.unmapped", { columns: p.unmapped.join(", ") })}</p>}
            {preview.isPending && <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 aria-hidden className="size-4 animate-spin" />{t("catm.imp.checking")}</p>}
            <ErrorNote error={preview.error} />
            <div className="flex justify-between gap-2"><Button variant="ghost" onClick={() => setStep("file")}><ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />{t("catm.imp.back")}</Button><Button disabled={missing.length > 0 || preview.isPending} onClick={() => setStep("review")} data-testid="import-review">{t("catm.imp.review")}<ArrowRight aria-hidden className="size-4 rtl:rotate-180" /></Button></div>
          </div>
        ) : p ? (
          <div className="space-y-4" data-testid="import-review-step">
            <h3 className="text-sm font-semibold">{t("catm.imp.dryRun")}</h3>
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="import-plan">
              <li className="rounded-lg bg-muted/50 p-3"><b className="kx-num block text-xl">{p.plan.create}</b><span className="text-xs text-muted-foreground">{t("catm.imp.willCreate")}</span></li>
              <li className="rounded-lg bg-muted/50 p-3"><b className="kx-num block text-xl">{p.plan.update}</b><span className="text-xs text-muted-foreground">{t("catm.imp.willUpdate")}</span></li>
              <li className="rounded-lg bg-muted/50 p-3"><b className="kx-num block text-xl">{p.plan.unchanged}</b><span className="text-xs text-muted-foreground">{t("catm.imp.unchanged")}</span></li>
              <li className={`rounded-lg p-3 ${p.errorRowCount ? "bg-[hsl(var(--danger-text)/0.1)]" : "bg-muted/50"}`}><b className="kx-num block text-xl">{p.errorRowCount + p.plan.skipped}</b><span className="text-xs text-muted-foreground">{t("catm.imp.skipped")}</span></li>
            </ul>
            {p.replace && <div className="rounded-xl border border-[hsl(var(--danger-text)/0.4)] bg-[hsl(var(--danger-text)/0.08)] p-3 text-sm" role="alert" data-testid="import-replace-warning"><p className="font-semibold">{t("catm.imp.replaceWarn", { count: p.replace.archive })}</p><p className="mt-1 text-muted-foreground">{t("catm.imp.replaceBody", { kept: p.replace.kept })}</p>
              <label className="mt-2 flex items-start gap-2"><input type="checkbox" className="mt-0.5 size-4" checked={ack} onChange={(e) => setAck(e.target.checked)} data-testid="import-replace-ack" /><span>{t("catm.imp.replaceAck")}</span></label></div>}
            {p.errorRowCount > 0 && (
              <div className="space-y-2 rounded-xl border border-border p-3" data-testid="import-errors">
                <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-semibold text-[hsl(var(--danger-text))]">{t("catm.imp.errorRows", { count: p.errorRowCount })}</p><Button size="sm" variant="outline" onClick={downloadReport} data-testid="import-error-report"><Download aria-hidden className="size-3.5" />{t("catm.imp.errorReport")}</Button></div>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={skipInvalid} onChange={(e) => setSkipInvalid(e.target.checked)} data-testid="import-skip-invalid" />{t("catm.imp.skipInvalid", { count: p.errorRowCount })}</label>
              </div>
            )}
            {p.issues.length > 0 && (
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard-scrollable region (axe scrollable-region-focusable)
              <div className="max-h-52 overflow-y-auto rounded-xl border border-border" tabIndex={0} role="region" aria-label={t("catm.imp.issues")}>
                <ul className="divide-y divide-border/70 text-xs">{p.issues.slice(0, 100).map((x, i) => <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1.5"><Badge tone={x.severity === "ERROR" ? "bad" : "warn"}>{x.rowNo ? t("catm.imp.row", { n: x.rowNo }) : t("catm.imp.fileLevel")}</Badge><bdi className="font-mono">{x.code}</bdi><span className="text-muted-foreground">{x.message}</span></li>)}</ul>
                {(p.issues.length > 100 || p.issuesTruncated) && <p className="border-t border-border/70 px-3 py-1.5 text-xs text-muted-foreground">{t("catm.imp.moreInReport")}</p>}
              </div>
            )}
            {p.planSample.length > 0 && <details className="text-sm"><summary className="cursor-pointer font-medium">{t("catm.imp.sample")}</summary><ul className="mt-2 space-y-1 text-xs">{p.planSample.slice(0, 10).map((r) => <li key={r.rowNo}><Badge tone={r.action === "create" ? "good" : r.action === "update" ? "info" : "neutral"}>{t(`catm.imp.action.${r.action}`)}</Badge> <bdi>{r.name}</bdi>{r.changed.length > 0 && <span className="text-muted-foreground"> · {r.changed.join(", ")}</span>}</li>)}</ul></details>}
            <p className="text-xs text-muted-foreground">{t("catm.imp.privacy")}</p>
            <ErrorNote error={err} />
            <div className="flex flex-col-reverse justify-between gap-2 sm:flex-row"><Button variant="ghost" onClick={() => setStep("columns")}><ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />{t("catm.imp.back")}</Button>
              <Button disabled={!ok} onClick={() => apply.mutate()} data-testid="import-apply" variant={p.mode === "REPLACE" ? "danger" : "primary"}><Upload aria-hidden className="size-4" />{t("catm.imp.apply", { count: willWrite(p) })}</Button></div>
          </div>
        ) : null}
      </div>
  );
}

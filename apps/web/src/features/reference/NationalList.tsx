import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ExternalLink, Link2, Lock, RefreshCw, Upload } from "lucide-react";
import { api, uploadFile } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, Modal, Select, Table, Td, Toolbar, SearchInput } from "@/components/ui";
import { TableSkeleton } from "@/brand/ui-kit";
import { adoptBody, canAdopt, emptyReason, missingFields, type RefRow, type RefStatus } from "./national-list.logic";

interface ListPage { items: RefRow[]; nextCursor: string | null; officialSearchUrl: string }
const Q = ["reference"] as const;
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString(document.documentElement.lang || "en", { dateStyle: "medium", timeStyle: "short" }) : "");

/** Source badge, licence and as-of date: provenance always travels with the list. */
function Provenance({ s }: { s: RefStatus }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="ref-provenance">
      <Badge tone="info"><Lock aria-hidden className="me-1 size-3" />{t("ref.readOnly")}</Badge>
      <Badge tone="brand">{t("ref.sourceEda")}</Badge>
      <Badge tone={s.licenceCode === "TEST_FIXTURE" ? "bad" : s.licenceCode ? "good" : "warn"}>{s.licenceCode ? t(`ref.licence.${s.licenceCode}`, { defaultValue: s.licenceCode }) : t("ref.licence.PENDING")}</Badge>
      {s.asOf && <span className="text-xs text-muted-foreground" data-testid="ref-asof">{t("ref.asOf")}: <bdi>{s.asOf}</bdi></span>}
      {s.snapshotSeq > 0 && <span className="text-xs text-muted-foreground">{t("ref.snapshot")} <bdi>{s.snapshotSeq}</bdi></span>}
    </div>
  );
}

function SyncLine({ s, canSync }: { s: RefStatus; canSync: boolean }) {
  const { t } = useTranslation(); const qc = useQueryClient(); const toast = useToast();
  const m = useMutation({ mutationFn: () => api<{ status: string }>("/catalogue/reference/sync", { method: "POST", body: {} }), onSuccess: (r) => { toast(t(`ref.sync.${r.status}`, { defaultValue: t("ref.sync.done") })); void qc.invalidateQueries({ queryKey: Q }); } });
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="ref-sync">
      <span>{s.lastStatus === "FAILED" ? <span className="text-[hsl(var(--danger-text))]" role="status">{t("ref.sync.failed")} {s.lastSyncAt ? t("ref.sync.keptFrom", { when: fmt(s.lastSyncAt) }) : ""}</span> : s.lastSyncAt ? t("ref.sync.last", { when: fmt(s.lastSyncAt) }) : t("ref.sync.never")}</span>
      {canSync && s.configured && <Button size="sm" variant="ghost" onClick={() => m.mutate()} disabled={m.isPending} data-testid="ref-sync-now"><RefreshCw aria-hidden className="size-3.5" />{t("ref.sync.now")}</Button>}
    </div>
  );
}

function AdoptModal({ row, onClose }: { row: RefRow | null; onClose: () => void }) {
  const { t } = useTranslation();
  return <Modal open={!!row} onClose={onClose} title={t("ref.adoptTitle")} wide>{row && <AdoptForm key={row.itemKey} row={row} onClose={onClose} />}</Modal>;
}

function AdoptForm({ row, onClose }: { row: RefRow; onClose: () => void }) {
  const { t } = useTranslation(); const qc = useQueryClient(); const toast = useToast();
  const [f, setF] = useState({ legalClass: "", controlledSchedule: "NONE", coldChain: false, price: "", category: "", activeIngredient: "", dosageForm: "", packSize: "" });
  const miss = missingFields(row);
  const m = useMutation({
    mutationFn: () => api(`/catalogue/reference/drugs/${encodeURIComponent(row.itemKey)}/adopt`, { body: adoptBody(f) }),
    onSuccess: () => { toast(t("ref.adopted")); void qc.invalidateQueries({ queryKey: Q }); void qc.invalidateQueries({ queryKey: ["drugs"] }); onClose(); },
  });
  const need = (k: string) => miss.includes(k);
  const bad = !f.legalClass || (need("activeIngredient") && !f.activeIngredient.trim()) || (need("dosageForm") && !f.dosageForm.trim()) || (need("packSize") && !f.packSize.trim());
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (!bad) m.mutate(); }} data-testid="adopt-form">
        <div className="rounded-lg bg-muted/60 p-3 text-sm sm:col-span-2"><div className="font-medium">{row.nameEn} {row.nameAr && <bdi className="text-muted-foreground">· {row.nameAr}</bdi>}</div>
          <div className="text-xs text-muted-foreground"><bdi>{row.edaRegNo}</bdi> · <bdi>{row.strength ?? ""}</bdi> · <bdi>{row.dosageForm ?? ""}</bdi> · <bdi>{row.applicant ?? ""}</bdi></div>
          <p className="mt-1 text-xs">{t("ref.adoptNote")}</p></div>
        <Field label={t("ref.legalClass")} hint={t("ref.legalClassHint")}>{(id) => <Select id={id} required value={f.legalClass} onChange={(e) => setF({ ...f, legalClass: e.target.value })} data-testid="adopt-class"><option value="">{t("ref.choose")}</option><option value="RX">{t("ref.rx")}</option><option value="OTC">{t("ref.otc")}</option></Select>}</Field>
        <Field label={t("cat.schedule")}>{(id) => <Select id={id} value={f.controlledSchedule} onChange={(e) => setF({ ...f, controlledSchedule: e.target.value })}>{["NONE", "SCHEDULE_1", "SCHEDULE_2", "SCHEDULE_3", "SCHEDULE_4"].map((x) => <option key={x} value={x}>{x === "NONE" ? t("cat.notControlled") : x.replace("_", " ")}</option>)}</Select>}</Field>
        {need("activeIngredient") && <Field label={t("cat.ingredient")} hint={t("ref.missingHint")}>{(id) => <Input id={id} required value={f.activeIngredient} onChange={(e) => setF({ ...f, activeIngredient: e.target.value })} data-testid="adopt-ingredient" />}</Field>}
        {need("dosageForm") && <Field label={t("cat.form")} hint={t("ref.missingHint")}>{(id) => <Input id={id} required value={f.dosageForm} onChange={(e) => setF({ ...f, dosageForm: e.target.value })} />}</Field>}
        {need("packSize") && <Field label={t("cat.pack")} hint={t("ref.missingHint")}>{(id) => <Input id={id} required value={f.packSize} onChange={(e) => setF({ ...f, packSize: e.target.value })} />}</Field>}
        <Field label={t("ref.yourPrice")} hint={t("ref.yourPriceHint")}>{(id) => <Input id={id} inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,2})?" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} data-testid="adopt-price" />}</Field>
        <Field label={t("cat.category")}>{(id) => <Input id={id} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} />}</Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.coldChain} onChange={(e) => setF({ ...f, coldChain: e.target.checked })} />{t("cat.coldChain")}</label>
        <div className="sm:col-span-2"><ErrorNote error={m.error} /></div>
        <div className="flex justify-end gap-2 sm:col-span-2"><Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" disabled={m.isPending || bad} data-testid="adopt-submit">{t("ref.adopt")}</Button></div>
    </form>
  );
}

export function SupplierImport({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation(); const qc = useQueryClient(); const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const pv = useMutation({ mutationFn: (f: File) => uploadFile<{ valid: number; errorCount: number; warningCount: number; rowCount: number; issues: Array<{ rowNo: number | null; code: string; message: string; severity: string }>; unmapped: string[] }>("/catalogue/reference/supplier-import", f, { mode: "preview" }) });
  const ap = useMutation({ mutationFn: (f: File) => uploadFile<{ created: number; updated: number }>("/catalogue/reference/supplier-import", f, { mode: "apply" }), onSuccess: (r) => { toast(t("ref.supplier.done", { created: r.created, updated: r.updated })); void qc.invalidateQueries({ queryKey: ["drugs"] }); onClose(); } });
  const r = pv.data;
  return (
    <Modal open={open} onClose={onClose} title={t("ref.supplier.title")} wide>
      <div className="space-y-3" data-testid="supplier-import">
        <p className="text-sm text-muted-foreground">{t("ref.supplier.intro")}</p>
        <Field label={t("ref.supplier.file")} hint={t("ref.supplier.hint")}>{(id) => <input id={id} type="file" accept=".csv,.tsv,.txt,.xlsx" data-testid="supplier-file" onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); pv.reset(); if (f) pv.mutate(f); }} className="text-sm" />}</Field>
        <ErrorNote error={pv.error || ap.error} />
        {r && (
          <div className="space-y-2" data-testid="supplier-report">
            <p className="text-sm">{t("ref.supplier.rows", { valid: r.valid, total: r.rowCount })} · <span className={r.errorCount ? "font-semibold text-[hsl(var(--danger-text))]" : ""}>{t("ref.supplier.errors", { count: r.errorCount })}</span></p>
            {r.issues.length > 0 && <ul className="max-h-40 space-y-1 overflow-y-auto text-xs">{r.issues.slice(0, 50).map((x, i) => <li key={i}><bdi>{x.rowNo ? t("ref.supplier.row", { n: x.rowNo }) : t("ref.supplier.file")}</bdi> · <bdi>{x.code}</bdi> · {x.message}</li>)}</ul>}
          </div>
        )}
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button disabled={!file || !r || r.errorCount > 0 || r.valid === 0 || ap.isPending} onClick={() => file && ap.mutate(file)} data-testid="supplier-apply"><Upload aria-hidden className="size-4" />{t("ref.supplier.apply")}</Button></div>
      </div>
    </Modal>
  );
}

function MatchesPanel() {
  const { t } = useTranslation(); const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: [...Q, "matches"], queryFn: () => api<{ items: Array<{ id: string; matchedBy: string; brandName: string; nameEn: string; edaRegNo: string }> }>("/catalogue/reference/matches") });
  const scan = useMutation({ mutationFn: () => api<{ proposed: number }>("/catalogue/reference/matches/scan", { method: "POST", body: {} }), onSuccess: (r) => { toast(t("ref.matches.scanned", { count: r.proposed })); void qc.invalidateQueries({ queryKey: Q }); } });
  const decide = useMutation({ mutationFn: (v: { id: string; what: "confirm" | "dismiss" }) => api(`/catalogue/reference/matches/${v.id}/${v.what}`, { method: "POST", body: {} }), onSuccess: () => void qc.invalidateQueries({ queryKey: Q }) });
  return (
    <Card title={t("ref.matches.title")} actions={<Button size="sm" variant="outline" onClick={() => scan.mutate()} disabled={scan.isPending} data-testid="matches-scan"><Link2 aria-hidden className="size-3.5" />{t("ref.matches.scan")}</Button>}>
      <p className="mb-2 text-xs text-muted-foreground">{t("ref.matches.hint")}</p>
      <ErrorNote error={decide.error || scan.error} />
      {q.data?.items.length ? <ul className="space-y-2" data-testid="matches-list">{q.data.items.map((m) => (
        <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2 text-sm"><span><bdi className="font-medium">{m.brandName}</bdi> ↔ <bdi>{m.nameEn}</bdi> <Badge tone="info">{t(`ref.matches.by.${m.matchedBy}`)}</Badge> <bdi className="font-mono text-xs">{m.edaRegNo}</bdi></span>
          <span className="flex gap-2"><Button size="sm" onClick={() => decide.mutate({ id: m.id, what: "confirm" })} data-testid={`match-confirm-${m.id}`}>{t("ref.matches.confirm")}</Button><Button size="sm" variant="ghost" onClick={() => decide.mutate({ id: m.id, what: "dismiss" })}>{t("ref.matches.dismiss")}</Button></span></li>))}</ul> : <p className="text-sm text-muted-foreground">{t("ref.matches.none")}</p>}
    </Card>
  );
}

function ChangesPanel() {
  const { t } = useTranslation(); const qc = useQueryClient();
  const q = useQuery({ queryKey: [...Q, "changes"], queryFn: () => api<{ items: Array<{ drugId: string; brandName: string; origin: string; withdrawn: boolean; changes: Array<{ field: string; from: unknown; to: unknown }> }> }>("/catalogue/reference/changes") });
  const accept = useMutation({ mutationFn: (id: string) => api(`/catalogue/reference/changes/${id}/accept`, { method: "POST", body: {} }), onSuccess: () => { void qc.invalidateQueries({ queryKey: Q }); void qc.invalidateQueries({ queryKey: ["drugs"] }); } });
  if (!q.data?.items.length) return null;
  return (
    <Card title={t("ref.changes.title")}>
      <p className="mb-2 text-xs text-muted-foreground">{t("ref.changes.hint")}</p>
      <ErrorNote error={accept.error} />
      <ul className="space-y-2" data-testid="changes-list">{q.data.items.map((c) => (
        <li key={c.drugId} className="rounded-lg border p-2 text-sm"><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium"><bdi>{c.brandName}</bdi> {c.withdrawn && <Badge tone="bad">{t("ref.withdrawn")}</Badge>}</span>{!c.withdrawn && <Button size="sm" variant="outline" onClick={() => accept.mutate(c.drugId)} data-testid={`accept-${c.drugId}`}>{t("ref.changes.accept")}</Button>}</div>
          {c.changes.length > 0 && <ul className="mt-1 text-xs text-muted-foreground">{c.changes.map((x) => <li key={x.field}><bdi>{x.field}</bdi>: <bdi>{String(x.from ?? "")}</bdi> → <bdi>{String(x.to ?? "")}</bdi></li>)}</ul>}</li>))}</ul>
    </Card>
  );
}

/** The national medicine list inside the Catalogue: read-only for every pharmacy, default view. */
export function NationalList() {
  const { t } = useTranslation(); const { can } = useAuth();
  const [q, setQ] = useState(""); const [applied, setApplied] = useState(""); const [form, setForm] = useState(""); const [status, setStatus] = useState(""); const [adopted, setAdopted] = useState(""); const [open, setOpen] = useState<RefRow | null>(null);
  useEffect(() => { const id = setTimeout(() => setApplied(q), 300); return () => clearTimeout(id); }, [q]);
  const st = useQuery({ queryKey: [...Q, "status"], queryFn: () => api<RefStatus>("/catalogue/reference/status"), refetchInterval: 60_000 });
  const forms = useQuery({ queryKey: [...Q, "forms"], queryFn: () => api<string[]>("/catalogue/reference/forms") });
  const list = useInfiniteQuery({
    queryKey: [...Q, "drugs", applied, form, status, adopted], initialPageParam: "" as string,
    queryFn: ({ pageParam }) => api<ListPage>("/catalogue/reference/drugs", { query: { q: applied || undefined, form: form || undefined, status: status || undefined, adopted: adopted || undefined, cursor: pageParam || undefined, limit: 50 } }),
    getNextPageParam: (l) => l.nextCursor ?? undefined,
  });
  const rows = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const s = st.data; const reason = emptyReason(s);
  return (
    <div className="mt-3 space-y-4" data-testid="national-list">
      {s && (
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-2"><h2 className="text-base font-semibold">{t("ref.title")}</h2><Provenance s={s} /><SyncLine s={s} canSync={can("catalogue.write")} /></div>
            <a className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border px-3 text-sm hover:bg-muted" href={s.officialSearchUrl} target="_blank" rel="noreferrer noopener" data-testid="eda-link"><ExternalLink aria-hidden className="size-4" />{t("ref.edaSearch")}</a>
          </div>
          {s.attributionText && <p className="mt-3 rounded-lg bg-muted/50 p-2 text-xs text-muted-foreground" data-testid="ref-attribution" dir="ltr" lang="en">{s.attributionText}</p>}
        </Card>
      )}
      <Toolbar>
        <SearchInput label={t("common.search")} placeholder={t("ref.searchHint")} value={q} onChange={(e) => setQ(e.target.value)} className="w-full sm:w-96" data-testid="ref-search" />
        <Select aria-label={t("cat.form")} value={form} onChange={(e) => setForm(e.target.value)} className="w-48" data-testid="ref-form"><option value="">{t("ref.allForms")}</option>{forms.data?.map((x) => <option key={x} value={x}>{x}</option>)}</Select>
        <Select aria-label={t("ref.stateFilter")} value={status} onChange={(e) => setStatus(e.target.value)} className="w-44"><option value="">{t("ref.active")}</option><option value="WITHDRAWN">{t("ref.withdrawn")}</option><option value="ALL">{t("common.all")}</option></Select>
        <Select aria-label={t("ref.adoptFilter")} value={adopted} onChange={(e) => setAdopted(e.target.value)} className="w-44"><option value="">{t("common.all")}</option><option value="true">{t("ref.inMyCatalogue")}</option><option value="false">{t("ref.notAdopted")}</option></Select>
      </Toolbar>
      <ErrorNote error={list.error} />
      <Card className="p-0">
        {list.isLoading ? <TableSkeleton rows={6} cols={5} /> : (
          <Table hideOnPhone={[2, 3]} head={[t("ref.col.regNo"), t("common.product"), t("cat.ingredient"), t("cat.form"), t("ref.col.state"), ""]}
            empty={rows.length === 0 ? (reason ? <Empty hint={t(`ref.empty.${reason}.hint`)}>{t(`ref.empty.${reason}.title`)}</Empty> : <Empty>{t("ref.noMatch")}</Empty>) : null}>
            {rows.map((r) => (
              <tr key={r.itemKey} data-testid={`ref-row-${r.itemKey}`}>
                <Td className="font-mono text-xs" dir="ltr">{r.edaRegNo}</Td>
                <Td><div className="font-medium leading-tight">{r.nameEn}{r.nameAr && <bdi className="ms-2 text-muted-foreground">{r.nameAr}</bdi>}</div><div className="mt-0.5 text-xs text-muted-foreground"><bdi>{r.strength ?? ""}</bdi> · <bdi>{r.applicant ?? ""}</bdi></div></Td>
                <Td className="text-muted-foreground">{r.genericName ?? "—"}</Td><Td className="text-muted-foreground">{r.dosageForm ?? "—"}</Td>
                <Td><div className="flex flex-wrap gap-1">{r.status === "WITHDRAWN" ? <Badge tone="bad">{t("ref.withdrawn")}</Badge> : r.registrationStatus ? <Badge tone="good">{r.registrationStatus}</Badge> : null}{r.adoptedDrugId && <Badge tone="info">{t("ref.inMyCatalogue")}</Badge>}</div><div className="mt-0.5 text-[11px] text-muted-foreground"><bdi>v{r.version}</bdi> · <bdi>{r.sourceAsOf}</bdi></div></Td>
                <Td className="text-end">{can("catalogue.write") && canAdopt(r) && <Button size="sm" onClick={() => setOpen(r)} data-testid={`adopt-${r.itemKey}`}>{t("ref.adopt")}</Button>}</Td>
              </tr>))}
          </Table>
        )}
        {list.hasNextPage && <div className="border-t border-border/70 p-3 text-center"><Button variant="outline" size="sm" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage} data-testid="ref-more">{t("ref.loadMore")}</Button></div>}
      </Card>
      {can("catalogue.write") && <MatchesPanel />}
      <ChangesPanel />
      <AdoptModal row={open} onClose={() => setOpen(null)} />
    </div>
  );
}

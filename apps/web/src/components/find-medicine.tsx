import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { drugName, fmtMoney } from "@/lib/format";
import type { Drug, Page } from "@/lib/types";
import { Badge, Button, Input, Modal, cn } from "@/components/ui";
import "@/features/topbar/topbar-strings";

type PriceRow = { id: string; price: string; onHand: number };
const MIN = 2;

/** "Find a medicine" in the top bar (Ctrl or Cmd + K): search the catalogue by brand, active ingredient or barcode and read the details; the Clinic's "Find patient" in the same place and shape. */
export function FindMedicine() {
  const { t } = useTranslation();
  const { branchId, me } = useAuth();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen(true); } };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { const h = window.setTimeout(() => setTerm(q.trim()), 200); return () => window.clearTimeout(h); }, [q]);
  const enabled = open && term.length >= MIN;
  const drugs = useQuery({ queryKey: ["find-medicine", term], queryFn: () => api<Page<Drug>>("/catalogue/drugs", { query: { q: term, page: 1, pageSize: 8 } }), enabled });
  const prices = useQuery({ queryKey: ["find-medicine-price", branchId, term], queryFn: () => api<{ items: PriceRow[] }>("/catalogue/price-book", { query: { branchId, q: term, pageSize: 8 } }), enabled: enabled && !!branchId, retry: false });
  const byId = new Map((prices.data?.items ?? []).map((p) => [p.id, p]));
  const close = () => { setOpen(false); setQ(""); setTerm(""); };
  const label = t("topbar.findMedicine");
  return (
    <>
      <Button type="button" variant="outline" className="size-9 min-h-9 shrink-0 p-0 xl:hidden" aria-label={label} onClick={() => setOpen(true)}><Search aria-hidden className="size-4" /></Button>
      <button type="button" data-testid="find-medicine" className="hidden h-9 min-w-56 items-center gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 text-sm text-muted-foreground shadow-sm transition-colors hover:bg-muted xl:inline-flex" onClick={() => setOpen(true)} title={t("topbar.shortcut")}>
        <Search aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{label}</span><kbd className="hidden rounded border border-border bg-card px-1.5 text-[10px] lg:inline-flex">⌘K</kbd>
      </button>
      <Modal open={open} onClose={close} title={t("topbar.dialogTitle")} wide>
        <div className="space-y-3">
          <Input data-autofocus aria-label={label} placeholder={t("topbar.placeholder")} value={q} onChange={(e) => setQ(e.target.value)} />
          <p className="text-xs text-muted-foreground">{t("topbar.hint")}</p>
          {enabled && drugs.isLoading ? <p role="status" className="text-sm text-muted-foreground">{t("topbar.searching")}…</p> : null}
          {enabled && drugs.isError ? <p role="alert" className="text-sm text-[hsl(var(--destructive))]">{t("topbar.failed")}</p> : null}
          {enabled && drugs.data && !drugs.data.items.length ? <p role="status" className="text-sm text-muted-foreground">{t("topbar.none")}</p> : null}
          <ul className="max-h-[55vh] space-y-2 overflow-y-auto" aria-label={label}>
            {drugs.data?.items.map((d) => {
              const p = byId.get(d.id);
              return (
                <li key={d.id} className="rounded-lg border border-border/80 bg-card p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0"><div className="truncate font-medium">{drugName(d)} <bdi className="text-xs text-muted-foreground">{d.strength} · {d.dosageForm}</bdi></div>
                      <div className="text-xs text-muted-foreground">{t("topbar.ingredient")}: <bdi>{d.activeIngredient}</bdi> · {t("topbar.pack")}: <bdi>{d.packSize}</bdi></div></div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {d.rxOnly ? <Badge tone="warn">{t("topbar.rx")}</Badge> : d.otc ? <Badge tone="good">{t("topbar.otc")}</Badge> : null}
                      {d.controlledSchedule && d.controlledSchedule !== "NONE" ? <Badge tone="bad">{t("topbar.controlled")}</Badge> : null}
                      {d.coldChain ? <Badge tone="info">{t("topbar.cold")}</Badge> : null}
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className={cn("flex gap-4", !p && "text-muted-foreground")}>{p ? <><span>{t("topbar.price")}: <bdi className="font-semibold">{fmtMoney(p.price, me?.tenant.currency)}</bdi></span><span>{t("topbar.stock")}: <bdi className="font-semibold">{p.onHand}</bdi></span></> : <span>—</span>}</span>
                    <Link to={`/catalogue?q=${encodeURIComponent(drugName(d))}`} onClick={close} className="text-sm font-medium text-primary underline-offset-4 hover:underline">{t("topbar.openCatalogue")}</Link>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </Modal>
    </>
  );
}

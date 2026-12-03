import { useQuery } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { Button, Input, cn } from "@/components/ui";
import { drugName } from "@/lib/format";
import type { Customer, Drug, Page } from "@/lib/types";

/**
 * Typeahead as an ARIA 1.2 combobox: type 2+ characters, then arrow keys move through the matches, Enter picks, Escape closes.
 * Searching / no-match / error states are announced in a polite live region, so a screen-reader user hears what happened.
 */
function Typeahead<T extends { id: string }>({ label, placeholder, queryKey, fetcher, render, onPick }: { label: string; placeholder?: string; queryKey: string; fetcher: (q: string) => Promise<T[]>; render: (x: T) => ReactNode; onPick: (x: T) => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState(""); const [active, setActive] = useState(-1); const [closed, setClosed] = useState(false);
  const id = useId();
  const enabled = q.trim().length >= 2;
  const res = useQuery({ queryKey: [queryKey, q], queryFn: () => fetcher(q), enabled, retry: false });
  const items = enabled ? res.data ?? [] : [];
  const open = enabled && !closed && items.length > 0;
  const pick = (x: T) => { onPick(x); setQ(""); setActive(-1); };
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && items.length) { e.preventDefault(); setClosed(false); setActive((a) => (a + 1) % items.length); }
    else if (e.key === "ArrowUp" && items.length) { e.preventDefault(); setClosed(false); setActive((a) => (a <= 0 ? items.length - 1 : a - 1)); }
    else if (e.key === "Enter" && open && active >= 0 && items[active]) { e.preventDefault(); pick(items[active]!); }
    else if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); setClosed(true); setActive(-1); }
  };
  const status = !enabled ? "" : res.isFetching && !res.data ? t("pick.searching") : res.isError ? t("pick.failed") : res.data && !res.data.length ? t("pick.none", { q: q.trim() }) : open ? t("pick.count", { count: items.length }) : "";
  return (
    <div className="relative">
      <Input role="combobox" aria-label={label} aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list" aria-activedescendant={open && active >= 0 ? `${id}-o${active}` : undefined}
        type="search" autoComplete="off" placeholder={placeholder ?? label} value={q} onKeyDown={onKey} onChange={(e) => { setQ(e.target.value); setActive(-1); setClosed(false); }} onBlur={() => setTimeout(() => setClosed(true), 150)} onFocus={() => setClosed(false)} />
      <p role="status" aria-live="polite" className={cn("mt-1 text-xs text-muted-foreground", (!status || open) && "sr-only")}>{status}</p>
      <ul id={`${id}-list`} role="listbox" aria-label={label} hidden={!open} className="absolute inset-x-0 top-11 z-30 max-h-60 overflow-auto rounded-xl border border-border bg-card py-1 shadow-kx-3">
        {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events -- keys live on the combobox input (aria-activedescendant pattern) */}
        {open && items.map((x, i) => <li key={x.id} id={`${id}-o${i}`} role="option" aria-selected={i === active} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(x)} onMouseEnter={() => setActive(i)}
          className={cn("flex min-h-10 cursor-pointer items-center px-3 py-1.5 text-start text-sm", i === active && "bg-accent")}>{render(x)}</li>)}
      </ul>
    </div>
  );
}

export function CustomerPicker({ value, onChange, label }: { value: Customer | null; onChange: (c: Customer | null) => void; label?: string }) {
  const { t } = useTranslation();
  if (value) return <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm"><span>{t("rx.usingCustomer", { name: `${value.displayName}${value.phone ? ` · ${value.phone}` : ""}` })}</span><Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>{t("rx.clearCustomer")}</Button></div>;
  return <Typeahead<Customer> label={label ?? t("rx.pickCustomer")} queryKey="pick-customer" fetcher={async (q) => (await api<Page<Customer>>("/customers", { query: { q, pageSize: 6 } })).items} render={(c) => <span><span className="font-medium">{c.displayName}</span> <span className="text-muted-foreground" dir="ltr">{c.phone ?? ""} {c.customerNo ?? ""}</span></span>} onPick={onChange} />;
}

export interface PrescriberLite { id: string; name: string; licenceNo: string; verified: boolean; specialty: string | null }
export function PrescriberPicker({ value, onChange }: { value: PrescriberLite | null; onChange: (p: PrescriberLite | null) => void }) {
  const { t } = useTranslation();
  if (value) return <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm"><span>{value.name} · <bdi>{value.licenceNo}</bdi> {value.verified && "✔"}</span><Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>{t("rx.clearCustomer")}</Button></div>;
  return <Typeahead<PrescriberLite> label={t("rx.pickPrescriber")} queryKey="pick-prescriber" fetcher={async (q) => (await api<Page<PrescriberLite>>("/prescribers", { query: { q, pageSize: 6 } })).items} render={(p) => <span><span className="font-medium">{p.name}</span> <span className="text-muted-foreground" dir="ltr">{p.licenceNo}</span></span>} onPick={onChange} />;
}

export function DrugPicker({ onPick, label, filter, className }: { onPick: (d: Drug) => void; label: string; filter?: Record<string, string>; className?: string }) {
  return <div className={cn(className)}><Typeahead<Drug> label={label} queryKey="pick-drug" fetcher={async (q) => (await api<Page<Drug>>("/catalogue/drugs", { query: { q, pageSize: 8, ...filter } })).items} render={(d) => <span><span className="font-medium">{drugName(d)}</span> <span className="text-muted-foreground"><bdi>{d.strength}</bdi> · {d.dosageForm}</span></span>} onPick={onPick} /></div>;
}

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui";
import { identityMatchBody, type IdentityForm, type IdentityMatchResponse, type IdentityOutcome } from "@/lib/identity-match";

const TONE: Record<IdentityOutcome, "good" | "warn" | "bad" | "neutral"> = { VERIFIED_EXISTING: "good", POSSIBLE_MATCH: "warn", CONFLICT: "bad", NO_MATCH: "neutral", INSUFFICIENT_INFO: "neutral" };
const SHOWN = ["nationalId", "mobile", "name", "dob", "sex"] as const;

/** "Possible existing customers": debounced lookup while the new-customer form is filled. Identifiers arrive masked from the server. */
export function PossibleExistingCustomers({ form, onOpen }: { form: IdentityForm; onOpen?: (id: string) => void }) {
  const { t } = useTranslation();
  const body = identityMatchBody(form);
  const key = body ? JSON.stringify(body) : "";
  const [debounced, setDebounced] = useState("");
  useEffect(() => { const h = setTimeout(() => setDebounced(key), 400); return () => clearTimeout(h); }, [key]);
  const q = useQuery({ queryKey: ["customers", "identity-match", debounced], queryFn: () => api<IdentityMatchResponse>("/customers/identity/match", { body: JSON.parse(debounced) }), enabled: !!debounced && debounced === key, staleTime: 15_000 });
  const rows = q.data?.candidates ?? [];
  if (!debounced || !rows.length) return null;
  return (
    <section aria-live="polite" aria-label={t("cus.pe.title")} className="rounded-xl border border-[hsl(var(--warning)/0.4)] bg-[hsl(var(--warning)/0.1)] p-3 text-sm sm:col-span-2">
      <p className="font-medium">{t("cus.pe.title")}</p>
      <p className="mb-2 text-xs text-muted-foreground">{t("cus.pe.hint")}</p>
      <ul className="space-y-2">
        {rows.slice(0, 5).map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border/60 bg-card/60 p-2">
            <span className="font-medium" dir="auto">{c.masked.name ?? "—"}</span>
            <span className="font-mono text-xs text-muted-foreground" dir="ltr">{c.customerNo ?? ""} {c.masked.phone ?? ""} {c.masked.nationalId ?? ""}</span>
            <Badge tone={TONE[c.outcome]}>{t(`cus.pe.outcome.${c.outcome}`)}</Badge>
            <span className="flex flex-wrap gap-1">{c.reasons.filter((r) => (SHOWN as readonly string[]).includes(r.attribute) && (r.result === "agree" || r.result === "disagree")).map((r) => <span key={r.attribute} className={`rounded-full border px-1.5 py-0.5 text-[11px] ${r.result === "agree" ? "border-[hsl(var(--success)/0.4)] text-[hsl(var(--success-text,var(--foreground)))]" : "border-border text-muted-foreground line-through"}`}>{t(`cus.pe.attr.${r.attribute}`)}</span>)}</span>
            {onOpen && <button type="button" className="ms-auto text-xs font-medium underline underline-offset-2" onClick={() => onOpen(c.id)}>{t("cus.useExisting")}</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}

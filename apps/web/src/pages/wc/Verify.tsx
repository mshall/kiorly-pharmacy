import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { CheckCircle2, XCircle } from "lucide-react";
import { Card } from "@/components/ui";
import { fmtDateTime } from "@/lib/format";

/** S17 public page behind a document's QR code: genuine or not, with the pharmacy, the type and the date (never the content). */
export function Verify() {
  const { code = "" } = useParams(); const { t } = useTranslation();
  const q = useQuery({ queryKey: ["verify", code], queryFn: async () => { const r = await fetch(`/api/v1/verify/${encodeURIComponent(code)}`); return (await r.json()) as { valid: boolean; pharmacy?: string; docType?: string; issuedAt?: string }; } });
  return (<main className="mx-auto max-w-md p-4 pt-12">
    <Card>{q.isLoading ? <p aria-busy="true">{t("common.loading")}</p> : q.data?.valid
      ? <div className="space-y-2 text-center"><CheckCircle2 aria-hidden className="mx-auto size-12 text-[hsl(var(--success))]" /><h1 className="text-xl font-semibold">{t("wc.doc.genuine")}</h1><p>{q.data.pharmacy}</p><p className="text-sm text-muted-foreground">{t(`wc.doc.type.${q.data.docType}`)} · {fmtDateTime(q.data.issuedAt)}</p><p className="font-mono text-xs" dir="ltr">{code}</p></div>
      : <div className="space-y-2 text-center"><XCircle aria-hidden className="mx-auto size-12 text-[hsl(var(--danger-text))]" /><h1 className="text-xl font-semibold">{t("wc.doc.notFound")}</h1><p className="text-sm text-muted-foreground">{t("wc.doc.notFoundHint")}</p></div>}</Card>
  </main>);
}

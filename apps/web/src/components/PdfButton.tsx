import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FileText } from "lucide-react";
import { Button, errorMessage } from "@/components/ui";
import { openPdf } from "@/lib/print";
import { useToast } from "@/lib/toast";

/** S17: real server PDF (Arabic shaped, verification QR). If the server has no font yet, the toast says so and the HTML print stays. */
export function PdfButton({ path, label, size }: { path: string; label: string; size?: "sm" }) {
  const { t, i18n } = useTranslation(); const toast = useToast(); const [busy, setBusy] = useState(false);
  return <Button size={size} variant="outline" disabled={busy} onClick={() => { setBusy(true); openPdf(path, { lang: i18n.language === "en" ? "en" : "ar" }).catch((e) => toast(errorMessage(e, t as never), "err")).finally(() => setBusy(false)); }}><FileText aria-hidden className="size-4" />{label}</Button>;
}

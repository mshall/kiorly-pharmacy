import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, Modal } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { fmtMoney } from "@/lib/format";
import { posUnsentForSignOut } from "@/lib/pos-offline-store";
import { buildPosQueueExport, signOutDecision, summarizeUnsentPosSales, type UnsentSummary } from "@/lib/pos-signout-guard";

/**
 * Sign-out with unsent POS sales (W424). Nothing is wiped: the queue stays encrypted on this device for the same cashier's next sign-in.
 * With unsent sales a blocking confirmation says how many and for how much; the safe choice (stay signed in) has the focus and Escape.
 */
export function useGuardedSignOut(): { request: () => void; dialog: ReactNode } {
  const { me, logout } = useAuth(); const { t } = useTranslation();
  const [state, setState] = useState<{ summary: UnsentSummary | null; exported: boolean; exportFailed: boolean } | null>(null);
  const request = () => {
    void (async () => {
      try {
        const u = await posUnsentForSignOut(me?.user.id ?? "");
        const d = signOutDecision(summarizeUnsentPosSales(u.ops, u.legacy));
        if (d.kind === "proceed") { logout(); return; }
        setState({ summary: d.summary, exported: false, exportFailed: false });
      } catch {
        setState({ summary: null, exported: false, exportFailed: false }); // the device queue could not be read: do not claim "nothing to lose"
      }
    })();
  };
  const doExport = async () => {
    try {
      const u = await posUnsentForSignOut(me?.user.id ?? "");
      const e = buildPosQueueExport(u.ops, u.legacy, new Date());
      const url = URL.createObjectURL(new Blob([e.json], { type: e.mime }));
      const a = document.createElement("a"); a.href = url; a.download = e.filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setState((s) => (s ? { ...s, exported: true, exportFailed: false } : s));
    } catch { setState((s) => (s ? { ...s, exportFailed: true } : s)); }
  };
  const dialog = (
    <Modal open={!!state} onClose={() => setState(null)} title={t("auth.signOutUnsentTitle")}>
      {state && (
        <div className="space-y-3 text-sm" data-testid="signout-unsent">
          <p role="alert" className="font-medium">{state.summary ? t("auth.signOutUnsentBody", { count: state.summary.count, total: fmtMoney(state.summary.total) }) : t("auth.signOutUnsentUnknown")}</p>
          <p className="text-muted-foreground">{t("auth.signOutUnsentSafe")}</p>
          {state.summary && state.summary.unreadableTotals > 0 && <p className="text-muted-foreground">{t("auth.signOutUnsentUnreadable", { count: state.summary.unreadableTotals })}</p>}
          {state.exported && <p className="text-muted-foreground" data-testid="signout-exported">{t("auth.signOutExported")}</p>}
          {state.exportFailed && <p role="alert" className="text-[hsl(var(--danger-text))]">{t("auth.signOutExportFailed")}</p>}
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button data-autofocus onClick={() => setState(null)}>{t("auth.signOutStay")}</Button>
            <Button variant="outline" data-testid="signout-export" onClick={() => void doExport()}>{t("auth.signOutExport")}</Button>
            <Button variant="danger" data-testid="signout-anyway" onClick={() => { setState(null); logout(); }}>{t("auth.signOutAnyway")}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
  return { request, dialog };
}

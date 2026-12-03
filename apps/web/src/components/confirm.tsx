import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, Modal } from "@/components/ui";

/** One confirmation pattern for every destructive action (cancel, void, delete, revoke, merge): a native dialog, focus starts on "Keep" (the safe choice), Escape keeps. */
export interface ConfirmOptions { title: string; body?: ReactNode; confirmLabel?: string; danger?: boolean }
type Ask = (o: ConfirmOptions) => Promise<boolean>;
const Ctx = createContext<Ask>(async () => true);
export const useConfirm = () => useContext(Ctx);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((v: boolean) => void) | null>(null);
  const ask = useCallback<Ask>((o) => new Promise<boolean>((res) => { resolver.current?.(false); resolver.current = res; setOpts(o); }), []);
  const done = (v: boolean) => { resolver.current?.(v); resolver.current = null; setOpts(null); };
  return (
    <Ctx.Provider value={ask}>
      {children}
      <Modal open={!!opts} onClose={() => done(false)} title={opts?.title ?? ""}>
        {opts?.body && <div className="text-sm text-muted-foreground">{opts.body}</div>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button variant="outline" data-autofocus onClick={() => done(false)}>{t("common.keep")}</Button>
          <Button variant={opts?.danger === false ? "primary" : "danger"} onClick={() => done(true)} data-testid="confirm-action">{opts?.confirmLabel ?? t("common.confirm")}</Button>
        </div>
      </Modal>
    </Ctx.Provider>
  );
}

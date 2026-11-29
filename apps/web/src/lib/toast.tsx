import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

interface ToastAction { label: string; onClick: () => void }
interface Toast { id: number; text: string; tone: "ok" | "err"; action?: ToastAction }
/** `action` adds a button to the toast (for example Undo); `ms` keeps it on screen longer than the default 4.5 s. */
type Push = (text: string, tone?: "ok" | "err", opts?: { action?: ToastAction; ms?: number }) => void;
const Ctx = createContext<Push>(() => undefined);
export const useToast = () => useContext(Ctx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setItems((x) => x.filter((i) => i.id !== id)), []);
  const push = useCallback<Push>((text, tone = "ok", opts) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, text, tone, action: opts?.action }]);
    setTimeout(() => dismiss(id), opts?.ms ?? 4500);
  }, [dismiss]);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div role="status" aria-live="polite" className="pointer-events-none fixed bottom-4 inset-e-4 z-50 flex max-w-[calc(100vw-2rem)] flex-col gap-2">
        {items.map((i) => (
          <div key={i.id} className={`pointer-events-auto flex items-center gap-3 rounded-md px-4 py-3 text-sm shadow-lg ${i.tone === "ok" ? "bg-primary text-primary-foreground" : "bg-destructive text-destructive-foreground"}`}>
            <span>{i.text}</span>
            {i.action && <button type="button" className="min-h-8 shrink-0 rounded px-2 font-semibold underline underline-offset-2 hover:bg-white/15" onClick={() => { dismiss(i.id); i.action!.onClick(); }}>{i.action.label}</button>}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Check, ChevronDown, Globe } from "lucide-react";
import { useTranslation } from "react-i18next";
import { KX_CONTROL_CLASS, kxMenuNext } from "@/brand/components/web/KxControls";
import { LanguageToggle } from "@/brand/ui-kit";
import { enabledLangs, langFlagsVersion, setLang, subscribeLangFlags, type Lang } from "@/lib/i18n";

/** Each language in its own language (autonym). No flags: a flag is a country, not a language. */
export const LANGUAGE_AUTONYMS: ReadonlyArray<{ code: Lang; name: string; short: string }> = [
  { code: "ar", name: "العربية", short: "AR" },
  { code: "en", name: "English", short: "EN" },
  { code: "fr", name: "Français", short: "FR" },
  { code: "es", name: "Español", short: "ES" },
];

/** The options shown for the current flags (ar and en always; fr and es only when their org flag is ON). */
export const visibleLanguages = (enabled: readonly Lang[]) => LANGUAGE_AUTONYMS.filter((l) => enabled.includes(l.code));

/**
 * Language control used by the header, sign-in, onboarding and supplier pages. With only Arabic and English on it is the existing toggle;
 * with French or Spanish on it is a four-option menu. Choosing a language calls setLang, which changes i18n, lang/dir and the saved choice only:
 * no navigation, no refetch, no mutation, so the screen, filters, selected patient, drafts and any POS state are untouched.
 */
export function LanguageSwitch({ className }: { className?: string }) {
  useSyncExternalStore(subscribeLangFlags, langFlagsVersion);
  const opts = visibleLanguages(enabledLangs());
  if (opts.length <= 2) return <LanguageToggle onChange={setLang} className={className} />;
  return <LanguageMenu options={opts} className={className} />;
}

export function LanguageMenu({ options, className }: { options: ReadonlyArray<{ code: Lang; name: string; short: string }>; className?: string }) {
  const { t, i18n } = useTranslation();
  const cur = (options.find((o) => o.code === i18n.language) ?? options[1] ?? options[0]!).code;
  const curInfo = options.find((o) => o.code === cur)!;
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const items = useRef<Array<HTMLButtonElement | null>>([]);
  const label = `${t("lang.label")}: ${curInfo.short} · ${curInfo.name}`;
  const close = useCallback((refocus: boolean) => { setOpen(false); if (refocus) btn.current?.focus(); }, []);

  useEffect(() => {
    if (!open) return;
    const idx = Math.max(0, options.findIndex((l) => l.code === cur));
    const raf = requestAnimationFrame(() => items.current[idx]?.focus());
    const down = (e: PointerEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", down);
    return () => { cancelAnimationFrame(raf); document.removeEventListener("pointerdown", down); };
  }, [open, cur, options]);

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); close(true); return; }
    if (e.key === "Tab") { setOpen(false); return; }
    const at = items.current.findIndex((el) => el === document.activeElement);
    const n = kxMenuNext(e.key, at < 0 ? 0 : at, options.length);
    if (n >= 0) { e.preventDefault(); items.current[n]?.focus(); }
  };
  const pick = (code: Lang) => { if (code !== cur) setLang(code); close(true); };

  return (
    <div ref={root} className="relative inline-flex" data-kx-lang-menu data-testid="language-menu">
      <button
        ref={btn} type="button" data-kx-control="language" data-lang={cur} aria-label={label} title={label}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        className={`${KX_CONTROL_CLASS} ${className ?? ""}`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setOpen(true); } }}
      >
        <Globe aria-hidden className="size-[18px] shrink-0" />
        <span aria-hidden className="text-xs font-semibold tabular-nums tracking-wide" dir="ltr">{curInfo.short}</span>
        <ChevronDown aria-hidden className={`size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <div id={id} role="menu" tabIndex={-1} aria-label={t("lang.label")} data-kx-menu onKeyDown={onMenuKey}
          className="absolute end-0 top-full z-50 mt-2 min-w-[11rem] rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-[var(--kx-shadow-3)]">
          {options.map((l, i) => (
            <button
              key={l.code} ref={(el) => { items.current[i] = el; }} type="button" role="menuitemradio" aria-checked={l.code === cur} data-kx-lang={l.code} lang={l.code} dir={l.code === "ar" ? "rtl" : "ltr"} tabIndex={-1}
              onClick={() => pick(l.code)}
              className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 text-start text-sm font-medium outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span>{l.name}</span>
              <Check aria-hidden className={`size-4 shrink-0 text-primary ${l.code === cur ? "opacity-100" : "opacity-0"}`} />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

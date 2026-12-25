import { usePageTitle } from "@/lib/page-title";
import { useQuery } from "@tanstack/react-query";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import "@/features/my-website/my-website-strings";
import "@/features/subscription/subscription-strings";
import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { LanguageSwitch } from "@/components/LanguageSwitch";
import { Button, Select, cn } from "@/components/ui";
import { posQueuedCount } from "@/lib/pos-offline-store";
import { useGuardedSignOut } from "@/components/SignOutGuard";
import { routeDeniedReason } from "@/lib/route-access";
import { api } from "@/lib/api";
import { SetupBar, SetupChecklist } from "@/setup/setup-core";
import { homeUrlFromEnv, LOCAL_HOME_URL, switchWorkspaceHref } from "@/lib/kiorly-home";
import { OrgIdentityBar } from "@/components/org-identity-bar";
import { FindMedicine } from "@/components/find-medicine";
import { CommandPalette, RailToggle, useDensity, useRail } from "@/brand/cards/ShellKit";
import "@/features/topbar/topbar-strings";
import { KiorlyBrandLockup, KxControlPair, ThemeToggle } from "@/brand/ui-kit";
import { BadgeCheck, BarChart3, Bell, Bike, ClipboardList, HeartPulse, EllipsisVertical, BookLock, ScrollText, Landmark, Ticket, BookOpen, ShieldCheck, Boxes, Inbox, LayoutDashboard, LineChart, Link2, Lock, MessageSquareHeart, Megaphone, PackagePlus, Pill, Scale, ScanLine, Settings, Globe, ShieldPlus, Store, ShoppingCart, Truck, Users, type LucideIcon, Gauge, LifeBuoy } from "lucide-react";

interface NavItem { to: string; label: string; perm?: string; flag?: string; icon: LucideIcon; group: "" | "counter" | "clinical" | "stock" | "money" | "admin" }

export function useOnline(): boolean {
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => {
    const a = () => setOn(true), b = () => setOn(false);
    window.addEventListener("online", a); window.addEventListener("offline", b);
    return () => { window.removeEventListener("online", a); window.removeEventListener("offline", b); };
  }, []);
  return on;
}

export function Layout() {
  const { t } = useTranslation();
  usePageTitle(t("app.docTitle"));
  const { me, can, flag, branchId, setBranchId } = useAuth();
  const signOut = useGuardedSignOut();
  const switchHref = switchWorkspaceHref(homeUrlFromEnv({ VITE_KIORLY_HOME_URL: import.meta.env.VITE_KIORLY_HOME_URL as string | undefined, DEV: import.meta.env.DEV, localDefault: import.meta.env.DEV ? LOCAL_HOME_URL : undefined }));
  const online = useOnline();
  // the provider website workspace lives in Kiorly; only people who may change settings get the link, and the server checks every action
  const myWebsiteHref = can("settings.write") ? (import.meta.env.VITE_MY_WEBSITE_URL as string | undefined) : undefined;
  const [moreOpen, setMoreOpen] = useState(false);
  const unreadQ = useQuery({ queryKey: ["alerts-count"], queryFn: () => api<{ unread: number; critical: number }>("/notifications/unread-count"), enabled: can("notifications.read"), refetchInterval: 60_000 });
  const queued = useQuery({ queryKey: ["offline-queue"], queryFn: () => posQueuedCount(me?.user.id ?? ""), enabled: !!me, refetchInterval: 5000 });
  const all: NavItem[] = [
    { to: "/", label: t("nav.dashboard"), icon: LayoutDashboard, group: "" },
    { to: "/guides", label: t("nav.guides"), icon: LifeBuoy, group: "" },
    { to: "/pos", label: t("nav.pos"), perm: "pos.sell", icon: ShoppingCart, group: "counter" },
    { to: "/customers", label: t("nav.customers"), perm: "customer.read", icon: Users, group: "counter" },
    { to: "/forms", label: t("nav.forms"), perm: "customer.read", flag: "pharmacy.digital_forms", icon: ClipboardList, group: "counter" },
    { to: "/orders", label: t("nav.orders"), perm: "orders.read", flag: "pharmacy.kiorly_orders", icon: Inbox, group: "counter" },
    { to: "/storefront", label: t("nav.storefront"), perm: "pos.sell", flag: "pharmacy.storefront", icon: Store, group: "counter" },
    { to: "/delivery", label: t("nav.delivery"), perm: "delivery.drive", flag: "pharmacy.delivery", icon: Bike, group: "counter" },
    { to: "/rx", label: t("nav.rx"), perm: "rx.read", icon: Pill, group: "clinical" },
    { to: "/rx/workstation", label: t("nav.erxWorkstation"), perm: "rx.read", icon: Pill, group: "clinical" },
    { to: "/care", label: t("nav.care"), perm: "customer.read", icon: HeartPulse, group: "clinical" },
    { to: "/feedback", label: t("nav.feedback"), perm: "customer.read", flag: "pharmacy.feedback", icon: MessageSquareHeart, group: "counter" },
    { to: "/controlled", label: t("nav.controlled"), perm: "controlled.read", icon: BookLock, group: "clinical" },
    { to: "/safety", label: t("nav.safety"), perm: "rx.read", icon: ShieldCheck, group: "clinical" },
    { to: "/catalogue", label: t("nav.catalogue"), perm: "catalogue.read", icon: BookOpen, group: "stock" },
    { to: "/inventory", label: t("nav.inventory"), perm: "inventory.read", icon: Boxes, group: "stock" },
    { to: "/receiving", label: t("nav.receiving"), perm: "inventory.receive", icon: PackagePlus, group: "stock" },
    { to: "/purchasing", label: t("nav.purchasing"), perm: "supplier.read", icon: Truck, group: "stock" },
    { to: "/serials", label: t("nav.serials"), perm: "inventory.read", flag: "pharmacy.serial_scan", icon: ScanLine, group: "stock" },
    { to: "/command-center", label: t("nav.commandCenter"), perm: "reports.read", flag: "pharmacy.analytics", icon: Gauge, group: "money" },
    { to: "/finance", label: t("nav.finance"), perm: "finance.read", icon: Landmark, group: "money" },
    { to: "/reconciliation", label: t("nav.reconciliation"), perm: "finance.reconcile", icon: Scale, group: "money" },
    { to: "/insurance", label: t("nav.insurance"), perm: "claims.manage", flag: "pharmacy.insurer_claims", icon: ShieldPlus, group: "money" },
    { to: "/promotions", label: t("nav.promotions"), perm: "promo.manage", icon: Ticket, group: "money" },
    { to: "/reports", label: t("nav.reports"), perm: "reports.read", icon: BarChart3, group: "money" },
    { to: "/analytics", label: t("nav.analytics"), perm: "reports.read", flag: "pharmacy.analytics", icon: LineChart, group: "money" },
    { to: "/notifications", label: t("nav.notifications"), perm: "notifications.read", icon: Bell, group: "admin" },
    { to: "/audit", label: t("nav.audit"), perm: "audit.read", icon: ScrollText, group: "admin" },
    { to: "/credentials", label: t("nav.credentials"), perm: "staff.manage", icon: BadgeCheck, group: "admin" },
    { to: "/privacy", label: t("nav.privacy"), perm: "settings.read", icon: Lock, group: "admin" },
    { to: "/growth", label: t("nav.growth"), icon: Megaphone, group: "money" },
    { to: "/kiorly-connect", label: t("kiorlyConnect.title", "Connect to Kiorly"), perm: "settings.write", icon: Link2, group: "admin" },
    { to: "/plan", label: t("sub.nav"), perm: "settings.read", icon: Landmark, group: "admin" },
    { to: "/settings", label: t("nav.settings"), perm: "settings.read", icon: Settings, group: "admin" },
  ];
  const { pathname } = useLocation();
  const go = useNavigate();
  const rail = useRail();
  const density = useDensity();
  // Direct-URL guard: a route whose nav entry is hidden for this user must say so, not sit on a skeleton fed by a 403.
  const routeDenied = me ? routeDeniedReason(pathname, all, can, flag) : null;
  const items = all.filter((i) => (!i.perm || can(i.perm)) && (!i.flag || flag(i.flag)));
  const groups = ["", "counter", "clinical", "stock", "money", "admin"].map((g) => ({ g, items: items.filter((i) => i.group === g) })).filter((x) => x.items.length);

  // The palette lists exactly what the sidebar lists (same permission and feature checks), plus two view preferences.
  const commands = [
    ...items.map((i) => ({ id: i.to, label: i.label, group: i.group ? t(`nav.group${i.group[0]!.toUpperCase()}${i.group.slice(1)}`) : undefined, run: () => void go(i.to) })),
    { id: "view.rail", label: t(rail.collapsed ? "shell.railExpand" : "shell.railCollapse"), run: rail.toggle },
    { id: "view.density", label: t(density.density === "compact" ? "shell.densityComfortable" : "shell.densityCompact"), run: density.toggle },
  ];

  return (
    <div className="min-h-screen md:flex">
      <CommandPalette shift commands={commands} labels={{ title: t("shell.palette"), placeholder: t("shell.paletteHint"), empty: t("shell.paletteEmpty") }} />
      <a href="#main" className="skip-link">{t("common.skip")}</a>
      <nav data-kx-rail={rail.state} aria-label={t("nav.main")} className="no-print border-b border-border bg-card md:sticky md:top-0 md:h-screen md:w-60 md:shrink-0 md:overflow-y-auto md:border-b-0 md:border-e">
        <div className="hidden justify-center pt-3 lg:flex"><RailToggle collapsed={rail.collapsed} onToggle={rail.toggle} expandLabel={t("shell.railExpand")} collapseLabel={t("shell.railCollapse")} /></div>
        <div className="px-4 py-3 md:py-4" data-kx-hide><KiorlyBrandLockup height={36} /></div>
        <div className="flex gap-1 overflow-x-auto px-2 pb-2 md:flex-col md:gap-0 md:overflow-visible">
          {groups.map(({ g, items: gi }) => (
            <ul key={g || "root"} className="flex gap-1 md:mb-2 md:flex-col">
              {g && <li data-kx-hide aria-hidden className="hidden px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground md:block rtl:normal-case rtl:tracking-normal">{t(`nav.group${g[0]!.toUpperCase()}${g.slice(1)}`)}</li>}
              {gi.map((i) => (
                <li key={i.to}>
                  <NavLink to={i.to} end={i.to === "/"} title={rail.collapsed ? i.label : undefined} className={({ isActive }) => cn("relative flex min-h-10 items-center gap-3 whitespace-nowrap rounded-lg px-3 text-sm text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground", isActive && "bg-accent font-semibold text-accent-foreground before:absolute before:inset-y-2 before:inset-s-0 before:w-[3px] before:rounded-full before:bg-primary")}>
                    <i.icon aria-hidden="true" className="size-[18px] shrink-0" /><span data-kx-hide>{i.label}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          ))}
          {myWebsiteHref ? (
            <a href={myWebsiteHref} data-testid="nav-my-website" title={rail.collapsed ? t("myWebsite.nav") : undefined} className="flex min-h-10 items-center gap-3 whitespace-nowrap rounded-lg px-3 text-sm text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"><Globe aria-hidden="true" className="size-[18px] shrink-0" /><span data-kx-hide>{t("myWebsite.nav")}</span></a>
          ) : null}
        </div>
      </nav>
      <div className="min-w-0 flex-1">
        <header className="no-print z-20 flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border bg-card/90 px-3 py-2 backdrop-blur-sm sm:px-4 md:sticky md:top-0 2xl:flex-nowrap">
          <div className="order-1 flex min-w-0 flex-1 items-center gap-2 max-lg:basis-full 2xl:flex-none" data-testid="topbar-identity">
            {me ? <OrgIdentityBar name={me.tenant.name} planLabel={t(`sub.ed_${me.tenant.edition}`, { defaultValue: me.tenant.edition })} className="min-w-0 flex-1 sm:max-w-sm sm:flex-none" /> : null}
            {can("catalogue.read") ? <FindMedicine /> : null}
          </div>
          <div className="order-3 flex w-full min-w-0 items-center gap-2 2xl:order-2 2xl:w-auto 2xl:flex-1 2xl:flex-wrap">
            {me && me.branches.length > 1 && !me.user.branchId ? (
              <label className="flex min-w-0 flex-1 items-center gap-2 text-sm 2xl:flex-none">{t("common.branch")}
                <Select aria-label={t("common.branch")} value={branchId ?? ""} onChange={(e) => setBranchId(e.target.value)} className="min-w-0 flex-1 2xl:w-44 2xl:flex-none">{me.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
              </label>
            ) : <span className="min-w-0 flex-1 text-sm text-muted-foreground [overflow-wrap:anywhere] 2xl:flex-none 2xl:truncate">{me?.branches.find((b) => b.id === branchId)?.name}</span>}
            <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset", online ? "bg-[hsl(var(--success)/0.12)] text-[hsl(var(--success))] ring-[hsl(var(--success)/0.25)]" : "bg-[hsl(var(--danger-text)/0.12)] text-[hsl(var(--danger-text))] ring-[hsl(var(--danger-text)/0.28)]")} data-testid="online-status"><span aria-hidden className={cn("size-1.5 rounded-full", online ? "bg-[hsl(var(--success))]" : "bg-[hsl(var(--danger-text))]")} />{online ? t("common.online") : t("common.offline")}</span>
            {!!queued.data && <span className="rounded-full bg-[hsl(var(--warning)/0.18)] px-2 py-0.5 text-xs font-semibold text-[hsl(var(--warning))]">{t("pos.queued", { count: queued.data })}</span>}
          </div>
          <div className="order-2 flex shrink-0 items-center gap-1 2xl:order-3 2xl:ms-auto 2xl:gap-2">
            {can("notifications.read") && <Link to="/notifications" className="relative inline-flex size-11 sm:size-8 items-center justify-center rounded-lg border border-input text-muted-foreground hover:bg-muted hover:text-foreground"><Bell aria-hidden className="size-4" /><span className="sr-only">{t("nav.notifications")}</span>{!!unreadQ.data?.unread && <span className={cn("absolute -inset-e-1 -top-1 grid min-w-4 place-items-center rounded-full px-1 text-[10px] font-bold text-white", unreadQ.data.critical ? "bg-[hsl(0_74%_42%)]" : "bg-primary")}>{unreadQ.data.unread > 99 ? "99+" : unreadQ.data.unread}</span>}</Link>}
            <KxControlPair><ThemeToggle labels={{ theme: t("theme.label"), light: t("theme.light"), dark: t("theme.dark"), system: t("theme.system") }} /><LanguageSwitch /></KxControlPair>
            <button type="button" className="inline-flex size-11 items-center justify-center rounded-lg border border-input text-muted-foreground hover:bg-muted hover:text-foreground 2xl:hidden" aria-expanded={moreOpen} aria-controls="topbar-more" aria-label={t("topbar.more")} data-testid="topbar-more" onClick={() => setMoreOpen((v) => !v)}><EllipsisVertical aria-hidden className="size-5" /></button>
          </div>
          <div id="topbar-more" className={cn("order-4 w-full flex-wrap items-center justify-end gap-2 border-t border-border/60 pt-2 motion-safe:animate-in motion-safe:fade-in 2xl:order-4 2xl:flex 2xl:w-auto 2xl:border-0 2xl:pt-0", moreOpen ? "flex" : "hidden")} data-testid="topbar-more-panel">
            <span className="hidden text-sm sm:inline">{me?.user.displayName} · {me ? t(`roles.${me.user.role}`) : ""}</span>
            {switchHref ? <a href={switchHref} data-testid="switch-workspace" className="inline-flex h-8 items-center rounded-lg px-2 text-sm font-medium text-primary underline-offset-4 hover:underline">{t("auth.switchWorkspace")}</a> : null}
            <Button variant="outline" size="sm" onClick={signOut.request}>{t("auth.logout")}</Button>
          </div>
        </header>
        {signOut.dialog}
        <main id="main" tabIndex={-1} className="p-4 md:p-6">
          <SetupBar onEntity={setBranchId} />
          {pathname === "/" && !routeDenied ? <SetupChecklist /> : null}
          {routeDenied ? (
            <div role="alert" data-testid="route-denied" className="mx-auto mt-16 max-w-md space-y-3 text-center">
              <h1 className="text-xl font-semibold">{routeDenied === "flag" ? t("common.featureOffTitle") : t("common.noAccessTitle")}</h1>
              <p className="text-sm text-muted-foreground">{routeDenied === "flag" ? t("common.featureOffBody") : t("common.noAccessBody")}</p>
              <Link to="/" className="inline-block text-sm font-medium text-primary underline-offset-2 hover:underline">{t("nav.dashboard")}</Link>
            </div>
          ) : <Outlet />}
        </main>
      </div>
    </div>
  );
}

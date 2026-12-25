import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Suspense, lazy, useEffect, type ReactNode } from "react";
import { AuthProvider, useAuth } from "@/lib/auth";
import { ToastProvider } from "@/lib/toast";
import { ConfirmProvider } from "@/components/confirm";
import { Layout } from "@/components/Layout";
import { DeployVersionBanner } from "@/components/deploy-version-banner";
import { Spinner } from "@/components/ui";
import { registerServiceWorker } from "@/lib/offline";
import { Login, Signup } from "@/pages/Login";
import { AuthCallback } from "@/pages/AuthCallback";
import { MfaRequired } from "@/pages/MfaRequired";
import { Dashboard } from "@/pages/Dashboard";
import { Pos } from "@/pages/Pos";
import { Serials } from "@/pages/wc/Serials";
import { Delivery } from "@/pages/wc/Delivery";
import { Insurance } from "@/pages/wc/Insurance";
import { Forms } from "@/pages/wc/Forms";
import { Analytics } from "@/pages/wc/Analytics";
import { CommandCenter } from "@/pages/wc/CommandCenter";
import { Credentials } from "@/pages/wc/Credentials";
import { Reconciliation } from "@/pages/wc/Reconciliation";
import { Verify } from "@/pages/wc/Verify";
import { Privacy } from "@/pages/wc/Privacy";
import { Care } from "@/pages/wc/Care";
import { Feedback, FeedbackPublic } from "@/pages/wc/Feedback";
import { Shop, StorefrontOrders } from "@/pages/wc/Storefront";


/**
 * Route-level code splitting (UX pass, 3 Dec 2026): the till (POS, dashboard, sign-in, layout) stays in the first download; back-office pages load on demand.
 * Once the app is idle every page chunk is prefetched, so the service worker's runtime cache holds them and the whole app still opens offline after one online visit.
 */
const PAGES = {
  SupplierOrder: () => import("@/pages/SupplierOrder").then((x) => ({ default: x.SupplierOrder })),
  Catalogue: () => import("@/pages/Catalogue").then((x) => ({ default: x.Catalogue })),
  Inventory: () => import("@/pages/Inventory").then((x) => ({ default: x.Inventory })),
  Receiving: () => import("@/pages/Receiving").then((x) => ({ default: x.Receiving })),
  RxQueue: () => import("@/pages/RxQueue").then((x) => ({ default: x.RxQueue })),
  ErxWorkstation: () => import("@/pages/ErxWorkstation").then((x) => ({ default: x.ErxWorkstation })),
  RxDetail: () => import("@/pages/RxDetail").then((x) => ({ default: x.RxDetail })),
  DispensingPage: () => import("@/pages/RxDetail").then((x) => ({ default: x.DispensingPage })),
  Purchasing: () => import("@/pages/Purchasing").then((x) => ({ default: x.Purchasing })),
  Orders: () => import("@/pages/Orders").then((x) => ({ default: x.Orders })),
  Reports: () => import("@/pages/Reports").then((x) => ({ default: x.Reports })),
  Settings: () => import("@/pages/Settings").then((x) => ({ default: x.Settings })),
  Onboarding: () => import("@/pages/Onboarding").then((x) => ({ default: x.Onboarding })),
  Customers: () => import("@/pages/Customers").then((x) => ({ default: x.Customers })),
  Controlled: () => import("@/pages/Controlled").then((x) => ({ default: x.Controlled })),
  Safety: () => import("@/pages/Safety").then((x) => ({ default: x.Safety })),
  Promotions: () => import("@/pages/Promotions").then((x) => ({ default: x.Promotions })),
  Finance: () => import("@/pages/Finance").then((x) => ({ default: x.Finance })),
  Audit: () => import("@/pages/Audit").then((x) => ({ default: x.Audit })),
  Notifications: () => import("@/pages/Notifications").then((x) => ({ default: x.Notifications })),
  KiorlyConnect: () => import("@/pages/KiorlyConnect").then((x) => ({ default: x.KiorlyConnect })),
  KiorlyFrontDoor: () => import("@/pages/KiorlyFrontDoor").then((x) => ({ default: x.KiorlyFrontDoor })),
  GrowthPage: () => import("@/features/growth/GrowthPage").then((x) => ({ default: x.GrowthPage })),
  Plan: () => import("@/pages/Plan").then((x) => ({ default: x.Plan })),
  Guides: () => import("@/pages/Guides").then((x) => ({ default: x.Guides })),
} as const;
const SupplierOrder = lazy(PAGES.SupplierOrder);
const PassportPortalPage = lazy(() => import("@/features/passport-portal/PassportPortalPage").then((m) => ({ default: m.PassportPortalPage })));
const Catalogue = lazy(PAGES.Catalogue);
const Inventory = lazy(PAGES.Inventory);
const Receiving = lazy(PAGES.Receiving);
const RxQueue = lazy(PAGES.RxQueue);
const ErxWorkstation = lazy(PAGES.ErxWorkstation);
const RxDetail = lazy(PAGES.RxDetail);
const DispensingPage = lazy(PAGES.DispensingPage);
const Purchasing = lazy(PAGES.Purchasing);
const Orders = lazy(PAGES.Orders);
const Reports = lazy(PAGES.Reports);
const Settings = lazy(PAGES.Settings);
const Onboarding = lazy(PAGES.Onboarding);
const Customers = lazy(PAGES.Customers);
const Controlled = lazy(PAGES.Controlled);
const Safety = lazy(PAGES.Safety);
const Promotions = lazy(PAGES.Promotions);
const Finance = lazy(PAGES.Finance);
const Audit = lazy(PAGES.Audit);
const Notifications = lazy(PAGES.Notifications);
const MarketplaceConnect = lazy(PAGES.KiorlyConnect);
const MarketplaceFrontDoor = lazy(PAGES.KiorlyFrontDoor);
const GrowthPage = lazy(PAGES.GrowthPage);
const Plan = lazy(PAGES.Plan);
const Guides = lazy(PAGES.Guides);
/** Signed-in staff only: public pages (sign-in, the supplier order page) never download the back office. */
function PrefetchPages() {
  useEffect(() => { const w = window as Window & { requestIdleCallback?: (cb: () => void) => number }; const id = w.requestIdleCallback ? w.requestIdleCallback(prefetchPages) : window.setTimeout(prefetchPages, 3000); return () => { if (!w.requestIdleCallback) clearTimeout(id); }; }, []);
  return null;
}
function prefetchPages() { for (const load of Object.values(PAGES)) void load().catch(() => undefined); }
/** Reserves the page area while a chunk loads, so nothing jumps (no layout shift). */
const PageFallback = () => <div className="grid min-h-[60vh] place-items-center" aria-busy="true"><Spinner /></div>;

const qc = new QueryClient({ /** networkMode "always": the till must keep running (and queue sales) while offline; react-query would otherwise pause mutations. */
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 15_000, networkMode: "always" }, mutations: { networkMode: "always" } } });

function Guard({ children }: { children: ReactNode }) {
  const { signedIn, loading, me, mfaRequired } = useAuth();
  if (mfaRequired) return <MfaRequired />;
  if (loading) return <div className="grid min-h-screen place-items-center"><Spinner /></div>;
  if (!signedIn) return <Navigate to="/login" replace />;
  if (me && !me.tenant.onboarded && me.permissions.includes("settings.write")) return <Navigate to="/onboarding" replace />;
  return <><PrefetchPages />{children}</>;
}

/** Touch-first POS PWA + back-office. Routes are permission/flag aware (the API enforces; the UI only avoids dead ends). */
export function App() {
  useEffect(() => { registerServiceWorker(); }, []);
  return (
    <QueryClientProvider client={qc}>
      <ToastProvider>
      <ConfirmProvider>
        <AuthProvider>
          <BrowserRouter>
            <Suspense fallback={<PageFallback />}>
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/signup" element={<Signup />} />
              <Route path="/auth/callback" element={<AuthCallback />} />
              <Route path="/supplier-orders/:token" element={<SupplierOrder />} />
              <Route path="/verify/:code" element={<Verify />} />
              <Route path="/feedback/:token" element={<FeedbackPublic />} />
              <Route path="/shop/:branchId" element={<Shop />} />
              <Route path="/p/:slug" element={<PassportPortalPage />} />
              <Route path="/onboarding" element={<Onboarding />} />
              <Route element={<Guard><Layout /></Guard>}>
                <Route index element={<Dashboard />} />
                <Route path="pos" element={<Pos />} />
                <Route path="rx" element={<RxQueue />} />
                <Route path="rx/workstation" element={<ErxWorkstation />} />
                <Route path="rx/workstation/:id" element={<ErxWorkstation />} />
                <Route path="rx/:id" element={<RxDetail />} />
                <Route path="dispensing/:id" element={<DispensingPage />} />
                <Route path="customers" element={<Customers />} />
                <Route path="controlled" element={<Controlled />} />
                <Route path="promotions" element={<Promotions />} />
                <Route path="finance" element={<Finance />} />
                <Route path="audit" element={<Audit />} />
                <Route path="notifications" element={<Notifications />} />
                <Route path="safety" element={<Safety />} />
                <Route path="orders" element={<Orders />} />
                <Route path="catalogue" element={<Catalogue />} />
                <Route path="inventory" element={<Inventory />} />
                <Route path="receiving" element={<Receiving />} />
                <Route path="purchasing" element={<Purchasing />} />
                <Route path="reports" element={<Reports />} />
                <Route path="plan" element={<Plan />} />
                <Route path="guides" element={<Guides />} />
                <Route path="settings" element={<Settings />} />
                <Route path="serials" element={<Serials />} />
                <Route path="delivery" element={<Delivery />} />
                <Route path="insurance" element={<Insurance />} />
                <Route path="forms" element={<Forms />} />
                <Route path="analytics" element={<Analytics />} />
                <Route path="command-center" element={<CommandCenter />} />
                <Route path="credentials" element={<Credentials />} />
                <Route path="reconciliation" element={<Reconciliation />} />
                <Route path="privacy" element={<Privacy />} />
                <Route path="care" element={<Care />} />
                <Route path="feedback" element={<Feedback />} />
                <Route path="storefront" element={<StorefrontOrders />} />
                <Route path="growth" element={<GrowthPage />} />
                <Route path="kiorly-connect" element={<MarketplaceFrontDoor />} />
                <Route path="kiorly-connect/steps" element={<MarketplaceConnect />} />
              </Route>
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            </Suspense>
            <DeployVersionBanner />
          </BrowserRouter>
        </AuthProvider>
      </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

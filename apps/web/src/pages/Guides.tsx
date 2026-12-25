import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { GuideViewer, toGuideLocale } from "@kiorly/ui-components/guides";
import "@kiorly/ui-components/styles.css";
import { useAuth } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { KFB_GUIDES } from "@/features/help/kfb-guides-bundle";
import { personasForRole } from "@/features/help/kfb-guides-model";

/** Help > Guides: role-filtered, searchable step-by-step guides (KFB). Open to every signed-in role; the persona list decides which guides a role sees. */
export function Guides() {
  const { t, i18n } = useTranslation();
  const { me } = useAuth();
  return (<>
    <PageHeader title={t("guides.title")} subtitle={t("guides.subtitle")} />
    <GuideViewer
      guides={KFB_GUIDES}
      locale={toGuideLocale(i18n.language)}
      allowedPersonas={personasForRole(me?.user.role)}
      headingLevel={2}
      renderLink={(href, children) => <Link to={href}>{children}</Link>}
      labels={{
        search: t("guides.search"), draft: t("guides.draft"), fallback: t("guides.fallback"), needsFeature: t("guides.needsFeature"),
        open: t("guides.open"), results: (count) => t("guides.results", { count }), empty: t("guides.empty"),
      }}
    />
  </>);
}

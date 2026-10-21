import { createFileRoute, Link, notFound, Outlet } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ACTIVE_TAB, TAB } from "@/components/project-frame";
import { NotFound } from "@/components/states";

/**
 * Der Verwaltungsbereich (F-70, F-71, F-73, ADR 0017), nur für Admins. Alle anderen bekommen auf jeder Unterseite die
 * 404-Seite, als gäbe es sie nicht; der Menüeintrag fehlt dann auch. Das sichert nichts ab, das tut der Server (403
 * `admin_required`), es erspart nur die Anfragen und einen toten Link.
 */
export const Route = createFileRoute("/_app/admin")({
  beforeLoad: ({ context }) => {
    if (!context.me.isAdmin) throw notFound();
  },
  notFoundComponent: NotFound,
  component: AdminLayout,
});

/** Die Reiter des Bereichs, in dieser Reihenfolge; das Audit-Log (#210) kommt als weiterer Eintrag dazu. */
const ADMIN_TABS = [
  { to: "/admin/users", label: "admin.tabs.users" },
  { to: "/admin/agents", label: "admin.tabs.agents" },
] as const;

/** Reiter über der Seite; die Seiten behalten ihre eigene Überschrift. Der aktive Reiter trägt `aria-current="page"`. */
function AdminLayout() {
  const { t } = useTranslation();
  return (
    <>
      <nav aria-label={t("admin.nav")} className="mb-6 max-w-3xl border-b">
        <ul className="flex gap-1">
          {ADMIN_TABS.map((tab) => (
            <li key={tab.to}>
              <Link to={tab.to} activeProps={ACTIVE_TAB} className={TAB}>
                {t(tab.label)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <Outlet />
    </>
  );
}

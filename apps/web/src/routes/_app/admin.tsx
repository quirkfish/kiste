import { createFileRoute, Link, notFound, Outlet } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ACTIVE_TAB, TAB } from "@/components/project-frame";
import { NotFound } from "@/components/states";

/**
 * The admin area (F-70, F-71, F-73, ADR 0017), admins only. Everyone else gets the 404 page on every subpage, as if it did
 * not exist; the menu entry is missing for them too. This secures nothing, the server does that (403 `admin_required`);
 * it only saves the requests and a dead link.
 */
export const Route = createFileRoute("/_app/admin")({
  beforeLoad: ({ context }) => {
    if (!context.me.isAdmin) throw notFound();
  },
  notFoundComponent: NotFound,
  component: AdminLayout,
});

/** The area's tabs, in this order. */
const ADMIN_TABS = [
  { to: "/admin/users", label: "admin.tabs.users" },
  { to: "/admin/agents", label: "admin.tabs.agents" },
  { to: "/admin/audit", label: "admin.tabs.audit" },
  { to: "/admin/storage", label: "admin.tabs.storage" },
] as const;

/** Tabs above the page; the pages keep their own heading. The active tab carries `aria-current="page"`. */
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

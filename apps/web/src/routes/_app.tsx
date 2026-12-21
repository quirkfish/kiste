import { PRODUCT_NAME } from "@kiste/core";
import { unwrap } from "@quirkfish/kiste-api";
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { MenuIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, meQuery } from "@/api";
import { HeldNotices } from "@/components/sets/held-notices";
import { ShortcutsProvider } from "@/components/shortcuts";
import { Sidebar } from "@/components/sidebar";
import { Button } from "@/components/ui/button";
import { UploadProvider } from "@/components/uploads/upload-provider";

/** Everything under `_app` requires sign-in; otherwise setup or login with a redirect back. */
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    const me = await context.queryClient.query(meQuery);
    if (me) return { me };
    const { required } = unwrap(await client.api.GET("/setup"));
    throw redirect(
      required ? { to: "/setup" } : { to: "/login", search: { redirect: location.href } },
    );
  },
  component: AppLayout,
});

/**
 * The upload queue wraps the whole frame so uploads keep running across page changes; the shortcuts (`useShortcuts`)
 * apply to the page currently shown.
 */
function AppLayout() {
  const { me } = Route.useRouteContext();
  return (
    // A separate queue per user: nothing from the previous user's session keeps running.
    <UploadProvider key={me.id}>
      <ShortcutsProvider>
        <AppShell />
      </ShortcutsProvider>
    </UploadProvider>
  );
}

/** The drawer closes with Esc, as one expects. */
function useCloseOnEscape(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    // An Esc a menu or dialog has already handled (`defaultPrevented`) belongs to it.
    const onKeyDown = (event: KeyboardEvent) =>
      event.key === "Escape" && !event.defaultPrevented && close();
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, close]);
}

/**
 * On desktop (from `lg`) the sidebar on the background with the page as a light surface beside it; below that, also on a
 * phone held in landscape, a narrow bar with the menu that opens the sidebar as a drawer. There is no header bar. With
 * `viewport-fit=cover` the page extends under the notch and home indicator: the insets (`env(safe-area-inset-*)`) keep
 * content and bars clear of them.
 */
function AppShell() {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);
  useCloseOnEscape(menuOpen, closeMenu);

  return (
    <div className="flex h-dvh flex-col pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] lg:p-2">
      <header className="flex min-h-14 shrink-0 items-center gap-1 px-2 pt-[env(safe-area-inset-top)] lg:hidden">
        <Button
          variant="ghost"
          size="icon"
          className="size-11"
          aria-label={t("nav.menu")}
          aria-expanded={menuOpen}
          aria-controls="sidebar"
          onClick={() => setMenuOpen(!menuOpen)}
        >
          <MenuIcon />
        </Button>
        <span className="font-bold text-[17px] tracking-tight">{PRODUCT_NAME}</span>
      </header>
      <div className="relative flex min-h-0 flex-1 lg:gap-2">
        <Sidebar open={menuOpen} onNavigate={closeMenu} />
        {menuOpen && (
          <button
            type="button"
            aria-label={t("nav.close")}
            className="absolute inset-0 z-10 bg-black/40 lg:hidden"
            onClick={closeMenu}
          />
        )}
        <main className="min-w-0 flex-1 overflow-auto bg-muted p-4 pb-[max(1rem,env(safe-area-inset-bottom))] lg:rounded-xl lg:border lg:p-6">
          <Outlet />
        </main>
      </div>
      <HeldNotices />
    </div>
  );
}

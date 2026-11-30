import { unwrap } from "@kiste/api";
import { PRODUCT_NAME } from "@kiste/core";
import { createFileRoute, Outlet, redirect, useMatches } from "@tanstack/react-router";
import { MenuIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, meQuery } from "@/api";
import { HeldNotices } from "@/components/sets/held-notices";
import { ShortcutsProvider } from "@/components/shortcuts";
import { Sidebar } from "@/components/sidebar";
import { Button } from "@/components/ui/button";
import { UploadProvider } from "@/components/uploads/upload-provider";
import { cn } from "@/lib/utils";

/** Alles unter `_app` braucht eine Anmeldung; sonst Einrichtung bzw. Login mit Rücksprung. */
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
 * Die Upload-Warteschlange umschließt den ganzen Rahmen, damit Uploads beim Seitenwechsel weiterlaufen; die Tastenkürzel
 * (`useShortcuts`) gelten für die Seite, die gerade da ist.
 */
function AppLayout() {
  const { me } = Route.useRouteContext();
  return (
    // Je Benutzer eine eigene Warteschlange: Nichts aus der Sitzung des Vorgängers läuft weiter.
    <UploadProvider key={me.id}>
      <ShortcutsProvider>
        <AppShell />
      </ShortcutsProvider>
    </UploadProvider>
  );
}

/** Die Schublade schließt mit Esc, wie man es von ihr erwartet. */
function useCloseOnEscape(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    // Ein Esc, das schon ein Menü oder ein Dialog behandelt hat (`defaultPrevented`), gehört diesem.
    const onKeyDown = (event: KeyboardEvent) =>
      event.key === "Escape" && !event.defaultPrevented && close();
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, close]);
}

/**
 * Am Rechner (ab `lg`) die Seitenleiste auf dem Grund und daneben die Seite als helle Fläche; darunter, auf dem Handy auch
 * quer gehalten, eine schmale Leiste mit dem Menü, das die Seitenleiste als Schublade öffnet. Eine Kopfleiste gibt es nicht
 * mehr. Eine Seite mit `staticData.bleed` (der Eingang) bekommt die Fläche ohne Rand und scrollt selbst. Mit
 * `viewport-fit=cover` reicht die Seite unter Kerbe und Home-Balken: Die Ränder (`env(safe-area-inset-*)`) halten Inhalt
 * und Leisten davon frei.
 */
function AppShell() {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const bleed = useMatches({
    select: (matches) => matches.some((match) => match.staticData.bleed),
  });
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
        <main
          className={cn(
            "min-w-0 flex-1 bg-muted lg:rounded-xl lg:border",
            bleed
              ? "flex flex-col overflow-hidden"
              : "overflow-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] lg:p-6",
          )}
        >
          <Outlet />
        </main>
      </div>
      <HeldNotices />
    </div>
  );
}

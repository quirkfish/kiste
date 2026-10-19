import { unwrap } from "@kiste/api";
import { PRODUCT_NAME } from "@kiste/core";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet, redirect, useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { CircleUser, Menu, Moon, Sun } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, meQuery } from "@/api";
import { ProjectNav } from "@/components/project-nav";
import { SearchBox } from "@/components/search-box";
import { ShortcutsProvider } from "@/components/shortcuts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { UploadProvider } from "@/components/uploads/upload-provider";
import { useUploadQueue, useUploadsActive } from "@/components/uploads/use-uploads";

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
  return (
    <UploadProvider>
      <ShortcutsProvider>
        <AppShell />
      </ShortcutsProvider>
    </UploadProvider>
  );
}

function toggleTheme() {
  const dark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("theme", dark ? "dark" : "light");
}

function AppShell() {
  const { t, i18n } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3">
        <Button
          variant="ghost"
          size="icon"
          className="md:hidden"
          aria-label={t("nav.menu")}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(!menuOpen)}
        >
          <Menu />
        </Button>
        <Link to="/" className="font-semibold">
          {PRODUCT_NAME}
        </Link>
        <SearchBox />
        <div className="ml-auto flex shrink-0 gap-1">
          <Button
            variant="ghost"
            size="sm"
            aria-label={t("language.toggle")}
            onClick={() => i18n.changeLanguage(i18n.resolvedLanguage === "de" ? "en" : "de")}
          >
            {t("language.other")}
          </Button>
          <Button variant="ghost" size="icon" aria-label={t("theme.toggle")} onClick={toggleTheme}>
            <Sun className="hidden dark:block" />
            <Moon className="dark:hidden" />
          </Button>
          <UserMenu />
        </div>
      </header>
      <div className="relative flex min-h-0 flex-1">
        <nav
          aria-label={t("nav.projects")}
          className={cn(
            "absolute inset-y-0 left-0 z-20 w-60 overflow-y-auto border-r bg-sidebar p-3 text-sidebar-foreground transition-[transform,visibility] md:static md:translate-x-0",
            // Geschlossen und unsichtbar gehört auch aus der Tab-Reihenfolge.
            menuOpen ? "translate-x-0" : "-translate-x-full max-md:invisible",
          )}
        >
          <ProjectNav onNavigate={() => setMenuOpen(false)} />
        </nav>
        {menuOpen && (
          <button
            type="button"
            aria-label={t("nav.close")}
            className="absolute inset-0 z-10 bg-black/40 md:hidden"
            onClick={() => setMenuOpen(false)}
          />
        )}
        <main className="min-w-0 flex-1 overflow-auto p-4">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function UserMenu() {
  const { t } = useTranslation();
  const { me } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const queue = useUploadQueue();
  const uploading = useUploadsActive();
  const [confirming, setConfirming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  async function logout() {
    setConfirming(false);
    // 401: Die Sitzung war schon beendet, auch das ist abgemeldet. Scheitert es sonst (Server nicht erreichbar), bleibt man
    // angemeldet, und die Uploads laufen weiter oder warten mit ihrer Meldung auf „Erneut versuchen“.
    const done = await client.api.POST("/auth/logout").then(
      ({ response }) => response.ok || response.status === 401,
      () => false,
    );
    if (!done) return;
    // Abmelden bricht laufende Uploads ab; sie sollen nicht mehr senden, wenn die Sitzung endet.
    queue.cancelAll();
    queryClient.clear();
    queryClient.setQueryData(meQuery.queryKey, null);
    await navigate({ to: "/login", search: {} });
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} variant="ghost" size="sm" aria-label={t("userMenu.label")}>
            <CircleUser />
            <span className="hidden sm:inline">{me.handle}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>{me.name}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link to="/password">{t("userMenu.changePassword")}</Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/tokens">{t("userMenu.tokens")}</Link>
          </DropdownMenuItem>
          {/* Der Admin-Bereich nur für Admins; die Route und der Server sperren ihn auch (ADR 0008). */}
          {me.isAdmin && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{t("userMenu.admin")}</DropdownMenuLabel>
              <DropdownMenuItem asChild>
                <Link to="/admin/agents">{t("userMenu.agents")}</Link>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {/* Mit laufenden Uploads erst nach Rückfrage: Abmelden würde sie abbrechen. */}
          <DropdownMenuItem onSelect={() => (uploading ? setConfirming(true) : void logout())}>
            {t("userMenu.logout")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent
          // Das Menü ist beim Öffnen schon zu, seinen Eintrag gibt es nicht mehr: Der Fokus kehrt sonst nicht zurück.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("userMenu.confirmLogout.title")}</DialogTitle>
            <DialogDescription>{t("userMenu.confirmLogout.description")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("userMenu.confirmLogout.stay")}
              </Button>
            </DialogClose>
            <Button type="button" variant="destructive" onClick={() => void logout()}>
              {t("userMenu.confirmLogout.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

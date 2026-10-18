import { PRODUCT_NAME } from "@kiste/core";
import { createRootRoute, Link, Outlet } from "@tanstack/react-router";
import { cn } from "cn";
import { Menu, Moon, Sun } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

export const Route = createRootRoute({ component: AppShell });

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
        {/* Platzhalter, Suche kommt mit M2 */}
        <input
          type="search"
          disabled
          placeholder={t("search.placeholder")}
          aria-label={t("search.placeholder")}
          className="h-8 min-w-0 flex-1 rounded-lg border bg-background px-3 text-sm md:max-w-sm"
        />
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
        </div>
      </header>
      <div className="relative flex min-h-0 flex-1">
        <nav
          className={cn(
            "absolute inset-y-0 left-0 z-20 w-60 border-r bg-sidebar p-3 text-sidebar-foreground transition-transform md:static md:translate-x-0",
            menuOpen ? "translate-x-0" : "-translate-x-full",
          )}
        >
          <h2 className="px-2 pb-1 font-medium text-muted-foreground text-xs uppercase">
            {t("nav.projects")}
          </h2>
          <p className="px-2 text-muted-foreground text-sm">{t("projects.empty")}</p>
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

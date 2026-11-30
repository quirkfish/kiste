import { PRODUCT_NAME } from "@kiste/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { ArchiveIcon, HomeIcon, LayoutGridIcon, MoonIcon, SunIcon } from "lucide-react";
import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { inboxCountsQuery } from "@/api";
import { Count, NAV_ITEM, useNavScope } from "@/components/nav-parts";
import { ProjectNav } from "@/components/project-nav";
import { Button } from "@/components/ui/button";
import { UserMenu } from "@/components/user-menu";
import { focusSearchField, LIBRARY } from "@/lib/nav";
import { cn } from "@/lib/utils";

/** Das Kürzel für die Suche, wie die Plattform es schreibt. */
const SEARCH_SHORTCUT = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘K" : "Ctrl K";

function toggleTheme() {
  const dark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("theme", dark ? "dark" : "light");
}

/** Geht zur Bibliothek, falls man woanders ist, und fokussiert dort das Suchfeld. */
function useFocusSearch() {
  const navigate = useNavigate();
  const router = useRouter();
  return useCallback(async () => {
    if (router.state.location.pathname !== LIBRARY) await navigate({ to: LIBRARY });
    focusSearchField();
  }, [navigate, router]);
}

/** Wo Tasten dem Dialog oder Menü gehören, in dem der Fokus liegt. */
const OWN_KEYS = '[role="dialog"], [role="alertdialog"], [role="menu"]';

/** `⌘K` bzw. `Strg+K` gilt auf jeder Seite, auch aus Eingabefeldern, nur nicht in einem offenen Dialog oder Menü. */
function useSearchShortcut(focusSearch: () => void) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey || event.shiftKey || event.isComposing) return;
      if (event.key.toLowerCase() !== "k") return;
      // Dort gehört die Taste dem Dialog; die Seite dahinter bleibt, wo sie ist.
      const inside = event.target instanceof Element && event.target.closest(OWN_KEYS);
      if (inside) return;
      // Der Browser soll mit Strg+K nichts Eigenes tun (Firefox und Chrome fokussieren damit die Adressleiste).
      event.preventDefault();
      if (!event.repeat) focusSearch();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [focusSearch]);
}

/** Hauptnavigation: Start mit den „Fragen an dich“ und die Bibliothek mit dem Hinweis auf ⌘K (ADR 0029, Abschnitt 1). */
function MainNav({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const scope = useNavScope();
  const counts = useQuery(inboxCountsQuery).data;
  // Die Bibliothek ohne Projekt ist der aktuelle Eintrag, mit Suche, Filtern und Ersteller; mit `?project=` ist es das Projekt.
  const library = scope !== undefined && !scope.project;

  return (
    <nav aria-label={t("nav.main")}>
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
        <li>
          {/* Der Zähler nennt die „Fragen an dich“ und hält sie auf jeder Seite sichtbar. */}
          <Link
            to="/"
            activeOptions={{ exact: true, includeSearch: false }}
            onClick={onNavigate}
            className={NAV_ITEM}
          >
            <HomeIcon className="size-4 shrink-0" aria-hidden />
            {t("nav.start")} <Count value={counts?.me} calm={false} />
          </Link>
        </li>
        <li>
          <Link
            to={LIBRARY}
            activeOptions={{ exact: true }}
            aria-current={library ? "page" : undefined}
            aria-keyshortcuts="Control+K Meta+K"
            onClick={onNavigate}
            className={NAV_ITEM}
          >
            <LayoutGridIcon className="size-4 shrink-0" aria-hidden />
            {t("nav.library")}
            <kbd
              aria-hidden
              className="ml-auto inline-grid h-5 min-w-5 place-items-center rounded-[7px] bg-secondary px-1.5 font-sans font-semibold text-[11px] text-muted-foreground leading-none shadow-[0_1px_0_var(--edge)] max-lg:hidden"
            >
              {SEARCH_SHORTCUT}
            </kbd>
          </Link>
        </li>
      </ul>
    </nav>
  );
}

/**
 * Die Seitenleiste auf dem Grund (ADR 0029, Abschnitt 1): Marke, Start, Bibliothek, die Projekte und unten Benutzer
 * (mit Konto, Tokens, Verwaltung und Abmelden im Menü), Sprache und Hell/Dunkel. Am Rechner steht sie neben der
 * Seite, auf dem Handy ist sie eine Schublade (`open`); geschlossen ist sie unsichtbar und damit auch aus der
 * Tab-Reihenfolge.
 */
export function Sidebar({ open, onNavigate }: { open: boolean; onNavigate: () => void }) {
  const { t, i18n } = useTranslation();
  const focusSearch = useFocusSearch();
  useSearchShortcut(focusSearch);

  return (
    <div
      id="sidebar"
      className={cn(
        "absolute inset-y-0 left-0 z-20 flex w-72 max-w-[85vw] flex-col gap-3 border-r bg-sidebar p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-sidebar-foreground shadow-xl transition-[transform,visibility] motion-reduce:transition-none",
        "lg:static lg:w-64 lg:max-w-none lg:shrink-0 lg:translate-x-0 lg:border-0 lg:bg-transparent lg:p-1.5 lg:shadow-none",
        open ? "translate-x-0" : "-translate-x-full max-lg:invisible",
      )}
    >
      <Link
        to="/"
        onClick={onNavigate}
        className="flex min-h-11 shrink-0 items-center gap-2.5 rounded-lg px-1.5 font-bold text-[17px] tracking-tight focus-visible:outline-2 focus-visible:outline-ring lg:min-h-9"
      >
        <span
          aria-hidden
          className="grid size-[30px] shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground"
        >
          <ArchiveIcon className="size-4" />
        </span>
        {PRODUCT_NAME}
      </Link>
      <MainNav onNavigate={onNavigate} />
      {/* Nur die Projekte scrollen, wenn es viele sind; Start und Bibliothek bleiben stehen. Der Rand gibt Fokusrahmen und
          Kante Platz. */}
      <div className="-mx-1.5 min-h-0 flex-1 overflow-y-auto px-1.5 py-1">
        <ProjectNav onNavigate={onNavigate} />
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <UserMenu />
        <Button
          variant="ghost"
          aria-label={t("language.toggle")}
          className="font-bold text-xs lg:size-8"
          onClick={() => i18n.changeLanguage(i18n.resolvedLanguage === "de" ? "en" : "de")}
        >
          {t("language.other")}
        </Button>
        <Button variant="ghost" size="icon" aria-label={t("theme.toggle")} onClick={toggleTheme}>
          <SunIcon className="hidden dark:block" />
          <MoonIcon className="dark:hidden" />
        </Button>
      </div>
    </div>
  );
}

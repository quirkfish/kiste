import { PRODUCT_NAME } from "@kiste/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { cn } from "cn";
import { ArchiveIcon, MoonIcon, SunIcon } from "lucide-react";
import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { inboxCountsQuery } from "@/api";
import { AgentNav } from "@/components/agent-nav";
import { NAV_ITEM, NAV_LABEL, useNavScope, useWorkshopScope } from "@/components/nav-parts";
import { ProjectNav } from "@/components/project-nav";
import { Button } from "@/components/ui/button";
import { UserMenu } from "@/components/user-menu";
import { focusSearchField, LIBRARY, visibleNav } from "@/lib/nav";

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

/**
 * Wie viele Einträge eine Liste des Eingangs hat, als Marke am Eintrag der Werkstatt; bei 0 oder solange der Zähler
 * fehlt, steht nichts da. „Wartet auf dich“ ist dunkel, es ruft; „Wartet auf Agenten“ ist zurückhaltend.
 */
function Count({ value, calm }: { value: number | undefined; calm: boolean }) {
  if (!value) return null;
  return (
    <span
      className={cn(
        "mono ml-auto inline-flex h-5 min-w-[22px] items-center justify-center rounded-full px-[7px] font-semibold text-xs",
        calm ? "bg-sidebar-border text-foreground" : "bg-primary text-primary-foreground",
      )}
    >
      {value}
    </span>
  );
}

/** Hauptnavigation: die Gruppen der Liste `NAV` mit ihren eingeschalteten Einträgen. */
function MainNav({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const scope = useNavScope();
  const workshop = useWorkshopScope();
  const counts = useQuery(inboxCountsQuery).data;
  const focusSearch = useFocusSearch();
  // „Alle Assets“ ist die Bibliothek ohne Projekt und ohne Agenten; Suche und Filter ändern daran nichts.
  const allAssets = scope !== undefined && !scope.project && !scope.creator;

  return (
    <nav aria-label={t("nav.main")} className="grid gap-4">
      {visibleNav().map((group) => (
        <div key={group.id}>
          <h2 className={NAV_LABEL}>{t(`nav.${group.id}`)}</h2>
          <ul className="grid gap-0.5">
            {group.items.map((item) => (
              <li key={item.id}>
                {item.focusSearch ? (
                  <button
                    type="button"
                    aria-keyshortcuts="Control+K Meta+K"
                    className={NAV_ITEM}
                    onClick={() => {
                      onNavigate();
                      void focusSearch();
                    }}
                  >
                    <item.icon className="size-4 shrink-0" aria-hidden />
                    {t(`nav.${item.id}`)}
                    <kbd
                      aria-hidden
                      className="mono ml-auto rounded border bg-card px-1.5 py-0.5 text-muted-foreground text-xs max-md:hidden"
                    >
                      {SEARCH_SHORTCUT}
                    </kbd>
                  </button>
                ) : item.to === "/" ? (
                  // Der Eingang: beide Einträge der Werkstatt sind `/`, „Wartet auf Agenten“ mit `?side=agents`.
                  <Link
                    to="/"
                    search={{ side: item.side }}
                    activeOptions={{ exact: true }}
                    aria-current={workshop === item.id ? "page" : undefined}
                    onClick={onNavigate}
                    className={NAV_ITEM}
                  >
                    <item.icon className="size-4 shrink-0" aria-hidden />
                    {t(`nav.${item.id}`)}{" "}
                    {item.count && (
                      <Count value={counts?.[item.count]} calm={item.count !== "me"} />
                    )}
                  </Link>
                ) : (
                  <Link
                    to={item.to}
                    activeOptions={{ exact: true }}
                    aria-current={item.to === LIBRARY && allAssets ? "page" : undefined}
                    onClick={onNavigate}
                    className={NAV_ITEM}
                  >
                    <item.icon className="size-4 shrink-0" aria-hidden />
                    {t(`nav.${item.id}`)}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/**
 * Die Seitenleiste auf dem Grund: Logo, Hauptnavigation (Werkstatt und Bibliothek), Projekte, Agenten und unten
 * Benutzer, Sprache und Hell/Dunkel. Am Rechner steht sie neben der Seite, auf dem Handy ist sie eine Schublade
 * (`open`); geschlossen ist sie unsichtbar und damit auch aus der Tab-Reihenfolge.
 */
export function Sidebar({ open, onNavigate }: { open: boolean; onNavigate: () => void }) {
  const { t, i18n } = useTranslation();
  const focusSearch = useFocusSearch();
  useSearchShortcut(focusSearch);

  return (
    <div
      id="sidebar"
      className={cn(
        "absolute inset-y-0 left-0 z-20 flex w-72 max-w-[85vw] flex-col gap-3 border-r bg-sidebar p-3 text-sidebar-foreground shadow-xl transition-[transform,visibility] motion-reduce:transition-none",
        "md:static md:w-54 md:max-w-none md:shrink-0 md:translate-x-0 md:border-0 md:bg-transparent md:p-1.5 md:shadow-none",
        open ? "translate-x-0" : "-translate-x-full max-md:invisible",
      )}
    >
      <Link
        to="/"
        onClick={onNavigate}
        className="flex min-h-11 shrink-0 items-center gap-2.5 rounded-lg px-1.5 font-bold text-[17px] tracking-tight focus-visible:outline-2 focus-visible:outline-ring md:min-h-9"
      >
        <span
          aria-hidden
          className="grid size-[30px] shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground"
        >
          <ArchiveIcon className="size-4" />
        </span>
        {PRODUCT_NAME}
      </Link>
      {/* Nur die Mitte scrollt, wenn es viele Projekte sind; der Rand gibt dem Fokusrahmen Platz. */}
      <div className="-mx-1.5 flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-1.5 py-1">
        <MainNav onNavigate={onNavigate} />
        <ProjectNav onNavigate={onNavigate} />
        <AgentNav onNavigate={onNavigate} />
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <UserMenu />
        <Button
          variant="ghost"
          aria-label={t("language.toggle")}
          className="font-bold text-xs max-md:h-11 max-md:min-w-11 md:size-8"
          onClick={() => i18n.changeLanguage(i18n.resolvedLanguage === "de" ? "en" : "de")}
        >
          {t("language.other")}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("theme.toggle")}
          className="max-md:size-11"
          onClick={toggleTheme}
        >
          <SunIcon className="hidden dark:block" />
          <MoonIcon className="dark:hidden" />
        </Button>
      </div>
    </div>
  );
}

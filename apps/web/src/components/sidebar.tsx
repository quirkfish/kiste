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
import { focusSearchField, LIBRARY, SEARCH_SHORTCUT } from "@/lib/nav";
import { cn } from "@/lib/utils";

function toggleTheme() {
  const dark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("theme", dark ? "dark" : "light");
}

/** Goes to the library if you are elsewhere and focuses its search field there. */
function useFocusSearch() {
  const navigate = useNavigate();
  const router = useRouter();
  return useCallback(async () => {
    if (router.state.location.pathname !== LIBRARY) await navigate({ to: LIBRARY });
    focusSearchField();
  }, [navigate, router]);
}

/** Where keys belong to the dialog or menu that has focus. */
const OWN_KEYS = '[role="dialog"], [role="alertdialog"], [role="menu"]';

/** `⌘K` or `Ctrl+K` works on every page, even from inputs, just not in an open dialog or menu. */
function useSearchShortcut(focusSearch: () => void) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey || event.shiftKey || event.isComposing) return;
      if (event.key.toLowerCase() !== "k") return;
      // There the key belongs to the dialog; the page behind it stays where it is.
      const inside = event.target instanceof Element && event.target.closest(OWN_KEYS);
      if (inside) return;
      // The browser should not do anything of its own with Ctrl+K (Firefox and Chrome focus the address bar with it).
      event.preventDefault();
      if (!event.repeat) focusSearch();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [focusSearch]);
}

/** Main navigation: Start with "Questions for you", and the library with the ⌘K hint (ADR 0029, section 1). */
function MainNav({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const scope = useNavScope();
  const counts = useQuery(inboxCountsQuery).data;
  // The library without a project is the current entry, with search, filters and creator; with `?project=` the project is.
  const library = scope !== undefined && !scope.project;

  return (
    <nav aria-label={t("nav.main")}>
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
        <li>
          {/* The counter shows the "Questions for you" and keeps them visible on every page. */}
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
 * The sidebar on the ground layer (ADR 0029, section 1): brand, Start, library, the projects and at the bottom the user
 * (with account, tokens, administration and sign-out in the menu), language and light/dark. On desktop it sits next to
 * the page, on phones it is a drawer (`open`); when closed it is invisible and therefore also out of the tab order.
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
      {/* Only the projects scroll when there are many; Start and library stay put. The padding leaves room for focus
          rings and the edge. */}
      <div className="-mx-1.5 min-h-0 flex-1 overflow-y-auto px-1.5 py-1">
        <ProjectNav onNavigate={onNavigate} />
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <UserMenu />
        <Button
          variant="ghost"
          // The name starts with the visible "DE"/"EN" so speech input finds the button by what it shows (WCAG 2.5.3).
          aria-label={`${t("language.other")}: ${t("language.toggle")}`}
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

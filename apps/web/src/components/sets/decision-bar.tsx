import type { Asset, Candidate } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, BanIcon, ColumnsIcon, RefreshCwIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { finaleParam, MIN_COMPARED } from "@/lib/finale";

/** Die Taste im Namen einer Schaltfläche: nur am Rechner; Screenreader hören `aria-keyshortcuts`. */
function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd
      aria-hidden
      className="ml-1 hidden rounded border bg-background/60 px-1 font-mono text-muted-foreground text-xs lg:inline"
    >
      {children}
    </kbd>
  );
}

/** So viele Nummern nennt die Leiste neben der Zahl der Gewählten, danach „…“. */
const NUMBERS_SHOWN = 4;

/**
 * Die Entscheidungsleiste des Kontaktabzugs (F-25, F-26): links „Nichts dabei?“ mit **Neuer Lauf …** und **Keiner
 * passt …** (beide öffnen einen Dialog für Gründe und Notiz), rechts die Zahl der Gewählten mit ihren Nummern, **Übernehmen**
 * (`P`, der Kurzweg für die Auswahl) und **Favoriten vergleichen · n** (`V`, ab zwei Favoriten: das Finale). Sie klebt am
 * unteren Rand der Fläche. Ohne `mayDecide` (kein `write` im Projekt) bleibt nur der Vergleich.
 */
export function DecisionBar({
  set,
  chosen,
  favorites,
  mayDecide,
  onClear,
  onPromote,
  onNewRun,
  onNone,
}: {
  set: Asset;
  /** Die Kandidaten, die zum Übernehmen gewählt sind, in der Reihenfolge der Auswahl. */
  chosen: readonly Candidate[];
  /** Die Favoriten des Sets, nach Nummer. */
  favorites: readonly Candidate[];
  /** Neuer Lauf, Keiner passt, die Auswahl und Übernehmen erscheinen (Entscheidungen brauchen `write`). */
  mayDecide: boolean;
  onClear: () => void;
  onPromote: () => void;
  onNewRun: () => void;
  onNone: () => void;
}) {
  const { t } = useTranslation();
  const numbers = chosen.slice(0, NUMBERS_SHOWN).map((candidate) => `#${candidate.number}`);
  const canCompare = favorites.length >= MIN_COMPARED;
  const compare = t("sets.decision.compare", { count: favorites.length });

  return (
    <section
      aria-label={t("sets.decision.label")}
      className="sticky bottom-2 z-10 mt-auto flex flex-wrap items-center gap-2 rounded-xl border bg-card p-2 shadow-lg max-lg:-bottom-[max(1rem,env(safe-area-inset-bottom))] max-lg:-mx-4 max-lg:-mb-[max(1rem,env(safe-area-inset-bottom))] max-lg:rounded-none max-lg:border-x-0 max-lg:border-b-0 max-lg:px-4 max-lg:pt-3 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
    >
      {/* Am Handy zuerst die Auswahl mit Übernehmen und Vergleichen (`order`), darunter, was man tut, wenn nichts passt. */}
      {mayDecide && (
        <div className="flex flex-wrap items-center gap-2 max-lg:order-2 max-lg:w-full">
          <p className="px-1 font-semibold text-[13px] text-muted-foreground">
            {t("sets.decision.nothing")}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={onNewRun}>
            <RefreshCwIcon />
            {t("sets.decision.newRun")}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={onNone}>
            <BanIcon />
            {t("sets.decision.none")}
          </Button>
        </div>
      )}
      <div className="ml-auto flex flex-wrap items-center gap-2 max-lg:order-1 max-lg:w-full">
        {mayDecide && chosen.length > 0 && (
          <p
            role="status"
            className="mono inline-flex items-center gap-1 rounded-full bg-signal/10 py-0.5 pr-1 pl-3 font-semibold text-[13px] text-signal max-lg:w-full max-lg:justify-between"
          >
            <span className="min-w-0 truncate">
              {[t("sets.decision.selected", { count: chosen.length }), ...numbers].join(" · ")}
              {chosen.length > NUMBERS_SHOWN && " …"}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="rounded-full text-signal"
              aria-label={t("sets.decision.clear")}
              title={t("sets.decision.clear")}
              onClick={onClear}
            >
              <XIcon />
            </Button>
          </p>
        )}
        {mayDecide && (
          <Button
            type="button"
            variant="outline"
            className="max-lg:h-12 max-lg:flex-1"
            aria-keyshortcuts="p"
            disabled={chosen.length === 0}
            onClick={onPromote}
          >
            <ArrowUpRightIcon />
            {t("sets.decision.promote")}
            <Kbd>P</Kbd>
          </Button>
        )}
        {canCompare ? (
          <Button asChild className="max-lg:h-12 max-lg:flex-1">
            <Link
              to="/p/$project/sets/$set/finale"
              params={{ project: set.projectSlug, set: set.slug }}
              search={{ c: finaleParam(favorites) }}
              aria-keyshortcuts="v"
            >
              <ColumnsIcon />
              {compare}
              <Kbd>V</Kbd>
            </Link>
          </Button>
        ) : (
          <Button
            type="button"
            className="max-lg:h-12 max-lg:flex-1"
            disabled
            title={t("sets.decision.compareHint")}
          >
            <ColumnsIcon />
            {compare}
            <Kbd>V</Kbd>
          </Button>
        )}
      </div>
    </section>
  );
}

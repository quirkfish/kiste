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
      className="ml-1 hidden rounded border bg-background/60 px-1 font-mono text-muted-foreground text-xs md:inline"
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
 * unteren Rand der Fläche.
 */
export function DecisionBar({
  set,
  chosen,
  favorites,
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
      className="sticky bottom-2 z-10 mt-auto flex flex-wrap items-center gap-2 rounded-xl border bg-card p-2 shadow-lg"
    >
      <p className="px-1 font-semibold text-[13px] text-muted-foreground">
        {t("sets.decision.nothing")}
      </p>
      <Button type="button" variant="outline" size="sm" className="max-md:h-10" onClick={onNewRun}>
        <RefreshCwIcon />
        {t("sets.decision.newRun")}
      </Button>
      <Button type="button" variant="outline" size="sm" className="max-md:h-10" onClick={onNone}>
        <BanIcon />
        {t("sets.decision.none")}
      </Button>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {chosen.length > 0 && (
          <p
            role="status"
            className="mono inline-flex items-center gap-1 rounded-full bg-signal/10 py-0.5 pr-1 pl-3 font-semibold text-[13px] text-signal"
          >
            {[t("sets.decision.selected", { count: chosen.length }), ...numbers].join(" · ")}
            {chosen.length > NUMBERS_SHOWN && " …"}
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
        <Button
          type="button"
          variant="outline"
          className="max-md:h-10"
          aria-keyshortcuts="p"
          disabled={chosen.length === 0}
          onClick={onPromote}
        >
          <ArrowUpRightIcon />
          {t("sets.decision.promote")}
          <Kbd>P</Kbd>
        </Button>
        {canCompare ? (
          <Button asChild className="max-md:h-10">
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
            className="max-md:h-10"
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

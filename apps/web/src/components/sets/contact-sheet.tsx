import type { Asset, Candidate } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { ArrowUpRightIcon, ChevronLeftIcon, LayoutGridIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { candidateSetQuery } from "@/api";
import { ArchiveButton, MoveDialog } from "@/components/asset-detail/asset-actions";
import { AssetTitle } from "@/components/asset-detail/asset-title";
import { CandidateGrid } from "@/components/sets/candidate-grid";
import { CandidateView } from "@/components/sets/candidate-view";
import { MarkFailures } from "@/components/sets/mark-failures";
import { PromoteDialog } from "@/components/sets/promote-dialog";
import { Segmented } from "@/components/sets/segmented";
import { SetProgress } from "@/components/sets/set-progress";
import {
  useMarkCandidates,
  useMarkFailures,
  usePendingMarks,
} from "@/components/sets/use-candidates";
import { useShortcuts } from "@/components/shortcuts";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  adjacent,
  applyMarks,
  type CandidateSearch,
  type CandidateSearchPatch,
  candidateLabel,
  changeCandidateSearch,
  countMarks,
  cursorIndex,
  filterByMark,
  isPromotable,
  TILE_SIZES,
  type TileSize,
  tileSizeOf,
  toggledMark,
} from "@/lib/candidates";
import { hardError } from "@/lib/errors";

/**
 * Kopf des Kontaktabzugs wie bei einem Asset: Name und Beschreibung lassen sich an Ort und Stelle ändern (`AssetTitle`),
 * das Set lässt sich verschieben und archivieren; darunter die Marken, ein archiviertes Set trägt „Archiviert“.
 */
function SetHeader({ set }: { set: Asset }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <AssetTitle asset={set} />
        <div className="flex flex-wrap items-center gap-2">
          <MoveDialog asset={set} />
          <ArchiveButton asset={set} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge className="gap-1 bg-violet-100 text-violet-900 dark:bg-violet-500/20 dark:text-violet-200">
          <LayoutGridIcon className="size-3" aria-hidden />
          {t("sets.kind")}
        </Badge>
        {set.archivedAt && <Badge>{t("assets.archived")}</Badge>}
      </div>
    </>
  );
}

/** Die Reihenfolge der Filter: alle, offen (ohne Markierung), Favoriten, verworfen. */
const FILTERS = ["all", "none", "favorite", "rejected"] as const;

/**
 * Kontaktabzug eines Sets (F-21–F-23): Raster aller Kandidaten mit sichtbaren Markierungen, Filter und Kachelgröße, oder die
 * Einzelansicht eines Kandidaten (`search.c`). Der Zustand `search` gehört der Adresse; `onSearchChange` bekommt den neuen
 * (`replace`: den Verlaufseintrag ersetzen, wenn die Änderung kein neuer Schritt für die Zurück-Taste sein soll).
 *
 * Tastatur (über `useShortcuts`, die Bildbühne bekommt nicht von selbst den Fokus): ←/→ vorheriger und nächster Kandidat,
 * `f` Favorit, `x` verwerfen (dieselbe Taste noch einmal nimmt die Markierung zurück), Leertaste auswählen, Enter öffnet die
 * Einzelansicht, Esc führt zurück ins Raster, `p` übernimmt die Auswahl. Sie wirken auf den hervorgehobenen Kandidaten im
 * Raster bzw. auf den gezeigten in der Einzelansicht. Die Auswahl zum Übernehmen gilt über Filter und Ansichten hinweg.
 *
 * Fokus: Beim Wechsel zwischen Raster und Einzelansicht verschwindet das Element, auf dem er lag. Die Einzelansicht setzt ihn
 * auf ihre Überschrift (Enter sagt den Wechsel zusätzlich an), das Raster auf die hervorgehobene Kachel; wer die Adresse
 * öffnet, bekommt keinen gesetzt. Fällt die fokussierte Kachel durch Markieren aus dem Filter, übernimmt die neue
 * hervorgehobene den Fokus (siehe `CandidateGrid`).
 */
export function ContactSheet({
  set,
  search,
  onSearchChange,
}: {
  set: Asset;
  search: CandidateSearch;
  onSearchChange: (search: CandidateSearch, options?: { replace?: boolean }) => void;
}) {
  const { t } = useTranslation();
  const mark = useMarkCandidates(set.id);
  const pendingMarks = usePendingMarks(set.id);
  const markFailures = useMarkFailures(set.id);
  // Solange Markierungen unterwegs sind, fragt die Liste nicht nach: Das Ergebnis käme mit dem Stand von davor.
  const detail = useQuery(candidateSetQuery(set.id, { paused: pendingMarks.length > 0 }));
  // Nummern der gewählten Kandidaten in der Reihenfolge der Auswahl: So werden sie Versionen.
  const [selection, setSelection] = useState<number[]>([]);
  // Nummer der hervorgehobenen Kachel im Raster; ohne Wert die erste.
  const [cursor, setCursor] = useState(search.c);
  const [promoting, setPromoting] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const router = useRouter();
  // Hat diese Ansicht die Einzelansicht aus dem Raster geöffnet, liegt das Raster im Verlauf direkt darunter.
  const openedFromGrid = useRef(false);
  const previousC = useRef(search.c);
  // Wechselt die Ansicht, verschwindet das Element, auf dem der Fokus lag (die Kachel, die Schaltfläche): Die neue Ansicht
  // nimmt ihn. Das gilt nur für den Wechsel selbst; `previousC` wird erst nach dem Rendern nachgeführt, hier ist es noch
  // der Wert davor. Wer die Adresse öffnet oder neu lädt, bekommt keinen Fokus gesetzt.
  const enteringSingle = search.c !== undefined && previousC.current === undefined;
  const returningToGrid = search.c === undefined && previousC.current !== undefined;

  useEffect(() => {
    // Wer einen Kandidaten öffnet oder in ihm blättert, findet ihn beim Zurück im Raster wieder.
    if (search.c !== undefined) setCursor(search.c);
    if (search.c === undefined) openedFromGrid.current = false;
    else if (previousC.current === undefined) openedFromGrid.current = true;
    previousC.current = search.c;
  }, [search.c]);

  const change = (patch: CandidateSearchPatch, replace = false) =>
    onSearchChange(changeCandidateSearch(search, patch), { replace });

  // Der bestätigte Stand mit den Markierungen darüber, die noch unterwegs sind: Alles, was die Ansicht rechnet und zeigt.
  const all = applyMarks(detail.data?.candidates ?? [], pendingMarks);
  const list = filterByMark(all, search.mark);
  const counts = countMarks(all);
  const byNumber = new Map(all.map((candidate) => [candidate.number, candidate]));
  const inSingle = search.c !== undefined;
  const single = search.c === undefined ? undefined : byNumber.get(search.c);
  const highlighted = list[cursorIndex(list, cursor)];
  // Auf diesen Kandidaten wirken die Tasten.
  const active = inSingle ? single : highlighted;
  // Gewählt bleibt nur, was sich noch übernehmen lässt (jemand anderes kann es inzwischen übernommen haben).
  const chosen = selection.flatMap((number) => {
    const candidate = byNumber.get(number);
    return candidate && isPromotable(candidate) ? [candidate] : [];
  });

  function step(direction: 1 | -1) {
    if (!active) return;
    const target = adjacent(list, active.number, direction);
    if (!target) return;
    if (inSingle) {
      change({ c: target.number }, true);
      setAnnouncement(t("sets.single.title", { number: target.number, total: all.length }));
    } else {
      setCursor(target.number);
      setAnnouncement(candidateLabel(t, target));
    }
  }

  // Zurück ins Raster. Wurde die Einzelansicht aus dem Raster geöffnet, ist es ein Schritt im Verlauf zurück: So häufen
  // sich bei Enter und Esc nicht Einträge an, und die Zurück-Taste des Browsers verlässt die Seite. Eine Adresse mit
  // `?c=` ohne Raster darunter (Link, Neuladen) wird ersetzt.
  function back() {
    setCursor(search.c);
    if (openedFromGrid.current) router.history.back();
    else change({ c: undefined }, true);
  }

  function markActive(wanted: "favorite" | "rejected") {
    if (!active) return;
    const next = toggledMark(active.mark, wanted);
    mark.mutate({ ids: [active.id], mark: next });
    // Im Raster bleibt der Cursor auf diesem Kandidaten, auch wenn er aus dem Filter fällt und die Hervorhebung weiterrückt:
    // Würde die Markierung abgelehnt und käme er zurück, bliebe die Hervorhebung sonst bei einem früheren Kandidaten.
    if (!inSingle) setCursor(active.number);
    setAnnouncement(t("sets.marked", { number: active.number, context: next }));
  }

  function toggleSelect(candidate: Candidate) {
    if (!isPromotable(candidate)) return;
    setSelection((old) =>
      old.includes(candidate.number)
        ? old.filter((number) => number !== candidate.number)
        : [...old, candidate.number],
    );
  }

  useShortcuts([
    ...(inSingle ? [{ key: "Escape", description: "sets.shortcuts.back", handler: back }] : []),
    ...(active
      ? [
          { key: "ArrowLeft", description: "sets.shortcuts.previous", handler: () => step(-1) },
          { key: "ArrowRight", description: "sets.shortcuts.next", handler: () => step(1) },
          ...(inSingle
            ? []
            : [
                {
                  key: "Enter",
                  description: "sets.shortcuts.open",
                  handler: () => {
                    change({ c: active.number });
                    // Der Fokus geht auf die Überschrift der Einzelansicht (`CandidateView`); angesagt wird der Wechsel.
                    setAnnouncement(
                      t("sets.single.title", { number: active.number, total: all.length }),
                    );
                  },
                },
              ]),
          {
            key: "f",
            description: "sets.shortcuts.favorite",
            handler: () => markActive("favorite"),
          },
          { key: "x", description: "sets.shortcuts.reject", handler: () => markActive("rejected") },
          { key: " ", description: "sets.shortcuts.select", handler: () => toggleSelect(active) },
        ]
      : []),
    ...(chosen.length > 0
      ? [{ key: "p", description: "sets.shortcuts.promote", handler: () => setPromoting(true) }]
      : []),
  ]);

  const filterOptions = FILTERS.map((filter) => {
    const count = filter === "all" ? counts.total : counts[filter];
    return {
      value: filter,
      label: `${t(`sets.filter.${filter}`)} (${count})`,
    };
  });
  const sizeOptions = TILE_SIZES.map((size) => ({
    value: size,
    title: t(`sets.size.${size}`),
    label: (
      <>
        <span aria-hidden>{size.toUpperCase()}</span>
        <span className="sr-only">{t(`sets.size.${size}`)}</span>
      </>
    ),
  }));
  const overview = { ...search, c: undefined };

  return (
    <div className="grid gap-4">
      <header className="grid min-w-0 gap-2">
        <Link
          to="/p/$project/sets"
          params={{ project: set.projectSlug }}
          className="inline-flex w-fit items-center gap-0.5 text-muted-foreground text-sm hover:underline"
        >
          <ChevronLeftIcon className="size-4" aria-hidden />
          {t("sets.title")}
        </Link>
        <SetHeader set={set} />
        {detail.data && (
          <div className="max-w-md">
            <SetProgress counts={counts} />
          </div>
        )}
      </header>
      <p role="status" data-slot="announcement" className="sr-only">
        {announcement}
      </p>
      <MarkFailures
        failures={markFailures.failures}
        numberOf={(id) => all.find((candidate) => candidate.id === id)?.number}
        onDismiss={markFailures.dismiss}
      />
      {detail.isPending ? (
        <LoadingState rows={6} className="grid-cols-2 sm:grid-cols-4" rowClassName="h-32" />
      ) : hardError(detail) ? (
        <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
      ) : inSingle ? (
        single ? (
          <CandidateView
            set={set}
            candidate={single}
            candidates={all}
            previous={adjacent(list, single.number, -1)}
            next={adjacent(list, single.number, 1)}
            search={overview}
            selected={chosen.some((candidate) => candidate.number === single.number)}
            focusHeading={enteringSingle}
            onMark={markActive}
            onToggleSelect={() => toggleSelect(single)}
            onBack={back}
          />
        ) : (
          <EmptyState title={t("sets.single.notFound", { number: search.c })}>
            <Button asChild variant="outline">
              <Link
                to="/p/$project/sets/$set"
                params={{ project: set.projectSlug, set: set.slug }}
                search={overview}
                replace
              >
                {t("sets.single.back")}
              </Link>
            </Button>
          </EmptyState>
        )
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Segmented
              label={t("sets.filter.label")}
              options={filterOptions}
              value={search.mark ?? "all"}
              onChange={(filter) => change({ mark: filter === "all" ? undefined : filter })}
            />
            <Segmented<TileSize>
              label={t("sets.size.label")}
              className="max-sm:hidden"
              options={sizeOptions}
              value={tileSizeOf(search)}
              onChange={(size) => change({ size }, true)}
            />
          </div>
          {list.length === 0 ? (
            <EmptyState title={t(all.length === 0 ? "sets.noCandidates" : "sets.noMatch")}>
              {all.length > 0 && (
                <Button variant="outline" onClick={() => change({ mark: undefined })}>
                  {t("sets.filter.showAll")}
                </Button>
              )}
            </EmptyState>
          ) : (
            <CandidateGrid
              set={set}
              candidates={list}
              search={overview}
              size={tileSizeOf(search)}
              cursor={highlighted?.number}
              selection={chosen.map((candidate) => candidate.number)}
              focusCursor={returningToGrid}
              onCursor={setCursor}
              onToggleSelect={toggleSelect}
            />
          )}
        </>
      )}
      {chosen.length > 0 && (
        <section
          aria-label={t("sets.selection.label")}
          className="sticky bottom-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border bg-background p-2 shadow-lg"
        >
          <p role="status" className="px-1 text-sm">
            {t("sets.selection.count", { count: chosen.length })}
          </p>
          <Button type="button" variant="ghost" size="sm" onClick={() => setSelection([])}>
            {t("sets.selection.clear")}
          </Button>
          <Button
            type="button"
            className="ml-auto max-md:h-10"
            aria-keyshortcuts="p"
            onClick={() => setPromoting(true)}
          >
            <ArrowUpRightIcon />
            {t("sets.selection.promote")}
          </Button>
        </section>
      )}
      <p className="hidden text-muted-foreground text-xs md:block">
        <kbd className="rounded border bg-muted px-1 font-mono">?</kbd> {t("shortcuts.hint")}
      </p>
      <PromoteDialog
        set={set}
        candidates={chosen}
        open={promoting}
        onOpenChange={setPromoting}
        onPromoted={() => setSelection([])}
      />
    </div>
  );
}

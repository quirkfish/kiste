import type { Asset, Candidate } from "@kiste/api";
import type { SetOutcomeKind } from "@kiste/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { ChevronLeftIcon, LayoutGridIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { candidateSetQuery } from "@/api";
import { ArchiveButton, MoveDialog } from "@/components/asset-detail/asset-actions";
import { AssetTitle } from "@/components/asset-detail/asset-title";
import { RoleNotice } from "@/components/role-notice";
import { CandidateGrid } from "@/components/sets/candidate-grid";
import { CandidateView } from "@/components/sets/candidate-view";
import { DecisionBar } from "@/components/sets/decision-bar";
import { type Flash, showFlash } from "@/components/sets/decision-flash";
import { MarkFailures } from "@/components/sets/mark-failures";
import { OutcomeBand } from "@/components/sets/outcome-band";
import { OutcomeDialog } from "@/components/sets/outcome-dialog";
import { PromoteDialog } from "@/components/sets/promote-dialog";
import { Segmented } from "@/components/sets/segmented";
import { SetProgress } from "@/components/sets/set-progress";
import { OriginTrail, SetSteps } from "@/components/sets/set-steps";
import {
  useGoToNextSet,
  useMarkCandidates,
  useMarkFailures,
  usePendingMarks,
} from "@/components/sets/use-candidates";
import { useShortcuts } from "@/components/shortcuts";
import { PlayAllProvider } from "@/components/sprite/sprite-canvas";
import { PlayAllToggle } from "@/components/sprite/sprite-thumb";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isAudio, toggleAudioIn } from "@/lib/audio";
import { useCan } from "@/lib/can";
import {
  adjacent,
  applyMarks,
  type CandidateSearch,
  type CandidateSearchPatch,
  candidateLabel,
  changeCandidateSearch,
  countMarks,
  cursorIndex,
  FILL_TILES,
  filterByMark,
  isPromotable,
  openCandidates,
  TILE_SIZES,
  type TileSize,
  tileSizeOf,
  toggledMark,
} from "@/lib/candidates";
import { hardError } from "@/lib/errors";
import { finaleParam, MIN_COMPARED } from "@/lib/finale";
import { versionSheet } from "@/lib/sprite-sheet";

/**
 * Kopf des Kontaktabzugs wie bei einem Asset: Name und Beschreibung lassen sich an Ort und Stelle ändern (`AssetTitle`),
 * das Set lässt sich verschieben und archivieren (das sperren die Bausteine selbst nach Rolle); darunter die Marken, ein
 * archiviertes Set trägt „Archiviert“, und für Betrachter und Kommentatoren der Rollenhinweis.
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
      <RoleNotice project={set.projectSlug} />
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
 * Einzelansicht, Esc führt zurück ins Raster, `p` übernimmt die Auswahl (der Kurzweg), `v` öffnet das Finale (ab zwei
 * Favoriten), bei Audio `k` abspielen/anhalten (Abspielknopf der Kachel bzw. Player der Einzelansicht). Sie wirken auf den
 * hervorgehobenen Kandidaten im Raster bzw. auf den gezeigten in der Einzelansicht. Die
 * Auswahl zum Übernehmen gilt über Filter und Ansichten hinweg.
 *
 * Unten klebt die Entscheidungsleiste (`DecisionBar`): „Nichts dabei?“ mit **Neuer Lauf …** und **Keiner passt …**
 * (Dialoge für Gründe und Notiz), die Auswahl, **Übernehmen** und **Favoriten vergleichen**. Im Kopf stehen die Schritte
 * (Sichten, Finale, Entscheiden), die Herkunftskette und, wenn der Lauf einen Ausgang hat, dieser mit „Zurücknehmen“.
 * Nach einer Entscheidung sagt ein Hinweis, was geschehen ist (`DecisionFlash`), und es geht zum nächsten wartenden Set.
 *
 * Im Eingang (`inbox`) steht das Raster im Detail eines Eintrags: Den Kopf mit Pfad und Name zeigt der Eintrag selbst, die
 * Schritte entfallen, und nach einer Entscheidung rückt der nächste Eintrag nach. Das `k` für Audio entfällt, dort wechselt
 * es den Eintrag; die Einzelansicht ist die eigene Seite des Sets (`onSearchChange` bekommt `c`).
 *
 * Markieren, Auswählen, Übernehmen und der Ausgang des Laufs sind Entscheidungen und brauchen `write` im Projekt (ADR 0008,
 * F-72): Ohne fehlen Kästchen, Knöpfe, Dialoge und die Kürzel `f`, `x`, Leertaste und `p`; Blättern, Öffnen und das
 * Finale (`v`) bleiben.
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
  inbox,
}: {
  set: Asset;
  search: CandidateSearch;
  onSearchChange: (search: CandidateSearch, options?: { replace?: boolean }) => void;
  inbox?: { onDecided: () => void };
}) {
  const { t } = useTranslation();
  const goToNextSet = useGoToNextSet(set);
  const mayWrite = useCan(set.projectSlug, "write");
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
  // Welcher Ausgang gerade im Dialog entsteht („Neuer Lauf …“, „Keiner passt …“), sonst keiner.
  const [outcomeKind, setOutcomeKind] = useState<SetOutcomeKind | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // „Alle abspielen“: Startzeit des gemeinsamen Takts der Sprite-Kacheln, sonst `null`.
  const [playAll, setPlayAll] = useState<number | null>(null);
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
  const favorites = all.filter((candidate) => candidate.mark === "favorite");
  const agent = detail.data?.creator?.name ?? t("sets.outcome.agent");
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

  function markCandidate(candidate: Candidate, wanted: "favorite" | "rejected") {
    const next = toggledMark(candidate.mark, wanted);
    mark.mutate({ ids: [candidate.id], mark: next });
    // Im Raster bleibt der Cursor auf diesem Kandidaten, auch wenn er aus dem Filter fällt und die Hervorhebung weiterrückt:
    // Würde die Markierung abgelehnt und käme er zurück, bliebe die Hervorhebung sonst bei einem früheren Kandidaten.
    if (!inSingle) setCursor(candidate.number);
    setAnnouncement(t("sets.marked", { number: candidate.number, context: next }));
  }

  const markActive = (wanted: "favorite" | "rejected") => active && markCandidate(active, wanted);

  function decided(flash: Omit<Flash, "set">) {
    showFlash({ ...flash, set });
    if (inbox) inbox.onDecided();
    else void goToNextSet();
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
          ...(isAudio(set, active) && !inbox
            ? [
                {
                  key: "k",
                  description: "sets.shortcuts.play",
                  // Der Abspielknopf der Kachel bzw. der Player der Einzelansicht: Es läuft nur eine Wiedergabe.
                  handler: () =>
                    toggleAudioIn(
                      document.querySelector(
                        inSingle
                          ? '[data-slot="candidate-view"]'
                          : `li[data-number="${active.number}"]`,
                      ),
                    ),
                },
              ]
            : []),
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
          ...(mayWrite
            ? [
                {
                  key: "f",
                  description: "sets.shortcuts.favorite",
                  handler: () => markActive("favorite"),
                },
                {
                  key: "x",
                  description: "sets.shortcuts.reject",
                  handler: () => markActive("rejected"),
                },
                {
                  key: " ",
                  description: "sets.shortcuts.select",
                  handler: () => toggleSelect(active),
                },
              ]
            : []),
        ]
      : []),
    ...(mayWrite && chosen.length > 0
      ? [{ key: "p", description: "sets.shortcuts.promote", handler: () => setPromoting(true) }]
      : []),
    ...(favorites.length >= MIN_COMPARED
      ? [
          {
            key: "v",
            description: "sets.shortcuts.compare",
            handler: () =>
              void router.navigate({
                to: "/p/$project/sets/$set/finale",
                params: { project: set.projectSlug, set: set.slug },
                search: { c: finaleParam(favorites) },
              }),
          },
        ]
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
  const fill = list.length <= FILL_TILES;

  return (
    // Spalte, die die Fläche füllt: Die Entscheidungsleiste sitzt unten, auch wenn wenig zu sehen ist.
    <div className="flex min-h-full flex-1 flex-col gap-4">
      <header className="grid min-w-0 gap-2">
        {inbox ? (
          set.description && <p className="text-muted-foreground text-sm">{set.description}</p>
        ) : (
          <>
            <Link
              to="/p/$project/sets"
              params={{ project: set.projectSlug }}
              className="inline-flex w-fit items-center gap-0.5 text-muted-foreground text-sm hover:underline max-lg:min-h-11"
            >
              <ChevronLeftIcon className="size-4" aria-hidden />
              {t("sets.title")}
            </Link>
            <SetHeader set={set} />
          </>
        )}
        {detail.data && (
          <>
            {!inbox && (
              <SetSteps
                set={set}
                current="review"
                counts={counts}
                favorites={favorites}
                decided={detail.data.outcome !== null || counts.promoted > 0}
              />
            )}
            <OriginTrail set={set} direct={detail.data.derivedFrom} />
            {!inbox && (
              <div className="max-w-md">
                <SetProgress counts={counts} />
              </div>
            )}
            {detail.data.outcome && (
              <OutcomeBand
                setId={set.id}
                project={set.projectSlug}
                outcome={detail.data.outcome}
                onRevoked={() => setAnnouncement(t("sets.outcome.announce.revoked"))}
              />
            )}
          </>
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
            onMark={mayWrite ? markActive : undefined}
            onToggleSelect={mayWrite ? () => toggleSelect(single) : undefined}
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
            {!fill && (
              <Segmented<TileSize>
                label={t("sets.size.label")}
                className="max-sm:hidden"
                options={sizeOptions}
                value={tileSizeOf(search)}
                onChange={(size) => change({ size }, true)}
              />
            )}
            {list.some((candidate) => versionSheet(candidate)) && (
              <PlayAllToggle epoch={playAll} onChange={setPlayAll} />
            )}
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
            <PlayAllProvider value={playAll}>
              <CandidateGrid
                set={set}
                candidates={list}
                search={overview}
                size={fill ? "fill" : tileSizeOf(search)}
                cursor={highlighted?.number}
                animateCursor={cursor !== undefined}
                selection={chosen.map((candidate) => candidate.number)}
                selectable={mayWrite}
                focusCursor={returningToGrid}
                onCursor={setCursor}
                onToggleSelect={toggleSelect}
                onMark={markCandidate}
              />
            </PlayAllProvider>
          )}
        </>
      )}
      {all.length > 0 && (
        <DecisionBar
          set={set}
          chosen={chosen}
          favorites={favorites}
          mayDecide={mayWrite}
          onClear={() => setSelection([])}
          onPromote={() => setPromoting(true)}
          onNewRun={() => setOutcomeKind("refine")}
          onNone={() => setOutcomeKind("none")}
        />
      )}
      <p className="hidden text-muted-foreground text-xs lg:block">
        <kbd className="rounded border bg-muted px-1 font-mono">?</kbd> {t("shortcuts.hint")}
      </p>
      {mayWrite && (
        <>
          <PromoteDialog
            set={set}
            candidates={chosen}
            open={promoting}
            onOpenChange={setPromoting}
            onPromoted={({ asset, versions }) => {
              setSelection([]);
              setPromoting(false);
              decided({ message: t("sets.promote.doneTitle", { count: versions.length }), asset });
            }}
          />
          <OutcomeDialog
            open={outcomeKind !== null}
            onOpenChange={(open) => !open && setOutcomeKind(null)}
            set={set}
            kind={outcomeKind ?? "none"}
            agent={agent}
            favorites={favorites}
            openCount={openCandidates(all).length}
            onDone={(kind) => {
              setOutcomeKind(null);
              decided({ message: t(`sets.outcome.announce.${kind}`) });
            }}
          />
        </>
      )}
    </div>
  );
}

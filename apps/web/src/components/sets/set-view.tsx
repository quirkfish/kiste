import type { Asset, Candidate, CandidatesPromote, SetDecisionInput } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { BanIcon, CheckIcon, ChevronLeftIcon, HammerIcon, LayoutGridIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { candidateSetQuery } from "@/api";
import { ArchiveButton, MoveDialog } from "@/components/asset-detail/asset-actions";
import { AssetTitle } from "@/components/asset-detail/asset-title";
import { RoleNotice } from "@/components/role-notice";
import { Kbd } from "@/components/sets/candidate-badges";
import { CandidateGrid } from "@/components/sets/candidate-grid";
import { CandidateView } from "@/components/sets/candidate-view";
import { DecidedBand } from "@/components/sets/decided-band";
import { holdAction, useHeldActions } from "@/components/sets/held";
import { NoneDialog, type NoneInput } from "@/components/sets/none-dialog";
import { OriginTrail } from "@/components/sets/origin-trail";
import { Segmented } from "@/components/sets/segmented";
import { useGoToNextSet } from "@/components/sets/use-next-set";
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
  type CandidateSearch,
  type CandidateSearchPatch,
  candidateLabel,
  candidateState,
  canKeep,
  canTake,
  changeCandidateSearch,
  cursorIndex,
  FILL_TILES,
  firstClickOnly,
  keepName,
  TILE_SIZES,
  type TileSize,
  tileSizeOf,
} from "@/lib/candidates";
import { hardError } from "@/lib/errors";
import { type HeldKind, keepingNumbers } from "@/lib/held-actions";
import { versionSheet } from "@/lib/sprite-sheet";

/** Die Marke „Rohmaterial“ eines Rohmaterial-Sets (ADR 0021). */
function RawBadge() {
  const { t } = useTranslation();
  return (
    <Badge className="gap-1 bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-200">
      <HammerIcon className="size-3" aria-hidden />
      {t("sets.raw.label")}
    </Badge>
  );
}

/**
 * Kopf der Seite eines Sets wie bei einem Asset: Name und Beschreibung lassen sich an Ort und Stelle ändern (`AssetTitle`),
 * das Set lässt sich verschieben und archivieren (das sperren die Bausteine selbst nach Rolle); darunter die Marken, ein
 * archiviertes Set trägt „Archiviert“, ein Rohmaterial-Set (`raw`, ADR 0021) „Rohmaterial“ mit einem kurzen Hinweis, und
 * für Betrachter und Kommentatoren der Rollenhinweis.
 */
function SetHeader({ set, raw }: { set: Asset; raw: boolean }) {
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
        {raw && <RawBadge />}
        {set.archivedAt && <Badge>{t("assets.archived")}</Badge>}
      </div>
      {raw && <p className="text-muted-foreground text-sm">{t("sets.raw.hint")}</p>}
      <RoleNotice project={set.projectSlug} />
    </>
  );
}

/**
 * Die Leiste unten (ADR 0020, ADR 0021): links die Wahl („Wahl: #3 · Favorit des Agenten“, ohne Wahl ein Satz dazu),
 * rechts **Keiner passt …** (`x`, ein kleiner Dialog) und, wenn es eine Wahl gibt, **Passt** (`p`): Es bestätigt nur die
 * angezeigte Wahl (`makeCurrent: false`), die aktuelle Version des Ziels bleibt, wie sie ist, auch wenn der Agent
 * inzwischen neuere hochgeladen hat. Es schickt die Nummer der angezeigten Wahl, auch wenn der Agent inzwischen einen
 * anderen Favoriten gesetzt hat; der zweite Klick eines Doppelklicks zählt nicht (`firstClickOnly`). Sie klebt am unteren
 * Rand der Fläche, am Handy über die ganze Breite mit zwei großen Knöpfen.
 */
function SetBar({
  pick,
  favorite,
  onPass,
  onNone,
}: {
  pick: number | null;
  favorite: number | null;
  onPass: () => void;
  onNone: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section
      aria-label={t("sets.bar.label")}
      className="sticky bottom-2 z-10 mt-auto flex flex-wrap items-center gap-2 rounded-xl border bg-card p-2 shadow-lg max-lg:-bottom-[max(1rem,env(safe-area-inset-bottom))] max-lg:-mx-4 max-lg:-mb-[max(1rem,env(safe-area-inset-bottom))] max-lg:rounded-none max-lg:border-x-0 max-lg:border-b-0 max-lg:px-4 max-lg:pt-3 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
    >
      <p className="min-w-0 flex-1 px-1 text-[13.5px] max-lg:basis-full max-lg:text-xs [@media(max-height:30rem)]:hidden">
        {pick === null ? (
          <span className="text-muted-foreground">{t("sets.bar.noPick")}</span>
        ) : (
          <>
            <b className="mono">{t("sets.bar.pick", { number: pick })}</b>
            {pick === favorite && (
              <span className="text-muted-foreground"> · {t("sets.badge.favorite")}</span>
            )}
          </>
        )}
      </p>
      <div className="ml-auto flex gap-2 max-lg:w-full max-lg:[&>*]:h-12 max-lg:[&>*]:flex-1">
        <Button type="button" variant="outline" aria-keyshortcuts="x" onClick={onNone}>
          <BanIcon />
          {t("sets.action.none")}
          <Kbd>x</Kbd>
        </Button>
        {pick !== null && (
          <Button type="button" aria-keyshortcuts="p" onClick={firstClickOnly(onPass)}>
            <CheckIcon />
            {t("sets.action.pass")}
            <Kbd inverse>p</Kbd>
          </Button>
        )}
      </div>
    </section>
  );
}

/**
 * Die eine Ansicht eines Kandidaten-Sets (ADR 0020, ADR 0021), im Eingang (`inbox`) und auf der Seite des Sets: die
 * Kandidaten nebeneinander (bis sechs füllen die Breite, darüber wählbare Kachelgrößen) mit Dateiname und Marken (Favorit
 * des Agenten, Gewählt, Behalten), je Kachel **Nehmen** (macht die Version des Kandidaten zur aktuellen des Ziels,
 * `makeCurrent: true`; an der Wahl nur, wenn ihre Version nicht mehr die aktuelle ist) und **+ Behalten**, unten **Passt**
 * (bestätigt die Wahl, ohne die aktuelle Version zu ändern) und **Keiner passt …**. Ein entschiedenes Set zeigt oben ein
 * schlankes Band; alle Aktionen bleiben. In einem Rohmaterial-Set (`raw`, ADR 0021) macht Nehmen einen nicht gebauten
 * Kandidaten nur zur Wahl, ohne das Ziel zu ändern: Kopf, Band und Hinweis sagen das, und an einer nicht gebauten Wahl gibt
 * es kein Nehmen. Die Einzelansicht eines Kandidaten (`search.c`) hat dieselben Aktionen, dazu Kommentare und Punkte. Der
 * Zustand `search` gehört der Adresse (im Eingang nur `size`).
 *
 * Jede Aktion wird 5 s zurückgehalten (`held`), mit einem Hinweis „… · Rückgängig“; `returnTo` ist die Adresse, zu der
 * „Rückgängig“ zurückführt. Nach Passt, Nehmen und Keiner passt geht es zum nächsten wartenden Set: im Eingang rückt der
 * nächste Eintrag nach (er blendet Sets mit zurückgehaltener Entscheidung aus), auf der Seite `nextOpenSet`. Nach
 * + Behalten bleibt man im Set.
 *
 * Tastatur (`useShortcuts`): ←/→ vorheriger und nächster Kandidat, Enter öffnet die Einzelansicht, Esc führt zurück, `n`
 * nimmt den hervorgehobenen (bzw. gezeigten) Kandidaten, `b` behält ihn, `p` heißt Passt, `x` öffnet Keiner passt, auf der
 * Seite `k` bei Audio abspielen (im Eingang wechselt `k` den Eintrag). Ohne `write` im Projekt gibt es keine Aktionen, nur
 * die Marken.
 */
export function SetView({
  set,
  search,
  onSearchChange,
  inbox = false,
  returnTo,
}: {
  set: Asset;
  search: CandidateSearch;
  onSearchChange: (search: CandidateSearch, options?: { replace?: boolean }) => void;
  inbox?: boolean;
  /** Die Adresse, zu der „Rückgängig“ führt (dieses Set, im Eingang dieser Eintrag). */
  returnTo: () => string;
}) {
  const { t } = useTranslation();
  const goToNextSet = useGoToNextSet(set);
  const mayWrite = useCan(set.projectSlug, "write");
  const detail = useQuery(candidateSetQuery(set.id));
  const keeping = keepingNumbers(useHeldActions(), set.id);
  // Nummer der hervorgehobenen Kachel im Raster; ohne Wert die erste.
  const [cursor, setCursor] = useState(search.c);
  const [noneOpen, setNoneOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  // „Alle abspielen“: Startzeit des gemeinsamen Takts der Sprite-Kacheln, sonst `null`.
  const [playAll, setPlayAll] = useState<number | null>(null);
  const router = useRouter();
  // Hat diese Ansicht die Einzelansicht aus dem Raster geöffnet, liegt das Raster im Verlauf direkt darunter.
  const openedFromGrid = useRef(false);
  const previousC = useRef(search.c);
  // Wechselt die Ansicht, verschwindet das Element, auf dem der Fokus lag: Die neue Ansicht nimmt ihn. Das gilt nur für den
  // Wechsel selbst; `previousC` wird erst nach dem Rendern nachgeführt. Wer die Adresse öffnet, bekommt keinen Fokus gesetzt.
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

  const data = detail.data;
  const all = data?.candidates ?? [];
  const pick = data?.pick ?? null;
  const favorite = data?.favorite ?? null;
  const target = data?.target?.ref ?? null;
  const raw = data?.raw ?? false;
  const choices = {
    pick,
    favorite,
    decision: data?.decision ?? null,
    target: data?.target ?? null,
    raw,
  };
  const stateOf = (candidate: Candidate) => candidateState(choices, candidate, keeping);
  const agent = data?.creator?.name ?? t("sets.agent");
  const byNumber = new Map(all.map((candidate) => [candidate.number, candidate]));
  const inSingle = search.c !== undefined;
  const single = search.c === undefined ? undefined : byNumber.get(search.c);
  const highlighted = all[cursorIndex(all, cursor)];
  // Auf diesen Kandidaten wirken die Tasten.
  const active = inSingle ? single : highlighted;
  const activeState = active && stateOf(active);

  function step(direction: 1 | -1) {
    if (!active) return;
    const next = adjacent(all, active.number, direction);
    if (!next) return;
    if (inSingle) {
      change({ c: next.number }, true);
      setAnnouncement(t("sets.single.title", { number: next.number, total: all.length }));
    } else {
      setCursor(next.number);
      setAnnouncement(candidateLabel(t, next, stateOf(next)));
    }
  }

  // Zurück ins Raster. Wurde die Einzelansicht aus dem Raster geöffnet, ist es ein Schritt im Verlauf zurück: So häufen
  // sich bei Enter und Esc nicht Einträge an. Eine Adresse mit `?c=` ohne Raster darunter (Link, Neuladen) wird ersetzt.
  function back() {
    setCursor(search.c);
    if (openedFromGrid.current) router.history.back();
    else change({ c: undefined }, true);
  }

  /**
   * Hält eine Aktion zurück (5 s, mit „Rückgängig“); eine Entscheidung führt danach zum nächsten wartenden Set. Eine
   * zweite Entscheidung, solange die erste wartet (Doppelklick, umentschieden), ersetzt sie (`holdAction`).
   */
  function hold(kind: HeldKind, body: SetDecisionInput | CandidatesPromote, number?: number) {
    const action = holdAction({
      kind,
      set: { id: set.id, projectSlug: set.projectSlug, slug: set.slug, name: set.name },
      number,
      body,
      from: returnTo(),
    });
    if (kind !== "keep" && !inbox) void goToNextSet(action.id);
  }
  // Nehmen macht die Version des Kandidaten zur aktuellen des Ziels; Passt bestätigt die Wahl nur (ADR 0021).
  const take = (candidate: Candidate) =>
    hold("take", { kind: "picked", number: candidate.number, makeCurrent: true }, candidate.number);
  const keep = (candidate: Candidate) =>
    hold(
      "keep",
      { ids: [candidate.id], target: { kind: "new-asset", name: keepName(candidate) } },
      candidate.number,
    );
  const pass = () =>
    pick !== null && hold("pass", { kind: "picked", number: pick, makeCurrent: false }, pick);
  function none(input: NoneInput) {
    setNoneOpen(false);
    hold("none", { kind: "none", ...input });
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
          ...(mayWrite && activeState && canTake(activeState)
            ? [{ key: "n", description: "sets.shortcuts.take", handler: () => take(active) }]
            : []),
          ...(mayWrite && activeState && canKeep(activeState)
            ? [{ key: "b", description: "sets.shortcuts.keep", handler: () => keep(active) }]
            : []),
        ]
      : []),
    ...(mayWrite && all.length > 0
      ? [
          ...(pick !== null
            ? [{ key: "p", description: "sets.shortcuts.pass", handler: pass }]
            : []),
          { key: "x", description: "sets.shortcuts.none", handler: () => setNoneOpen(true) },
        ]
      : []),
  ]);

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
  const fill = all.length <= FILL_TILES;

  return (
    // Spalte, die die Fläche füllt: Die Leiste sitzt unten, auch wenn wenig zu sehen ist.
    <div className="flex min-h-full flex-1 flex-col gap-4">
      <header className="grid min-w-0 gap-2">
        {inbox ? (
          <>
            {set.description && <p className="text-muted-foreground text-sm">{set.description}</p>}
            {/* Im Eingang ohne Kopf: Marke und Hinweis in einer Zeile (ADR 0021). */}
            {raw && (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-sm">
                <RawBadge />
                {t("sets.raw.hint")}
              </p>
            )}
          </>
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
            <SetHeader set={set} raw={raw} />
          </>
        )}
        {data && (
          <>
            <OriginTrail set={set} direct={data.derivedFrom} />
            {data.decision && <DecidedBand decision={data.decision} pick={pick} raw={raw} />}
          </>
        )}
      </header>
      <p role="status" data-slot="announcement" className="sr-only">
        {announcement}
      </p>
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
            state={stateOf(single)}
            target={target}
            previous={adjacent(all, single.number, -1)}
            next={adjacent(all, single.number, 1)}
            search={overview}
            focusHeading={enteringSingle}
            onTake={mayWrite ? () => take(single) : undefined}
            onKeep={mayWrite ? () => keep(single) : undefined}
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
      ) : all.length === 0 ? (
        <EmptyState title={t("sets.noCandidates")} />
      ) : (
        <>
          {(!fill || all.some((candidate) => versionSheet(candidate))) && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {!fill && (
                <Segmented<TileSize>
                  label={t("sets.size.label")}
                  className="max-sm:hidden"
                  options={sizeOptions}
                  value={tileSizeOf(search)}
                  onChange={(size) => change({ size }, true)}
                />
              )}
              {all.some((candidate) => versionSheet(candidate)) && (
                <PlayAllToggle epoch={playAll} onChange={setPlayAll} />
              )}
            </div>
          )}
          <PlayAllProvider value={playAll}>
            <CandidateGrid
              set={set}
              candidates={all}
              stateOf={stateOf}
              target={target}
              search={overview}
              size={fill ? "fill" : tileSizeOf(search)}
              cursor={highlighted?.number}
              animateCursor={cursor !== undefined}
              actions={mayWrite}
              focusCursor={returningToGrid}
              onCursor={setCursor}
              onTake={take}
              onKeep={keep}
            />
          </PlayAllProvider>
        </>
      )}
      {mayWrite && all.length > 0 && (
        <SetBar pick={pick} favorite={favorite} onPass={pass} onNone={() => setNoneOpen(true)} />
      )}
      <p className="hidden text-muted-foreground text-xs lg:block">
        <kbd className="rounded border bg-muted px-1 font-mono">?</kbd> {t("shortcuts.hint")}
      </p>
      {mayWrite && (
        <NoneDialog
          open={noneOpen}
          onOpenChange={setNoneOpen}
          agent={agent}
          pick={pick}
          onSubmit={none}
        />
      )}
    </div>
  );
}

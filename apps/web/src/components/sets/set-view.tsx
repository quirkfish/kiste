import type {
  Asset,
  Candidate,
  CandidateSet,
  CandidatesPromote,
  SetDecisionInput,
} from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { LayoutGridIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { candidateSetQuery, renditionsQuery, versionsQuery } from "@/api";
import { ProjectBackLink } from "@/components/asset-detail/asset-header";
import { AssetMenu } from "@/components/asset-detail/asset-menu";
import { AssetDescription, AssetName, AssetTitle } from "@/components/asset-detail/asset-title";
import { TrashNotice } from "@/components/asset-detail/trash-controls";
import { Filmstrip, type FilmstripItem } from "@/components/pass/filmstrip";
import { VariantPreview } from "@/components/pass/pass-asset";
import { RoleNotice } from "@/components/role-notice";
import { CandidateGrid } from "@/components/sets/candidate-grid";
import { CandidateView } from "@/components/sets/candidate-view";
import { DecidedBand } from "@/components/sets/decided-band";
import { holdAction, useHeldActions } from "@/components/sets/held";
import { NoneDialog, type NoneInput } from "@/components/sets/none-dialog";
import { OriginTrail } from "@/components/sets/origin-trail";
import { RawBadge } from "@/components/sets/raw-badge";
import { useShortcuts } from "@/components/shortcuts";
import { PlayAllProvider } from "@/components/sprite/sprite-canvas";
import { PlayAllToggle } from "@/components/sprite/sprite-thumb";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Stage } from "@/components/ui/stage";
import { PHONE_VERDICT_KEY, SHORT_PHONE_BAR, VerdictKey } from "@/components/ui/verdict-key";
import { isAudio, toggleAudioIn } from "@/lib/audio";
import { useCan } from "@/lib/can";
import {
  adjacent,
  type CandidateSearch,
  type CandidateSearchPatch,
  type CandidateState,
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
import { useWide } from "@/lib/hooks";
import { versionSheet } from "@/lib/sprite-sheet";
import { cn } from "@/lib/utils";

/** Die Marken des Sets: „Kandidaten-Set“, bei einem Rohmaterial-Set (`raw`, ADR 0021) „Rohmaterial“, dazu „Archiviert“ oder „Papierkorb“. */
function SetBadges({ set, raw, className }: { set: Asset; raw: boolean; className?: string }) {
  const { t } = useTranslation();
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <Badge className="gap-1 bg-violet-100 text-violet-900 dark:bg-violet-500/20 dark:text-violet-200">
        <LayoutGridIcon className="size-3" aria-hidden />
        {t("sets.kind")}
      </Badge>
      {raw && <RawBadge />}
      {set.deletedAt ? (
        <Badge className="bg-destructive/10 text-destructive">{t("trash.badge")}</Badge>
      ) : (
        set.archivedAt && <Badge>{t("assets.archived")}</Badge>
      )}
    </div>
  );
}

/**
 * Kopf der Seite eines Sets wie bei einem Asset: Zurück zum Projekt, Name und Beschreibung lassen sich an Ort und Stelle
 * ändern (`AssetTitle`), Verschieben, Archivieren und Papierkorb stehen im Menü „…“ der Asset-Seite (`AssetMenu`, sperrt
 * nach Rolle); darunter die Marken (`SetBadges`), bei einem Rohmaterial-Set ein kurzer Hinweis, und für Betrachter und
 * Kommentatoren der Rollenhinweis.
 *
 * `compact` (die große Ansicht am Rechner, #427): eine Zeile wie der Kopf der Asset-Seite (Zurück, Name höchstens einzeilig,
 * Marken, Menü); Beschreibung und Hinweis stehen dann in der rechten Spalte (`SetFacts`), damit die Bühne Platz hat.
 */
function SetHeader({ set, raw, compact }: { set: Asset; raw: boolean; compact: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      {compact ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <ProjectBackLink project={set.projectSlug} />
          {/* Ein langer Name wird gekürzt (ganz im `title`), die Marken bleiben in derselben Zeile (#427). */}
          <div className="flex min-w-0 flex-1 basis-72 items-center gap-x-3">
            <AssetName asset={set} className="truncate text-xl" />
            <SetBadges set={set} raw={raw} className="shrink-0 flex-nowrap" />
          </div>
          <AssetMenu asset={set} />
        </div>
      ) : (
        <>
          <ProjectBackLink project={set.projectSlug} />
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
            <AssetTitle asset={set} />
            <div className="flex flex-wrap items-center gap-2">
              <AssetMenu asset={set} />
            </div>
          </div>
          <SetBadges set={set} raw={raw} />
          {raw && <p className="text-muted-foreground text-sm">{t("sets.raw.hint")}</p>}
        </>
      )}
      <TrashNotice asset={set} />
      <RoleNotice project={set.projectSlug} />
    </>
  );
}

/**
 * Die Angaben zum Set in der großen Ansicht am Rechner (#427), oben in der rechten Spalte statt über der Bühne: das
 * Band „Entschieden“ zuerst (beim Laden sichtbar, auch über einer langen Beschreibung), dann die Beschreibung
 * (bearbeitbar), der Hinweis zum Rohmaterial und die Herkunft.
 */
function SetFacts({ set, raw, data }: { set: Asset; raw: boolean; data: CandidateSet }) {
  const { t } = useTranslation();
  return (
    <section aria-label={t("sets.facts")} className="grid min-w-0 gap-2">
      {/* Das Band zuerst: Die Entscheidung ist beim Laden zu sehen, auch über einer langen Beschreibung. */}
      {data.decision && <DecidedBand decision={data.decision} pick={data.pick} raw={raw} />}
      <AssetDescription asset={set} />
      {raw && <p className="text-muted-foreground text-sm">{t("sets.raw.hint")}</p>}
      <OriginTrail set={set} direct={data.derivedFrom} />
    </section>
  );
}

/** Die Urteilstasten: am Rechner in einer Zeile, am Handy wie im Durchgang (`PHONE_VERDICT_KEY`). */
const VERDICT_KEY = PHONE_VERDICT_KEY;

/**
 * Die Leiste der Entscheidung (ADR 0020, ADR 0021; ADR 0029, Abschnitt 5): oben `film` (in der großen Ansicht der
 * Filmstreifen), darunter links die Wahl („Wahl: #3 · Favorit des Agenten“, ohne Wahl ein Satz dazu), rechts die
 * Urteilstasten der Hülle in der Reihenfolge des Durchgangs: **Passt** (`p`), wenn es eine Wahl gibt, am gezeigten
 * Kandidaten **Nehmen** (`n`) und **+ Behalten** (`b`), zuletzt **Keiner passt …** (`x`, ein kleiner Dialog). Passt bestätigt nur die angezeigte Wahl
 * (`makeCurrent: false`), die aktuelle Version des Ziels bleibt, wie sie ist, auch wenn der Agent inzwischen neuere
 * hochgeladen hat; es schickt die Nummer der angezeigten Wahl, auch wenn der Agent inzwischen einen anderen Favoriten
 * gesetzt hat. Der zweite Klick eines Doppelklicks auf Passt und Nehmen zählt nicht (`firstClickOnly`).
 *
 * Sie klebt in beiden Ansichten am unteren Rand: am Rechner als Karte (in der großen Ansicht über die ganze Breite unter
 * Bühne und rechter Spalte, damit Wahl und Tasten in eine Zeile passen, #427; reichen Kopf, Bühne und Leiste in einem
 * sehr niedrigen Fenster unter den Rand, hält sie die Tasten im Bild), am Handy über die ganze
 * Breite, gepolstert um den Home-Balken. Quer bei geringer Höhe klebt mit Filmstreifen nur die Zeile der Tasten
 * (`SHORT_PHONE_BAR`), der Streifen steht im Fluss gleich unter der Bühne (`order`, siehe `CandidateView`).
 */
function SetBar({
  pick,
  favorite,
  film,
  shown,
  className,
  onPass,
  onNone,
}: {
  pick: number | null;
  favorite: number | null;
  film?: ReactNode;
  /** Der gezeigte Kandidat mit Nehmen und Behalten, wo sie gehen (in der großen Ansicht, nur mit `write`). */
  shown?: { candidate: Candidate; state: CandidateState; onTake: () => void; onKeep: () => void };
  className?: string;
  onPass?: () => void;
  onNone?: () => void;
}) {
  const { t } = useTranslation();
  const take = shown && canTake(shown.state);
  const keep = shown && canKeep(shown.state);
  return (
    <section
      aria-label={t("sets.bar.label")}
      data-slot="set-bar"
      className={cn(
        "z-10 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3",
        "lg:sticky lg:bottom-2 lg:rounded-panel lg:border lg:bg-card lg:p-2 lg:shadow-edge",
        "max-lg:sticky max-lg:-bottom-[max(1rem,env(safe-area-inset-bottom))] max-lg:-mx-4 max-lg:-mb-[max(1rem,env(safe-area-inset-bottom))] max-lg:gap-2 max-lg:border-t max-lg:bg-card max-lg:px-4 max-lg:pt-2.5 max-lg:pb-[max(0.875rem,env(safe-area-inset-bottom))]",
        film && "max-lg:[@media(max-height:30rem)]:contents",
        className,
      )}
    >
      {film}
      {(onPass || onNone || take || keep) && (
        <div
          className={cn(
            "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 max-lg:gap-2",
            film && [SHORT_PHONE_BAR, "max-lg:[@media(max-height:30rem)]:order-2"],
          )}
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
          <div className="flex flex-wrap items-center justify-end gap-2 max-lg:w-full max-lg:flex-nowrap">
            {pick !== null && onPass && (
              <VerdictKey
                verdict="pass"
                shortcut="P"
                className={cn(VERDICT_KEY, "lg:min-w-40")}
                onClick={firstClickOnly(onPass)}
              >
                {t("sets.action.pass")}
              </VerdictKey>
            )}
            {shown && take && (
              <VerdictKey
                verdict="other"
                shortcut="N"
                aria-label={t("sets.action.takeLabel", { number: shown.candidate.number })}
                className={VERDICT_KEY}
                onClick={firstClickOnly(shown.onTake)}
              >
                {t("sets.action.take")}
              </VerdictKey>
            )}
            {shown && keep && (
              <VerdictKey
                verdict="other"
                icon={PlusIcon}
                shortcut="B"
                aria-label={t("sets.action.keepLabel", { number: shown.candidate.number })}
                className={VERDICT_KEY}
                onClick={shown.onKeep}
              >
                {t("sets.action.keep")}
              </VerdictKey>
            )}
            {onNone && (
              <VerdictKey verdict="none" shortcut="X" className={VERDICT_KEY} onClick={onNone}>
                {t("sets.action.none")}
              </VerdictKey>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** Das Thumbnail von „Bisher“ (die aktuelle Version des Ziels) für den Filmstreifen. */
function useBeforeThumbnail(target: { id: string } | null, number: number | undefined) {
  const renditions = useQuery({
    ...renditionsQuery(target?.id ?? "", number ?? 0),
    enabled: target !== null && number !== undefined,
  });
  return renditions.data?.items.find((r) => r.kind === "thumb-256")?.sha256 ?? null;
}

/**
 * Die Ansicht eines Kandidaten-Sets (ADR 0020, ADR 0021) auf der Seite des Sets, auf der Bühne (ADR 0029, Abschnitt 5).
 * Ohne `search.c` der **Kontaktabzug**: die Kandidaten als Kacheln auf der Bühne (bis sechs füllen die Breite, darüber
 * wählbare Kachelgrößen) mit Dateiname und Marken (Favorit des Agenten, Gewählt, Behalten), je Kachel **Nehmen** (macht
 * die Version des Kandidaten zur aktuellen des Ziels, `makeCurrent: true`; an der Wahl nur, wenn ihre Version nicht mehr
 * die aktuelle ist) und **+ Behalten**, darunter die Leiste mit **Passt** (bestätigt die Wahl, ohne die aktuelle Version zu
 * ändern) und **Keiner passt …**. Mit `search.c` die **große Ansicht** eines Kandidaten (`CandidateView`) mit dem
 * Filmstreifen, der den Kandidaten wählt (Favorit des Agenten mit gelber Marke, der gezeigte mit weißem Rahmen), vorn
 * „Bisher“, wenn das Ziel eine Version hat: Das legt die aktuelle Version des Ziels neben den Kandidaten (bei Bildern der
 * Schieberegler, sonst „Bisher“ allein auf der Bühne). Darunter dieselben Urteilstasten, dazu Nehmen und Behalten für den
 * gezeigten Kandidaten. Ein entschiedenes Set zeigt oben ein schlankes Band (in der großen Ansicht am Rechner rechts
 * neben der Bühne, `SetFacts`); alle Aktionen bleiben. In einem
 * Rohmaterial-Set (`raw`, ADR 0021) macht Nehmen einen nicht gebauten Kandidaten nur zur Wahl, ohne das Ziel zu ändern:
 * Kopf, Band und Hinweis sagen das, und an einer nicht gebauten Wahl gibt es kein Nehmen. Der Zustand `search` gehört der
 * Adresse; ob „Bisher“ gezeigt wird, nicht (es gilt nur für den Kandidaten, an dem man es gewählt hat).
 *
 * Jede Aktion wird 5 s zurückgehalten (`held`), mit einem Hinweis „… · Rückgängig“; `returnTo` ist die Adresse, zu der
 * „Rückgängig“ zurückführt. Nach jeder Aktion bleibt man im Set; sobald eine Entscheidung angekommen ist, zeigt das Band sie
 * (ADR 0021). Der Start blendet Sets mit zurückgehaltener Entscheidung aus „Fragen an dich“ aus.
 *
 * Tastatur (`useShortcuts`): ←/→ vorheriger und nächster Kandidat, Enter öffnet die große Ansicht, Esc führt zurück, `n`
 * nimmt den hervorgehobenen (bzw. gezeigten) Kandidaten, `b` behält ihn, `p` heißt Passt, `x` öffnet Keiner passt, auf der
 * Seite `k` bei Audio abspielen; in der großen Ansicht `1`–`9` ein Kandidat und `v` „Bisher“ (an und aus). Ohne `write`
 * im Projekt gibt es keine Aktionen, nur die Marken und den Filmstreifen.
 */
export function SetView({
  set,
  search,
  onSearchChange,
  returnTo,
}: {
  set: Asset;
  search: CandidateSearch;
  onSearchChange: (search: CandidateSearch, options?: { replace?: boolean }) => void;
  /** Die Adresse, zu der „Rückgängig“ führt (dieses Set). */
  returnTo: () => string;
}) {
  const { t } = useTranslation();
  const mayWrite = useCan(set.projectSlug, "write");
  const wide = useWide();
  const detail = useQuery(candidateSetQuery(set.id));
  const keeping = keepingNumbers(useHeldActions(), set.id);
  // Nummer der hervorgehobenen Kachel im Raster; ohne Wert die erste.
  const [cursor, setCursor] = useState(search.c);
  const [noneOpen, setNoneOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  // „Alle abspielen“: Startzeit des gemeinsamen Takts der Sprite-Kacheln, sonst `null`.
  const [playAll, setPlayAll] = useState<number | null>(null);
  // „Bisher“ gilt für den Kandidaten, an dem man es gewählt hat: Wer weiterblättert, sieht wieder den Kandidaten.
  const [beforeFor, setBeforeFor] = useState<number>();
  const router = useRouter();
  // Hat diese Ansicht die große Ansicht aus dem Raster geöffnet, liegt das Raster im Verlauf direkt darunter.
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
  const target = data?.target ?? null;
  const raw = data?.raw ?? false;
  const choices = {
    pick,
    favorite,
    decision: data?.decision ?? null,
    target,
    raw,
  };
  const stateOf = (candidate: Candidate) => candidateState(choices, candidate, keeping);
  const agent = data?.creator?.name ?? t("sets.agent");
  const byNumber = new Map(all.map((candidate) => [candidate.number, candidate]));
  const inSingle = search.c !== undefined;
  const single = search.c === undefined ? undefined : byNumber.get(search.c);
  // Die große Ansicht am Rechner hat einen schlanken Kopf; die Angaben zum Set stehen dann neben der Bühne (#427).
  // Ohne gezeigten Kandidaten (Nummer unbekannt, Fehler) gibt es keine rechte Spalte: dann der volle Kopf.
  const compact = inSingle && wide && (single !== undefined || detail.isPending);
  const highlighted = all[cursorIndex(all, cursor)];
  // Auf diesen Kandidaten wirken die Tasten.
  const active = inSingle ? single : highlighted;
  const activeState = active && stateOf(active);

  // „Bisher“: die aktuelle Version des Ziels, geladen erst in der großen Ansicht.
  const beforeNumber = target?.currentVersion ?? undefined;
  const targetVersions = useQuery({
    ...versionsQuery(target?.id ?? ""),
    enabled: single !== undefined && target !== null && beforeNumber !== undefined,
  });
  const beforeVersion =
    single && beforeNumber !== undefined
      ? targetVersions.data?.find((version) => version.number === beforeNumber)
      : undefined;
  const beforeThumbnail = useBeforeThumbnail(beforeVersion ? target : null, beforeVersion?.number);
  const beforeName = beforeVersion && t("sets.before.label", { version: beforeVersion.number });
  const showingBefore =
    single !== undefined && beforeVersion !== undefined && beforeFor === single.number;
  const before =
    showingBefore && target && beforeVersion && beforeName
      ? { target: { id: target.id, name: target.name }, version: beforeVersion, name: beforeName }
      : undefined;
  function toggleBefore() {
    if (!single || !beforeName) return;
    setBeforeFor(showingBefore ? undefined : single.number);
    setAnnouncement(
      showingBefore
        ? t("sets.single.title", { number: single.number, total: all.length })
        : beforeName,
    );
  }

  /** In der großen Ansicht zu einem anderen Kandidaten (ersetzt den Eintrag im Verlauf). */
  function show(candidate: Candidate) {
    setBeforeFor(undefined);
    change({ c: candidate.number }, true);
    setAnnouncement(t("sets.single.title", { number: candidate.number, total: all.length }));
  }

  function step(direction: 1 | -1) {
    if (!active) return;
    const next = adjacent(all, active.number, direction);
    if (!next) return;
    if (inSingle) show(next);
    else {
      setCursor(next.number);
      setAnnouncement(candidateLabel(t, next, stateOf(next)));
    }
  }

  // Zurück ins Raster. Wurde die große Ansicht aus dem Raster geöffnet, ist es ein Schritt im Verlauf zurück: So häufen
  // sich bei Enter und Esc nicht Einträge an. Eine Adresse mit `?c=` ohne Raster darunter (Link, Neuladen) wird ersetzt.
  function back() {
    setCursor(search.c);
    if (openedFromGrid.current) router.history.back();
    else change({ c: undefined }, true);
  }

  /**
   * Hält eine Aktion zurück (5 s, mit „Rückgängig“). Eine zweite Entscheidung, solange die erste wartet (Doppelklick,
   * umentschieden), ersetzt sie (`holdAction`).
   */
  function hold(kind: HeldKind, body: SetDecisionInput | CandidatesPromote, number?: number) {
    holdAction({
      kind,
      target: {
        kind: "set",
        id: set.id,
        projectSlug: set.projectSlug,
        slug: set.slug,
        name: set.name,
      },
      number,
      body,
      from: returnTo(),
    });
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

  // In der großen Ansicht wählen `1`–`9` den Kandidaten mit dieser Nummer, wie im Filmstreifen.
  const numbered = single ? all.filter((c) => c.number >= 1 && c.number <= 9) : [];

  useShortcuts([
    ...(inSingle ? [{ key: "Escape", description: "sets.shortcuts.back", handler: back }] : []),
    ...numbered.map((candidate) => ({
      key: String(candidate.number),
      description: "sets.shortcuts.choose",
      handler: () => show(candidate),
    })),
    ...(beforeVersion
      ? [{ key: "v", description: "sets.shortcuts.before", handler: toggleBefore }]
      : []),
    ...(active
      ? [
          { key: "ArrowLeft", description: "sets.shortcuts.previous", handler: () => step(-1) },
          { key: "ArrowRight", description: "sets.shortcuts.next", handler: () => step(1) },
          ...(isAudio(set, active)
            ? [
                {
                  key: "k",
                  description: "sets.shortcuts.play",
                  // Der Abspielknopf der Kachel bzw. der Player der großen Ansicht: Es läuft nur eine Wiedergabe.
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
                    // Der Fokus geht auf die Überschrift der großen Ansicht (`CandidateView`); angesagt wird der Wechsel.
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
  const decide = mayWrite && all.length > 0;

  // Der Filmstreifen der großen Ansicht: „Bisher“ (wenn das Ziel eine Version hat), dann die Kandidaten. „Bisher“ trägt
  // sichtbar seine Taste `V`; `B` ist auf dieser Seite „+ Behalten“ (im Durchgang ist `B` Bisher).
  const film: FilmstripItem[] = single
    ? [
        ...(beforeVersion && beforeName && target
          ? [
              {
                id: "before",
                number: "V",
                caption: `v${beforeVersion.number}`,
                name: t("sets.before.name", { before: beforeName, target: target.name }),
                keys: "v",
                selected: showingBefore,
                preview: (
                  <VariantPreview
                    type={set.type}
                    assetId={target.id}
                    number={beforeVersion.number}
                    thumbnail={beforeThumbnail}
                  />
                ),
              },
            ]
          : []),
        ...all.map((candidate) => ({
          id: String(candidate.number),
          number: String(candidate.number),
          name: candidateLabel(t, candidate, stateOf(candidate)),
          favorite: candidate.number === favorite,
          selected: !showingBefore && candidate.number === single.number,
          keys: candidate.number <= 9 ? String(candidate.number) : undefined,
          preview: (
            <VariantPreview
              type={set.type}
              assetId={set.id}
              number={candidate.number}
              thumbnail={candidate.thumbnailSha256}
            />
          ),
        })),
      ]
    : [];
  function select(id: string) {
    if (id === "before") toggleBefore();
    else {
      const candidate = byNumber.get(Number(id));
      if (candidate) show(candidate);
    }
  }

  return (
    // Spalte, die die Fläche füllt: Die Leiste sitzt unten, auch wenn wenig zu sehen ist.
    <div className="flex min-h-full flex-1 flex-col gap-4">
      <header className="grid min-w-0 gap-2">
        <SetHeader set={set} raw={raw} compact={compact} />
        {data && !compact && (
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
            target={target?.ref ?? null}
            before={before}
            focusHeading={enteringSingle}
            onBack={back}
            facts={compact && data ? <SetFacts set={set} raw={raw} data={data} /> : undefined}
            bar={
              <SetBar
                className="max-lg:order-last lg:col-span-2"
                pick={pick}
                favorite={favorite}
                film={<Filmstrip label={t("sets.film")} items={film} onSelect={select} />}
                shown={
                  mayWrite
                    ? {
                        candidate: single,
                        state: stateOf(single),
                        onTake: () => take(single),
                        onKeep: () => keep(single),
                      }
                    : undefined
                }
                onPass={decide ? pass : undefined}
                onNone={decide ? () => setNoneOpen(true) : undefined}
              />
            }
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
                <SegmentedControl<TileSize>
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
          {/* Der Kontaktabzug auf der Bühne (ADR 0029, Abschnitt 5): Kacheln, Marken und Knöpfe in ihren dunklen Tokens. */}
          <Stage className="p-3 max-lg:rounded-panel max-lg:p-2">
            <PlayAllProvider value={playAll}>
              <CandidateGrid
                set={set}
                candidates={all}
                stateOf={stateOf}
                target={target?.ref ?? null}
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
          </Stage>
          {decide && (
            <SetBar
              className="mt-auto"
              pick={pick}
              favorite={favorite}
              onPass={pass}
              onNone={() => setNoneOpen(true)}
            />
          )}
        </>
      )}
      <p className="hidden text-muted-foreground text-xs lg:block">
        <kbd className="rounded border bg-secondary px-1 font-mono">?</kbd> {t("shortcuts.hint")}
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

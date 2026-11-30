import type { Asset, Candidate } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Thumbnail } from "@/components/asset-card";
import { AudioPlayButton } from "@/components/audio-play-button";
import { AudioWaveformOverlay, waveTarget } from "@/components/audio-waveform";
import { CandidateActions, CandidateBadges } from "@/components/sets/candidate-badges";
import { SpriteThumb } from "@/components/sprite/sprite-thumb";
import { Badge } from "@/components/ui/badge";
import { sessionSource } from "@/lib/asset-source";
import { isAudio } from "@/lib/audio";
import {
  type CandidateSearch,
  type CandidateState,
  candidateLabel,
  fileName,
  type TileSize,
} from "@/lib/candidates";
import { versionSheet } from "@/lib/sprite-sheet";
import { cn } from "@/lib/utils";
import { mainFile } from "@/lib/version-info";

// Zwei Spalten auf dem Handy, ab `sm` so viele, wie mit der Mindestbreite der Kachelgröße passen. `fill`: `auto-fit` lässt
// leere Spalten wegfallen, die Kacheln teilen sich die ganze Breite.
const GRID: Record<TileSize | "fill", string> = {
  s: "sm:grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]",
  m: "sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]",
  l: "sm:grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]",
  fill: "sm:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]",
};

type TileProps = {
  set: Asset;
  candidate: Candidate;
  state: CandidateState;
  /** Das Ziel des Sets als `projekt/asset`, für den Link der Wahl („Gewählt“, vor einer Entscheidung der Favorit). */
  target: string | null;
  /** Adresse der Ansicht ohne die Einzelansicht; der Link der Kachel setzt `c`. */
  search: CandidateSearch;
  highlighted: boolean;
  /** Die hervorgehobene Kachel spielt ihr Sprite-Sheet ab (erst, nachdem jemand den Cursor bewegt hat). */
  animated: boolean;
  /** Mit „Nehmen“ und „+ Behalten“ (nur mit `write`). */
  actions: boolean;
  /** Wird `true`, wenn die Kachel verschwindet, während der Fokus in ihr liegt. */
  focusLost: RefObject<boolean>;
  onFocusTile: () => void;
  onTake: () => void;
  onKeep: () => void;
};

/**
 * Eine Kachel: Vorschau (der Link öffnet die Einzelansicht) mit Nummer, bei Audio in der Mitte „Abspielen/Pause“ vor der
 * Wellenform. Darunter der Dateiname, die Marken (Favorit des Agenten, Gewählt, Behalten) und mit `write` „Nehmen“ und
 * „+ Behalten“: Auf dem Bild verdeckten sie auf kleinen Kacheln fast die Hälfte. Der Name der Kachel für Screenreader
 * nennt Nummer und Marken.
 */
function Tile({
  set,
  candidate,
  state,
  target,
  search,
  highlighted,
  animated,
  actions,
  focusLost,
  onFocusTile,
  onTake,
  onKeep,
}: TileProps) {
  const { t } = useTranslation();
  const item = useRef<HTMLLIElement>(null);
  const audio = isAudio(set, candidate) ? mainFile(candidate) : undefined;
  const sheet = versionSheet(candidate);
  // Das Aufräumen beim Entfernen läuft, bevor React die Kachel aus dem Dokument nimmt: Der Fokus liegt dann noch in ihr
  // (danach wäre er schon auf `body` gefallen, und ein Blur-Ereignis gibt es dafür nicht in jedem Browser).
  useLayoutEffect(() => {
    const li = item.current;
    return () => {
      if (li?.contains(document.activeElement)) focusLost.current = true;
    };
  }, [focusLost]);
  const name = fileName(candidate);
  return (
    <li
      ref={item}
      data-number={candidate.number}
      aria-current={highlighted ? "true" : undefined}
      onFocus={onFocusTile}
      className={cn(
        "relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground",
        highlighted && "ring-2 ring-primary ring-offset-2 ring-offset-background",
        state.picked && "border-signal",
      )}
    >
      <div data-slot="tile-media" className="relative">
        <Link
          to="/p/$project/sets/$set"
          params={{ project: set.projectSlug, set: set.slug }}
          search={{ ...search, c: candidate.number }}
          aria-label={candidateLabel(t, candidate, state)}
          className="block rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring"
        >
          <Thumbnail sha256={candidate.thumbnailSha256} type={set.type} />
          {sheet && (
            <SpriteThumb
              sheet={sheet}
              assetId={set.id}
              number={candidate.number}
              mainPath={mainFile(candidate)?.path}
              fallbackSha256={candidate.thumbnailSha256}
              current={highlighted && animated}
            />
          )}
          {audio && (
            <AudioWaveformOverlay
              thumbnail={candidate.thumbnailSha256}
              id={audio.sha256}
              resolve={() =>
                waveTarget(audio, sessionSource(set.id, candidate.number).fileUrl(audio.path))
              }
            />
          )}
          <Badge aria-hidden className="absolute bottom-1 left-1 bg-background/80 tabular-nums">
            {candidate.number}
          </Badge>
        </Link>
        {audio && (
          <AudioPlayButton
            src={sessionSource(set.id, candidate.number).fileUrl(audio.path)}
            name={t("sets.tile.candidate", { number: candidate.number })}
            className="absolute inset-0 m-auto"
          />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-2">
        {name && (
          <p className="mono truncate text-muted-foreground text-xs" title={name}>
            {name}
          </p>
        )}
        <CandidateBadges candidate={candidate} state={state} target={target} />
        {actions && (
          <CandidateActions
            candidate={candidate}
            state={state}
            className="mt-auto"
            onTake={onTake}
            onKeep={onKeep}
          />
        )}
      </div>
    </li>
  );
}

/**
 * Wie hoch das Bild einer Kachel im Kontaktabzug mit `fill` höchstens sein darf, damit eine Reihe ins Fenster passt (#419):
 * die Höhe des scrollenden `main` (ohne Ränder) abzüglich dessen, was in der Spalte der Seite neben der Bühne steht (Kopf,
 * Band, Schalter, Leiste, Hinweis, mit den Abständen), des Rands der Bühne und dessen, was eine Kachel außer dem Bild hat
 * (Dateiname, Marken, Knöpfe). Alles gemessen, nichts davon hängt von der Größe der Kacheln ab: Die Rechnung schwingt nicht.
 * Schreibt `--tile-height` an die Liste; die Breite des Rasters folgt daraus (Bilder im Verhältnis 4:3).
 */
function useFillHeight(list: RefObject<HTMLUListElement | null>, active: boolean) {
  useLayoutEffect(() => {
    const ul = list.current;
    const stage = ul?.closest<HTMLElement>("[data-slot=stage]");
    const column = stage?.parentElement;
    const main = column?.closest("main");
    if (!active || !ul || !stage || !column || !main) return;
    const height = (element: Element) => element.getBoundingClientRect().height;
    const fit = () => {
      const tile = ul.firstElementChild;
      const media = tile?.querySelector("[data-slot=tile-media]");
      if (!tile || !media) return;
      const inFlow = [...column.children].filter((child) => {
        const { position, display } = getComputedStyle(child);
        return display !== "none" && position !== "absolute" && position !== "fixed";
      });
      const others = inFlow
        .filter((child) => child !== stage)
        .reduce((sum, child) => sum + height(child), 0);
      const gaps = (Number.parseFloat(getComputedStyle(column).rowGap) || 0) * (inFlow.length - 1);
      const { paddingTop, paddingBottom } = getComputedStyle(main);
      const room =
        main.clientHeight -
        Number.parseFloat(paddingTop) -
        Number.parseFloat(paddingBottom) -
        others -
        gaps -
        (height(stage) - height(ul)) -
        (height(tile) - height(media));
      const next = `${Math.max(0, Math.floor(room))}px`;
      if (ul.style.getPropertyValue("--tile-height") !== next)
        ul.style.setProperty("--tile-height", next);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(fit);
    const watch = () => {
      resize.disconnect();
      for (const element of [main, ul, ...column.children]) resize.observe(element);
    };
    watch();
    // Ein Band oder Hinweis, der dazukommt, ist ein neues Kind der Spalte.
    const mutation = new MutationObserver(() => {
      watch();
      fit();
    });
    mutation.observe(column, { childList: true });
    return () => {
      resize.disconnect();
      mutation.disconnect();
      ul.style.removeProperty("--tile-height");
    };
  }, [list, active]);
}

/**
 * Raster der Kandidaten: Kacheln nach Nummer, die Kachelgröße ab `sm` wählbar oder `fill` (bis sechs Kacheln teilen sich die
 * Breite, höchstens so groß, dass eine Reihe ins Fenster passt), auf dem Handy zwei Spalten. Bilder laden erst, wenn sie
 * ins Bild kommen. Eine Kachel (`cursor`, ihre Nummer) ist hervorgehoben: Auf sie wirken die Tastenkürzel. Sie kommt beim
 * Wechsel ins Bild; liegt der Fokus im Raster, folgt er ihr, und der Fokus in einer Kachel macht diese zum Cursor.
 */
export function CandidateGrid({
  set,
  candidates,
  stateOf,
  target,
  search,
  size,
  cursor,
  animateCursor = false,
  actions,
  focusCursor = false,
  onCursor,
  onTake,
  onKeep,
}: {
  set: Asset;
  candidates: readonly Candidate[];
  stateOf: (candidate: Candidate) => CandidateState;
  target: string | null;
  search: CandidateSearch;
  size: TileSize | "fill";
  cursor: number | undefined;
  /** Die hervorgehobene Kachel spielt ihr Sprite-Sheet ab (der Cursor wurde bewegt, nicht nur die erste Kachel). */
  animateCursor?: boolean;
  /** Die Kacheln tragen „Nehmen“ und „+ Behalten“ (ohne `write` im Projekt nicht). */
  actions: boolean;
  /** Kommt das Raster aus der Einzelansicht zurück, nimmt die hervorgehobene Kachel beim Erscheinen den Fokus (nur der Wert beim ersten Rendern zählt). */
  focusCursor?: boolean;
  onCursor: (number: number) => void;
  onTake: (candidate: Candidate) => void;
  onKeep: (candidate: Candidate) => void;
}) {
  const { t } = useTranslation();
  const list = useRef<HTMLUListElement>(null);
  const focusOnMount = useRef(focusCursor);
  const focusLost = useRef(false);
  useFillHeight(list, size === "fill");

  useEffect(() => {
    const tile = list.current?.querySelector<HTMLElement>(`[data-number="${cursor}"]`);
    if (!tile) return;
    const { activeElement } = document;
    // Liegt der Fokus schon in der Kachel (Klick, Tab), hat der Browser sie ins Bild geholt; ein Scrollen jetzt verschöbe den
    // Knopf unter dem Zeiger zwischen Drücken und Loslassen, und der Klick ginge verloren.
    if (!tile.contains(activeElement)) tile.scrollIntoView?.({ block: "nearest" });
    // Der Fokus folgt dem Cursor, wenn er schon im Raster liegt (Tab, Klick; nicht in der Kachel selbst), wenn die Kachel
    // mit dem Fokus gerade verschwunden ist und beim Zurück aus der Einzelansicht.
    const inGrid =
      activeElement && list.current?.contains(activeElement) && !tile.contains(activeElement);
    if (inGrid || focusLost.current || focusOnMount.current) {
      tile.querySelector("a")?.focus({ preventScroll: true });
    }
    focusOnMount.current = false;
  }, [cursor]);
  // Was der Effekt oben nicht verbraucht hat, gilt nicht für spätere Wechsel des Cursors.
  useEffect(() => {
    focusLost.current = false;
  });

  return (
    <ul
      ref={list}
      aria-label={t("sets.grid")}
      className={cn("grid grid-cols-2 gap-3", GRID[size])}
      // `--tile-height` (`useFillHeight`): so hoch darf das Bild einer Kachel sein. Es hat 4:3, also passt so eine Reihe ins
      // Fenster. 40rem: In einem sehr flachen Fenster (Handy quer) gäbe das sonst ein schmales oder gar kein Raster.
      style={
        size === "fill"
          ? { maxWidth: `max(40rem, ${candidates.length} * var(--tile-height) * 4 / 3)` }
          : undefined
      }
    >
      {candidates.map((candidate) => (
        <Tile
          key={candidate.id}
          set={set}
          candidate={candidate}
          state={stateOf(candidate)}
          target={target}
          search={search}
          highlighted={candidate.number === cursor}
          animated={animateCursor}
          actions={actions}
          focusLost={focusLost}
          onFocusTile={() => onCursor(candidate.number)}
          onTake={() => onTake(candidate)}
          onKeep={() => onKeep(candidate)}
        />
      ))}
    </ul>
  );
}

import type { Asset, Candidate } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { CheckIcon, StarIcon, XIcon } from "lucide-react";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Thumbnail } from "@/components/asset-card";
import { AudioPlayButton } from "@/components/audio-play-button";
import { AudioWaveformOverlay, waveTarget } from "@/components/audio-waveform";
import { SpriteThumb } from "@/components/sprite/sprite-thumb";
import { Badge } from "@/components/ui/badge";
import { sessionSource } from "@/lib/asset-source";
import { isAudio } from "@/lib/audio";
import {
  type CandidateSearch,
  candidateLabel,
  isPromotable,
  type TileSize,
} from "@/lib/candidates";
import { versionSheet } from "@/lib/sprite-sheet";
import { mainFile } from "@/lib/version-info";

// Zwei Spalten auf dem Handy, ab `sm` so viele, wie mit der Mindestbreite der Kachelgröße passen.
const GRID: Record<TileSize, string> = {
  s: "sm:grid-cols-[repeat(auto-fill,minmax(7rem,1fr))]",
  m: "sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]",
  l: "sm:grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]",
};

type TileProps = {
  set: Asset;
  candidate: Candidate;
  /** Adresse der Ansicht ohne die Einzelansicht; der Link der Kachel setzt `c`. */
  search: CandidateSearch;
  highlighted: boolean;
  /** Die hervorgehobene Kachel spielt ihr Sprite-Sheet ab (erst, nachdem jemand den Cursor bewegt hat). */
  animated: boolean;
  selected: boolean;
  /** Zeigt das Kästchen zum Auswählen (nur mit `write`). */
  selectable: boolean;
  /** Wird `true`, wenn die Kachel verschwindet, während der Fokus in ihr liegt. */
  focusLost: RefObject<boolean>;
  onFocusTile: () => void;
  onToggleSelect: () => void;
};

/**
 * Eine Kachel: Vorschau (der Link öffnet die Einzelansicht), Nummer, Markierung (Favorit, verworfen), „übernommen“ und
 * das Kästchen zum Auswählen; bei Audio in der Mitte „Abspielen/Pause“ (er öffnet und wählt nichts) vor der Wellenform. Der Name der Kachel für Screenreader nennt Nummer, Markierung und Übernahme.
 */
function Tile({
  set,
  candidate,
  search,
  highlighted,
  animated,
  selected,
  selectable,
  focusLost,
  onFocusTile,
  onToggleSelect,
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
  return (
    <li
      ref={item}
      data-number={candidate.number}
      aria-current={highlighted ? "true" : undefined}
      className={cn(
        "relative min-w-0 overflow-hidden rounded-xl border bg-card text-card-foreground",
        highlighted && "ring-2 ring-primary ring-offset-2 ring-offset-background",
        selected && "border-primary bg-primary/5",
        candidate.mark === "rejected" && "opacity-60",
      )}
    >
      <Link
        to="/p/$project/sets/$set"
        params={{ project: set.projectSlug, set: set.slug }}
        search={{ ...search, c: candidate.number }}
        aria-label={candidateLabel(t, candidate)}
        onFocus={onFocusTile}
        className="block rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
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
          onFocus={onFocusTile}
        />
      )}
      {selectable && (
        <label className="absolute top-1 left-1 grid size-9 cursor-pointer place-items-center rounded-lg bg-background/80 has-disabled:cursor-not-allowed has-disabled:opacity-50 max-lg:size-11">
          <input
            type="checkbox"
            className="size-5 accent-primary"
            checked={selected}
            disabled={!isPromotable(candidate)}
            onFocus={onFocusTile}
            onChange={onToggleSelect}
          />
          <span className="sr-only">{t("sets.tile.select", { number: candidate.number })}</span>
        </label>
      )}
      {candidate.mark !== "none" && (
        <span
          aria-hidden
          className="absolute top-1 right-1 grid size-7 place-items-center rounded-full bg-background/80"
        >
          {candidate.mark === "favorite" ? (
            <StarIcon className="size-4 fill-amber-400 text-amber-500" />
          ) : (
            <XIcon className="size-4 text-red-500" />
          )}
        </span>
      )}
      {candidate.promoted && (
        <Badge
          aria-hidden
          className="absolute right-1 bottom-1 gap-1 bg-green-100 text-green-900 dark:bg-green-500/20 dark:text-green-200"
        >
          <CheckIcon className="size-3" />
          {t("sets.promoted")}
        </Badge>
      )}
    </li>
  );
}

/**
 * Raster der Kandidaten (der Kontaktabzug): Kacheln nach Nummer, die Kachelgröße ab `sm` wählbar, auf dem Handy zwei
 * Spalten. Bilder laden erst, wenn sie ins Bild kommen. Eine Kachel (`cursor`, ihre Nummer) ist hervorgehoben: Auf sie
 * wirken die Tastenkürzel. Sie kommt beim Wechsel ins Bild; liegt der Fokus im Raster, folgt er ihr, und der Fokus in einer
 * Kachel macht diese zum Cursor. Fällt die Kachel mit dem Fokus aus dem Raster (Markieren im Filter „Offen“), bekommt die
 * neue hervorgehobene den Fokus: Er fiele sonst auf `body`, und die Tastatur finge am Seitenanfang neu an.
 */
export function CandidateGrid({
  set,
  candidates,
  search,
  size,
  cursor,
  animateCursor = false,
  selection,
  selectable = true,
  focusCursor = false,
  onCursor,
  onToggleSelect,
}: {
  set: Asset;
  candidates: readonly Candidate[];
  search: CandidateSearch;
  size: TileSize;
  cursor: number | undefined;
  /** Die hervorgehobene Kachel spielt ihr Sprite-Sheet ab (der Cursor wurde bewegt, nicht nur die erste Kachel). */
  animateCursor?: boolean;
  /** Nummern der gewählten Kandidaten. */
  selection: readonly number[];
  /** Die Kacheln tragen das Kästchen zum Auswählen (ohne `write` im Projekt nicht). */
  selectable?: boolean;
  /** Kommt das Raster aus der Einzelansicht zurück, nimmt die hervorgehobene Kachel beim Erscheinen den Fokus (nur der Wert beim ersten Rendern zählt). */
  focusCursor?: boolean;
  onCursor: (number: number) => void;
  onToggleSelect: (candidate: Candidate) => void;
}) {
  const { t } = useTranslation();
  const list = useRef<HTMLUListElement>(null);
  const focusOnMount = useRef(focusCursor);
  const focusLost = useRef(false);

  useEffect(() => {
    const tile = list.current?.querySelector<HTMLElement>(`[data-number="${cursor}"]`);
    if (!tile) return;
    tile.scrollIntoView?.({ block: "nearest" });
    // Der Fokus folgt dem Cursor, wenn er schon im Raster liegt (Tab, Klick; nicht in der Kachel selbst), wenn die Kachel
    // mit dem Fokus gerade verschwunden ist und beim Zurück aus der Einzelansicht.
    const { activeElement } = document;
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
    <ul ref={list} aria-label={t("sets.grid")} className={cn("grid grid-cols-2 gap-3", GRID[size])}>
      {candidates.map((candidate) => (
        <Tile
          key={candidate.id}
          set={set}
          candidate={candidate}
          search={search}
          highlighted={candidate.number === cursor}
          animated={animateCursor}
          selected={selection.includes(candidate.number)}
          selectable={selectable}
          focusLost={focusLost}
          onFocusTile={() => onCursor(candidate.number)}
          onToggleSelect={() => onToggleSelect(candidate)}
        />
      ))}
    </ul>
  );
}

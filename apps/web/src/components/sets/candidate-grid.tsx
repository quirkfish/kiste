import type { Asset, Candidate } from "@quirkfish/kiste-api";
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

// Two columns on phones, from `sm` as many as fit with the minimum width of the tile size. `fill`: `auto-fit` drops
// empty columns, so the tiles share the full width.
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
  /** The set's target as `project/asset`, for the pick's link ("Picked", before a decision the favorite). */
  target: string | null;
  /** URL of the view without the single view; the tile's link sets `c`. */
  search: CandidateSearch;
  highlighted: boolean;
  /** The highlighted tile plays its sprite sheet (only after someone has moved the cursor). */
  animated: boolean;
  /** With "Take" and "+ Keep" (only with `write`). */
  actions: boolean;
  /** Becomes `true` when the tile disappears while focus is inside it. */
  focusLost: RefObject<boolean>;
  onFocusTile: () => void;
  onTake: () => void;
  onKeep: () => void;
};

/**
 * A tile: preview (the link opens the single view) with its number, for audio a play/pause button centred over the
 * waveform. Below it the file name, the badges (agent's favorite, picked, kept) and, with `write`, "Take" and "+ Keep":
 * on top of the image they covered almost half of a small tile. The tile's accessible name gives number and badges.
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
  // The cleanup on removal runs before React takes the tile out of the document: focus is still inside it then
  // (afterwards it would already have fallen to `body`, and not every browser fires a blur event for that).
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
 * How tall a tile's image may be in the contact sheet with `fill` so that one row fits in the window: the height of the
 * scrolling `main` (without padding) minus what sits in the page column next to the stage (header, band, toggle, bar,
 * notice, with gaps), the stage's border, and what a tile has besides the image (file name, badges, buttons). All of it
 * is measured and none of it depends on the tile size, so the calculation does not oscillate.
 * Writes `--tile-height` on the list; the grid width follows from it (images at 4:3).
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
    // A band or notice that appears is a new child of the column.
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
 * Grid of candidates: tiles by number, tile size selectable from `sm` or `fill` (up to six tiles share the width, at
 * most so large that one row fits in the window), two columns on phones. Images load only when they scroll into view.
 * One tile (`cursor`, its number) is highlighted: keyboard shortcuts act on it. It scrolls into view when it changes;
 * if focus is in the grid it follows, and focusing a tile makes it the cursor.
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
  /** The highlighted tile plays its sprite sheet (the cursor was moved, not just the first tile). */
  animateCursor?: boolean;
  /** The tiles carry "Take" and "+ Keep" (not without `write` in the project). */
  actions: boolean;
  /** When the grid returns from the single view, the highlighted tile takes focus on mount (only the first render's value counts). */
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
    // If focus is already in the tile (click, Tab), the browser has scrolled it into view; scrolling now would move the
    // button under the pointer between press and release, and the click would be lost.
    if (!tile.contains(activeElement)) tile.scrollIntoView?.({ block: "nearest" });
    // Focus follows the cursor when it is already in the grid (Tab, click; not in the tile itself), when the tile that
    // had focus has just disappeared, and when returning from the single view.
    const inGrid =
      activeElement && list.current?.contains(activeElement) && !tile.contains(activeElement);
    if (inGrid || focusLost.current || focusOnMount.current) {
      tile.querySelector("a")?.focus({ preventScroll: true });
    }
    focusOnMount.current = false;
  }, [cursor]);
  // Whatever the effect above did not consume does not apply to later cursor changes.
  useEffect(() => {
    focusLost.current = false;
  });

  return (
    <ul
      ref={list}
      aria-label={t("sets.grid")}
      className={cn("grid grid-cols-2 gap-3", GRID[size])}
      // `--tile-height` (`useFillHeight`): how tall a tile's image may be. It is 4:3, so one row fits in the window.
      // 40rem: in a very flat window (phone in landscape) the grid would otherwise be narrow or vanish.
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

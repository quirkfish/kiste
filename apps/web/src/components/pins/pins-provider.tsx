// What a page's viewer and comments panel share about anchored comments (F-53, ADR 0013): the numbered markers of the
// displayed version, the ghost points of earlier versions, the provisional location of a comment being written, and
// which thread is selected or hovered. Image, text and the 3D model show the markers and set locations (`place`); the
// panel shows the threads and submits the comment with its location.
import type { Asset, Version } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { createContext, type ReactNode, use, useEffect, useMemo, useState } from "react";
import { commentsQuery } from "@/api";
import { useCan } from "@/lib/can";
import { buildThreads } from "@/lib/comments";
import { type Anchor, ghostsOf, type Pin, pinsOf } from "@/lib/pins";

/**
 * The selected thread. `focus` says where focus should go: a click on the marker brings it to the thread in the panel
 * (`thread`), the thread's header to the marker (`marker`); without it focus stays where it is.
 */
export type PinSelection = { id: string; focus?: "thread" | "marker" };

export type PinsApi = {
  asset: Asset;
  /** The displayed version (for a candidate, the candidate itself). */
  shown: Version;
  /** The anchored threads of the displayed version, numbered. */
  pins: readonly Pin[];
  /** Open and just-resolved points of earlier versions; none for candidates (they are not revisions). */
  ghosts: readonly Pin[];
  /** An anchored thread from any version of the asset. */
  pinOf: (threadId: string) => Pin | undefined;
  /** The location of the comment being written (point placed, not yet submitted); belongs to the displayed version. */
  draft: Anchor | null;
  /** Sets the location of the comment being written; `null` clears it. The panel opens its editor for it. */
  place: (anchor: Anchor | null) => void;
  /**
   * May the person set locations here (point, area, lines)? Without it there is no tool and no shortcut for it; markers,
   * ghost points and selecting a thread remain, they are reading.
   */
  canPlace: boolean;
  selected: PinSelection | null;
  select: (id: string | null, focus?: PinSelection["focus"]) => void;
  /** The thread under the pointer (marker or panel). */
  hovered: string | null;
  hover: (id: string | null) => void;
};

/** The context behind `usePins`; `PinsProvider` fills it. */
export const Pins = createContext<PinsApi | null>(null);

/**
 * Holds the shared state for a page's viewer and comments panel; it gets the comments from the same cache as the panel.
 * Without a displayed version (still loading) there are no markers. When the version changes, location and selection
 * are dropped: they belonged to the previous one. Anyone who may comment in the project (commenter and up) may set
 * locations. `onReveal` is notified when the threads need to come into view (a location is set, a marker brings focus to
 * its thread), within the same render: a page that has the comments in a tab opens it before the thread takes focus.
 */
export function PinsProvider({
  asset,
  shown,
  onReveal,
  children,
}: {
  asset: Asset;
  shown: Version | undefined;
  onReveal?: () => void;
  children: ReactNode;
}) {
  // Only once the version is known: the panel asks at the same time, and both share one request (earlier it would refetch).
  const comments = useQuery({ ...commentsQuery(asset.id), enabled: !!shown }).data;
  const all = useMemo(() => pinsOf(buildThreads(comments ?? [])), [comments]);
  const [placed, setPlaced] = useState<{ anchor: Anchor; version: string } | null>(null);
  const [selected, select] = useState<PinSelection | null>(null);
  const [hovered, hover] = useState<string | null>(null);
  const [shownId, shownNumber, isSet] = [shown?.id, shown?.number, asset.kind === "candidate_set"];
  const canPlace = useCan(asset.projectSlug, "comment");

  // biome-ignore lint/correctness/useExhaustiveDependencies: only a version change resets
  useEffect(() => {
    setPlaced(null);
    select(null);
    hover(null);
  }, [shownId]);

  // The lists depend only on the comments and the version, not on selection and pointer: users of them (a text's lines)
  // do not recompute on every hover.
  const byId = useMemo(() => new Map(all.map((pin) => [pin.thread.root.id, pin])), [all]);
  const pins = useMemo(
    () => all.filter((pin) => pin.thread.root.version === shownNumber),
    [all, shownNumber],
  );
  const ghosts = useMemo(
    () => (isSet || shownNumber === undefined ? [] : ghostsOf(all, shownNumber)),
    [all, shownNumber, isSet],
  );

  const api = useMemo<PinsApi | null>(() => {
    if (!shown) return null;
    return {
      asset,
      shown,
      pins,
      ghosts,
      pinOf: (id) => byId.get(id),
      draft: placed && placed.version === shownId ? placed.anchor : null,
      place: (anchor) => {
        if (anchor) onReveal?.();
        setPlaced(anchor && shownId ? { anchor, version: shownId } : null);
      },
      canPlace,
      selected,
      select: (id, focus) => {
        if (id !== null && focus === "thread") onReveal?.();
        select(id === null ? null : { id, focus });
      },
      hovered,
      hover,
    };
  }, [asset, shown, shownId, pins, ghosts, byId, placed, canPlace, selected, hovered, onReveal]);

  return <Pins value={api}>{children}</Pins>;
}

/** The page's markers and locations; `null` outside a `PinsProvider` (and while the version loads): then there are none. */
export const usePins = () => use(Pins);

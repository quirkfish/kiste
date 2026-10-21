// Punkte, die noch keine Kommentare sind (Finale, F-26): Sie entstehen am Kandidaten und gehen erst mit „Übernehmen &
// verbessern“ als Kommentare an die neue Version. Viewer und Liste sehen sie wie die Marker eines Assets (`usePins`), nur dass
// ihre Orte aus dem Speicher der Ansicht kommen (`lib/draft-points.ts`) statt aus den Kommentaren des Servers.
import type { Asset, Version } from "@kiste/api";
import { type ReactNode, useMemo } from "react";
import { type PinSelection, Pins, type PinsApi } from "@/components/pins/pins-provider";
import { useCan } from "@/lib/can";
import { type DraftAction, type DraftState, draftPins, pointsOf } from "@/lib/draft-points";
import type { Anchor } from "@/lib/pins";

/** Was die Ansicht für alle Karten teilen: die Punkte, die Wahl und der überfahrene Thread. */
export type PointStore = {
  drafts: DraftState;
  dispatch: (action: DraftAction) => void;
  selected: PinSelection | null;
  select: (id: string | null, focus?: PinSelection["focus"]) => void;
  hovered: string | null;
  hover: (id: string | null) => void;
};

/**
 * Gibt `usePins()` unter sich die Punkte von `shown` (einem Kandidaten im Set `asset`); ohne `active` gibt es unter ihm keine
 * (die Karten, an denen niemand Punkte setzt). Setzt ein Viewer einen Ort (`place`), landet er im Speicher, und die Liste der
 * Punkte öffnet ihren Editor dazu. Die Punkte werden mit „Übernehmen“ Inhalt: Setzen braucht die Rolle Bearbeiter.
 */
export function DraftPinsProvider({
  store,
  asset,
  shown,
  active,
  children,
}: {
  store: PointStore;
  asset: Asset;
  shown: Version;
  active: boolean;
  children: ReactNode;
}) {
  const { drafts, dispatch, selected, select, hovered, hover } = store;
  const canPlace = useCan(asset.projectSlug, "write");
  const points = pointsOf(drafts, shown.number);
  const pins = useMemo(() => draftPins(asset, shown, points), [asset, shown, points]);
  const draft: Anchor | null =
    drafts.placing?.candidate === shown.number ? drafts.placing.anchor : null;

  const api = useMemo<PinsApi | null>(
    () =>
      active
        ? {
            asset,
            shown,
            pins,
            ghosts: [],
            pinOf: (id) => pins.find((pin) => pin.thread.root.id === id),
            draft,
            place: (anchor) => dispatch({ type: "place", candidate: shown.number, anchor }),
            canPlace,
            selected,
            select,
            hovered,
            hover,
          }
        : null,
    [active, asset, shown, pins, draft, dispatch, canPlace, selected, select, hovered, hover],
  );
  return <Pins value={api}>{children}</Pins>;
}

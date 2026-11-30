// Was Viewer und Kommentar-Panel einer Seite über verortete Kommentare teilen (F-53, ADR 0013): die nummerierten
// Marker der angezeigten Version, die Geisterpunkte früherer Versionen, den vorläufigen Ort eines Kommentars, der
// gerade entsteht, und welcher Thread gewählt oder überfahren ist. Bild, Text und später das 3D-Modell zeigen die
// Marker und setzen Orte (`place`); das Panel zeigt die Threads und schickt den Kommentar mit seinem Ort ab.
import type { Asset, Version } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { createContext, type ReactNode, use, useEffect, useMemo, useState } from "react";
import { commentsQuery } from "@/api";
import { useCan } from "@/lib/can";
import { buildThreads } from "@/lib/comments";
import { type Anchor, ghostsOf, type Pin, pinsOf } from "@/lib/pins";

/**
 * Der gewählte Thread. `focus` sagt, wohin der Fokus gehen soll: Ein Klick auf den Marker holt ihn zum Thread im
 * Panel (`thread`), die Kopfzeile des Threads zum Marker (`marker`); ohne Angabe bleibt der Fokus, wo er ist.
 */
export type PinSelection = { id: string; focus?: "thread" | "marker" };

export type PinsApi = {
  asset: Asset;
  /** Die angezeigte Version (bei einem Kandidaten er selbst). */
  shown: Version;
  /** Die verorteten Threads der angezeigten Version, nummeriert. */
  pins: readonly Pin[];
  /** Offene und gerade erledigte Punkte früherer Versionen; bei Kandidaten keine (sie sind keine Fassungen). */
  ghosts: readonly Pin[];
  /** Ein verorteter Thread aus irgendeiner Version des Assets. */
  pinOf: (threadId: string) => Pin | undefined;
  /** Der Ort des Kommentars, der gerade entsteht (Punkt gesetzt, noch nicht abgeschickt); gehört zur angezeigten Version. */
  draft: Anchor | null;
  /** Setzt den Ort des entstehenden Kommentars; `null` nimmt ihn zurück. Das Panel öffnet dafür seinen Editor. */
  place: (anchor: Anchor | null) => void;
  /**
   * Darf die Person hier Orte setzen (Punkt, Fläche, Zeilen)? Ohne gibt es kein Werkzeug und kein Kürzel dafür; Marker,
   * Geisterpunkte und die Wahl eines Threads bleiben, sie sind Lesen.
   */
  canPlace: boolean;
  selected: PinSelection | null;
  select: (id: string | null, focus?: PinSelection["focus"]) => void;
  /** Der Thread, über dem der Zeiger steht (Marker oder Panel). */
  hovered: string | null;
  hover: (id: string | null) => void;
};

/** Der Kontext hinter `usePins`; `PinsProvider` füllt ihn. */
export const Pins = createContext<PinsApi | null>(null);

/**
 * Hält den gemeinsamen Zustand für Viewer und Kommentar-Panel einer Seite; die Kommentare holt sie aus demselben Cache
 * wie das Panel. Ohne angezeigte Version (sie lädt noch) gibt es keine Marker. Wechselt die Version, fallen Ort und Wahl
 * weg: Sie gehörten zur vorigen. Orte setzen darf, wer im Projekt kommentieren darf (ab Kommentator). `onReveal` hört,
 * wenn die Threads ins Bild müssen (ein Ort ist gesetzt, ein Marker holt den Fokus zu seinem Thread), noch im selben
 * Rendern: Eine Seite, die die Kommentare in einem Reiter hat, öffnet ihn, bevor der Thread den Fokus nimmt.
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
  // Erst mit der Version: Das Panel fragt dann zugleich, und beide teilen eine Anfrage (früher hätte es neu geladen).
  const comments = useQuery({ ...commentsQuery(asset.id), enabled: !!shown }).data;
  const all = useMemo(() => pinsOf(buildThreads(comments ?? [])), [comments]);
  const [placed, setPlaced] = useState<{ anchor: Anchor; version: string } | null>(null);
  const [selected, select] = useState<PinSelection | null>(null);
  const [hovered, hover] = useState<string | null>(null);
  const [shownId, shownNumber, isSet] = [shown?.id, shown?.number, asset.kind === "candidate_set"];
  const canPlace = useCan(asset.projectSlug, "comment");

  // biome-ignore lint/correctness/useExhaustiveDependencies: nur der Wechsel der Version setzt zurück
  useEffect(() => {
    setPlaced(null);
    select(null);
    hover(null);
  }, [shownId]);

  // Die Listen hängen nur an den Kommentaren und der Version, nicht an Wahl und Zeiger: Wer sie verwendet (die Zeilen eines
  // Textes), rechnet bei jedem Überfahren nicht neu.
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

/** Die Marker und Orte der Seite; `null` außerhalb eines `PinsProvider` (und solange die Version lädt): dann gibt es keine. */
export const usePins = () => use(Pins);

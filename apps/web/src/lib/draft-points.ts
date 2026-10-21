// Punkte, die im Finale am Kandidaten entstehen (F-26, ADR 0014): Stelle und Text, noch ohne Kommentar. Erst „Übernehmen &
// verbessern“ schickt sie als Kommentare an die neue Version (`lib/improve.ts`). Sie sehen für Viewer und Liste wie
// verortete Threads aus (`draftPins`), darum zeichnen dieselben Marker sie. Ohne React.
import type { Asset, Version } from "@kiste/api";
import type { Anchor, Pin } from "@/lib/pins";

/** Ein Punkt: eine eigene Kennung, die Stelle und der Text des Kommentars, der daraus wird. */
export type DraftPoint = { id: string; anchor: Anchor; text: string };

export type DraftState = {
  /** Die Punkte je Kandidat (seine Nummer), in der Reihenfolge, in der sie entstanden. */
  byCandidate: Readonly<Record<number, readonly DraftPoint[]>>;
  /** Die Stelle, die jemand gerade gesetzt hat und zu der noch der Text fehlt. */
  placing: { candidate: number; anchor: Anchor } | null;
  nextId: number;
};

export const EMPTY_DRAFTS: DraftState = { byCandidate: {}, placing: null, nextId: 1 };

export type DraftAction =
  /** Setzt die Stelle (`null` nimmt sie zurück); eine neue ersetzt die alte. */
  | { type: "place"; candidate: number; anchor: Anchor | null }
  /** Macht aus der gesetzten Stelle mit diesem Text einen Punkt; ohne Stelle oder Text geschieht nichts. */
  | { type: "add"; text: string }
  | { type: "remove"; candidate: number; id: string }
  /** Alle Punkte dieses Kandidaten fallen weg (nach der Übernahme). */
  | { type: "clear"; candidate: number };

export function draftReducer(state: DraftState, action: DraftAction): DraftState {
  switch (action.type) {
    case "place":
      return {
        ...state,
        placing: action.anchor && { candidate: action.candidate, anchor: action.anchor },
      };
    case "add": {
      const { placing } = state;
      const text = action.text.trim();
      if (!placing || text === "") return state;
      const point: DraftPoint = { id: `draft-${state.nextId}`, anchor: placing.anchor, text };
      return {
        byCandidate: {
          ...state.byCandidate,
          [placing.candidate]: [...pointsOf(state, placing.candidate), point],
        },
        placing: null,
        nextId: state.nextId + 1,
      };
    }
    case "remove":
      return {
        ...state,
        byCandidate: {
          ...state.byCandidate,
          [action.candidate]: pointsOf(state, action.candidate).filter(
            (point) => point.id !== action.id,
          ),
        },
      };
    case "clear":
      return { ...state, byCandidate: { ...state.byCandidate, [action.candidate]: [] } };
  }
}

const NONE: readonly DraftPoint[] = [];

/** Die Punkte dieses Kandidaten; für einen ohne Punkte immer dieselbe leere Liste. */
export const pointsOf = (state: DraftState, candidate: number): readonly DraftPoint[] =>
  state.byCandidate[candidate] ?? NONE;

/**
 * Die Punkte als Marker, wie ihn ein verorteter Thread hat: nummeriert von 1, offen, mit dem Text als Kommentar der
 * Version (`candidate`, im Set `set`). So zeichnen Bild, Text und 3D-Modell sie mit denselben Bausteinen.
 */
export function draftPins(set: Asset, candidate: Version, points: readonly DraftPoint[]): Pin[] {
  return points.map((point, index) => ({
    anchor: point.anchor,
    number: index + 1,
    thread: {
      root: {
        id: point.id,
        assetId: set.id,
        versionId: candidate.id,
        version: candidate.number,
        parentId: null,
        author: null,
        body: point.text,
        anchor: point.anchor,
        anchorPx: null,
        state: "open",
        mentions: [],
        resolvedBy: null,
        resolvedAt: null,
        resolvedInVersion: null,
        createdAt: new Date(0).toISOString(),
        editedAt: null,
        editedBy: null,
      },
      replies: [],
    },
  }));
}

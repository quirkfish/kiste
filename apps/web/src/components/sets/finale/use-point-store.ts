// Der Speicher der Punkte im Finale, geteilt von den Karten (Marker, Werkzeug) und der Liste: die Punkte je Kandidat, der
// Ort, zu dem noch der Text fehlt, und welcher Punkt gewählt oder überfahren ist.
import { useCallback, useMemo, useReducer, useState } from "react";
import type { PointStore } from "@/components/pins/draft-pins";
import type { PinSelection } from "@/components/pins/pins-provider";
import { draftReducer, EMPTY_DRAFTS } from "@/lib/draft-points";

export function usePointStore(): PointStore {
  const [drafts, dispatch] = useReducer(draftReducer, EMPTY_DRAFTS);
  const [selected, setSelected] = useState<PinSelection | null>(null);
  const [hovered, hover] = useState<string | null>(null);
  const select = useCallback(
    (id: string | null, focus?: PinSelection["focus"]) =>
      setSelected(id === null ? null : { id, focus }),
    [],
  );
  return useMemo(
    () => ({ drafts, dispatch, selected, select, hovered, hover }),
    [drafts, selected, select, hovered],
  );
}

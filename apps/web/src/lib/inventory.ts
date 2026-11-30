// Der Bestand eines Projekts als Streifen und Legende (ADR 0029, Abschnitt 2): dieselben Zahlen je Zustand wie in der
// Besetzung (ADR 0025), in der Rangfolge der Zustände. Die Darstellung steht in `components/start/inventory-strip.tsx`.
import { CAST_STATES, type CastState } from "@kiste/core";

/** Zahlen je Zustand der Besetzung (`GET /cast/counts`, `GET /projects/{project}/cast`). */
export type StateCounts = Record<CastState, number>;

/** Der Ton eines Zustands (`state-*`, ADR 0029); `stock` fasst ohne Spiel-Abgleich alles außer Wartend und Neu zusammen. */
export type InventoryTone = "attn" | "new" | "game" | "need" | "left" | "never" | "stock";

const TONES: Record<CastState, InventoryTone> = {
  waiting: "attn",
  new: "new",
  in_game: "game",
  needed: "need",
  left_game: "left",
  never: "never",
};

/** Ein Abschnitt des Streifens: `state` ist der Zustand der Legende, `stock` der zusammengefasste Bestand. */
export type InventorySegment = { state: CastState | "stock"; tone: InventoryTone; count: number };

/** Ab so vielen Assets zeigt der Streifen die Anteile statt einer Zelle je Asset. */
export const INVENTORY_CELLS = 400;

/** Alle Assets der Zahlen. */
export const inventoryTotal = (counts: StateCounts) =>
  CAST_STATES.reduce((sum, state) => sum + counts[state], 0);

/**
 * Die Abschnitte mit Zahl, in der Rangfolge der Zustände (`CAST_STATES`). Ohne Abgleich mit dem Spiel (`synced` falsch)
 * sagen Im Spiel, Gebraucht, Nicht mehr im Spiel und Nie im Spiel nichts über das Spiel: Sie zählen zusammen als Bestand.
 */
export function inventorySegments(counts: StateCounts, synced: boolean): InventorySegment[] {
  const segments: InventorySegment[] = [];
  let stock = 0;
  for (const state of CAST_STATES) {
    const count = counts[state];
    if (!synced && state !== "waiting" && state !== "new") stock += count;
    else if (count > 0) segments.push({ state, tone: TONES[state], count });
  }
  if (stock > 0) segments.push({ state: "stock", tone: "stock", count: stock });
  return segments;
}

/**
 * Wie viele Zellen jeder Abschnitt bekommt: bis `max` Assets eine je Asset, darüber `max` Zellen nach Anteil (größter
 * Rest), und jeder Abschnitt mit Zahl behält mindestens eine Zelle, damit kein Zustand verschwindet.
 */
export function inventoryCells(
  segments: readonly InventorySegment[],
  max = INVENTORY_CELLS,
): number[] {
  const total = segments.reduce((sum, segment) => sum + segment.count, 0);
  if (total <= max) return segments.map((segment) => segment.count);
  // Jeder Abschnitt hat eine Zelle sicher; die übrigen verteilen sich nach Anteil.
  const rest = max - segments.length;
  const shares = segments.map(
    (segment) => ((segment.count - 1) / (total - segments.length)) * rest,
  );
  const cells = shares.map((share) => 1 + Math.floor(share));
  let missing = max - cells.reduce((sum, n) => sum + n, 0);
  const byRemainder = shares
    .map((share, index) => ({ index, remainder: share - Math.floor(share) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of byRemainder) {
    if (missing <= 0) break;
    cells[index] = (cells[index] ?? 0) + 1;
    missing -= 1;
  }
  return cells;
}

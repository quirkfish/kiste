// A project's inventory as a strip and legend (ADR 0029, section 2): the same counts per state as in the cast (ADR 0025),
// in the ranking order of the states. The rendering lives in `components/start/inventory-strip.tsx`.
import { CAST_STATES, type CastState } from "@kiste/core";

/** Counts per cast state (`GET /cast/counts`, `GET /projects/{project}/cast`). */
export type StateCounts = Record<CastState, number>;

/** The tone of a state (`state-*`, ADR 0029); without a game sync, `stock` combines everything except waiting and new. */
export type InventoryTone = "attn" | "new" | "game" | "need" | "left" | "never" | "stock";

const TONES: Record<CastState, InventoryTone> = {
  waiting: "attn",
  new: "new",
  in_game: "game",
  needed: "need",
  left_game: "left",
  never: "never",
};

/** A section of the strip: `state` is the legend's state, `stock` the combined inventory. */
export type InventorySegment = { state: CastState | "stock"; tone: InventoryTone; count: number };

/** From this many assets the strip shows proportions instead of one cell per asset. */
export const INVENTORY_CELLS = 400;

/** All assets of the counts. */
export const inventoryTotal = (counts: StateCounts) =>
  CAST_STATES.reduce((sum, state) => sum + counts[state], 0);

/**
 * The sections with a count, in the ranking order of the states (`CAST_STATES`). Without a game sync (`synced` false), in
 * game, needed, no longer in game and never in game say nothing about the game: they count together as inventory.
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
 * How many cells each section gets: up to `max` assets one per asset, beyond that `max` cells by proportion (largest
 * remainder), and every section with a count keeps at least one cell so no state disappears.
 */
export function inventoryCells(
  segments: readonly InventorySegment[],
  max = INVENTORY_CELLS,
): number[] {
  const total = segments.reduce((sum, segment) => sum + segment.count, 0);
  if (total <= max) return segments.map((segment) => segment.count);
  // Every section is guaranteed one cell; the rest are distributed by proportion.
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

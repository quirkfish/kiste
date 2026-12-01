import { useTranslation } from "react-i18next";
import {
  type InventorySegment,
  type InventoryTone,
  inventoryCells,
  inventorySegments,
  inventoryTotal,
  type StateCounts,
} from "@/lib/inventory";
import { cn } from "@/lib/utils";

/** The colour of a cell or legend dot: the state's text colour, Never and Inventory muted as in the mockup. */
const CELL: Record<InventoryTone, string> = {
  attn: "bg-state-attn-fg",
  new: "bg-state-new-fg",
  game: "bg-state-game-fg",
  need: "bg-state-need-fg",
  left: "bg-state-left-fg",
  never: "bg-state-never-fg/55",
  stock: "bg-state-stock-fg/55",
};

/**
 * The inventory strip (ADR 0029, section 2): a crate with a border in the project colour full of cells, one per asset
 * in the colour of its state, in the order of states; from `INVENTORY_CELLS` assets on, proportionally. The project
 * colour comes from an ancestor with `data-crate` (`--crate`); the notch at the top has the colour of the surface below
 * (`--notch`, otherwise `card`). Hidden from screen readers: the legend (`InventoryLegend`) gives the numbers.
 */
export function InventoryStrip({
  counts,
  synced,
  className,
}: {
  counts: StateCounts;
  /** With game sync (`syncedAt`); without it the in-game states count together as inventory. */
  synced: boolean;
  className?: string;
}) {
  const segments = inventorySegments(counts, synced);
  const cells = inventoryCells(segments);
  return (
    <div
      aria-hidden
      data-slot="inventory-strip"
      data-cells={cells.reduce((sum, n) => sum + n, 0)}
      className={cn(
        "relative flex min-h-[62px] flex-wrap content-start gap-0.5 rounded-[20px] border-[5px] border-[var(--crate,var(--border))] bg-[color-mix(in_oklab,var(--crate,var(--border))_8%,var(--card))] px-2.5 pt-[19px] pb-2.5",
        "before:absolute before:-top-[5px] before:left-1/2 before:h-[11px] before:w-[46px] before:-translate-x-1/2 before:rounded-b-[8px] before:bg-[var(--notch,var(--card))] before:content-['']",
        className,
      )}
    >
      {segments.flatMap((segment, index) =>
        Array.from({ length: cells[index] ?? 0 }, (_, cell) => (
          <i
            // biome-ignore lint/suspicious/noArrayIndexKey: cells have no identity of their own, only their count matters
            key={`${segment.state}-${cell}`}
            data-tone={segment.tone}
            className={cn("size-2 flex-none rounded-[2.5px]", CELL[segment.tone])}
          />
        )),
      )}
    </div>
  );
}

/**
 * The strip's legend: only states with a count, each with dot, count and name; without game sync followed by "no game
 * sync". It carries the numbers for everyone, including screen readers.
 */
export function InventoryLegend({
  counts,
  synced,
  className,
}: {
  counts: StateCounts;
  synced: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const segments: InventorySegment[] = inventorySegments(counts, synced);
  return (
    <ul
      data-slot="inventory-legend"
      className={cn("flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground type-meta", className)}
    >
      {segments.map((segment) => (
        <li key={segment.state} className="inline-flex items-center gap-1.5">
          <i aria-hidden className={cn("size-2 rounded-[2px]", CELL[segment.tone])} />
          <span>
            <b className="font-semibold text-foreground">{segment.count}</b>{" "}
            {t(`cast.state.${segment.state}`)}
          </span>
        </li>
      ))}
      {!synced && inventoryTotal(counts) > 0 && <li>{t("start.wall.noSync")}</li>}
    </ul>
  );
}

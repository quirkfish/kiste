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

/** Die Farbe einer Zelle bzw. eines Legendenpunkts: die Schrift des Zustands, Nie und Bestand gedämpft wie im Mockup. */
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
 * Der Bestandsstreifen (ADR 0029, Abschnitt 2): eine Kiste mit Rand in Projektfarbe voller Zellen, eine je Asset in der
 * Farbe seines Zustands, in der Rangfolge der Zustände; ab `INVENTORY_CELLS` Assets nach Anteil. Die Projektfarbe kommt
 * von einem Vorfahren mit `data-crate` (`--crate`), die Kerbe oben hat die Farbe der Fläche darunter (`--notch`, sonst
 * `card`). Für Screenreader ausgeblendet: Die Legende (`InventoryLegend`) nennt die Zahlen.
 */
export function InventoryStrip({
  counts,
  synced,
  className,
}: {
  counts: StateCounts;
  /** Mit Spiel-Abgleich (`syncedAt`); ohne ihn zählen die Zustände des Spiels zusammen als Bestand. */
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
            // biome-ignore lint/suspicious/noArrayIndexKey: Zellen ohne eigene Identität, nur ihre Zahl zählt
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
 * Die Legende zum Streifen: nur Zustände mit Zahl, je Punkt, Zahl und Name; ohne Spiel-Abgleich dahinter „kein
 * Spiel-Abgleich“. Sie trägt die Zahlen für alle, auch für Screenreader.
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

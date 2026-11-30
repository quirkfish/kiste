import type { ReactNode } from "react";
import { CastPreview } from "@/components/cast/cast-preview";
import { CastName, CastStand, ReasonChip, StateTag } from "@/components/cast/cast-row";
import type { CastEntry } from "@/lib/cast";

/**
 * Eine Karte im Raster der Besetzung (ADR 0029, Abschnitt 6): Vorschau mit Nummer (die Stelle in der Liste), Name und
 * Anhänger des Zustands mit dem Satz zum Stand; wartet es auf dich, darunter der erste Grund. Ein Klick auf die Karte
 * öffnet die Seite des Assets bzw. Sets (der Name
 * ist der Link und deckt die Karte ab); die Handlung (`actions`, `RowActions`) und „Abspielen“ bei Ton liegen darüber.
 * Ab `lg` steht die Handlung oben rechts auf der Vorschau (bei Zeiger oder Fokus), am Handy unter dem Namen.
 */
export function CastCard({
  entry,
  number,
  synced,
  project,
  open,
  actions,
}: {
  entry: CastEntry;
  /** Die Stelle in der Liste, ab 1. */
  number: number;
  synced: boolean;
  project: string;
  open: boolean;
  actions?: ReactNode;
}) {
  return (
    <li
      data-cast-row={entry.name}
      data-open={open ? "" : undefined}
      className="group/row relative flex min-w-0 flex-col overflow-hidden rounded-[22px] bg-card shadow-edge ring-1 ring-border transition-shadow duration-120 hover:ring-[var(--crate,var(--ring))] focus-within:ring-[var(--crate,var(--ring))] motion-reduce:transition-none data-open:ring-[var(--crate,var(--ring))]"
    >
      <div className="relative">
        {/* `[&_button]:z-10`: „Abspielen“ liegt über dem Link, der die Karte abdeckt. */}
        <CastPreview
          entry={entry}
          className="aspect-[16/10] h-auto w-full rounded-none ring-0 [&_button]:z-10"
        />
        <span
          aria-hidden
          className="absolute bottom-1.5 left-2 rounded-md bg-card/90 px-1.5 font-mono text-[11px] text-muted-foreground tabular-nums leading-5"
        >
          {String(number).padStart(2, "0")}
        </span>
      </div>
      <div className="grid min-w-0 gap-1.5 px-3 pt-2.5 pb-3">
        {/* Der Link deckt die ganze Karte ab (`after:`); sein Fokusring liegt auf der Karte. */}
        <CastName
          entry={entry}
          project={project}
          className="block min-w-0 truncate font-semibold text-[13.5px] outline-none after:absolute after:inset-0 after:rounded-[22px] focus-visible:after:ring-3 focus-visible:after:ring-ring max-lg:min-h-0"
        />
        <div className="flex min-w-0 items-center gap-2">
          <StateTag state={entry.state} synced={synced} />
          <CastStand entry={entry} synced={synced} className="truncate" />
        </div>
        {entry.reasons[0] && (
          <div className="flex min-w-0">
            {/* Auf der schmalen Karte darf der Grund umbrechen, statt aus ihr herauszuragen. */}
            <ReasonChip reason={entry.reasons[0]} className="min-w-0 shrink" />
          </div>
        )}
        <div className="relative z-10 max-lg:pt-1 lg:absolute lg:top-2 lg:right-2">{actions}</div>
      </div>
    </li>
  );
}

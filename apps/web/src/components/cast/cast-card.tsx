import type { ReactNode } from "react";
import { CastPreview } from "@/components/cast/cast-preview";
import { CastName, CastStand, CastTime, ReasonChip, StateTag } from "@/components/cast/cast-row";
import type { CastEntry } from "@/lib/cast";

/**
 * A card in the cast grid (ADR 0029, section 6): preview with number (position in the list), name and state tag with
 * the status sentence, and the time of the last change; if it is waiting for you, the first reason below. A click on the card opens the asset or set
 * page (the name is the link and covers the card); the action (`actions`, `RowActions`) and "Play" for sound sit on
 * top. From `lg` the action is at the top right of the preview (on hover or focus), on phones below the name.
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
  /** Position in the list, starting at 1. */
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
        {/* `[&_button]:z-10`: "Play" sits above the link that covers the card. */}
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
        {/* The link covers the whole card (`after:`); its focus ring is on the card. */}
        <CastName
          entry={entry}
          project={project}
          className="block min-w-0 truncate font-semibold text-[13.5px] outline-none after:absolute after:inset-0 after:rounded-[22px] focus-visible:after:ring-3 focus-visible:after:ring-ring max-lg:min-h-0"
        />
        <div className="flex min-w-0 items-center gap-2">
          <StateTag state={entry.state} synced={synced} />
          <CastStand entry={entry} synced={synced} className="truncate" />
        </div>
        <CastTime entry={entry} />
        {entry.reasons[0] && (
          <div className="flex min-w-0">
            {/* On the narrow card the reason may wrap instead of overflowing. */}
            <ReasonChip reason={entry.reasons[0]} className="min-w-0 shrink" />
          </div>
        )}
        <div className="relative z-10 max-lg:pt-1 lg:absolute lg:top-2 lg:right-2">{actions}</div>
      </div>
    </li>
  );
}

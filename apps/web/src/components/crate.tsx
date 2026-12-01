import { PROJECT_COLORS, type ProjectColor } from "@kiste/core";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type CrateSize = "xs" | "sm" | "md" | "lg" | "xl";

/** Dimensions per size: crate, radius (larger at the top than at the bottom), floor as inner shadow, handle slot (`before:`). */
const SIZES: Record<CrateSize, string> = {
  xs: "h-3.5 w-[18px] rounded-[5px] shadow-[inset_0_-3px_0_rgb(0_0_0/0.16)] before:top-[3px] before:h-0.5 before:w-2 before:rounded-[1px]",
  sm: "h-[19px] w-6 rounded-[6px] shadow-[inset_0_-4px_0_rgb(0_0_0/0.16)] before:top-1 before:h-[3px] before:w-2.5 before:rounded-[2px]",
  md: "h-6 w-[30px] rounded-t-[8px] rounded-b-[7px] shadow-[inset_0_-6px_0_rgb(0_0_0/0.16)] before:top-[5px] before:h-1 before:w-3 before:rounded-[3px]",
  lg: "h-12 w-[58px] rounded-t-[16px] rounded-b-[14px] shadow-[inset_0_-11px_0_rgb(0_0_0/0.16)] before:top-2.5 before:h-[7px] before:w-6 before:rounded-[5px]",
  xl: "h-[66px] w-20 rounded-t-[22px] rounded-b-[19px] shadow-[inset_0_-15px_0_rgb(0_0_0/0.16)] before:top-3.5 before:h-[9px] before:w-8 before:rounded-[6px]",
};

const isProjectColor = (color: string | null | undefined): color is ProjectColor =>
  (PROJECT_COLORS as readonly string[]).includes(color ?? "");

/**
 * The crate (ADR 0029, section 3): a project's face in its colour, with handle slot and floor. It is a signpost, not
 * information: the name sits next to it, so it is hidden from screen readers. Without a key, or with an unknown one, it
 * stays neutral (also inside an element with `data-crate`, whose colour it does not inherit).
 */
export function Crate({
  color,
  size = "md",
  className,
}: {
  color?: string | null;
  size?: CrateSize;
  className?: string;
}) {
  const known = isProjectColor(color);
  return (
    <span
      aria-hidden
      data-slot="crate"
      data-crate={known ? color : undefined}
      data-size={size}
      className={cn(
        "relative inline-block shrink-0 before:absolute before:left-1/2 before:-translate-x-1/2 before:bg-black/30 before:content-['']",
        known ? "bg-crate" : "bg-muted-foreground/45",
        SIZES[size],
        className,
      )}
    />
  );
}

/**
 * The shape of a count as a pill (sidebar, "Start pass · n"): 20 px high, 11.5 px bold, never shrinks.
 * It is tinted with a tone like `CRATE_COUNT`.
 */
export const COUNT_PILL =
  "mono inline-flex h-5 min-w-6 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-[7px] font-semibold text-[11.5px] tabular-nums";

/**
 * The tone of a count on the project colour (ADR 0029, section 3): inverted, background `crate-ink`, text `crate`. The
 * contrast is then exactly the colour's base value (≥ 4.5:1, `colors.test.ts`); a project colour darkened with black on
 * `crate-ink` fell below 4.5:1 for teal, brick and moss. Without a `data-crate` above it, the pill has no background and
 * uses its surroundings' text colour.
 */
export const CRATE_COUNT = "bg-crate-ink text-crate";

/** A count on a surface in the project colour, e.g. in the `crate` button. */
export function CrateCount({ children }: { children: ReactNode }) {
  return <span className={cn(COUNT_PILL, CRATE_COUNT)}>{children}</span>;
}

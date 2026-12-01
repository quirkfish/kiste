// Sidebar building blocks (ADR 0029, sections 1 and 4) shared by the main navigation and projects.
import { useLocation } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { COUNT_PILL, CRATE_COUNT } from "@/components/crate";
import { navScope } from "@/lib/nav";
import { cn } from "@/lib/utils";

/** What every sidebar row has: at least 44 px high on phones, focus ring, text truncated instead of wrapped. */
const NAV_ROW = cn(
  "group flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-button px-2.5 text-left font-semibold text-sm",
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
);

/**
 * Start and Library: 42 px high on desktop; the current entry (`aria-current`) is a light surface with an edge on the
 * background. Usable as a link and as a button.
 */
export const NAV_ITEM = cn(
  NAV_ROW,
  "text-sidebar-foreground/80 hover:bg-accent hover:text-foreground lg:min-h-[42px]",
  "aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-edge aria-[current=page]:ring-1 aria-[current=page]:ring-border",
);

/**
 * A project (ADR 0029, sections 3 and 4): a surface lightly tinted in the project colour, with an edge below; the
 * current one (`aria-current`) fully in the project colour with `--crate-ink`. `data-crate` on the entry sets the
 * colour; without a known colour the row stays neutral.
 */
export const PROJECT_ITEM = cn(
  NAV_ROW,
  "gap-3 pr-3 pl-[11px] text-foreground lg:min-h-[50px]",
  "bg-[color-mix(in_oklab,var(--crate,var(--muted-foreground))_15%,var(--secondary))] shadow-edge [--tw-shadow-color:color-mix(in_oklab,var(--crate,var(--muted-foreground))_38%,var(--edge))]",
  "hover:bg-[color-mix(in_oklab,var(--crate,var(--muted-foreground))_28%,var(--secondary))]",
  "aria-[current=page]:bg-[var(--crate,var(--card))] aria-[current=page]:text-[var(--crate-ink,var(--foreground))] aria-[current=page]:[--tw-shadow-color:color-mix(in_oklab,var(--crate,var(--edge))_58%,black)]",
);

/**
 * A quiet row without a surface, like "n empty projects". It does not mark itself: if it points to Start, the router
 * sets `aria-current` there (correct, it is that page), but the marker is carried by "Start" at the top.
 */
export const QUIET_ITEM = cn(
  NAV_ROW,
  "font-medium text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground lg:min-h-[34px]",
);

/** Heading of a sidebar group. */
export const NAV_LABEL = "px-3 pt-2 pb-1.5 font-semibold text-muted-foreground text-xs";

/** A sidebar group as its own navigation, named after its heading. */
export function NavSection({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <nav aria-labelledby={id}>
      <h2 id={id} className={NAV_LABEL}>
        {label}
      </h2>
      {children}
    </nav>
  );
}

/** The sidebar entry belonging to the current address (see `navScope`). */
export function useNavScope() {
  const { pathname, search } = useLocation();
  return navScope(pathname, search as Record<string, unknown>);
}

/**
 * A count as a badge on a sidebar entry; at 0 or while missing nothing is shown. With `label` the label follows it
 * ("3 new"). Dark (`calm` off) calls for attention: the "Questions for you" on Start; otherwise it is subdued in the
 * "new" tone, like "n new" on projects, and on the current project's surface (`onCrate`) inverted in its colour, like
 * the count in "Start pass · n" (`CRATE_COUNT`). It never shrinks, not even at three digits: the name next to it is
 * truncated instead.
 */
export function Count({
  value,
  calm,
  onCrate = false,
  label,
}: {
  value: number | undefined;
  calm: boolean;
  /** Sits on the surface in the project colour (the current project). */
  onCrate?: boolean;
  label?: string;
}) {
  if (!value) return null;
  return (
    <span
      className={cn(
        COUNT_PILL,
        "ml-auto",
        !calm
          ? "bg-primary text-primary-foreground"
          : onCrate
            ? CRATE_COUNT
            : "bg-state-new text-state-new-fg",
      )}
    >
      {label ? (
        <>
          <span className="sr-only">,</span>
          {` ${value} ${label}`}
        </>
      ) : (
        value
      )}
    </span>
  );
}

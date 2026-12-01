// Markers for anchored comments (F-53): a round button with the thread's number. Open in the signal colour, resolved
// green with a check mark (the sidebar's status colours), a ghost point from earlier versions dashed. Image, text and
// the 3D model place it (they decide position and size of the area); shape and names are shared here.

import { CheckIcon } from "lucide-react";
import type { ComponentProps, CSSProperties } from "react";
import { cn } from "@/lib/utils";

export type PinLook = {
  /** Open or resolved; a ghost point's marker has its thread's state. */
  state: "open" | "resolved";
  /** A point from an earlier version: dashed and read-only. */
  ghost?: boolean;
  /** The thread is selected or hovered: larger, with a ring. */
  active?: boolean;
  /** `md` sits on the image, `sm` in a thread's header, `xs` in the snippet. */
  size?: "md" | "sm" | "xs";
};

const SIZE = {
  md: "size-7 text-xs",
  sm: "size-5 border text-[11px]",
  xs: "size-4 border text-[9px]",
} as const;

/**
 * The marker's shape. The colours are the page's tokens, each a pair of fill and border that stands out from the image:
 * light on dark, dark on light (the themes swap the pairs).
 */
export function pinClass({ state, ghost, active, size = "md" }: PinLook) {
  const open = state === "open";
  return cn(
    "relative inline-flex shrink-0 select-none items-center justify-center rounded-full border-2 font-semibold tabular-nums leading-none shadow-md",
    SIZE[size],
    ghost
      ? cn(
          "border-dashed bg-card/90 text-foreground",
          open ? "border-signal" : "border-status-approved-fg",
        )
      : open
        ? "border-signal-foreground bg-signal text-signal-foreground"
        : "border-status-approved-fg bg-status-approved text-status-approved-fg",
    active && "z-10 scale-125 ring-4 ring-ring/70",
  );
}

/** A resolved marker's check mark, at its top right corner. */
const Done = () => (
  <span
    aria-hidden
    className="absolute -top-1.5 -right-1.5 grid size-3.5 place-items-center rounded-full bg-status-approved-fg text-status-approved"
  >
    <CheckIcon className="size-2.5" strokeWidth={3.5} />
  </span>
);

/**
 * The marker as a button: `label` is its name (number and start of the comment, not just a number), `selected` its
 * toggle state (the thread in the panel is selected; without it, it is not a toggle), `active` the highlight also on
 * hover, `tag` a small caption below (a ghost point's version). The caller sets position and layout via `className`
 * and `style`.
 */
export function PinMarker({
  number,
  label,
  state,
  ghost,
  active,
  size,
  selected,
  tag,
  className,
  ...props
}: PinLook & {
  number: number;
  label: string;
  selected?: boolean;
  tag?: string;
} & Omit<ComponentProps<"button">, "children" | "aria-label" | "aria-pressed" | "title">) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={selected}
      title={label}
      data-active={active || undefined}
      data-state={state}
      className={cn(
        pinClass({ state, ghost, active, size }),
        "cursor-pointer outline-none transition-transform hover:scale-110 focus-visible:ring-4 focus-visible:ring-ring motion-reduce:transition-none",
        // On phones (below `lg`) the touch target is 44 px even if the dot is smaller: an invisible square around it.
        "max-lg:before:absolute max-lg:before:top-1/2 max-lg:before:left-1/2 max-lg:before:size-11 max-lg:before:-translate-x-1/2 max-lg:before:-translate-y-1/2 max-lg:before:content-['']",
        className,
      )}
      {...props}
    >
      {number}
      {state === "resolved" && <Done />}
      {tag && (
        <span
          aria-hidden
          className="absolute top-full left-1/2 mt-0.5 -translate-x-1/2 rounded-sm bg-card/90 px-1 font-medium text-[9px] text-foreground leading-tight"
        >
          {tag}
        </span>
      )}
    </button>
  );
}

/**
 * The marker without interaction (in a thread's snippet, as a provisional point): only an image, not a button. With
 * `label` it has a name for screen readers, without it is pure decoration.
 */
export function PinDot({
  number,
  label,
  className,
  style,
  ...look
}: PinLook & { number: number; label?: string; className?: string; style?: CSSProperties }) {
  const shared = { "data-state": look.state, className: cn(pinClass(look), className), style };
  const content = (
    <>
      {number}
      {look.state === "resolved" && look.size !== "xs" && <Done />}
    </>
  );
  return label ? (
    <span role="img" aria-label={label} {...shared}>
      {content}
    </span>
  ) : (
    <span aria-hidden {...shared}>
      {content}
    </span>
  );
}

import { CheckIcon, LayersIcon, MessageSquareIcon, XIcon } from "lucide-react";
import type * as React from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The verdicts (ADR 0025, F-113): looks good, none fits, comment, and another variant (`take #n`, other). */
export type Verdict = "pass" | "none" | "comment" | "other";

/** Tones per the mockup: looks good solid green, none fits red, comment yellow, other in the text colour. */
const TONES: Record<Verdict, string> = {
  pass: "bg-verdict-pass text-verdict-pass-foreground [--tw-shadow-color:color-mix(in_oklab,var(--verdict-pass)_55%,black)] hover:bg-[color-mix(in_oklab,var(--verdict-pass)_90%,black)]",
  // The tone stays on hover and with the menu open (the `outline` variant would otherwise set `text-foreground`).
  none: "text-destructive hover:text-destructive aria-expanded:text-destructive",
  comment: "text-state-attn-fg hover:text-state-attn-fg aria-expanded:text-state-attn-fg",
  other: "",
};

const ICONS: Record<Verdict, React.ComponentType<{ "aria-hidden"?: boolean }>> = {
  pass: CheckIcon,
  none: XIcon,
  comment: MessageSquareIcon,
  other: LayersIcon,
};

/**
 * The verdict keys on phones (below `lg`, ADR 0015), in the pass and on the set page: equal width, 56 px tall, icon above
 * the label. In landscape with little height (up to 30rem) single-line at 44 px, icon next to the text: otherwise the
 * bottom bar would leave title and stage only a slit.
 */
export const PHONE_VERDICT_KEY =
  "max-lg:h-14 max-lg:min-w-0 max-lg:flex-1 max-lg:flex-col max-lg:gap-1 max-lg:rounded-xl max-lg:px-2 max-lg:text-[12.5px] max-lg:[&_svg]:size-5 max-lg:[@media(max-height:30rem)]:h-11 max-lg:[@media(max-height:30rem)]:flex-row max-lg:[@media(max-height:30rem)]:gap-1.5 max-lg:[@media(max-height:30rem)]:text-[13px] max-lg:[@media(max-height:30rem)]:[&_svg]:size-4";

/**
 * In landscape with little height (below `lg`, up to 30rem) only the row of verdict keys sticks to the bottom edge; the
 * filmstrip scrolls with the page: this bar carries the classes its container with the filmstrip otherwise has; the
 * container becomes `contents` there.
 */
export const SHORT_PHONE_BAR =
  "max-lg:[@media(max-height:30rem)]:sticky max-lg:[@media(max-height:30rem)]:-bottom-[max(1rem,env(safe-area-inset-bottom))] max-lg:[@media(max-height:30rem)]:z-10 max-lg:[@media(max-height:30rem)]:mt-auto max-lg:[@media(max-height:30rem)]:-mx-4 max-lg:[@media(max-height:30rem)]:-mb-[max(1rem,env(safe-area-inset-bottom))] max-lg:[@media(max-height:30rem)]:border-t max-lg:[@media(max-height:30rem)]:bg-card max-lg:[@media(max-height:30rem)]:px-4 max-lg:[@media(max-height:30rem)]:pt-2.5 max-lg:[@media(max-height:30rem)]:pb-[max(0.875rem,env(safe-area-inset-bottom))]";

/**
 * The shortcut for `aria-keyshortcuts` from the label: a letter or digit as pressed (`X` → `x`), `↵` as `Enter`. Other
 * labels (`1–9`) need `keys` explicitly.
 */
function keysOf(shortcut: string | undefined) {
  if (shortcut === "↵") return "Enter";
  return shortcut && /^[\p{L}\p{N}]$/u.test(shortcut) ? shortcut.toLowerCase() : undefined;
}

/**
 * The verdict key (ADR 0029): a shell key with an edge that gives for 80 ms, with icon and embossed shortcut. The
 * shortcut is not part of the name (`aria-hidden`) and is shown only from `lg` (ADR 0015); assistive technology gets it
 * via `aria-keyshortcuts` (from `keys` or from the label, see `keysOf`). Below `lg` the button's 44 px rule also
 * applies to the small size. `icon` replaces the verdict's icon (e.g. `+` for "Keep" in the style of `other`).
 */
function VerdictKey({
  verdict,
  icon,
  shortcut,
  keys = keysOf(shortcut),
  size = "default",
  className,
  children,
  ...props
}: React.ComponentProps<"button"> & {
  verdict: Verdict;
  /** An icon other than the verdict's. */
  icon?: React.ComponentType<{ "aria-hidden"?: boolean }>;
  /** The shortcut as printed on the key (`↵`, `X`, `1–9`). */
  shortcut?: string;
  /** The value for `aria-keyshortcuts` (`Enter`, `x`, `1 2 3`) when it does not follow from `shortcut`. */
  keys?: string;
  size?: "default" | "sm";
}) {
  const Icon = icon ?? ICONS[verdict];
  return (
    <button
      type="button"
      data-slot="verdict-key"
      data-verdict={verdict}
      data-size={size}
      aria-keyshortcuts={keys}
      className={cn(
        buttonVariants({ variant: verdict === "pass" ? "default" : "outline" }),
        "font-bold",
        size === "sm"
          ? "h-[34px] gap-1.5 rounded-button-sm px-3 text-[13px]"
          : "h-[46px] gap-2 px-4 text-sm",
        TONES[verdict],
        className,
      )}
      {...props}
    >
      <Icon aria-hidden />
      {children}
      {shortcut && (
        <kbd
          aria-hidden
          className="ml-1 inline-grid h-[22px] min-w-6 place-items-center rounded-[7px] bg-current/12 px-1.5 font-sans font-semibold text-[11px] leading-none max-lg:hidden"
        >
          {shortcut}
        </kbd>
      )}
    </button>
  );
}

export { VerdictKey };

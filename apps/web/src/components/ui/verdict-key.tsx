import { CheckIcon, LayersIcon, MessageSquareIcon, XIcon } from "lucide-react";
import type * as React from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Die Urteile (ADR 0025, F-113): Passt, Keiner passt, Kommentieren und eine andere Variante (`#n nehmen`, Andere). */
export type Verdict = "pass" | "none" | "comment" | "other";

/** Töne nach dem Mockup: Passt volle grüne Fläche, Keiner passt rot, Kommentieren gelb, Andere in der Schrift. */
const TONES: Record<Verdict, string> = {
  pass: "bg-verdict-pass text-verdict-pass-foreground [--tw-shadow-color:color-mix(in_oklab,var(--verdict-pass)_55%,black)] hover:bg-[color-mix(in_oklab,var(--verdict-pass)_90%,black)]",
  // Unter dem Zeiger und bei offenem Menü bleibt der Ton (die Variante `outline` setzte sonst `text-foreground`).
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
 * Die Urteilstasten am Handy (unter `lg`, ADR 0015), im Durchgang und auf der Set-Seite: gleich breit, 56 px hoch, das Symbol
 * über der Beschriftung. Quer bei geringer Höhe (bis 30rem) einzeilig mit 44 px, Symbol neben dem Text: Die Leiste unten
 * ließe Titel und Bühne sonst nur einen Schlitz (#422).
 */
export const PHONE_VERDICT_KEY =
  "max-lg:h-14 max-lg:min-w-0 max-lg:flex-1 max-lg:flex-col max-lg:gap-1 max-lg:rounded-xl max-lg:px-2 max-lg:text-[12.5px] max-lg:[&_svg]:size-5 max-lg:[@media(max-height:30rem)]:h-11 max-lg:[@media(max-height:30rem)]:flex-row max-lg:[@media(max-height:30rem)]:gap-1.5 max-lg:[@media(max-height:30rem)]:text-[13px] max-lg:[@media(max-height:30rem)]:[&_svg]:size-4";

/**
 * Quer bei geringer Höhe (unter `lg`, bis 30rem) klebt nur die Zeile der Urteilstasten unten am Rand, der Filmstreifen
 * scrollt mit der Seite (#422): Die Leiste hier trägt die Klassen, die sonst ihr Behälter mit dem Filmstreifen hat; der
 * Behälter wird dort `contents`.
 */
export const SHORT_PHONE_BAR =
  "max-lg:[@media(max-height:30rem)]:sticky max-lg:[@media(max-height:30rem)]:-bottom-[max(1rem,env(safe-area-inset-bottom))] max-lg:[@media(max-height:30rem)]:z-10 max-lg:[@media(max-height:30rem)]:mt-auto max-lg:[@media(max-height:30rem)]:-mx-4 max-lg:[@media(max-height:30rem)]:-mb-[max(1rem,env(safe-area-inset-bottom))] max-lg:[@media(max-height:30rem)]:border-t max-lg:[@media(max-height:30rem)]:bg-card max-lg:[@media(max-height:30rem)]:px-4 max-lg:[@media(max-height:30rem)]:pt-2.5 max-lg:[@media(max-height:30rem)]:pb-[max(0.875rem,env(safe-area-inset-bottom))]";

/**
 * Das Kürzel für `aria-keyshortcuts` aus der Beschriftung: ein Buchstabe oder eine Ziffer wie gedrückt (`X` → `x`),
 * `↵` als `Enter`. Andere Beschriftungen (`1–9`) brauchen `keys` ausdrücklich.
 */
function keysOf(shortcut: string | undefined) {
  if (shortcut === "↵") return "Enter";
  return shortcut && /^[\p{L}\p{N}]$/u.test(shortcut) ? shortcut.toLowerCase() : undefined;
}

/**
 * Die Urteilstaste (ADR 0029): eine Taste der Hülle mit Kante, die 80 ms nachgibt, mit Symbol und eingeprägtem Kürzel.
 * Das Kürzel gehört nicht zum Namen (`aria-hidden`) und steht erst ab `lg` (ADR 0015); Hilfsmitteln sagt es
 * `aria-keyshortcuts` an (aus `keys` oder aus der Beschriftung, siehe `keysOf`). Unter `lg` gilt die 44-px-Regel
 * des Buttons auch für die kleine Größe. `icon` ersetzt das Symbol des Urteils (etwa `+` für „Behalten“ in der Art von
 * `other`).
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
  /** Ein anderes Symbol als das des Urteils. */
  icon?: React.ComponentType<{ "aria-hidden"?: boolean }>;
  /** Das Kürzel, wie es auf der Taste steht (`↵`, `X`, `1–9`). */
  shortcut?: string;
  /** Der Wert für `aria-keyshortcuts` (`Enter`, `x`, `1 2 3`), wenn er sich nicht aus `shortcut` ergibt. */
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

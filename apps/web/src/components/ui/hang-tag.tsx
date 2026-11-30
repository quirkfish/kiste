import type * as React from "react";
import { cn } from "@/lib/utils";

/** Die Zustände der Besetzung (ADR 0029, `state-*`) und `neutral` für Typ, Maße und Ähnliches. */
export const HANG_TAG_TONES = [
  "attn",
  "new",
  "game",
  "need",
  "left",
  "never",
  "stock",
  "neutral",
] as const;
export type HangTagTone = (typeof HANG_TAG_TONES)[number];

const TONES: Record<HangTagTone, string> = {
  attn: "bg-state-attn text-state-attn-fg",
  new: "bg-state-new text-state-new-fg",
  game: "bg-state-game text-state-game-fg",
  need: "bg-state-need text-state-need-fg",
  left: "bg-state-left text-state-left-fg",
  never: "bg-state-never text-state-never-fg",
  stock: "bg-state-stock text-state-stock-fg",
  neutral: "bg-secondary text-muted-foreground",
};

/**
 * Der Anhänger (ADR 0029): links eine Spitze (11 px) und ein Loch, durch das die Fläche darunter scheint. Er trägt immer
 * Text, die Farbe allein sagt nichts. Spitze und Loch kommen aus `clip-path` und `mask` (Klassen, kein `style`).
 */
function HangTag({
  tone = "neutral",
  className,
  ...props
}: React.ComponentProps<"span"> & { tone?: HangTagTone; children: React.ReactNode }) {
  return (
    <span
      data-slot="hang-tag"
      data-tone={tone}
      className={cn(
        "inline-flex h-6.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-r-[9px] pr-3 pl-[23px] font-bold text-xs [clip-path:polygon(11px_0,100%_0,100%_100%,11px_100%,0_50%)] [mask-image:radial-gradient(circle_at_13px_50%,transparent_3px,black_3.5px)] [&_svg]:size-3 [&_svg]:shrink-0",
        TONES[tone],
        className,
      )}
      {...props}
    />
  );
}

export { HangTag };

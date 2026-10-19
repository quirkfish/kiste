// Bausteine, die sich die Viewer teilen. Eigene Datei, damit kein Viewer-Chunk einen anderen nachzieht.
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";

/** Größe des Rahmens: hoch genug zum Betrachten, aber nie höher als der Bildschirm. */
export const STAGE_SIZE = "h-[min(70dvh,48rem)] min-h-72";
/** Wie `STAGE_SIZE`, aber nur als Obergrenze: für Inhalt, der so hoch ist, wie er ist (Text), und dann scrollt. */
export const STAGE_MAX_SIZE = "max-h-[min(70dvh,48rem)]";

/**
 * Knopf der Werkzeugleiste; `label` ist Name und Tooltip, `hint` die Taste dazu. Mit `pressed` ist er ein
 * Schalter: Der Zustand steht in `aria-pressed` und zeigt sich als ausgefüllter Knopf.
 */
export function ToolButton({
  label,
  hint,
  pressed,
  ...props
}: { label: string; hint?: string; pressed?: boolean } & Omit<
  ComponentProps<typeof Button>,
  "aria-label" | "aria-pressed"
>) {
  return (
    <Button
      type="button"
      variant={pressed ? "default" : "outline"}
      size="icon-sm"
      aria-label={label}
      aria-pressed={pressed}
      title={hint ? `${label} (${hint})` : label}
      {...props}
    />
  );
}

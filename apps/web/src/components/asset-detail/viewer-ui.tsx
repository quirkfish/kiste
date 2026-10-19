// Bausteine, die sich die Viewer teilen. Eigene Datei, damit kein Viewer-Chunk einen anderen nachzieht.
import { cn } from "cn";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";

/** Größe des Rahmens: hoch genug zum Betrachten, aber nie höher als der Bildschirm. */
export const STAGE_SIZE = "h-[min(70dvh,48rem)] min-h-72";
/** Wie `STAGE_SIZE`, aber nur als Obergrenze: für Inhalt, der so hoch ist, wie er ist (Text), und dann scrollt. */
export const STAGE_MAX_SIZE = "max-h-[min(70dvh,48rem)]";

/**
 * Knopf der Werkzeugleiste; `label` ist Name und Tooltip, `hint` die Taste dazu. Mit `pressed` ist er ein
 * Schalter: Der Zustand steht in `aria-pressed` und zeigt sich als ausgefüllter Knopf. Mit `atLimit` hat er
 * nichts mehr zu tun (der Zoom ist am Anschlag), bleibt aber im Fokus: `aria-disabled` statt `disabled`, das
 * den Fokus verlöre, sobald der Knopf selbst die Grenze erreicht. Er sieht gesperrt aus und tut bei Klick,
 * Enter und Leertaste nichts; Screenreader sagen „nicht verfügbar“.
 */
export function ToolButton({
  label,
  hint,
  pressed,
  atLimit,
  className,
  onClick,
  ...props
}: { label: string; hint?: string; pressed?: boolean; atLimit?: boolean } & Omit<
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
      aria-disabled={atLimit || undefined}
      title={hint ? `${label} (${hint})` : label}
      className={cn(
        atLimit && "cursor-default opacity-50 hover:bg-background dark:hover:bg-input/30",
        className,
      )}
      onClick={atLimit ? undefined : onClick}
      {...props}
    />
  );
}

// Bausteine, die sich die Viewer teilen. Eigene Datei, damit kein Viewer-Chunk einen anderen nachzieht.

import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Stage } from "@/components/ui/stage";
import { cn } from "@/lib/utils";

/**
 * Größe des Rahmens: hoch genug zum Betrachten, aber nie höher als der Bildschirm. Eine Seite, auf der neben der Bühne mehr
 * in ein Fenster passen muss (der Durchgang), setzt die Höhe mit `--stage-height` darüber.
 */
export const STAGE_SIZE = "h-[var(--stage-height,min(70dvh,48rem))] min-h-72";
/**
 * Größe der 3D-Bühne. Ab `md` wie `STAGE_SIZE`; darunter niedriger: Auf dem Handy füllt die Bühne die ganze Breite, und ein
 * Finger auf ihr dreht das Modell (in alle Richtungen) statt die Seite zu scrollen. Damit sich die Seite noch scrollen lässt,
 * muss neben der Bühne Platz bleiben, also oberhalb und unterhalb. 40 % der Höhe (bei 375 × 812: 325 px; die Kopfzeile
 * nimmt 56 px, der Rest von rund 430 px bleibt für Werkzeugleiste und die Panels darunter) lässt mehr als die Hälfte des
 * Bildschirms zum Wischen frei und ist hoch genug, um das Modell zu beurteilen; bei 70 % blieben knapp 190 px. Die
 * Untergrenze (16 rem) hält die Bühne in einem niedrigen Fenster bedienbar, die Obergrenze (24 rem) begrenzt sie in einem
 * hohen, aber noch schmalen.
 */
export const MODEL_STAGE_SIZE =
  "h-[min(40dvh,24rem)] min-h-64 md:h-[var(--stage-height,min(70dvh,48rem))] md:min-h-72";
/**
 * Am Handy (unter `lg`) hat die Bühne die Form des Inhalts statt der festen Höhe von `STAGE_SIZE`: Ein Bild im Verhältnis
 * 4:3 oder ein Hochkant-Video steht nicht in einer viel höheren bzw. flacheren Bühne zwischen leeren Streifen. Das
 * Verhältnis kommt als `--stage-ratio` (`"<Breite> / <Höhe>"`, CSSOM) vom Aufrufer; die Höhe bleibt begrenzt.
 */
export const STAGE_HUG =
  "max-lg:aspect-(--stage-ratio) max-lg:h-auto max-lg:max-h-[min(70dvh,48rem)] max-lg:min-h-40";
/** Wie `STAGE_SIZE`, aber nur als Obergrenze: für Inhalt, der so hoch ist, wie er ist (Text), und dann scrollt. */
export const STAGE_MAX_SIZE = "max-h-[var(--stage-height,min(70dvh,48rem))]";

/**
 * Knopf der Werkzeugleiste; `label` ist Name und Tooltip, `hint` die Taste dazu. Mit `pressed` ist er ein
 * Schalter: Der Zustand steht in `aria-pressed` und zeigt sich als ausgefüllter Knopf. Mit `atLimit` hat er
 * nichts mehr zu tun (der Zoom ist am Anschlag), bleibt aber im Fokus: `aria-disabled` statt `disabled`, das
 * den Fokus verlöre, sobald der Knopf selbst die Grenze erreicht. Er sieht gesperrt aus und tut bei Klick,
 * Enter und Leertaste nichts; Screenreader sagen „nicht verfügbar“. Beim Drücken rückt er nicht um ein Pixel
 * nach unten wie ein wirksamer Knopf (`!`, denn der Basis-Knopf setzt es mit höherer Spezifität).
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
      className={cn(atLimit && "cursor-default opacity-50 hover:bg-card", className)}
      onClick={atLimit ? undefined : onClick}
      {...props}
    />
  );
}

/**
 * Platzhalter einer Bühne, solange ihr Viewer oder dessen Daten laden: schon die dunkle Bühne in der Größe, die sie
 * danach hat (`size`, etwa `STAGE_SIZE`), mit einem gedämpften Puls darin. So blitzt im hellen Theme keine helle Fläche
 * auf, und die Seite springt nicht.
 */
export function StageSkeleton({ size }: { size: string }) {
  return (
    <Stage data-slot="stage-skeleton" aria-busy className={cn(size, "w-full")}>
      <Skeleton className="size-full rounded-none" />
    </Stage>
  );
}

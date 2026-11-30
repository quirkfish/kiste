import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Die Bühne (ADR 0029, Abschnitt 5): die dunkle neutrale Fläche für alles, was Inhalt beurteilt (Bild, 3D, Video, Ton,
 * Vergleich, Sprite), in beiden Themes gleich. Die Klasse `stage` belegt in `index.css` die semantischen Tokens im
 * Teilbaum neu (Text, gedämpft, Linie, Ring, Karten, Füllflächen, Signal); Bausteine darin brauchen deshalb keine eigenen
 * Varianten. Dunkle Flächen entstehen nur hier.
 *
 * Größe und Lage legt der Aufrufer fest (`className`): Die Größe hängt nicht vom Inhalt ab (feste Höhe oder festes
 * Verhältnis). Ist die Bühne selbst bedienbar (`role="application"`, `tabIndex`), zeigt sie den Fokus als Ring in
 * `stage-ring` innen am Rand: Außen stünde er auf der Hülle, wo er im hellen Theme zu schwach wäre, und ein Schatten innen
 * läge unter dem Inhalt. Mit `asChild` trägt das eine Kind (etwa ein Knopf) die Bühne; dessen eigene Klassen hängt `Slot`
 * nur an, statt sie mit `cn` zusammenzuführen. Wer eine Klasse der Bühne ersetzen will (Fläche, Radius), gibt sie deshalb
 * als `className` an `Stage`, nicht ans Kind.
 *
 * `surface="film"` ist die Fläche des Filmstreifens (`stage-film`, eine Stufe heller als die Bühne); sonst `stage`.
 */
function Stage({
  className,
  asChild = false,
  surface = "stage",
  ...props
}: React.ComponentProps<"div"> & { asChild?: boolean; surface?: "stage" | "film" }) {
  const Comp = asChild ? Slot.Root : "div";
  return (
    <Comp
      data-slot="stage"
      className={cn(
        "stage relative overflow-clip rounded-tile border text-foreground outline-none focus-visible:outline-solid focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ring",
        surface === "film" ? "bg-stage-film" : "bg-stage",
        className,
      )}
      {...props}
    />
  );
}

export { Stage };

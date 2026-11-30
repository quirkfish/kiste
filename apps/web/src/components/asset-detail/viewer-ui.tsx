// Bausteine, die sich die Viewer teilen. Eigene Datei, damit kein Viewer-Chunk einen anderen nachzieht.

import { type ComponentProps, type RefObject, useLayoutEffect } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Stage } from "@/components/ui/stage";
import { WIDE } from "@/lib/hooks";
import { cn } from "@/lib/utils";

/**
 * Kennzeichen des Elements, das die Höhe der Bühne trägt (in `STAGE_SIZE`, `MODEL_STAGE_SIZE`, `STAGE_MAX_SIZE`); ohne
 * eigene Regel. `useStageFit` findet daran, was von der gemessenen Fläche auf die Bühne entfällt.
 */
export const STAGE_FIT = "stage-fit";
/**
 * Größe des Rahmens: hoch genug zum Betrachten, aber nie höher als der Bildschirm. Eine Seite, die am Rechner neben der
 * Bühne mehr in ein Fenster bringen muss (Durchgang, Asset-Seite, Set-Seite), speist `--stage-height` aus dem Layout
 * (`useStageFit`).
 */
export const STAGE_SIZE = `${STAGE_FIT} h-[var(--stage-height,min(70dvh,48rem))] min-h-72 lg:min-h-40`;
/**
 * Größe der 3D-Bühne. Ab `md` wie `STAGE_SIZE`; darunter niedriger: Auf dem Handy füllt die Bühne die ganze Breite, und ein
 * Finger auf ihr dreht das Modell (in alle Richtungen) statt die Seite zu scrollen. Damit sich die Seite noch scrollen lässt,
 * muss neben der Bühne Platz bleiben, also oberhalb und unterhalb. 40 % der Höhe (bei 375 × 812: 325 px; die Kopfzeile
 * nimmt 56 px, der Rest von rund 430 px bleibt für Werkzeugleiste und die Panels darunter) lässt mehr als die Hälfte des
 * Bildschirms zum Wischen frei und ist hoch genug, um das Modell zu beurteilen; bei 70 % blieben knapp 190 px. Die
 * Untergrenze (16 rem) hält die Bühne in einem niedrigen Fenster bedienbar, die Obergrenze (24 rem) begrenzt sie in einem
 * hohen, aber noch schmalen.
 */
export const MODEL_STAGE_SIZE = `${STAGE_FIT} h-[min(40dvh,24rem)] min-h-64 md:h-[var(--stage-height,min(70dvh,48rem))] md:min-h-72 lg:min-h-40`;
/**
 * Am Handy (unter `lg`) hat die Bühne die Form des Inhalts statt der festen Höhe von `STAGE_SIZE`: Ein Bild im Verhältnis
 * 4:3 oder ein Hochkant-Video steht nicht in einer viel höheren bzw. flacheren Bühne zwischen leeren Streifen. Das
 * Verhältnis kommt als `--stage-ratio` (`"<Breite> / <Höhe>"`, CSSOM) vom Aufrufer; die Höhe bleibt begrenzt.
 */
export const STAGE_HUG =
  "max-lg:aspect-(--stage-ratio) max-lg:h-auto max-lg:max-h-[min(70dvh,48rem)] max-lg:min-h-40";
/** Wie `STAGE_SIZE`, aber nur als Obergrenze: für Inhalt, der so hoch ist, wie er ist (Text), und dann scrollt. */
export const STAGE_MAX_SIZE = `${STAGE_FIT} max-h-[var(--stage-height,min(70dvh,48rem))]`;

/**
 * Klassen der Fläche für `useStageFit` am Rechner: Braucht der Viewer mehr als die Fläche (die Bühne steht auf ihrer
 * Mindesthöhe, oder er zeigt ein Formular wie das Raster eines Sprite-Sheets), scrollt die Fläche, statt unter Leisten und
 * Tasten zu laufen. Der Rand von 4 px (mit gleichem negativem Außenrand) hält Fokusringe am Rand sichtbar.
 */
export const STAGE_SLOT = "lg:-m-1 lg:overflow-y-auto lg:p-1";

/**
 * Die Höhe, die die Bühne bei einer gemessenen Fläche bekommt: die Fläche abzüglich dessen, was der Inhalt außer der Bühne
 * braucht (Werkzeugleiste, Knöpfe des Videos, Versionsleiste). `content` ist die Höhe des Inhalts, `stage` die der Bühne
 * darin; ihre Differenz hängt nicht von der Höhe der Bühne ab, deshalb schwingt die Rechnung nicht.
 */
export const fitStageHeight = (slot: number, content: number, stage: number) =>
  Math.max(0, Math.floor(slot - (content - stage)));

/**
 * Speist `--stage-height` am Rechner (ab `lg`) aus dem Layout statt aus festen Abzügen (#419): `slot` ist eine Fläche,
 * deren Höhe allein das Layout bestimmt (in einer Spalte in Fensterhöhe der Rest neben Kopf, Leisten und Tasten, mit
 * `h-0 basis-0 grow` und einer Mindesthöhe, nie aus dem Inhalt; `STAGE_SLOT`), `content` der Inhalt darin in seiner
 * natürlichen Höhe. Die Bühne (das Element mit `STAGE_FIT`) bekommt, was neben dem Übrigen im Inhalt bleibt. Gemessen,
 * wenn sich die Fläche ändert und wenn der Viewer seine Bühne tauscht (er lädt nach); ohne Bühne und am Handy bleibt die
 * Vorgabe von `STAGE_SIZE`.
 */
export function useStageFit(
  slot: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
  active = true,
) {
  useLayoutEffect(() => {
    const outer = slot.current;
    const inner = content.current;
    if (!outer || !inner || !active) return;
    // Was zuletzt gemessen wurde: Bühne, Höhe der Fläche und Höhe von allem außer der Bühne.
    let last: { stage: Element; slot: number; chrome: number } | undefined;
    const fit = () => {
      const stage = inner.querySelector(`.${STAGE_FIT}`);
      // Unter `lg` wechselt die Fläche ihre Klassen und damit ihre Größe: Das meldet der `ResizeObserver`.
      if (!stage || !(window.matchMedia?.(WIDE).matches ?? true)) {
        outer.style.removeProperty("--stage-height");
        last = undefined;
        return;
      }
      const { paddingTop, paddingBottom } = getComputedStyle(outer);
      const slotHeight =
        outer.clientHeight - Number.parseFloat(paddingTop) - Number.parseFloat(paddingBottom);
      const contentHeight = inner.getBoundingClientRect().height;
      const stageHeight = stage.getBoundingClientRect().height;
      const chrome = contentHeight - stageHeight;
      // Wächst nur das Übrige an einer Bühne, die schon steht (ein Hinweis beim Punktsetzen, das Formular des
      // Sprite-Rasters), bleibt die Bühne, wie sie ist, und die Fläche scrollt: Das Bild springt nicht unter der Hand.
      // Neu gerechnet wird bei einer neuen Bühne (der Viewer hat geladen), einer anderen Höhe der Fläche und wenn das
      // Übrige schrumpft.
      if (
        last &&
        last.stage === stage &&
        Math.abs(last.slot - slotHeight) < 1 &&
        chrome >= last.chrome
      ) {
        return;
      }
      last = { stage, slot: slotHeight, chrome };
      const next = `${fitStageHeight(slotHeight, contentHeight, stageHeight)}px`;
      if (outer.style.getPropertyValue("--stage-height") !== next) {
        outer.style.setProperty("--stage-height", next);
      }
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(fit);
    resize.observe(outer);
    resize.observe(inner);
    const mutation = new MutationObserver(fit);
    mutation.observe(inner, { childList: true, subtree: true });
    return () => {
      resize.disconnect();
      mutation.disconnect();
      outer.style.removeProperty("--stage-height");
    };
  }, [slot, content, active]);
}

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

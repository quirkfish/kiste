// Gekoppelte Bilder im Finale (F-26): Zoom und Ausschnitt gelten für alle Karten zugleich. Jedes Bild hat seine eigene
// Größe und seinen eigenen Rahmen, also gilt die gemeinsame Lage unabhängig davon: der Zoom gegenüber dem Einpassen und
// die Stelle in der Mitte des Rahmens als Anteil des Bildes (0 bis 1). Ohne DOM.
import {
  clampView,
  fitScale,
  fitView,
  type ImageBox,
  isFit,
  MAX_SCALE,
  type Size,
  type View,
} from "@/lib/image-view";

/** Die gemeinsame Lage: Zoom ab 1 (eingepasst) und der Bildpunkt (`cx`, `cy`, Anteile von 0 bis 1) in der Mitte des Rahmens. */
export type SharedView = { zoom: number; cx: number; cy: number };

/** Die gemeinsame Lage zu einer Lage dieses Bildes im Rahmen; eingepasst gibt es keine (`undefined`: alle folgen dem Rahmen). */
export function toShared(view: View, frame: Size, image: ImageBox): SharedView | undefined {
  if (isFit(view, frame, image)) return undefined;
  return {
    zoom: view.scale / fitScale(frame, image),
    cx: (frame.width / 2 - view.x) / (image.width * view.scale),
    cy: (frame.height / 2 - view.y) / (image.height * view.scale),
  };
}

/** Die Lage dieses Bildes in seinem Rahmen zur gemeinsamen Lage, in die Grenzen gezwungen (Bild und Zoom bleiben gültig). */
export function fromShared(shared: SharedView, frame: Size, image: ImageBox): View {
  const scale = fitScale(frame, image) * shared.zoom;
  return clampView(
    {
      scale,
      x: frame.width / 2 - shared.cx * image.width * scale,
      y: frame.height / 2 - shared.cy * image.height * scale,
    },
    frame,
    image,
  );
}

/**
 * Zoomt die gemeinsame Lage um `factor` um ihre Mitte (die Knöpfe der Werkzeugleiste); aus dem Einpassen heraus um die Mitte
 * des Bildes. Bei 1 oder darunter ist es wieder eingepasst (`undefined`); größer als `MAX_SCALE` gegenüber dem Einpassen wird es nicht.
 */
export function zoomShared(shared: SharedView | undefined, factor: number): SharedView | undefined {
  const zoom = Math.min((shared?.zoom ?? 1) * factor, MAX_SCALE);
  if (zoom <= 1 + 1e-9) return undefined;
  return { zoom, cx: shared?.cx ?? 0.5, cy: shared?.cy ?? 0.5 };
}

/** Die Lage eines Bildes, wenn es nicht gekoppelt ist oder noch nichts gezoomt wurde: eingepasst. */
export const sharedOrFit = (shared: SharedView | undefined, frame: Size, image: ImageBox): View =>
  shared ? fromShared(shared, frame, image) : fitView(frame, image);

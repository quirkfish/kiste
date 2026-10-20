import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { type SharedView, sharedOrFit, toShared } from "@/lib/coupled-view";
import {
  clampView,
  fitView,
  type ImageBox,
  isFit,
  type Point,
  panBy as panView,
  pinchBy,
  type Size,
  type Span,
  sameView,
  type View,
  zoomAt,
  zoomTo,
} from "@/lib/image-view";

/** Eingepasst (folgt dem Rahmen, auch wenn er sich ändert) oder frei (feste Lage, vom Rahmen begrenzt). */
type ViewState = { fit: true } | ({ fit: false } & View);
const FIT: ViewState = { fit: true };
const sameState = (a: ViewState, b: ViewState) =>
  a.fit || b.fit ? a.fit === b.fit : sameView(a, b);

/**
 * Die gemeinsame Lage mehrerer Bilder (Finale, F-26): `value` gilt für alle Bilder, die sie teilen (`undefined`: eingepasst),
 * `onChange` meldet jede Änderung, die eine Karte durch Zoomen oder Verschieben macht, an den, der sie hält.
 */
export type SharedImageView = {
  value: SharedView | undefined;
  onChange: (value: SharedView | undefined) => void;
};

const center = (frame: Size): Point => ({ x: frame.width / 2, y: frame.height / 2 });
const resolve = (state: ViewState, frame: Size, image: ImageBox) =>
  state.fit ? fitView(frame, image) : clampView(state, frame, image);
const hasArea = (frame: Size) => frame.width > 0 && frame.height > 0;

/**
 * Lage eines Bildes (`image`) im Rahmen, den das Element in `stage` aufspannt: Einpassen, Zoomen und
 * Verschieben. Die Rechnung steht in `lib/image-view`; hier hängen Zustand und Rahmenmessung daran.
 * Solange Rahmen oder Bildgröße unbekannt sind, gibt es keine `view`. Die Änderungen (`zoomBy`, `panBy`, `pinch`,
 * `fit`, `actual`) melden, ob sich die Lage geändert hat: Nur dann gehören Mausrad und Tasten dem Viewer und nicht
 * der Seite.
 *
 * Mit `shared` gilt die Lage, die mehrere Bilder teilen: Sie bestimmt die Ansicht, und jede Änderung geht an sie. Die
 * eigene Lage zieht dabei mit, damit ein Bild, dessen Kopplung endet, die Ansicht behält, statt zurückzuspringen.
 */
export function useImageView(image: ImageBox | undefined, shared?: SharedImageView) {
  const stage = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<Size>();
  const [state, setViewState] = useState<ViewState>(FIT);
  // Spiegel von `state` für die Handler: Sie müssen vor dem nächsten Rendern wissen, ob sich die Lage ändert.
  const current = useRef(state);
  const setState = useCallback((next: ViewState) => {
    current.current = next;
    setViewState(next);
  }, []);
  // Änderungen kommen aus langlebigen Handlern (Mausrad) und lesen Rahmen und Bildgröße darum von hier.
  const latest = useRef({ frame, image, shared });
  latest.current = { frame, image, shared };

  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () =>
      setFrame((old) =>
        old?.width === element.clientWidth && old.height === element.clientHeight
          ? old
          : { width: element.clientWidth, height: element.clientHeight },
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const known = frame && image && hasArea(frame) ? { frame, image } : undefined;
  const view =
    known &&
    (shared
      ? sharedOrFit(shared.value, known.frame, known.image)
      : resolve(state, known.frame, known.image));

  // Die eigene Lage zieht mit der gemeinsamen mit (auch wenn eine andere Karte sie ändert).
  const [coupled, sharedValue] = [!!shared, shared?.value];
  const [imageWidth, imageHeight, vector] = [image?.width, image?.height, image?.vector];
  // biome-ignore lint/correctness/useExhaustiveDependencies: `frame` und die Maße des Bildes reichen; `image` ist jedes Mal ein neues Objekt
  useLayoutEffect(() => {
    const { frame, image } = latest.current;
    if (!coupled || !frame || !image || !hasArea(frame)) return;
    const mirrored = sharedOrFit(sharedValue, frame, image);
    const next: ViewState = isFit(mirrored, frame, image) ? FIT : { fit: false, ...mirrored };
    if (!sameState(current.current, next)) setState(next);
  }, [coupled, sharedValue, frame, imageWidth, imageHeight, vector, setState]);

  /**
   * Neue Lage aus der bisherigen; nahe am Einpassen heißt wieder „eingepasst“ (und folgt dem Rahmen). Gibt zurück, ob
   * sich die Lage geändert hat.
   */
  const update = useCallback(
    (next: (view: View, frame: Size, image: ImageBox) => View) => {
      const { frame, image, shared } = latest.current;
      if (!frame || !image || !hasArea(frame)) return false;
      const before = shared
        ? sharedOrFit(shared.value, frame, image)
        : resolve(current.current, frame, image);
      const view = next(before, frame, image);
      const state: ViewState = isFit(view, frame, image) ? FIT : { fit: false, ...view };
      const changed = !sameView(before, view);
      if (changed || state.fit !== current.current.fit) setState(state);
      if (changed) shared?.onChange(toShared(view, frame, image));
      return changed;
    },
    [setState],
  );

  return {
    /** Gehört an das Element, das den Rahmen bildet; es wird gemessen. */
    stage,
    view,
    /** Größe des Rahmens; `undefined`, solange Rahmen oder Bild unbekannt sind (wie bei `view`). */
    frame: known?.frame,
    isFit: !known || !view || isFit(view, known.frame, known.image),
    /** Ragt das Bild über den Rahmen hinaus (dann lässt es sich verschieben)? */
    canPan:
      !!known &&
      !!view &&
      (known.image.width * view.scale > known.frame.width + 0.5 ||
        known.image.height * view.scale > known.frame.height + 0.5),
    fit: useCallback(() => update((_view, frame, image) => fitView(frame, image)), [update]),
    /** 1:1: ein Bildpixel je Bildschirmpixel, um die Mitte des Rahmens. */
    actual: useCallback(
      () => update((view, frame, image) => zoomTo(view, 1, center(frame), frame, image)),
      [update],
    ),
    /** Um `factor` zoomen, um `around` (Standard: Mitte des Rahmens). */
    zoomBy: useCallback(
      (factor: number, around?: Point) =>
        update((view, frame, image) => zoomAt(view, factor, around ?? center(frame), frame, image)),
      [update],
    ),
    panBy: useCallback(
      (dx: number, dy: number) =>
        update((view, frame, image) => panView(view, dx, dy, frame, image)),
      [update],
    ),
    pinch: useCallback(
      (from: Span, to: Span) =>
        update((view, frame, image) => pinchBy(view, from, to, frame, image)),
      [update],
    ),
  };
}

export type ImageView = ReturnType<typeof useImageView>;

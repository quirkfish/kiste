import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  clampView,
  fitView,
  isFit,
  type Point,
  panBy as panView,
  pinchBy,
  type Size,
  type Span,
  type View,
  zoomAt,
  zoomTo,
} from "@/lib/image-view";

/** Eingepasst (folgt dem Rahmen, auch wenn er sich ändert) oder frei (feste Lage, vom Rahmen begrenzt). */
type ViewState = { fit: true } | ({ fit: false } & View);
const FIT: ViewState = { fit: true };

const center = (frame: Size): Point => ({ x: frame.width / 2, y: frame.height / 2 });
const resolve = (state: ViewState, frame: Size, image: Size) =>
  state.fit ? fitView(frame, image) : clampView(state, frame, image);
const hasArea = (frame: Size) => frame.width > 0 && frame.height > 0;

/**
 * Lage eines Bildes (`image`) im Rahmen, den das Element in `stage` aufspannt: Einpassen, Zoomen und
 * Verschieben. Die Rechnung steht in `lib/image-view`; hier hängen Zustand und Rahmenmessung daran.
 * Solange Rahmen oder Bildgröße unbekannt sind, gibt es keine `view`.
 */
export function useImageView(image: Size | undefined) {
  const stage = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<Size>();
  const [state, setState] = useState<ViewState>(FIT);
  // Änderungen kommen aus langlebigen Handlern (Mausrad) und lesen Rahmen und Bildgröße darum von hier.
  const latest = useRef({ frame, image });
  latest.current = { frame, image };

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
  const view = known && resolve(state, known.frame, known.image);

  /** Neue Lage aus der bisherigen; nahe am Einpassen heißt wieder „eingepasst“ (und folgt dem Rahmen). */
  const update = useCallback((next: (view: View, frame: Size, image: Size) => View) => {
    setState((old) => {
      const { frame, image } = latest.current;
      if (!frame || !image || !hasArea(frame)) return old;
      const view = next(resolve(old, frame, image), frame, image);
      return isFit(view, frame, image) ? FIT : { fit: false, ...view };
    });
  }, []);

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
    fit: useCallback(() => setState(FIT), []),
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

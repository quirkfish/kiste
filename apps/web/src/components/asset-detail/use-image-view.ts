import { useCallback, useLayoutEffect, useRef, useState } from "react";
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

/** Fitted (follows the frame, even when it changes) or free (fixed position, bounded by the frame). */
type ViewState = { fit: true } | ({ fit: false } & View);
const FIT: ViewState = { fit: true };

const center = (frame: Size): Point => ({ x: frame.width / 2, y: frame.height / 2 });
const resolve = (state: ViewState, frame: Size, image: ImageBox) =>
  state.fit ? fitView(frame, image) : clampView(state, frame, image);
const hasArea = (frame: Size) => frame.width > 0 && frame.height > 0;

/**
 * Position of an image (`image`) in the frame spanned by the element in `stage`: fitting, zooming and panning. The maths
 * is in `lib/image-view`; this hooks state and frame measurement onto it. While frame or image size are unknown there
 * is no `view`. The changes (`zoomBy`, `panBy`, `pinch`, `fit`, `actual`) report whether the position changed: only
 * then do mouse wheel and keys belong to the viewer rather than the page.
 */
export function useImageView(image: ImageBox | undefined) {
  const stage = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<Size>();
  const [state, setViewState] = useState<ViewState>(FIT);
  // Mirror of `state` for the handlers: they must know before the next render whether the position changes.
  const current = useRef(state);
  const setState = useCallback((next: ViewState) => {
    current.current = next;
    setViewState(next);
  }, []);
  // Changes come from long-lived handlers (mouse wheel), so they read frame and image size from here.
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

  /**
   * New position from the previous one; close to fitted counts as "fitted" again (and follows the frame). Returns
   * whether the position changed.
   */
  const update = useCallback(
    (next: (view: View, frame: Size, image: ImageBox) => View) => {
      const { frame, image } = latest.current;
      if (!frame || !image || !hasArea(frame)) return false;
      const before = resolve(current.current, frame, image);
      const view = next(before, frame, image);
      const state: ViewState = isFit(view, frame, image) ? FIT : { fit: false, ...view };
      const changed = !sameView(before, view);
      if (changed || state.fit !== current.current.fit) setState(state);
      return changed;
    },
    [setState],
  );

  return {
    /** Belongs on the element that forms the frame; it gets measured. */
    stage,
    view,
    /** Size of the frame; `undefined` while frame or image are unknown (as with `view`). */
    frame: known?.frame,
    isFit: !known || !view || isFit(view, known.frame, known.image),
    /** Does the image overflow the frame (so it can be panned)? */
    canPan:
      !!known &&
      !!view &&
      (known.image.width * view.scale > known.frame.width + 0.5 ||
        known.image.height * view.scale > known.frame.height + 0.5),
    fit: useCallback(() => update((_view, frame, image) => fitView(frame, image)), [update]),
    /** 1:1: one image pixel per screen pixel, around the centre of the frame. */
    actual: useCallback(
      () => update((view, frame, image) => zoomTo(view, 1, center(frame), frame, image)),
      [update],
    ),
    /** Zoom by `factor`, around `around` (default: centre of the frame). */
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

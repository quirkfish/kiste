import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import type { ImageView } from "@/components/asset-detail/use-image-view";
import { PAN_STEP, type Point, spanOf, wheelFactor, ZOOM_STEP } from "@/lib/image-view";

/** The pointer may move up to this many pixels between touching down and releasing and still count as a tap. */
const TAP_SLOP = 5;

/**
 * A tool on the stage (place pin, F-53): a tap belongs to it instead of panning, and it gets keys before the zoom and
 * arrow keys. Dragging, wheel and pinch stay with the image.
 */
export type StageTool = {
  /** Tap: touch down and release without notable movement, at position `at` in the frame (pixels). */
  onTap: (at: Point) => void;
  /** A key (without Ctrl, Meta, Alt); `true` if the tool handled it, then the image does nothing. */
  onKey: (event: KeyboardEvent<HTMLElement>) => boolean;
};

/**
 * Gestures on the image frame (`view.stage`): the mouse wheel zooms around the pointer, dragging pans, two fingers zoom
 * and pan (pinch), keys `+` `-` `0` `1` and arrows. The return value belongs on the frame. Wheel and keys keep the page
 * from scrolling only when they change the view: when fitted, arrow keys and zooming out with the wheel stay with the
 * page. With a `tool`, taps and keys belong to it first.
 */
export function useImageGestures(
  { stage, zoomBy, panBy, pinch, fit, actual }: ImageView,
  tool?: StageTool,
) {
  // The touch points in frame coordinates, in touch-down order; the first two form the pinch.
  const pointers = useRef(new Map<number, Point>());
  // The pointer that can still be a tap: where it touched down and whether it has moved too far since.
  const tap = useRef<{ id: number; from: Point; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);

  // Frame coordinates like those of the frame's children: from the frame's inside, without its border.
  const local = ({ clientX, clientY }: { clientX: number; clientY: number }): Point => {
    const element = stage.current;
    const rect = element?.getBoundingClientRect();
    return {
      x: clientX - (rect?.left ?? 0) - (element?.clientLeft ?? 0),
      y: clientY - (rect?.top ?? 0) - (element?.clientTop ?? 0),
    };
  };

  // Native instead of a React prop: only a non-passive listener may prevent page scrolling.
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      const rect = element.getBoundingClientRect();
      const at = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      // The wheel belongs to the viewer only when the view changes; otherwise (fitted, zooming further out) the page scrolls.
      // Ctrl + wheel (trackpad pinch, Ctrl + mouse wheel) always belongs to the viewer: otherwise at the limit the
      // browser would zoom the whole page (on Windows Ctrl + mouse wheel even changes the site's remembered zoom).
      const changed = zoomBy(wheelFactor(event), at);
      if (changed || event.ctrlKey) event.preventDefault();
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [stage, zoomBy]);

  const release = (event: PointerEvent) => {
    pointers.current.delete(event.pointerId);
    setDragging(pointers.current.size > 0);
  };
  const lift = (event: PointerEvent) => {
    const touched = tap.current;
    tap.current = null;
    release(event);
    if (tool && touched?.id === event.pointerId && !touched.moved) tool.onTap(local(event));
  };

  return {
    dragging,
    props: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        // Mouse: left button only; touch and pen have no "wrong" button.
        if (event.pointerType === "mouse" && event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointers.current.set(event.pointerId, local(event));
        // A second finger turns the tap into a pinch.
        tap.current =
          pointers.current.size === 1
            ? { id: event.pointerId, from: local(event), moved: false }
            : null;
        setDragging(true);
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        const previous = pointers.current.get(event.pointerId);
        if (!previous) return;
        const before = [...pointers.current.values()];
        const next = local(event);
        pointers.current.set(event.pointerId, next);
        const touched = tap.current;
        if (touched?.id === event.pointerId && !touched.moved) {
          touched.moved = Math.hypot(next.x - touched.from.x, next.y - touched.from.y) > TAP_SLOP;
        }
        const now = [...pointers.current.values()];
        const [a, b] = before;
        const [c, d] = now;
        if (a && b && c && d) pinch(spanOf(a, b), spanOf(c, d));
        else panBy(next.x - previous.x, next.y - previous.y);
      },
      onPointerUp: lift,
      onPointerCancel(event: PointerEvent) {
        tap.current = null;
        release(event);
      },
      onKeyDown(event: KeyboardEvent<HTMLElement>) {
        // Browser shortcuts (Ctrl +/− zooms the page) stay with the browser.
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (tool?.onKey(event)) {
          event.preventDefault();
          return;
        }
        const actions: Record<string, () => boolean> = {
          "+": () => zoomBy(ZOOM_STEP),
          "=": () => zoomBy(ZOOM_STEP),
          "-": () => zoomBy(1 / ZOOM_STEP),
          _: () => zoomBy(1 / ZOOM_STEP),
          "0": fit,
          "1": actual,
          // The arrow key moves the viewport, so the image moves the opposite way.
          ArrowLeft: () => panBy(PAN_STEP, 0),
          ArrowRight: () => panBy(-PAN_STEP, 0),
          ArrowUp: () => panBy(0, PAN_STEP),
          ArrowDown: () => panBy(0, -PAN_STEP),
        };
        const changed = actions[event.key]?.();
        if (changed) event.preventDefault();
      },
    },
  };
}

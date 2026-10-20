import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import type { ImageView } from "@/components/asset-detail/use-image-view";
import { PAN_STEP, type Point, spanOf, wheelFactor, ZOOM_STEP } from "@/lib/image-view";

/** Weiter als so viele Pixel darf sich der Zeiger zwischen Aufsetzen und Loslassen bewegen, und es bleibt ein Antippen. */
const TAP_SLOP = 5;

/**
 * Ein Werkzeug auf der Bühne (Punkt setzen, F-53): Ein Antippen gehört ihm statt dem Verschieben, und es nimmt Tasten
 * vor den Zoom- und Pfeiltasten an. Ziehen, Rad und Pinch bleiben beim Bild.
 */
export type StageTool = {
  /** Antippen: Aufsetzen und Loslassen ohne nennenswerte Bewegung, an der Stelle `at` im Rahmen (Pixel). */
  onTap: (at: Point) => void;
  /** Eine Taste (ohne Strg, Meta, Alt); `true`, wenn das Werkzeug sie behandelt hat, dann tut das Bild nichts. */
  onKey: (event: KeyboardEvent<HTMLElement>) => boolean;
};

/**
 * Bedienung des Bild-Rahmens (`view.stage`): Mausrad zoomt um den Zeiger, Ziehen verschiebt, zwei Finger
 * zoomen und verschieben (Pinch), Tasten `+` `-` `0` `1` und Pfeile. Die Rückgabe gehört an den Rahmen. Rad und Tasten
 * halten die Seite nur dann vom Scrollen ab, wenn sie die Ansicht ändern: Eingepasst bleiben Pfeiltasten und das Rad
 * nach außen bei der Seite. Mit einem `tool` gehören ihm Antippen und Tasten zuerst.
 */
export function useImageGestures(
  { stage, zoomBy, panBy, pinch, fit, actual }: ImageView,
  tool?: StageTool,
) {
  // Die Berührpunkte in Rahmen-Koordinaten, in der Reihenfolge des Aufsetzens; die ersten zwei bilden den Pinch.
  const pointers = useRef(new Map<number, Point>());
  // Der Zeiger, der noch ein Antippen sein kann: wo er aufsetzte und ob er sich seither zu weit bewegt hat.
  const tap = useRef<{ id: number; from: Point; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);

  // Rahmen-Koordinaten wie die der Kinder des Rahmens: vom Inneren des Rahmens aus, ohne seinen Rand.
  const local = ({ clientX, clientY }: { clientX: number; clientY: number }): Point => {
    const element = stage.current;
    const rect = element?.getBoundingClientRect();
    return {
      x: clientX - (rect?.left ?? 0) - (element?.clientLeft ?? 0),
      y: clientY - (rect?.top ?? 0) - (element?.clientTop ?? 0),
    };
  };

  // Nativ statt per React-Prop: Nur ein nicht-passiver Listener darf das Scrollen der Seite verhindern.
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      const rect = element.getBoundingClientRect();
      const at = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      // Nur wenn sich die Ansicht ändert, gehört das Rad dem Viewer; sonst (eingepasst, weiter hinaus) scrollt die Seite.
      // Strg + Rad (Trackpad-Pinch, Strg + Mausrad) gehört immer dem Viewer: Sonst zoomte am Anschlag die ganze Seite des
      // Browsers (unter Windows ändert Strg + Mausrad sogar den gemerkten Zoom der Website).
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
        // Maus: nur die linke Taste; Touch und Stift haben keine „falsche“ Taste.
        if (event.pointerType === "mouse" && event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointers.current.set(event.pointerId, local(event));
        // Ein zweiter Finger macht aus dem Antippen einen Pinch.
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
        // Browser-Kürzel (Strg +/− zoomt die Seite) bleiben dem Browser.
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
          // Die Pfeiltaste bewegt den Ausschnitt, das Bild also in die Gegenrichtung.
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

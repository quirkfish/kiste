import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import type { ImageView } from "@/components/asset-detail/use-image-view";
import { PAN_STEP, type Point, spanOf, wheelFactor, ZOOM_STEP } from "@/lib/image-view";

/**
 * Bedienung des Bild-Rahmens (`view.stage`): Mausrad zoomt um den Zeiger, Ziehen verschiebt, zwei Finger
 * zoomen und verschieben (Pinch), Tasten `+` `-` `0` `1` und Pfeile. Die Rückgabe gehört an den Rahmen. Rad und Tasten
 * halten die Seite nur dann vom Scrollen ab, wenn sie die Ansicht ändern: Eingepasst bleiben Pfeiltasten und das Rad
 * nach außen bei der Seite.
 */
export function useImageGestures({ stage, zoomBy, panBy, pinch, fit, actual }: ImageView) {
  // Die Berührpunkte in Rahmen-Koordinaten, in der Reihenfolge des Aufsetzens; die ersten zwei bilden den Pinch.
  const pointers = useRef(new Map<number, Point>());
  const [dragging, setDragging] = useState(false);

  const local = ({ clientX, clientY }: { clientX: number; clientY: number }): Point => {
    const rect = stage.current?.getBoundingClientRect();
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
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

  return {
    dragging,
    props: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        // Maus: nur die linke Taste; Touch und Stift haben keine „falsche“ Taste.
        if (event.pointerType === "mouse" && event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointers.current.set(event.pointerId, local(event));
        setDragging(true);
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        const previous = pointers.current.get(event.pointerId);
        if (!previous) return;
        const before = [...pointers.current.values()];
        const next = local(event);
        pointers.current.set(event.pointerId, next);
        const now = [...pointers.current.values()];
        const [a, b] = before;
        const [c, d] = now;
        if (a && b && c && d) pinch(spanOf(a, b), spanOf(c, d));
        else panBy(next.x - previous.x, next.y - previous.y);
      },
      onPointerUp: release,
      onPointerCancel: release,
      onKeyDown(event: KeyboardEvent<HTMLElement>) {
        // Browser-Kürzel (Strg +/− zoomt die Seite) bleiben dem Browser.
        if (event.ctrlKey || event.metaKey || event.altKey) return;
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

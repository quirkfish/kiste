// Anchored comments in the 3D viewer (F-53, ADR 0013): the "Place pin" tool, the markers over the scene and the camera
// move to a stored view. Model, ray and camera live in `ModelScene` (via `ModelStage`); the marker logic (name, state,
// link to the thread in the panel) is in `components/pins/`.
import { PREVIEW_GLB_KIND } from "@kiste/core";
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Crosshair } from "@/components/pins/crosshair";
import { PinDot } from "@/components/pins/pin-marker";
import type { PinsApi } from "@/components/pins/pins-provider";
import { ThreadMarker } from "@/components/pins/thread-marker";
import type { Look, ModelStage, Pixel, Vec3 } from "@/lib/model-view";
import { anchorWhere, type Pin, type SurfaceAnchor } from "@/lib/pins";
import { liftAboveSheet } from "@/lib/sheet";

/** A pointer path up to this many pixels is a click, a longer one a drag (which the controls take for rotating). */
const TAP_SLOP = 4;
/** One arrow key press moves the crosshair by this many pixels; with Shift by the larger step. */
const NUDGE = 4;
const NUDGE_LARGE = 32;
const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
/**
 * Marker occlusion is checked at most this often (ms), plus once at the end of a movement: each check casts one ray per
 * marker through the whole model, which takes milliseconds with hundreds of thousands of triangles.
 */
const OCCLUSION_MS = 200;

const toVec3 = ([x = 0, y = 0, z = 0]: readonly number[]): Vec3 => [x, y, z];
const lookOf = ({ position, target }: SurfaceAnchor["camera"]): Look => ({
  position: toVec3(position),
  target: toVec3(target),
});
/** Rounded to hundredths: pixel values like `488.00000000000006` do not belong in the stylesheet. */
const round = (value: number) => Math.round(value * 100) / 100;
const reducedMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

type SurfacePin = Pin & { anchor: SurfaceAnchor };

/**
 * Does the anchor point at the file the viewer shows? Without `on` that is the main file, for a preview (`.blend`) the
 * preview; otherwise the marker would sit at a location in a different file.
 */
const onShown = (anchor: SurfaceAnchor, preview: boolean) =>
  anchor.on === undefined || (preview && anchor.on === PREVIEW_GLB_KIND);

/**
 * This viewer's markers: the anchored threads of the shown version that point at its file. Pins of earlier versions are
 * excluded (ghost pins exist only for images): the geometry may have changed.
 */
const surfacePins = (pins: PinsApi, preview: boolean) =>
  pins.pins.filter(
    (pin): pin is SurfacePin => pin.anchor.kind === "surface" && onShown(pin.anchor, preview),
  );

/**
 * The "Place pin" tool on the stage: with it, a click casts a ray onto the model and the hit becomes the comment's
 * provisional location (`pins.place`); the panel opens the editor for it. The tool applies to one pin and is off
 * afterwards. With the keyboard, the arrow keys move a crosshair (Shift: larger steps), Enter casts the ray there, Esc
 * cancels, `P` toggles the tool; the crosshair itself is drawn only for keyboard users (with the mouse the pointer is
 * the crosshair). `element` is the stage that takes keys; `ready` means the first frame is drawn. Without `pins`
 * (comparison, standalone view) or without `pins.canPlace` (the role does not allow commenting) there is no tool; Esc
 * and a tap then only clear the selection.
 */
export function useModelPointTool(
  pins: PinsApi | null,
  stage: RefObject<ModelStage | null>,
  element: RefObject<HTMLElement | null>,
  ready: boolean,
  preview: boolean,
) {
  const [active, setActive] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [outside, setOutside] = useState(false);
  /** What the keyboard crosshair is aiming at (for the announcement); `null`: next to the model. */
  const [aim, setAim] = useState<SurfaceAnchor | null>(null);
  // The crosshair's position on the stage: the pointer sets it on every move, which is no reason to render.
  const crosshair = useRef<Pixel>({ x: 0, y: 0 });
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const down = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const usable = !!pins && pins.canPlace && ready;

  /** The anchor at the stage position; for a preview with the rendition it refers to. */
  const cast = (at: Pixel): SurfaceAnchor | undefined => {
    const anchor = stage.current?.cast(at);
    return anchor && preview ? { ...anchor, on: PREVIEW_GLB_KIND } : anchor;
  };
  const stop = () => {
    setActive(false);
    setKeyboard(false);
    setOutside(false);
    setAim(null);
  };
  /** Starts in the centre of the stage; the stage takes focus so the arrow keys belong to it. */
  const start = (byKeyboard: boolean) => {
    const frame = element.current;
    if (!usable || !frame) return;
    crosshair.current = { x: frame.clientWidth / 2, y: frame.clientHeight / 2 };
    setActive(true);
    setKeyboard(byKeyboard);
    setOutside(false);
    setAim(byKeyboard ? (cast(crosshair.current) ?? null) : null);
    frame.focus();
  };
  /** Casts the ray through `at`; next to the model nothing is placed and the tool stays on. */
  const place = (at: Pixel) => {
    const anchor = cast(at);
    if (!pins || !anchor) return setOutside(true);
    pins.place(anchor);
    liftAboveSheet(element.current, at.y);
    stop();
  };

  const local = ({ clientX, clientY, currentTarget }: PointerEvent<HTMLElement>): Pixel => {
    const rect = currentTarget.getBoundingClientRect();
    return {
      x: clientX - rect.left - currentTarget.clientLeft,
      y: clientY - rect.top - currentTarget.clientTop,
    };
  };

  /** Stage keys; `true` if the key belongs to the tool (then it must not also rotate the model). */
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (!pins || !ready) return false;
    if (usable && (event.key === "p" || event.key === "P")) {
      // A held key repeats: it toggles only once.
      if (!event.repeat) {
        if (active) stop();
        else start(true);
      }
      return true;
    }
    // Without the tool, Esc clears the selection.
    if (!active && event.key === "Escape" && pins?.selected) {
      pins.select(null);
      return true;
    }
    // Enter and the arrows belong to the stage itself: on a marker inside it they trigger the marker.
    if (!active || event.target !== event.currentTarget) return false;
    if (event.key === "Escape") {
      stop();
      return true;
    }
    if (event.key === "Enter") {
      // Whoever opens the tool with Enter on the button is still holding the key when focus moves to the stage.
      if (!event.repeat) place(crosshair.current);
      return true;
    }
    const step = ARROWS[event.key];
    const frame = element.current;
    if (!step || !frame) return false;
    const distance = event.shiftKey ? NUDGE_LARGE : NUDGE;
    crosshair.current = {
      x: Math.min(frame.clientWidth, Math.max(0, crosshair.current.x + step[0] * distance)),
      y: Math.min(frame.clientHeight, Math.max(0, crosshair.current.y + step[1] * distance)),
    };
    setKeyboard(true);
    setOutside(false);
    // One ray per key press (for the announcement): milliseconds with hundreds of thousands of triangles; debounce if needed.
    setAim(cast(crosshair.current) ?? null);
    redraw();
    return true;
  };

  // Only the first pointer with the primary button can become a click; a second finger or the right button turns it into
  // a gesture (zoom, pan), as does a marker (it stops `pointerdown`). Every first pointer starts over: if the mouse is
  // released next to the stage after dragging, the `pointerup` does not reach it (the controls listen on the document),
  // and `down` is left over from last time. A pointer path beyond `TAP_SLOP` is a drag, even if it returns.
  const props = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      const first = event.isPrimary && event.button === 0;
      down.current = first
        ? { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
        : null;
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      const start = down.current;
      down.current = null;
      if (!start || start.moved || start.id !== event.pointerId) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_SLOP) return;
      // Without the tool a tap on the stage no longer selects anything.
      if (active) place(local(event));
      else pins?.select(null);
    },
    onPointerCancel: () => {
      down.current = null;
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const start = down.current;
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_SLOP) {
        start.moved = true;
      }
      if (!active) return;
      // With the mouse the pointer is the crosshair, and the keyboard one disappears.
      crosshair.current = local(event);
      setKeyboard(false);
      setOutside(false);
    },
  };

  const selectedHere =
    !!pins?.selected &&
    pins.pins.some(
      (pin) => pin.thread.root.id === pins.selected?.id && pin.anchor.kind === "surface",
    );
  return {
    /** Is the tool available (page markers, a first frame, placing allowed)? */
    ready: usable,
    active,
    outside,
    /** The keyboard crosshair, in stage pixels; otherwise `undefined`. */
    crosshair: active && keyboard ? crosshair.current : undefined,
    /** What the crosshair is aiming at (`null`: next to the model). */
    aim,
    toggle: (byKeyboard: boolean) => (active ? stop() : start(byKeyboard)),
    /** Pointer events for the stage. */
    props,
    onKey,
    /**
     * The model holds still: while placing (otherwise the target would move under the pointer), with a pin not yet
     * submitted, and with a selected pin whose restored view the turntable must not rotate away.
     */
    still: active || !!pins?.draft || selectedHere,
  };
}
export type ModelPointTool = ReturnType<typeof useModelPointTool>;

/**
 * When someone selects a pin (click on the marker, focus, or its thread's header), the camera moves to its stored view
 * (F-53); with reduced motion it jumps. Every new selection moves, even of the same pin: meanwhile the person may have
 * rotated the model. Threads of other versions or files have no pin here.
 */
export function useRestoreView(
  pins: PinsApi | null,
  stage: RefObject<ModelStage | null>,
  preview: boolean,
) {
  const selection = pins?.selected;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new selection moves the camera, not every render
  useEffect(() => {
    if (!selection || !pins) return;
    const pin = pins.pinOf(selection.id);
    if (pin?.anchor.kind !== "surface" || pin.thread.root.version !== pins.shown.number) return;
    if (!onShown(pin.anchor, preview)) return;
    stage.current?.restore(lookOf(pin.anchor.camera), reducedMotion());
  }, [selection]);
}

const DRAFT = "draft";

/**
 * The markers over the scene: the pins of the shown version, the provisional pin of a comment being written, and the
 * keyboard crosshair. The scene recomputes each marker's position (`stage.project`) after every frame; the layer writes
 * it to the element without rendering (60 times a second while orbiting or on the turntable). A marker behind the model
 * is dimmed but stays usable. A marker outside the image (or behind the camera) is invisible and unusable but stays in
 * the DOM: Tab and the thread's header reach it, and the camera then moves there. `frame` receives the update the scene
 * calls after every frame.
 */
export function ModelPinLayer({
  pins,
  stage,
  frame,
  preview,
  tool,
}: {
  pins: PinsApi;
  stage: RefObject<ModelStage | null>;
  frame: RefObject<(() => void) | null>;
  preview: boolean;
  tool: ModelPointTool;
}) {
  const { t } = useTranslation();
  const number = pins.pins.length + 1;
  const spots = useRef(new Map<string, HTMLElement>());
  /**
   * A marker outside the image is invisible, and so is its focus: when it gets focus (Tab), the camera moves to it by
   * selecting its thread. If it is already selected (the thread's header takes focus after selecting), that stays.
   */
  const reveal = (id: string) => {
    if (spots.current.get(id)?.dataset.view === "out" && pins.selected?.id !== id) pins.select(id);
  };
  const items = [
    ...surfacePins(pins, preview).map((pin) => ({
      key: pin.thread.root.id,
      position: toVec3(pin.anchor.position),
      node: (
        <ThreadMarker
          pin={pin}
          className="absolute top-0 left-0 -translate-x-1/2 -translate-y-1/2"
          // A marker is neither a handle for rotating nor a click on the model.
          onPointerDown={(event) => event.stopPropagation()}
          onFocus={() => reveal(pin.thread.root.id)}
        />
      ),
    })),
    ...(pins.draft?.kind === "surface"
      ? [
          {
            key: DRAFT,
            position: toVec3(pins.draft.position),
            node: (
              <PinDot
                number={number}
                state="open"
                label={t("viewer.model.pins.draft", { place: t("pins.point", { number }) })}
                className="absolute top-0 left-0 -translate-x-1/2 -translate-y-1/2 border-dashed ring-4 ring-ring/40"
              />
            ),
          },
        ]
      : []),
  ];

  const behind = useRef(new Map<string, boolean>());
  const checked = useRef(Number.NEGATIVE_INFINITY);
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(items);
  latest.current = items;

  const paint = useCallback(() => {
    const view = stage.current;
    if (!view) return;
    for (const { key, position } of latest.current) {
      const spot = spots.current.get(key);
      if (!spot) continue;
      const at = view.project(position);
      // Outside the image the (invisible) marker sits in the corner, inside the stage: focusing it shifts nothing.
      spot.style.transform = at.inView
        ? `translate(${round(at.x)}px, ${round(at.y)}px)`
        : "translate(0px, 0px)";
      spot.dataset.view = !at.inView ? "out" : behind.current.get(key) ? "behind" : "front";
    }
  }, [stage]);
  const check = useCallback(() => {
    const view = stage.current;
    if (!view) return;
    checked.current = performance.now();
    for (const { key, position } of latest.current) {
      behind.current.set(key, view.occluded(position));
    }
  }, [stage]);
  const update = useCallback(() => {
    clearTimeout(timer.current);
    if (performance.now() - checked.current >= OCCLUSION_MS) check();
    else
      timer.current = window.setTimeout(() => {
        check();
        paint();
      }, OCCLUSION_MS);
    paint();
  }, [check, paint]);

  useLayoutEffect(() => {
    frame.current = update;
    return () => {
      frame.current = null;
    };
  }, [frame, update]);
  // New or moved pins appear at their position immediately, without waiting for the next frame.
  const signature = items.map(({ key, position }) => `${key}:${position.join(",")}`).join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: only different pins trigger a new check
  useLayoutEffect(() => {
    checked.current = Number.NEGATIVE_INFINITY;
    update();
  }, [signature, update]);
  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <div className="pointer-events-none absolute inset-0 overflow-clip">
      {items.map(({ key, node }) => (
        <div
          key={key}
          ref={(spot) => {
            if (spot) spots.current.set(key, spot);
            else spots.current.delete(key);
          }}
          // Invisible until the first measurement; `data-view` is then `front`, `behind` (occluded) or `out`.
          className="absolute top-0 left-0 opacity-0 transition-opacity data-[view=behind]:pointer-events-auto data-[view=behind]:opacity-40 data-[view=front]:pointer-events-auto data-[view=front]:opacity-100 motion-reduce:transition-none"
        >
          {node}
        </div>
      ))}
      {tool.crosshair && <Crosshair at={tool.crosshair} />}
    </div>
  );
}

/** What the page says about the tool: the hint (visible) and what the crosshair is aiming at (screen readers only). */
export function ModelPinStatus({ tool }: { tool: ModelPointTool }) {
  const { t, i18n } = useTranslation();
  return (
    <>
      {/* Live regions, but without the `status` role: they are always present, even empty (otherwise screen readers would not announce the first message). */}
      <p aria-live="polite" className="text-muted-foreground text-sm empty:hidden">
        {tool.active && t(tool.outside ? "viewer.model.pins.miss" : "viewer.model.pins.hint")}
      </p>
      <p aria-live="polite" className="sr-only">
        {tool.crosshair &&
          (tool.aim
            ? t("viewer.model.pins.crosshair", {
                place: anchorWhere(t, tool.aim, i18n.resolvedLanguage),
              })
            : t("viewer.model.pins.crosshairMiss"))}
      </p>
    </>
  );
}

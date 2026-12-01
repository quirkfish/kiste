// Anchored comments in the image viewer (F-53): the "Place pin" tool and the markers over the image. The image itself,
// its position and the gestures live in `ImageDisplay` and `useImageGestures`; this file turns a click into a location
// and locations into markers.
import { type KeyboardEvent, useEffect, useReducer, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { StageTool } from "@/components/asset-detail/use-image-gestures";
import type { ImageView } from "@/components/asset-detail/use-image-view";
import { CommentAuthor } from "@/components/comments/comment-author";
import { VersionRef } from "@/components/comments/comment-item";
import { Crosshair } from "@/components/pins/crosshair";
import { PinDot, PinMarker } from "@/components/pins/pin-marker";
import type { PinsApi } from "@/components/pins/pins-provider";
import { ThreadMarker } from "@/components/pins/thread-marker";
import { type Rect, visibleRect } from "@/lib/compare-slider";
import { fromNormalized, type Point, type Size, toNormalized, type View } from "@/lib/image-view";
import { excerpt, type Pin, type PointAnchor, pinLabel, pointText } from "@/lib/pins";
import { liftAboveSheet } from "@/lib/sheet";

/** One arrow key press moves the crosshair by this many screen pixels; with Shift by the larger step. */
const NUDGE = 4;
const NUDGE_LARGE = 32;
const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** A marker whose centre lies more than this many pixels outside the frame is not drawn (and not focusable). */
const MARGIN = 16;

/** Rounded to hundredths: pixel values like `488.00000000000006` do not belong in the stylesheet. */
const round = (value: number) => Math.round(value * 100) / 100;
/** Four decimals: a ten-thousandth of an edge is one pixel at 10,000 pixels, and the anchor stays short. */
const round4 = (value: number) => Math.round(value * 1e4) / 1e4;

const middleOf = (rect: Rect): Point => ({
  x: rect.left + rect.width / 2,
  y: rect.top + rect.height / 2,
});
const clampTo = (rect: Rect, { x, y }: Point): Point => ({
  x: Math.min(rect.left + rect.width, Math.max(rect.left, x)),
  y: Math.min(rect.top + rect.height, Math.max(rect.top, y)),
});

/**
 * The "Place pin" tool on the image: with it, a tap places a provisional pin (`pins.place`) and the panel opens the
 * editor for it. The tool applies to one pin and is off afterwards. A crosshair follows the pointer and the arrow keys
 * (Shift: larger steps): Enter places the pin there, Esc cancels, `P` toggles the tool. The crosshair itself is drawn
 * only for keyboard users; with the mouse the pointer is the crosshair. `stage` is the frame that takes keys; without
 * `pins`, before frame and image are known, or without `pins.canPlace` (the role does not allow commenting) there is no
 * tool: then Esc and a tap only clear the selection.
 */
export function usePointTool(
  { stage, view, frame, panBy }: ImageView,
  canvas: Size | undefined,
  pins: PinsApi | null | undefined,
) {
  const [active, setActive] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [outside, setOutside] = useState(false);
  // The crosshair's position in the frame: the pointer sets it on every move, which is no reason to render.
  const crosshair = useRef<Point>({ x: 0, y: 0 });
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const area = view && canvas && frame ? visibleRect(view, canvas, frame) : undefined;
  // `known`: the page's markers, frame and image are known; `ready`: and the person may place pins.
  const known = !!pins && !!area && !!canvas && !!view;
  const ready = known && pins.canPlace;

  // The crosshair follows the pointer; with the mouse the pointer is the crosshair, and the keyboard one disappears.
  useEffect(() => {
    const element = stage.current;
    if (!active || !element) return;
    const follow = (event: PointerEvent) => {
      const rect = element.getBoundingClientRect();
      crosshair.current = {
        x: event.clientX - rect.left - element.clientLeft,
        y: event.clientY - rect.top - element.clientTop,
      };
      setKeyboard(false);
      setOutside(false);
    };
    element.addEventListener("pointermove", follow);
    return () => element.removeEventListener("pointermove", follow);
  }, [active, stage]);

  // A thread's header (`focus: "marker"`) wants to focus its marker; if it lies outside the viewport (it is then not
  // drawn), the image pans to it first. The marker then focuses itself.
  const selection = pins?.selected;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new selection pans, not every movement of the image
  useEffect(() => {
    if (selection?.focus !== "marker" || !pins || !view || !canvas || !frame) return;
    const pin = pins.pinOf(selection.id);
    if (pin?.anchor.kind !== "point" || pin.thread.root.version !== pins.shown.number) return;
    if (placeOf(view, canvas, frame, pin.anchor)) return;
    const at = fromNormalized(view, canvas, pin.anchor);
    panBy(frame.width / 2 - at.x, frame.height / 2 - at.y);
  }, [selection]);

  const stop = () => {
    setActive(false);
    setKeyboard(false);
    setOutside(false);
  };
  /** Starts in the centre of the visible image; the frame takes focus so the arrow keys belong to it. */
  const start = (byKeyboard: boolean) => {
    if (!ready || !area) return;
    crosshair.current = middleOf(area);
    setActive(true);
    setKeyboard(byKeyboard);
    setOutside(false);
    stage.current?.focus();
  };
  /** Places the pin under position `at` in the frame; beside the image nothing is placed and the tool stays on. */
  const place = (at: Point) => {
    const point = ready && toNormalized(view, canvas, at);
    if (!point) return setOutside(true);
    pins.place({ kind: "point", x: round4(point.x), y: round4(point.y) });
    liftAboveSheet(stage.current, at.y);
    stop();
  };

  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (!known) return false;
    if (ready && (event.key === "p" || event.key === "P")) {
      // A held key repeats: it toggles only once.
      if (!event.repeat) {
        if (active) stop();
        else start(true);
      }
      return true;
    }
    // Without the tool, Esc clears the selection (and closes a ghost pin's card).
    if (!active && event.key === "Escape" && pins?.selected) {
      pins.select(null);
      return true;
    }
    // Enter and the arrows belong to the frame itself: on a marker inside it they trigger the marker.
    if (!active || event.target !== event.currentTarget) return false;
    if (event.key === "Escape") {
      stop();
      return true;
    }
    if (event.key === "Enter") {
      place(crosshair.current);
      return true;
    }
    const step = ARROWS[event.key];
    if (!step || !area) return false;
    const distance = event.shiftKey ? NUDGE_LARGE : NUDGE;
    crosshair.current = clampTo(area, {
      x: crosshair.current.x + step[0] * distance,
      y: crosshair.current.y + step[1] * distance,
    });
    setKeyboard(true);
    setOutside(false);
    redraw();
    return true;
  };

  const tool: StageTool = {
    // Without the tool a tap on the image no longer selects anything.
    onTap: (at) => (active ? place(at) : pins?.select(null)),
    onKey,
  };
  return {
    /** Is the tool available (page markers, frame and image known, placing allowed)? */
    ready,
    active,
    outside,
    /** The keyboard crosshair, in frame pixels; otherwise `undefined`. */
    crosshair: active && keyboard ? crosshair.current : undefined,
    toggle: (byKeyboard: boolean) => (active ? stop() : start(byKeyboard)),
    tool,
  };
}
export type PointTool = ReturnType<typeof usePointTool>;

/** Where the pin lies in the frame, in pixels, or `undefined` if it is outside (including the margin). */
function placeOf(view: View, canvas: Size, frame: Size, anchor: PointAnchor) {
  const { x, y } = fromNormalized(view, canvas, anchor);
  const inside =
    x >= -MARGIN && x <= frame.width + MARGIN && y >= -MARGIN && y <= frame.height + MARGIN;
  return inside ? { left: round(x), top: round(y) } : undefined;
}

/** Width of a ghost pin's card (`w-56`) and its gap to the marker. */
const CARD_WIDTH = 224;
const CARD_GAP = 20;
/** The card's distance to the frame edge. */
const CARD_MARGIN = 8;

/**
 * A pin of an earlier version, dashed and read-only: a click shows the comment with its version in a card next to the
 * marker (selecting it in the panel would be pointless, the thread does not belong to this version). Clicking again,
 * Esc or a tap on the image closes it.
 */
function GhostMarker({
  pins,
  pin,
  at,
  frame,
}: {
  pins: PinsApi;
  pin: Pin;
  at: { left: number; top: number };
  frame: Size;
}) {
  const { t } = useTranslation();
  const { root } = pin.thread;
  const open = pins.selected?.id === root.id;
  // The card sits right of the marker (left of it at the right edge) and stays in the frame even when the frame is
  // narrower than the card (phones): then it shrinks, and covering the marker is better than being cut off.
  const width = Math.min(CARD_WIDTH, frame.width - 2 * CARD_MARGIN);
  const flip = at.left + CARD_GAP + width > frame.width - CARD_MARGIN;
  const left = flip ? at.left - CARD_GAP - width : at.left + CARD_GAP;
  return (
    <>
      <PinMarker
        number={pin.number}
        label={pinLabel(t, pin, true)}
        state={root.state === "resolved" ? "resolved" : "open"}
        ghost
        tag={`v${root.version}`}
        active={open || pins.hovered === root.id}
        aria-expanded={open}
        className="absolute -translate-x-1/2 -translate-y-1/2"
        style={at}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => pins.select(open ? null : root.id)}
        onPointerEnter={() => pins.hover(root.id)}
        onPointerLeave={() => pins.hover(null)}
      />
      {open && (
        <div
          className="absolute z-20 grid gap-1.5 rounded-lg border bg-popover p-2.5 text-popover-foreground text-sm shadow-lg"
          style={{
            width,
            left: Math.min(Math.max(CARD_MARGIN, left), frame.width - width - CARD_MARGIN),
            top: Math.max(4, at.top - 16),
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <p className="line-clamp-5 break-words">{excerpt(root.body, 280)}</p>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
            <CommentAuthor author={root.author} />
            <VersionRef asset={pins.asset} number={root.version} shown={pins.shown.number} />
          </p>
          <p className="text-muted-foreground text-xs">
            {t("viewer.image.pins.ghostNote", { number: root.version })}
          </p>
        </div>
      )}
    </>
  );
}

/**
 * The markers of the shown version over the image, at position `view` on the area `canvas` in frame `frame`, plus the
 * ghost pins of earlier versions, the provisional pin of a comment being written, and the keyboard crosshair.
 */
export function PinLayer({
  pins,
  view,
  canvas,
  frame,
  tool,
  showGhosts,
}: {
  pins: PinsApi;
  view: View;
  canvas: Size;
  frame: Size;
  tool: PointTool;
  /** Show the ghost pins of earlier versions (the toolbar toggle). */
  showGhosts: boolean;
}) {
  const { t } = useTranslation();
  const { draft } = pins;
  const draftAt = draft?.kind === "point" ? placeOf(view, canvas, frame, draft) : undefined;
  const number = pins.pins.length + 1;

  return (
    <>
      {pins.pins.map((pin) => {
        if (pin.anchor.kind !== "point") return null;
        const at = placeOf(view, canvas, frame, pin.anchor);
        return (
          at && (
            <ThreadMarker
              key={pin.thread.root.id}
              pin={pin}
              className="absolute -translate-x-1/2 -translate-y-1/2"
              style={at}
              // A marker is not a handle for panning the image.
              onPointerDown={(event) => event.stopPropagation()}
            />
          )
        );
      })}
      {showGhosts &&
        pins.ghosts.map((pin) => {
          if (pin.anchor.kind !== "point") return null;
          const at = placeOf(view, canvas, frame, pin.anchor);
          return (
            at && (
              <GhostMarker key={pin.thread.root.id} pins={pins} pin={pin} at={at} frame={frame} />
            )
          );
        })}
      {draftAt && (
        <PinDot
          number={number}
          state="open"
          label={t("viewer.image.pins.draft", { place: t("pins.point", { number }) })}
          className="absolute -translate-x-1/2 -translate-y-1/2 border-dashed ring-4 ring-ring/40"
          style={draftAt}
        />
      )}
      {tool.crosshair && <Crosshair at={tool.crosshair} />}
    </>
  );
}

/** What the page says about the tool: the hint (visible) and the crosshair position (screen readers only). */
export function PinStatus({
  tool,
  view,
  canvas,
  locale,
}: {
  tool: PointTool;
  view: View | undefined;
  canvas: Size | undefined;
  locale: string | undefined;
}) {
  const { t } = useTranslation();
  const spot = tool.crosshair && view && canvas && toNormalized(view, canvas, tool.crosshair);
  return (
    <>
      {/* Live regions, but without the `status` role: they are always present, even empty (otherwise screen readers would not announce the first message). */}
      <p aria-live="polite" className="text-muted-foreground text-sm empty:hidden">
        {tool.active && t(tool.outside ? "viewer.image.pins.outside" : "viewer.image.pins.hint")}
      </p>
      <p aria-live="polite" className="sr-only">
        {spot && t("viewer.image.pins.crosshair", { place: pointText(spot, locale) })}
      </p>
    </>
  );
}

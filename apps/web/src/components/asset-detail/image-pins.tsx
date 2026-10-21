// Verortete Kommentare im Bild-Viewer (F-53): das Werkzeug „Punkt setzen“ und die Marker über dem Bild. Das Bild selbst,
// seine Lage und die Bedienung stehen in `ImageDisplay` und `useImageGestures`; hier liegt, was aus einem Klick einen
// Ort und aus Orten Marker macht.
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

/** Ein Pfeiltastendruck bewegt das Fadenkreuz um so viele Pixel des Bildschirms; mit Umschalt um die größere Weite. */
const NUDGE = 4;
const NUDGE_LARGE = 32;
const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** Ein Marker, dessen Mitte weiter als so viele Pixel außerhalb des Rahmens liegt, wird nicht gezeichnet (und ist nicht fokussierbar). */
const MARGIN = 16;

/** Auf Hundertstel gerundet: Pixelwerte wie `488.00000000000006` gehören nicht ins Stylesheet. */
const round = (value: number) => Math.round(value * 100) / 100;
/** Auf vier Stellen: ein Zehntausendstel einer Kante ist bei 10 000 Pixeln ein Pixel, und der Anker bleibt kurz. */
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
 * Das Werkzeug „Punkt setzen“ auf dem Bild: Mit ihm setzt ein Antippen einen vorläufigen Punkt (`pins.place`), und das
 * Panel öffnet den Editor dazu. Das Werkzeug gilt für einen Punkt und ruht danach. Ein Fadenkreuz folgt dem Zeiger und
 * den Pfeiltasten (Umschalt: größere Schritte): Eingabe setzt den Punkt dort, Esc bricht ab, `P` schaltet das Werkzeug.
 * Das Fadenkreuz selbst zeichnet nur, wer die Tastatur benutzt; mit der Maus ist der Zeiger das Fadenkreuz.
 * `stage` ist der Rahmen, der Tasten annimmt; ohne `pins` oder bevor Rahmen und Bild bekannt sind, gibt es kein Werkzeug,
 * ohne `pins.canPlace` (die Rolle erlaubt kein Kommentieren) auch nicht: Dann nehmen Esc und das Antippen nur die Wahl
 * zurück.
 */
export function usePointTool(
  { stage, view, frame, panBy }: ImageView,
  canvas: Size | undefined,
  pins: PinsApi | null | undefined,
) {
  const [active, setActive] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [outside, setOutside] = useState(false);
  // Die Stelle des Fadenkreuzes im Rahmen: Der Zeiger setzt sie bei jeder Bewegung, das ist kein Grund zu rendern.
  const crosshair = useRef<Point>({ x: 0, y: 0 });
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const area = view && canvas && frame ? visibleRect(view, canvas, frame) : undefined;
  // `known`: Marker der Seite, Rahmen und Bild sind bekannt; `ready`: dazu darf die Person Punkte setzen.
  const known = !!pins && !!area && !!canvas && !!view;
  const ready = known && pins.canPlace;

  // Das Fadenkreuz folgt dem Zeiger; mit der Maus ist er selbst das Fadenkreuz, und das der Tastatur verschwindet.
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

  // Die Kopfzeile eines Threads (`focus: "marker"`) will seinen Marker fokussieren; liegt er außerhalb des Ausschnitts
  // (er wird dann nicht gezeichnet), schwenkt das Bild zuerst zu ihm. Danach fokussiert der Marker sich selbst.
  const selection = pins?.selected;
  // biome-ignore lint/correctness/useExhaustiveDependencies: nur eine neue Wahl schwenkt, nicht jede Bewegung des Bildes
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
  /** Beginnt in der Mitte des sichtbaren Bildes; der Rahmen nimmt den Fokus, damit die Pfeiltasten ihm gehören. */
  const start = (byKeyboard: boolean) => {
    if (!ready || !area) return;
    crosshair.current = middleOf(area);
    setActive(true);
    setKeyboard(byKeyboard);
    setOutside(false);
    stage.current?.focus();
  };
  /** Setzt den Punkt unter der Stelle `at` des Rahmens; neben dem Bild setzt es nichts, und das Werkzeug bleibt. */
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
      // Eine gehaltene Taste wiederholt sich: Sie schaltet nur einmal.
      if (!event.repeat) {
        if (active) stop();
        else start(true);
      }
      return true;
    }
    // Ohne Werkzeug nimmt Esc die Auswahl zurück (und schließt die Karte eines Geisterpunkts).
    if (!active && event.key === "Escape" && pins?.selected) {
      pins.select(null);
      return true;
    }
    // Enter und die Pfeile gehören dem Rahmen selbst: Auf einem Marker in ihm lösen sie den Marker aus.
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
    // Ohne Werkzeug wählt ein Antippen des Bildes nichts mehr aus.
    onTap: (at) => (active ? place(at) : pins?.select(null)),
    onKey,
  };
  return {
    /** Gibt es das Werkzeug (Marker der Seite, Rahmen und Bild bekannt, Setzen erlaubt)? */
    ready,
    active,
    outside,
    /** Das Fadenkreuz der Tastatur, in Pixeln des Rahmens; sonst `undefined`. */
    crosshair: active && keyboard ? crosshair.current : undefined,
    toggle: (byKeyboard: boolean) => (active ? stop() : start(byKeyboard)),
    tool,
  };
}
export type PointTool = ReturnType<typeof usePointTool>;

/** Wo der Punkt im Rahmen liegt, in Pixeln, oder `undefined`, wenn er außerhalb (mit Rand) ist. */
function placeOf(view: View, canvas: Size, frame: Size, anchor: PointAnchor) {
  const { x, y } = fromNormalized(view, canvas, anchor);
  const inside =
    x >= -MARGIN && x <= frame.width + MARGIN && y >= -MARGIN && y <= frame.height + MARGIN;
  return inside ? { left: round(x), top: round(y) } : undefined;
}

/** Breite der Karte eines Geisterpunkts (`w-56`) und ihr Abstand zum Marker. */
const CARD_WIDTH = 224;
const CARD_GAP = 20;
/** Der Abstand der Karte zum Rand des Rahmens. */
const CARD_MARGIN = 8;

/**
 * Ein Punkt einer früheren Version, gestrichelt und nur lesbar: Ein Klick zeigt den Kommentar mit seiner Version in einer
 * Karte neben dem Marker (die Wahl im Panel wäre sinnlos, der Thread gehört nicht zu dieser Version). Erneut klicken,
 * Esc oder ein Tipp aufs Bild schließen sie.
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
  // Die Karte steht rechts vom Marker, am rechten Rand links, und bleibt im Rahmen, auch wenn dieser schmaler ist als sie
  // (das Handy): Dann schrumpft sie, und liegt sie auf dem Marker, ist das besser, als wenn sie abgeschnitten wird.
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
 * Die Marker der angezeigten Version über dem Bild, in der Lage `view` auf der Fläche `canvas` im Rahmen `frame`, dazu
 * die Geisterpunkte früherer Versionen, der vorläufige Punkt eines Kommentars, der gerade entsteht, und das Fadenkreuz
 * der Tastatur.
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
  /** Die Geisterpunkte früherer Versionen zeigen (der Schalter der Werkzeugleiste). */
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
              // Ein Marker ist kein Griff zum Verschieben des Bildes.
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

/** Was die Seite zum Werkzeug sagt: der Hinweis (sichtbar) und die Stelle des Fadenkreuzes (nur für Screenreader). */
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
      {/* Lebendige Bereiche, aber ohne die Rolle `status`: Sie stehen immer da, auch leer (sonst sagt Screenreadern niemand die erste Meldung an). */}
      <p aria-live="polite" className="text-muted-foreground text-sm empty:hidden">
        {tool.active && t(tool.outside ? "viewer.image.pins.outside" : "viewer.image.pins.hint")}
      </p>
      <p aria-live="polite" className="sr-only">
        {spot && t("viewer.image.pins.crosshair", { place: pointText(spot, locale) })}
      </p>
    </>
  );
}

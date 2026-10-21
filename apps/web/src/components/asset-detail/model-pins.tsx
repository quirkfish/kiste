// Verortete Kommentare im 3D-Viewer (F-53, ADR 0013): das Werkzeug „Punkt setzen“, die Marker über der Szene und die
// Fahrt der Kamera zu einer gespeicherten Ansicht. Das Modell, der Strahl und die Kamera stehen in `ModelScene` (über
// `ModelStage`); die Marker-Logik (Name, Zustand, Verknüpfung mit dem Thread im Panel) liegt in `components/pins/`.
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

/** Ein Zeigerweg bis zu so vielen Pixeln ist ein Klick, ein weiterer ein Ziehen (das die Steuerung zum Drehen nimmt). */
const TAP_SLOP = 4;
/** Ein Pfeiltastendruck bewegt das Fadenkreuz um so viele Pixel; mit Umschalt um die größere Weite. */
const NUDGE = 4;
const NUDGE_LARGE = 32;
const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
/**
 * Die Verdeckung der Marker wird höchstens so oft (ms) geprüft, und einmal am Ende einer Bewegung: Jede Prüfung wirft je
 * Marker einen Strahl durch das ganze Modell, bei Hunderttausenden Dreiecken Millisekunden.
 */
const OCCLUSION_MS = 200;

const toVec3 = ([x = 0, y = 0, z = 0]: readonly number[]): Vec3 => [x, y, z];
const lookOf = ({ position, target }: SurfaceAnchor["camera"]): Look => ({
  position: toVec3(position),
  target: toVec3(target),
});
/** Auf Hundertstel gerundet: Pixelwerte wie `488.00000000000006` gehören nicht ins Stylesheet. */
const round = (value: number) => Math.round(value * 100) / 100;
const reducedMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

type SurfacePin = Pin & { anchor: SurfaceAnchor };

/**
 * Zeigt der Anker auf die Datei, die der Viewer zeigt? Ohne `on` ist es die Hauptdatei, bei einer Vorschau (`.blend`) diese;
 * sonst stünde der Marker an der Stelle einer anderen Datei.
 */
const onShown = (anchor: SurfaceAnchor, preview: boolean) =>
  anchor.on === undefined || (preview && anchor.on === PREVIEW_GLB_KIND);

/**
 * Die Marker dieses Viewers: die verorteten Threads der angezeigten Version, die auf seine Datei zeigen. Punkte früherer
 * Versionen sind nicht dabei (ein Geisterpunkt gäbe es nur für Bilder): Die Geometrie kann sich geändert haben.
 */
const surfacePins = (pins: PinsApi, preview: boolean) =>
  pins.pins.filter(
    (pin): pin is SurfacePin => pin.anchor.kind === "surface" && onShown(pin.anchor, preview),
  );

/**
 * Das Werkzeug „Punkt setzen“ auf der Bühne: Mit ihm wirft ein Klick einen Strahl auf das Modell, und der Treffer wird als
 * vorläufiger Ort des Kommentars gesetzt (`pins.place`), das Panel öffnet den Editor dazu. Das Werkzeug gilt für einen
 * Punkt und ruht danach. Per Tastatur bewegen die Pfeiltasten ein Fadenkreuz (Umschalt: größere Schritte), Eingabe wirft
 * den Strahl dort, Esc bricht ab, `P` schaltet das Werkzeug; das Fadenkreuz selbst zeichnet nur, wer die Tastatur
 * benutzt (mit der Maus ist der Zeiger das Fadenkreuz). `element` ist die Bühne, die Tasten annimmt; `ready` sagt, dass
 * das erste Bild steht. Ohne `pins` (Vergleich, eigenständige Ansicht) gibt es kein Werkzeug, ohne `pins.canPlace` (die
 * Rolle erlaubt kein Kommentieren) auch nicht; Esc und das Antippen nehmen dann nur die Wahl zurück.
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
  /** Worauf das Fadenkreuz der Tastatur zielt (für die Ansage); `null`: neben das Modell. */
  const [aim, setAim] = useState<SurfaceAnchor | null>(null);
  // Die Stelle des Fadenkreuzes auf der Bühne: Der Zeiger setzt sie bei jeder Bewegung, das ist kein Grund zu rendern.
  const crosshair = useRef<Pixel>({ x: 0, y: 0 });
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const down = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const usable = !!pins && pins.canPlace && ready;

  /** Der Anker an der Stelle der Bühne; bei einer Vorschau mit der Rendition, auf die er sich bezieht. */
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
  /** Beginnt in der Mitte der Bühne; sie nimmt den Fokus, damit die Pfeiltasten ihr gehören. */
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
  /** Wirft den Strahl durch `at`; neben dem Modell setzt es nichts, und das Werkzeug bleibt. */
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

  /** Tasten der Bühne; `true`, wenn die Taste zum Werkzeug gehört (dann soll sie nicht auch das Modell drehen). */
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (!pins || !ready) return false;
    if (usable && (event.key === "p" || event.key === "P")) {
      // Eine gehaltene Taste wiederholt sich: Sie schaltet nur einmal.
      if (!event.repeat) {
        if (active) stop();
        else start(true);
      }
      return true;
    }
    // Ohne Werkzeug nimmt Esc die Wahl zurück.
    if (!active && event.key === "Escape" && pins?.selected) {
      pins.select(null);
      return true;
    }
    // Enter und die Pfeile gehören der Bühne selbst: Auf einem Marker in ihr lösen sie den Marker aus.
    if (!active || event.target !== event.currentTarget) return false;
    if (event.key === "Escape") {
      stop();
      return true;
    }
    if (event.key === "Enter") {
      // Wer das Werkzeug mit Eingabe auf dem Knopf öffnet, hält die Taste noch, wenn der Fokus zur Bühne geht.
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
    // Ein Strahl je Tastendruck (für die Ansage): bei Hunderttausenden Dreiecken Millisekunden, bei Bedarf entprellen.
    setAim(cast(crosshair.current) ?? null);
    redraw();
    return true;
  };

  // Nur der erste Zeiger mit der Haupttaste kann ein Klick werden; ein zweiter Finger oder die rechte Taste machen daraus
  // eine Geste (Zoomen, Verschieben), ein Marker ebenso (er hält `pointerdown` auf). Jeder erste Zeiger beginnt neu: Wird die
  // Maus nach dem Ziehen neben der Bühne losgelassen, erreicht das `pointerup` sie nicht (die Steuerung hört am Dokument), und
  // `down` steht vom letzten Mal noch da. Ein Zeigerweg über `TAP_SLOP` hinaus ist ein Ziehen, auch wenn er zurückkehrt.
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
      // Ohne Werkzeug wählt ein Tippen auf die Bühne nichts mehr aus.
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
      // Mit der Maus ist der Zeiger das Fadenkreuz, und das der Tastatur verschwindet.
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
    /** Gibt es das Werkzeug (Marker der Seite, ein erstes Bild, Setzen erlaubt)? */
    ready: usable,
    active,
    outside,
    /** Das Fadenkreuz der Tastatur, in Pixeln der Bühne; sonst `undefined`. */
    crosshair: active && keyboard ? crosshair.current : undefined,
    /** Worauf das Fadenkreuz zielt (`null`: neben das Modell). */
    aim,
    toggle: (byKeyboard: boolean) => (active ? stop() : start(byKeyboard)),
    /** Ereignisse des Zeigers für die Bühne. */
    props,
    onKey,
    /**
     * Das Modell steht still: beim Setzen (sonst wanderte das Ziel unter dem Zeiger), mit einem noch nicht abgeschickten
     * Punkt und mit einem gewählten, dessen wiederhergestellte Ansicht der Turntable nicht wieder fortdrehen soll.
     */
    still: active || !!pins?.draft || selectedHere,
  };
}
export type ModelPointTool = ReturnType<typeof useModelPointTool>;

/**
 * Wählt jemand einen Punkt (Klick auf den Marker, Fokus oder Kopfzeile seines Threads), fährt die Kamera zu seiner
 * gespeicherten Ansicht (F-53); bei reduzierter Bewegung springt sie. Jede neue Wahl fährt, auch die desselben Punktes:
 * Inzwischen kann der Mensch das Modell gedreht haben. Threads anderer Versionen oder Dateien haben hier keinen Punkt.
 */
export function useRestoreView(
  pins: PinsApi | null,
  stage: RefObject<ModelStage | null>,
  preview: boolean,
) {
  const selection = pins?.selected;
  // biome-ignore lint/correctness/useExhaustiveDependencies: nur eine neue Wahl fährt die Kamera, nicht jedes Rendern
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
 * Die Marker über der Szene: die Punkte der angezeigten Version, der vorläufige Punkt eines Kommentars, der gerade
 * entsteht, und das Fadenkreuz der Tastatur. Die Stelle jedes Markers rechnet die Szene (`stage.project`) nach jedem Bild
 * neu; die Ebene schreibt sie am Element, ohne zu rendern (bei Orbit oder Turntable 60 Mal in der Sekunde). Ein Marker
 * hinter dem Modell ist abgeblendet, bleibt aber bedienbar. Ein Marker außerhalb des Bildes (oder hinter der Kamera) ist
 * unsichtbar und unbedienbar, steht aber im DOM: Tab und die Kopfzeile des Threads erreichen ihn, die Kamera fährt dann hin.
 * `frame` bekommt die Aktualisierung, die die Szene nach jedem Bild ruft.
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
   * Ein Marker außerhalb des Bildes ist unsichtbar, sein Fokus also auch: Bekommt er ihn (Tab), fährt die Kamera zu ihm,
   * indem sein Thread gewählt wird. Ist er schon gewählt (die Kopfzeile des Threads holt den Fokus, nachdem sie wählte), bleibt es dabei.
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
          // Ein Marker ist kein Griff zum Drehen und kein Klick auf das Modell.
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
      // Außerhalb des Bildes steht der Marker (unsichtbar) in der Ecke, innerhalb der Bühne: Der Fokus verschiebt nichts.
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
  // Neue oder bewegte Punkte stehen sofort an ihrer Stelle, ohne auf das nächste Bild zu warten.
  const signature = items.map(({ key, position }) => `${key}:${position.join(",")}`).join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: nur andere Punkte lösen eine neue Prüfung aus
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
          // Bis zur ersten Messung unsichtbar; `data-view` steht dann auf `front`, `behind` (verdeckt) oder `out`.
          className="absolute top-0 left-0 opacity-0 transition-opacity data-[view=behind]:pointer-events-auto data-[view=behind]:opacity-40 data-[view=front]:pointer-events-auto data-[view=front]:opacity-100 motion-reduce:transition-none"
        >
          {node}
        </div>
      ))}
      {tool.crosshair && <Crosshair at={tool.crosshair} />}
    </div>
  );
}

/** Was die Seite zum Werkzeug sagt: der Hinweis (sichtbar) und worauf das Fadenkreuz zielt (nur für Screenreader). */
export function ModelPinStatus({ tool }: { tool: ModelPointTool }) {
  const { t, i18n } = useTranslation();
  return (
    <>
      {/* Lebendige Bereiche, aber ohne die Rolle `status`: Sie stehen immer da, auch leer (sonst sagt Screenreadern niemand die erste Meldung an). */}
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

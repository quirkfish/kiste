import { cn } from "cn";
import {
  ContrastIcon,
  CrosshairIcon,
  GhostIcon,
  MaximizeIcon,
  MinusIcon,
  PlusIcon,
  ScalingIcon,
} from "lucide-react";
import { type ReactNode, type Ref, useImperativeHandle, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ImageLayer,
  type ImageLayerState,
  type ImageSource,
  useImageLayer,
} from "@/components/asset-detail/image-layer";
import { PinLayer, PinStatus, usePointTool } from "@/components/asset-detail/image-pins";
import { useImageGestures } from "@/components/asset-detail/use-image-gestures";
import { type SharedImageView, useImageView } from "@/components/asset-detail/use-image-view";
import { STAGE_SIZE, ToolButton } from "@/components/asset-detail/viewer-ui";
import type { PinsApi, PointHandle } from "@/components/pins/pins-provider";
import { useShortcuts } from "@/components/shortcuts";
import { type Rect, splitClips, visibleRect } from "@/lib/compare-slider";
import { commonSize, isActualSize, MAX_SCALE, ZOOM_STEP } from "@/lib/image-view";

/** Kantenlänge eines Schachbrett-Quadrats in Bildschirmpixeln, unabhängig vom Zoom. */
const CHECKER = 8;

export type ImageDisplayProps = ImageSource & {
  /**
   * Zweites Bild über dem ersten (Versionsvergleich): Es ist rechts der Trennlinie `split` zu sehen, das erste
   * links davon. Beide Bilder bekommen dieselbe Anzeigegröße und teilen Zoom und Lage.
   */
  overlay?: ImageSource;
  /**
   * Lage der Trennlinie als Anteil der sichtbaren Bildfläche (0 bis 1, siehe `visibleRect`); nur mit `overlay`.
   * Sie bleibt also auf dem Bild, auch wenn es schmaler ist als der Rahmen.
   */
  split?: number;
  /**
   * Bedienelemente im Rahmen, z. B. die Trennlinie; sie liegen über den Bildern. Als Funktion bekommen sie die
   * sichtbare Bildfläche in Pixeln des Rahmens (`undefined`, solange Rahmen oder Bildgröße unbekannt sind).
   */
  children?: ReactNode | ((visible: Rect | undefined) => ReactNode);
  /**
   * Die verorteten Kommentare der Seite (F-53): Ihre Marker liegen über dem Bild, und ein Punkt lässt sich setzen.
   * Ohne sie (oder mit `overlay`, dem Vergleich) ist das Bild nur ein Bild.
   */
  pins?: PinsApi | null;
  /**
   * Die Lage, die mehrere Bilder teilen (Finale, F-26): Zoom und Ausschnitt folgen ihr, und was dieses Bild ändert, gilt
   * für alle. Nicht mit `overlay`.
   */
  shared?: SharedImageView;
  /**
   * Nur der Rahmen, ohne Werkzeugleiste: Zoom, Maße und Schachbrett steuert, wer mehrere Bilder nebeneinander stellt, und
   * das Werkzeug „Punkt setzen“ löst `toolRef` aus. Mausrad, Ziehen und die Tasten des Rahmens gelten weiter.
   */
  compact?: boolean;
  /** Höhe und Form des Rahmens statt `STAGE_SIZE`, etwa bei Karten nebeneinander. */
  stageClassName?: string;
  /** Gibt das Werkzeug „Punkt setzen“ heraus, damit eine Schaltfläche außerhalb des Bildes es auslösen kann. */
  toolRef?: Ref<PointHandle>;
};

/** Die Meldung (Ladefehler) und der Hinweis (Laden läuft) zu einem Bild, als Text-Schlüssel; `undefined`, wenn es nichts zu sagen gibt. */
function noteKeys(layer: ImageLayerState) {
  return {
    message:
      layer.full === "failed"
        ? layer.preview === "loaded"
          ? "viewer.image.fullFailed"
          : "viewer.image.failed"
        : undefined,
    status:
      layer.full === "loading"
        ? layer.preview === "loaded"
          ? "viewer.image.loadingFull"
          : "common.loading"
        : undefined,
  } as const;
}

/**
 * Bild mit Zoom, Verschieben, Transparenz-Schachbrett und Anzeige von Größe und Zoomstufe. Es kennt nur
 * Adressen und Abmessungen, nicht das Asset; der Vergleich von Versionen legt mit `overlay` ein zweites Bild
 * darüber. Bei einer neuen `src` mit `key` neu beginnen. Bilder sind immer ein `<img>`, nie ein Dokument (N-4).
 */
export function ImageDisplay({
  overlay,
  split = 0.5,
  children,
  pins,
  shared,
  compact,
  stageClassName,
  toolRef,
  ...source
}: ImageDisplayProps) {
  const { t, i18n } = useTranslation();
  const [dark, setDark] = useState(false);
  const [showGhosts, setShowGhosts] = useState(true);
  const base = useImageLayer(source);
  const top = useImageLayer(overlay);

  // Mit zwei Bildern gilt die Fläche, in die beide hineinpassen; jedes behält darauf sein Seitenverhältnis.
  const size = overlay ? commonSize(base.size, top.size) : base.size;
  // Vektorbilder füllen beim Einpassen den Rahmen; mit zwei Bildern nur, wenn beide welche sind.
  const image = size && { ...size, vector: !!source.vector && (!overlay || !!overlay.vector) };
  const imageView = useImageView(image, overlay ? undefined : shared);
  // Am Handy (unter `lg`) hat die Bühne die Form des Bildes, wo kein anderes Maß gegeben ist: Ein Bild im Verhältnis 4:3
  // steht nicht in einer fast doppelt so hohen Bühne zwischen leeren Streifen, sondern füllt sie.
  const hug = !stageClassName && image !== undefined;
  // Punkte gibt es nur auf einem Bild, nicht im Vergleich zweier.
  const pinned = overlay ? undefined : (pins ?? undefined);
  const pointTool = usePointTool(imageView, image, pinned);
  useImperativeHandle(toolRef, () => pointTool);
  // Punkte setzen darf, wer kommentieren darf (`canPlace`); Marker und Geisterpunkte sieht jede Rolle.
  const placeable = !!pinned?.canPlace;
  // `P` behandelt die Bühne selbst (auf ihr ruhen die Kürzel der Seite); die Hilfe führt es trotzdem auf.
  useShortcuts(
    placeable ? [{ key: "p", description: "viewer.image.pins.shortcut", stage: true }] : [],
  );
  const gestures = useImageGestures(imageView, pinned && pointTool.tool);
  const { view, frame, isFit, canPan } = imageView;
  const scale = view?.scale ?? 1;
  const placement = view && image ? { canvas: image, view } : undefined;
  const visible = view && image && frame ? visibleRect(view, image, frame) : undefined;
  const clips = splitClips(split, visible, frame?.width);
  const position = view && `translate(${Math.round(view.x)}px, ${Math.round(view.y)}px)`;

  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  const percent = new Intl.NumberFormat(i18n.resolvedLanguage, { style: "percent" });
  // Bei zwei Bildern nennt jede Meldung, welches gemeint ist.
  const notes = (overlay ? [source, overlay] : [source]).flatMap((one, index) => {
    const keys = noteKeys(index === 0 ? base : top);
    const say = (key: string) =>
      overlay ? t("viewer.image.named", { name: one.alt, text: t(key) }) : t(key);
    return [
      keys.message && { src: one.src, role: "alert" as const, text: say(keys.message) },
      keys.status && { src: one.src, role: "status" as const, text: say(keys.status) },
    ].filter((note) => !!note);
  });

  return (
    <section
      aria-label={t(overlay ? "viewer.image.compareLabel" : "viewer.image.label")}
      className="grid gap-2"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm empty:hidden">
        {!compact && (
          <>
            <div className="flex items-center gap-1">
              <ToolButton
                label={t("viewer.image.zoomOut")}
                hint="-"
                atLimit={isFit}
                onClick={() => imageView.zoomBy(1 / ZOOM_STEP)}
              >
                <MinusIcon />
              </ToolButton>
              <span className="min-w-12 text-center tabular-nums">{percent.format(scale)}</span>
              <ToolButton
                label={t("viewer.image.zoomIn")}
                hint="+"
                atLimit={scale >= MAX_SCALE}
                onClick={() => imageView.zoomBy(ZOOM_STEP)}
              >
                <PlusIcon />
              </ToolButton>
              <ToolButton
                label={t("viewer.image.fit")}
                hint="0"
                pressed={isFit}
                onClick={imageView.fit}
              >
                <MaximizeIcon />
              </ToolButton>
              <ToolButton
                label={t("viewer.image.actual")}
                hint="1"
                pressed={isActualSize(scale)}
                // Ein eingepasstes Vektorbild ist schon größer als 1:1, und kleiner als eingepasst wird nicht gezoomt.
                atLimit={isFit && scale > 1}
                onClick={imageView.actual}
              >
                <ScalingIcon />
              </ToolButton>
            </div>
            <ToolButton
              label={t("viewer.image.darkChecker")}
              pressed={dark}
              onClick={() => setDark((on) => !on)}
            >
              <ContrastIcon />
            </ToolButton>
          </>
        )}
        {pinned && !compact && (
          <>
            {placeable && (
              <ToolButton
                label={t("viewer.image.pins.place")}
                hint="P"
                pressed={pointTool.active}
                atLimit={!pointTool.ready}
                // `detail` ist 0, wenn die Tastatur den Knopf auslöste: Dann zeigt sich auch das Fadenkreuz.
                onClick={(event) => pointTool.toggle(event.detail === 0)}
              >
                <CrosshairIcon />
              </ToolButton>
            )}
            {pinned.ghosts.length > 0 && (
              <ToolButton
                label={t("viewer.image.pins.ghosts")}
                pressed={showGhosts}
                onClick={() => setShowGhosts((on) => !on)}
              >
                <GhostIcon />
              </ToolButton>
            )}
          </>
        )}
        {/* Mit zwei Bildern gibt es nicht „das“ Maß; die Unterschiede stehen in der Tabelle der Metadaten. */}
        {!compact && image && !overlay && !base.sizeGuessed && (
          <span className="ml-auto text-muted-foreground tabular-nums">
            {number.format(Math.round(image.width))} × {number.format(Math.round(image.height))} px
          </span>
        )}
      </div>

      {/* Der Hinweis zum Werkzeug steht über dem Bild: Unter einer hohen Bühne läge er außerhalb des Bildschirms. */}
      {pinned && (
        <PinStatus tool={pointTool} view={view} canvas={image} locale={i18n.resolvedLanguage} />
      )}

      {/* Der Rahmen nimmt Tasten, Rad und Ziehen an. Passt das Bild hinein, bleibt das senkrechte Wischen auf dem Handy beim Scrollen der Seite. */}
      <div
        ref={imageView.stage}
        role="application"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: eigenes Bedienelement; es muss den Fokus bekommen, um Tasten anzunehmen
        tabIndex={0}
        aria-label={
          overlay
            ? t("viewer.image.compareStage", { a: source.alt, b: overlay.alt })
            : t("viewer.image.stage", { name: source.alt })
        }
        aria-keyshortcuts={`+ - 0 1 ${placeable ? "P " : ""}ArrowLeft ArrowRight ArrowUp ArrowDown`}
        data-checker={dark ? "dark" : "light"}
        className={cn(
          stageClassName ?? STAGE_SIZE,
          hug &&
            "max-lg:aspect-(--stage-ratio) max-lg:h-auto max-lg:max-h-[min(70dvh,48rem)] max-lg:min-h-40",
          // `clip` statt `hidden`: Der Rahmen ist dann kein Bereich, den ein fokussierter Marker am Rand verschieben könnte.
          "relative select-none overflow-clip rounded-xl border bg-muted/40 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          pointTool.active
            ? "cursor-crosshair"
            : canPan && (gestures.dragging ? "cursor-grabbing" : "cursor-grab"),
        )}
        style={{
          // Eingepasst bleibt das senkrechte Wischen bei der Seite; in einer Karte (`compact`) auch das waagerechte: Es gehört der Reihe der Karten.
          touchAction: canPan ? "none" : compact ? "pan-x pan-y" : "pan-y",
          ["--stage-ratio" as string]: hug ? `${image.width} / ${image.height}` : undefined,
        }}
        {...gestures.props}
      >
        {/* Das Schachbrett liegt nur unter dem Bild, in Bildschirmgröße (nicht mitskaliert). */}
        {view && image && (base.visible || top.visible) && (
          <div
            data-slot="checkerboard"
            aria-hidden
            className="checkerboard absolute top-0 left-0"
            style={{
              width: image.width * view.scale,
              height: image.height * view.scale,
              transform: position,
              ["--checker" as string]: `${CHECKER}px`,
            }}
          />
        )}
        {/* Mit zwei Bildern zeigt jedes nur seine Seite der Trennlinie: Durchsichtiges im oberen lässt das untere nicht durchscheinen. */}
        <ImageLayer
          source={source}
          layer={base}
          placement={placement}
          contain={!!overlay}
          clip={overlay && clips.before}
        />
        {overlay && (
          <ImageLayer
            source={overlay}
            layer={top}
            placement={placement}
            contain
            clip={clips.after}
          />
        )}
        {pinned && view && image && frame && (
          <PinLayer
            pins={pinned}
            view={view}
            canvas={image}
            frame={frame}
            tool={pointTool}
            showGhosts={showGhosts}
          />
        )}
        {typeof children === "function" ? children(visible) : children}
      </div>
      {notes.map((note) => (
        <p
          key={`${note.role}-${note.src}`}
          role={note.role}
          className={
            note.role === "alert" ? "text-destructive text-sm" : "text-muted-foreground text-sm"
          }
        >
          {note.text}
        </p>
      ))}
    </section>
  );
}

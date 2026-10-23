import { type ModelOrientation, modelOrientationOf } from "@kiste/core/model-orientation";
import { cn } from "cn";
import {
  Axis3dIcon,
  BoxIcon,
  CrosshairIcon,
  Grid3x3Icon,
  Rotate3dIcon,
  RotateCcwIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { OrientationForm, useOrientationEdit } from "@/components/asset-detail/model-orientation";
import {
  ModelPinLayer,
  ModelPinStatus,
  useModelPointTool,
  useRestoreView,
} from "@/components/asset-detail/model-pins";
import { ModelScene } from "@/components/asset-detail/model-scene";
import { useModelShare } from "@/components/asset-detail/model-share";
import { useModel } from "@/components/asset-detail/use-model";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { MODEL_STAGE_SIZE, ToolButton } from "@/components/asset-detail/viewer-ui";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { usePins } from "@/components/pins/pins-provider";
import { useShortcuts } from "@/components/shortcuts";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";
import { type LoadProgress, orientModel } from "@/lib/load-model";
import type { ModelSource } from "@/lib/model-source";
import {
  applyViewKey,
  type KeyControls,
  LIGHT_PRESETS,
  type LightPreset,
  type ModelStage,
  VIEW_KEYS,
} from "@/lib/model-view";
import { formatSize, mainFile, modelStats } from "@/lib/version-info";

export type ModelDisplayProps = ViewerProps & {
  source: ModelSource;
  /** Klein und mit laufendem Turntable, für die Vorschau der Bibliothek (Quick Look); die Detailseite zeigt ihn groß. */
  compact?: boolean;
};

/**
 * 3D-Viewer (F-31), Einstieg des eigenen Chunks mit three.js; `viewers/model-viewer` lädt ihn erst, wenn es ein Modell zu
 * zeigen gibt. Ein laufendes Laden (bei einem großen OBJ dauert es) lässt sich abbrechen: Dann steht die Dateiinfo mit
 * einem Hinweis da, und „Doch laden“ beginnt neu.
 */
export default function ModelDisplay(props: ModelDisplayProps) {
  const { t } = useTranslation();
  const [cancelled, setCancelled] = useState(false);
  const [attempt, setAttempt] = useState(0);
  if (cancelled) {
    return (
      <div className="grid justify-items-start gap-2">
        <p role="status" className="text-muted-foreground text-sm">
          {t("viewer.model.cancelled")}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setCancelled(false);
            setAttempt(attempt + 1);
          }}
        >
          {t("viewer.model.loadAnyway")}
        </Button>
        <FileInfoViewer asset={props.asset} version={props.version} failed />
      </div>
    );
  }
  return <ModelView key={attempt} {...props} onCancel={() => setCancelled(true)} />;
}

/** Was die Ansicht beim Laden meldet: Fortschritt in Bytes, danach das Aufbereiten, ohne Angaben nur „wird geladen“. */
function loadingText(
  t: ReturnType<typeof useTranslation>["t"],
  progress: LoadProgress | undefined,
  locale: string | undefined,
) {
  if (!progress) return t("viewer.model.loading");
  const { loaded, total } = progress;
  if (total > 0 && loaded >= total) return t("viewer.model.preparing");
  if (total > 0) {
    return t("viewer.model.progress", {
      loaded: formatBytes(loaded, locale),
      total: formatBytes(total, locale),
      percent: Math.floor((loaded / total) * 100),
    });
  }
  return t("viewer.model.progressUnknown", { loaded: formatBytes(loaded, locale) });
}

/**
 * Werkzeugleiste mit Kamera, Turntable, Drahtgitter, Kollisions- und Hilfsformen (nur, wenn das Modell welche hat), Licht
 * und bei OBJ/STL „Ausrichtung und Einheit“, darunter die Szene. Mit den verorteten Kommentaren der Seite (F-53, `usePins`)
 * trägt die Szene Marker, und ein Punkt lässt sich am Modell setzen. Steht die Ansicht neben anderen (Finale,
 * `useModelShare`), gehören Kamera, Turntable, Drahtgitter und Licht allen und werden außerhalb gesteuert: Dann gibt es hier
 * nur die Bühne. Ein OBJ/STL steht nach `metadata.model` (Oben-Achse, Einheit; ohne Angabe Y oben, Meter, mit Hinweis);
 * eine im Formular ausprobierte Angabe gilt sofort für Modell, Kamera, Gitter und Maße.
 */
function ModelView({
  asset,
  version,
  source,
  compact = false,
  onCancel,
}: ModelDisplayProps & { onCancel: () => void }) {
  const { t, i18n } = useTranslation();
  const { model: loaded, progress } = useModel(source);
  // Ausrichtung und Einheit (nur OBJ/STL): gespeichert in `metadata.model`, beim Nachtragen der Entwurf des Formulars.
  const orientationEdit = useOrientationEdit();
  const stored = modelOrientationOf(version.metadata);
  const [draft, setDraft] = useState<Required<ModelOrientation>>();
  const [notice, setNotice] = useState("");
  const up = draft?.up ?? stored.up;
  const unit = draft?.unit ?? stored.unit;
  const mesh = source.format !== undefined;
  const model = useMemo(
    () => (loaded && mesh ? orientModel(loaded, { up, unit }) : loaded),
    [loaded, mesh, up, unit],
  );
  // Bis das erste Bild steht, gilt die Ansicht als beschäftigt (auch für Screenreader und Tests).
  const [drawn, setDrawn] = useState(false);
  const controls = useRef<KeyControls | null>(null);
  const share = useModelShare();
  const token = useId();
  const [ownTurntable, setTurntable] = useState(compact);
  // Verortete Kommentare: Die Szene bietet ihre Bühne an (Strahl, Projektion, Kamerafahrt), die Ebene der Marker hängt
  // ihre Aktualisierung ein, die die Szene nach jedem Bild ruft.
  const pins = usePins();
  const stage = useRef<ModelStage | null>(null);
  const frame = useRef<(() => void) | null>(null);
  const onFrame = useCallback(() => frame.current?.(), []);
  const stageElement = useRef<HTMLDivElement>(null);
  const point = useModelPointTool(pins, stage, stageElement, drawn, source.preview);
  useImperativeHandle(share?.toolRef, () => point);
  // Beim Setzen eines Punkts (und mit einem gewählten oder noch nicht abgeschickten) ruht der Turntable aller Ansichten.
  const link = share?.link;
  useEffect(() => {
    if (!link) return;
    link.hold(token, point.still);
    return () => link.hold(token, false);
  }, [link, token, point.still]);
  useRestoreView(pins, stage, source.preview);
  // `P` behandelt die Bühne selbst (auf ihr ruhen die Kürzel der Seite); die Hilfe führt es trotzdem auf.
  // Punkte setzen darf, wer kommentieren darf (`canPlace`); die Marker sieht jede Rolle.
  const placeable = !!pins?.canPlace;
  useShortcuts(
    placeable ? [{ key: "p", description: "viewer.model.pins.shortcut", stage: true }] : [],
  );
  const [ownWireframe, setWireframe] = useState(false);
  // Kollisions- und Hilfsformen (`LoadedModel.hidden`) einblenden; nur für diese Ansicht, nicht gespeichert.
  const [hiddenShown, setHiddenShown] = useState(false);
  const hasHidden = !!model && model.hidden.roots.length > 0;
  const [ownLighting, setLighting] = useState<LightPreset>("studio");
  const turntable = share ? share.turntable : ownTurntable;
  const wireframe = share ? share.wireframe : ownWireframe;
  const lighting = share ? share.lighting : ownLighting;
  // Der Browser hat den WebGL-Kontext entzogen; mit einem neuen Zähler beginnt die Szene (und ihr Kontext) neu.
  const [contextLost, setContextLost] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const onContext = useCallback(
    (state: "lost" | "restored") => setContextLost(state === "lost"),
    [],
  );
  // Kennzahlen aus den Metadaten: aus der Hauptdatei oder, bei einer `.blend`, aus der Vorschau (`fromPreview`); bei OBJ/STL
  // in Metern nach der gezeigten Ausrichtung und Einheit.
  const { triangles, size, fromPreview } = modelStats(version, mesh ? { up, unit } : undefined);
  const locale = i18n.resolvedLanguage;
  const main = mainFile(version);

  return (
    <section aria-label={t("viewer.model.label")} className="grid gap-2">
      {!share && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <div className="flex items-center gap-1">
            <ToolButton
              label={t("viewer.model.reset")}
              hint="0"
              onClick={() => controls.current?.reset()}
            >
              <RotateCcwIcon />
            </ToolButton>
            <ToolButton
              label={t("viewer.model.turntable")}
              pressed={turntable}
              onClick={() => setTurntable((on) => !on)}
            >
              <Rotate3dIcon />
            </ToolButton>
            <ToolButton
              label={t("viewer.model.wireframe")}
              pressed={wireframe}
              onClick={() => setWireframe((on) => !on)}
            >
              <Grid3x3Icon />
            </ToolButton>
            {hasHidden && (
              <ToolButton
                label={t("viewer.model.showHidden")}
                pressed={hiddenShown}
                onClick={() => setHiddenShown((on) => !on)}
              >
                <BoxIcon />
              </ToolButton>
            )}
            {mesh && orientationEdit && (
              <ToolButton
                label={t("viewer.model.orientation.edit")}
                pressed={!!draft}
                onClick={() => {
                  setNotice("");
                  setDraft(draft ? undefined : { up: stored.up, unit: stored.unit });
                }}
              >
                <Axis3dIcon />
              </ToolButton>
            )}
            {placeable && (
              <ToolButton
                label={t("viewer.model.pins.place")}
                hint="P"
                pressed={point.active}
                atLimit={!point.ready}
                // `detail` ist 0, wenn die Tastatur den Knopf auslöste: Dann zeigt sich auch das Fadenkreuz.
                onClick={(event) => point.toggle(event.detail === 0)}
              >
                <CrosshairIcon />
              </ToolButton>
            )}
          </div>
          <fieldset className="flex items-center gap-1">
            <legend className="sr-only">{t("viewer.model.lighting")}</legend>
            {LIGHT_PRESETS.map((preset) => (
              <ToolButton
                key={preset}
                size="sm"
                label={t(`viewer.model.light.${preset}`)}
                pressed={lighting === preset}
                onClick={() => setLighting(preset)}
              >
                {t(`viewer.model.light.${preset}`)}
              </ToolButton>
            ))}
          </fieldset>
          {(triangles !== undefined || size) && (
            <span className="ml-auto flex flex-wrap gap-x-3 text-muted-foreground tabular-nums">
              {triangles !== undefined && (
                <span>
                  {t("viewer.model.triangles", {
                    count: triangles,
                    value: new Intl.NumberFormat(locale).format(triangles),
                  })}
                </span>
              )}
              {size && (
                <span title={t("assetDetail.metadata.fact.boundingBox")}>
                  {formatSize(size, locale)}
                </span>
              )}
              {fromPreview && (
                // Die Werte beschreiben die Vorschau, nicht die Hauptdatei: Der Hinweis steht neben ihnen, nicht nur im Tooltip.
                <span
                  className="text-xs"
                  title={t("viewer.model.fromPreviewHint", { file: main?.path })}
                >
                  {t("viewer.model.fromPreview")}
                </span>
              )}
            </span>
          )}
        </div>
      )}

      {/* Der Hinweis zum Werkzeug steht über der Bühne: Unter einer hohen läge er außerhalb des Bildschirms. */}
      {pins && <ModelPinStatus tool={point} />}

      {/* Ziehen dreht, Rad und zwei Finger zoomen, rechte Maustaste verschiebt; mit Fokus gehen die Tasten. Ein Finger dreht
          in alle Richtungen (die Steuerung sperrt das Scrollen auf der Bühne); gescrollt wird neben ihr, darum ist sie auf
          dem Handy niedriger (`MODEL_STAGE_SIZE`). */}
      <div
        ref={stageElement}
        role="application"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: eigenes Bedienelement; es muss den Fokus bekommen, um Tasten anzunehmen
        tabIndex={0}
        aria-label={t("viewer.model.stage", { name: share?.name ?? asset.name })}
        aria-keyshortcuts={placeable ? `${VIEW_KEYS} P` : VIEW_KEYS}
        aria-busy={!drawn}
        className={cn(
          share?.stageClassName ?? (compact ? "h-64" : MODEL_STAGE_SIZE),
          "relative select-none overflow-hidden rounded-xl border bg-muted/40 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          point.active && "cursor-crosshair",
        )}
        {...(pins && point.props)}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          if (point.onKey(event)) {
            event.preventDefault();
            return;
          }
          if (controls.current && applyViewKey(event.key, controls.current)) {
            // Die Tasten bewegen die Kamera aller Ansichten: Diese führt sie.
            link?.activate(token);
            event.preventDefault();
          }
        }}
      >
        {model && (
          <ModelScene
            key={attempt}
            model={model}
            wireframe={wireframe}
            hiddenShown={hasHidden && hiddenShown}
            turntable={turntable && !point.still}
            lighting={lighting}
            controls={controls}
            stage={stage}
            coupling={link && { link, token }}
            onFrame={onFrame}
            onDrawn={() => setDrawn(true)}
            onContext={onContext}
          />
        )}
        {pins && model && (
          <ModelPinLayer
            pins={pins}
            stage={stage}
            frame={frame}
            preview={source.preview}
            tool={point}
          />
        )}
      </div>
      {mesh && !share && !stored.given && !draft && (
        <p className="text-muted-foreground text-xs">{t("viewer.model.orientation.assumed")}</p>
      )}
      {draft && (
        <OrientationForm
          draft={draft}
          onDraft={setDraft}
          onCancel={() => setDraft(undefined)}
          onDone={() => {
            setDraft(undefined);
            setNotice(t("viewer.model.orientation.saved"));
          }}
        />
      )}
      {notice && (
        <p role="status" className="text-muted-foreground text-sm">
          {notice}
        </p>
      )}
      {source.preview && main && (
        <p className="text-muted-foreground text-xs">
          {t("viewer.model.preview", { file: main.path })}
        </p>
      )}
      {contextLost && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 text-destructive text-sm"
        >
          <p>{t("viewer.model.contextLost")}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setContextLost(false);
              setDrawn(false);
              setAttempt(attempt + 1);
            }}
          >
            {t("viewer.model.rebuild")}
          </Button>
        </div>
      )}
      {!drawn && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p role="status" className="text-muted-foreground text-sm tabular-nums">
            {model ? t("viewer.model.loading") : loadingText(t, progress, locale)}
          </p>
          {!model && !share && (
            <Button variant="outline" size="sm" onClick={onCancel}>
              {t("viewer.model.cancel")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

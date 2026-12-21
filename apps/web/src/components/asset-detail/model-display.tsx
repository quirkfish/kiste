import { type ModelOrientation, modelOrientationOf } from "@kiste/core/model-orientation";
import {
  Axis3dIcon,
  BoxIcon,
  CrosshairIcon,
  Grid3x3Icon,
  PauseIcon,
  PlayIcon,
  RepeatIcon,
  Rotate3dIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useForeignSource } from "@/components/asset-detail/asset-source-context";
import { OrientationForm, useOrientationEdit } from "@/components/asset-detail/model-orientation";
import {
  ModelPinLayer,
  ModelPinStatus,
  useModelPointTool,
  useRestoreView,
} from "@/components/asset-detail/model-pins";
import { ModelScene } from "@/components/asset-detail/model-scene";
import { useModel } from "@/components/asset-detail/use-model";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { ViewerThumbnail } from "@/components/asset-detail/viewer-thumbnail";
import { MODEL_STAGE_SIZE, ToolButton } from "@/components/asset-detail/viewer-ui";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { usePins } from "@/components/pins/pins-provider";
import { useShortcuts } from "@/components/shortcuts";
import { Button } from "@/components/ui/button";
import { Stage } from "@/components/ui/stage";
import { stageName } from "@/lib/candidates";
import { formatBytes } from "@/lib/format";
import { type LoadProgress, orientModel } from "@/lib/load-model";
import { type AnimationState, clipLabels } from "@/lib/model-animation";
import type { ModelSource } from "@/lib/model-source";
import {
  applyViewKey,
  type KeyControls,
  LIGHT_PRESETS,
  type LightPreset,
  type ModelStage,
  VIEW_KEYS,
} from "@/lib/model-view";
import { prefersReducedMotion } from "@/lib/sprite-sheet";
import { cn } from "@/lib/utils";
import { formatSize, mainFile, modelStats } from "@/lib/version-info";

export type ModelDisplayProps = ViewerProps & {
  source: ModelSource;
  /** Small with a running turntable, for the library preview (Quick Look); the detail page shows it large. */
  compact?: boolean;
};

/**
 * 3D viewer (F-31), entry point of its own chunk with three.js; `viewers/model-viewer` loads it only when there is a
 * model to show. A running load (a large OBJ takes a while) can be cancelled: then the file info is shown with a hint,
 * and "Load anyway" starts over.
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

/** What the view reports while loading: progress in bytes, then processing, without details just "loading". */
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
 * Toolbar with camera, turntable, wireframe, collision and helper shapes (only if the model has any), lighting and, for
 * OBJ/STL, "Orientation and unit", with the scene below. With the page's anchored comments (F-53, `usePins`) the scene
 * carries markers, and a pin can be placed on the model. An OBJ/STL is oriented by `metadata.model` (up axis, unit;
 * default Y up, metres, with a hint); a value tried out in the form applies immediately to model, camera, grid and
 * dimensions.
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
  // Orientation and unit (OBJ/STL only): stored in `metadata.model`; while being filled in, the form's draft.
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
  // Until the first frame is drawn, the view counts as busy (also for screen readers and tests).
  const [drawn, setDrawn] = useState(false);
  const controls = useRef<KeyControls | null>(null);
  const [turntable, setTurntable] = useState(compact);
  // Anchored comments: the scene offers its stage (ray, projection, camera move), the marker layer hooks in its update,
  // which the scene calls after every frame.
  const pins = usePins();
  const stage = useRef<ModelStage | null>(null);
  const frame = useRef<(() => void) | null>(null);
  const onFrame = useCallback(() => frame.current?.(), []);
  const stageElement = useRef<HTMLDivElement>(null);
  const point = useModelPointTool(pins, stage, stageElement, drawn, source.preview);
  useRestoreView(pins, stage, source.preview);
  // The stage handles `P` itself (the page's shortcuts are disabled on it); the help still lists it.
  // Whoever may comment may place pins (`canPlace`); every role sees the markers.
  const placeable = !!pins?.canPlace;
  useShortcuts(
    placeable ? [{ key: "p", description: "viewer.model.pins.shortcut", stage: true }] : [],
  );
  const [wireframe, setWireframe] = useState(false);
  // Show collision and helper shapes (`LoadedModel.hidden`); only for this view, not saved.
  const [hiddenShown, setHiddenShown] = useState(false);
  const hasHidden = !!model && model.hidden.roots.length > 0;
  const [lighting, setLighting] = useState<LightPreset>("studio");
  // Animation clips of a glTF: none plays until the person picks one (the static pose is what points and measurements
  // refer to); with reduced motion a picked clip waits for "Play".
  const clips = model?.animations ?? [];
  const [picked, setPicked] = useState<AnimationState & { of: unknown }>();
  // A pick belongs to its model: another version starts in the static pose again.
  const animation =
    picked && picked.of === model && picked.clip < clips.length ? picked : undefined;
  const pause = useCallback(() => setPicked((a) => a && { ...a, playing: false }), []);
  // Placing a point pauses the clip: the point sits on the pose that is shown.
  useEffect(() => {
    if (point.active) pause();
  }, [point.active, pause]);
  // The browser revoked the WebGL context; a new counter restarts the scene (and its context).
  const [contextLost, setContextLost] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const onContext = useCallback(
    (state: "lost" | "restored") => setContextLost(state === "lost"),
    [],
  );
  // Figures from the metadata: from the main file or, for a `.blend`, from the preview (`fromPreview`); for OBJ/STL in
  // metres according to the shown orientation and unit.
  const { triangles, size, fromPreview } = modelStats(version, mesh ? { up, unit } : undefined);
  const locale = i18n.resolvedLanguage;
  const main = mainFile(version);
  // Thumbnails from the viewer (ADR 0034): only on a full page of a signed-in person, never in Quick Look or for guests.
  const foreign = useForeignSource();
  const thumbnails =
    !compact && !foreign && asset.id && asset.projectSlug
      ? { assetId: asset.id, project: asset.projectSlug }
      : undefined;

  return (
    <section aria-label={t("viewer.model.label")} className="grid gap-2">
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
          {thumbnails && (
            <ViewerThumbnail
              assetId={thumbnails.assetId}
              project={thumbnails.project}
              version={version.number}
              stage={stage}
              drawn={drawn}
              onNotice={setNotice}
            />
          )}
          {placeable && (
            <ToolButton
              label={t("viewer.model.pins.place")}
              hint="P"
              pressed={point.active}
              atLimit={!point.ready}
              // `detail` is 0 when the keyboard triggered the button: then the crosshair shows too.
              onClick={(event) => point.toggle(event.detail === 0)}
            >
              <CrosshairIcon />
            </ToolButton>
          )}
        </div>
        {clips.length > 0 && (
          <fieldset className="flex items-center gap-1">
            <legend className="sr-only">{t("viewer.model.animation.label")}</legend>
            <select
              aria-label={t("viewer.model.animation.clip")}
              value={animation?.clip ?? -1}
              onChange={(event) => {
                const clip = Number(event.target.value);
                setPicked(
                  clip < 0
                    ? undefined
                    : {
                        clip,
                        playing: !prefersReducedMotion(),
                        loop: animation?.loop ?? true,
                        of: model,
                      },
                );
              }}
              className="h-8 max-w-48 min-w-0 cursor-pointer rounded-field border border-input bg-card px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring max-lg:min-h-11"
            >
              <option value={-1}>{t("viewer.model.animation.static")}</option>
              {clipLabels(
                clips.map((c) => c.name),
                (n) => t("viewer.model.animation.unnamed", { n }),
              ).map((label, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: clips have no ID; the index is their identity here.
                <option key={i} value={i}>
                  {label}
                </option>
              ))}
            </select>
            <ToolButton
              label={t(
                animation?.playing ? "viewer.model.animation.pause" : "viewer.model.animation.play",
              )}
              atLimit={!animation}
              onClick={() => setPicked((a) => a && { ...a, playing: !a.playing })}
            >
              {animation?.playing ? <PauseIcon /> : <PlayIcon />}
            </ToolButton>
            <ToolButton
              label={t("viewer.model.animation.loop")}
              pressed={animation?.loop ?? true}
              atLimit={!animation}
              onClick={() => setPicked((a) => a && { ...a, loop: !a.loop })}
            >
              <RepeatIcon />
            </ToolButton>
          </fieldset>
        )}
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
              // The values describe the preview, not the main file: the hint sits next to them, not only in the tooltip.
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

      {/* The tool hint sits above the stage: below a tall one it would be off screen. */}
      {pins && <ModelPinStatus tool={point} />}

      {/* Dragging rotates, wheel and two fingers zoom, right mouse button pans; with focus the keys work. One finger
          rotates in all directions (the controls block scrolling on the stage); scrolling happens next to it, which is
          why it is lower on phones (`MODEL_STAGE_SIZE`). */}
      <Stage
        ref={stageElement}
        role="application"
        tabIndex={0}
        aria-label={t("viewer.model.stage", { name: stageName(t, asset, version) })}
        aria-keyshortcuts={placeable ? `${VIEW_KEYS} P` : VIEW_KEYS}
        aria-busy={!drawn}
        className={cn(
          compact ? "h-64" : MODEL_STAGE_SIZE,
          "select-none",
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
            animation={animation}
            onAnimationEnd={pause}
            lighting={lighting}
            controls={controls}
            stage={stage}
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
      </Stage>
      {mesh && !stored.given && !draft && (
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
          {!model && (
            <Button variant="outline" size="sm" onClick={onCancel}>
              {t("viewer.model.cancel")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

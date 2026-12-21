import type { Asset, Version } from "@quirkfish/kiste-api";
import {
  Component,
  type ComponentType,
  type LazyExoticComponent,
  lazy,
  type ReactNode,
  Suspense,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { MODEL_STAGE_SIZE, STAGE_SIZE, StageSkeleton } from "@/components/asset-detail/viewer-ui";
// Static instead of `lazy`: the fallback must appear even when a chunk fails to load.
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { SourceFile } from "@/lib/asset-source";
import { isAudio } from "@/lib/audio";
import { isChunkError } from "@/lib/errors";
import { isModel } from "@/lib/model-source";
import { isText } from "@/lib/text-source";
import { viewableImage } from "@/lib/version-info";
import { isVideo } from "@/lib/video";

/**
 * The asset, as far as the viewers read it. `id` is only needed by the session source (without `AssetSourceProvider`);
 * the guest page knows no IDs. `projectSlug` decides whether the 3D viewer may attach thumbnails (ADR 0034). `Asset`
 * and `SearchHit` fit.
 */
export type ViewerAsset = Pick<Asset, "name" | "type"> & {
  id?: string;
  projectSlug?: string;
  /** A candidate set names the candidate on the stage (`stageName`). */
  kind?: Asset["kind"];
};

/**
 * The version, as far as the viewers read it: number, metadata (image size, metrics) and files, these without a
 * mandatory `sha256`. `id` only serves as `key` in `Viewer`; `Version` and `Candidate` fit.
 */
export type ViewerVersion = Pick<Version, "number" | "metadata"> & {
  files: SourceFile[];
  id?: string;
};

/**
 * What every viewer receives: the asset and the displayed version. URLs and further data, such as the renditions, it
 * gets from the source (`useAssetSource(asset, version)`, then `useQuery(source.renditions())`); with the session
 * source the cache shares the query with the file list.
 */
export type ViewerProps = { asset: ViewerAsset; version: ViewerVersion };

type ViewerEntry = {
  matches: (props: ViewerProps) => boolean;
  load: () => Promise<{ default: ComponentType<ViewerProps> }>;
  /** Size of the viewer's stage; its placeholder (`StageSkeleton`) already has this size while loading. Without: the shell's reading area. */
  stage?: string;
};

/**
 * The viewers in the order they are checked; the first match shows the version. A new viewer needs a component under
 * `viewers/` (as default export) and an entry here. Anything without a match gets the file info with download
 * (F-33).
 */
const VIEWERS: ViewerEntry[] = [
  {
    // By the main file's type, not the asset type: the browser must be able to display the file.
    matches: ({ version }) => viewableImage(version) !== undefined,
    load: () => import("./viewers/image-viewer"),
    stage: STAGE_SIZE,
  },
  {
    // glTF directly; other model formats via the `preview-glb` preview, which the viewer looks up first.
    matches: ({ asset, version }) => isModel(asset, version),
    load: () => import("./viewers/model-viewer"),
    stage: MODEL_STAGE_SIZE,
  },
  {
    // Text files of any kind; whatever turns out to be binary while loading falls back to the file info in the viewer.
    matches: ({ asset, version }) => isText(asset, version),
    load: () => import("./viewers/text-viewer"),
  },
  {
    // Video by MIME type; whatever the browser cannot play falls back to the file info in the viewer.
    matches: ({ asset, version }) => isVideo(asset, version),
    load: () => import("./viewers/video-viewer"),
    stage: STAGE_SIZE,
  },
  {
    // Audio by MIME type or extension; whatever the browser cannot play falls back to the file info in the viewer.
    matches: ({ asset, version }) => isAudio(asset, version),
    load: () => import("./viewers/audio-viewer"),
    // The player card is as tall as its content (name, waveform, player, buttons): about 20 rem.
    stage: "h-80",
  },
];

/** The loaded (or loading) viewer components; `lazy` also remembers a failure, hence `retryViewer`. */
const lazyViewers = new Map<ViewerEntry, LazyExoticComponent<ComponentType<ViewerProps>>>();

/** The viewer that matches this version (asset type, main file, …). */
export function pickViewer(props: ViewerProps): ComponentType<ViewerProps> {
  const entry = VIEWERS.find((viewer) => viewer.matches(props));
  if (!entry) return FileInfoViewer;
  let component = lazyViewers.get(entry);
  if (!component) {
    component = lazy(entry.load);
    lazyViewers.set(entry, component);
  }
  return component;
}

/** What shows until the viewer has loaded: the stage at its later size, a light placeholder for text. */
function placeholderOf(props: ViewerProps) {
  const stage = VIEWERS.find((viewer) => viewer.matches(props))?.stage;
  return stage ? <StageSkeleton size={stage} /> : <Skeleton className="aspect-video w-full" />;
}

/** Forgets the (failed) load attempt of the viewer for this version: the next `pickViewer` loads the chunk again. */
function retryViewer(props: ViewerProps) {
  const entry = VIEWERS.find((viewer) => viewer.matches(props));
  if (entry) lazyViewers.delete(entry);
}

/**
 * Notice above the file info when the viewer failed. If only its chunk could not be loaded, with "Try again" and "Reload
 * page": browsers may keep a failed module import in their module map, so a new `import()` in the same page can fail
 * again without asking the server; only a reload starts with an empty map (and the current deployment's chunks).
 */
function ViewerFailed({ onRetry, ...props }: ViewerProps & { onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="grid justify-items-start gap-2">
      <p role="alert" className="text-destructive text-sm">
        {t("viewer.failed")}
      </p>
      {onRetry && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={onRetry}>
            {t("common.retry")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
            {t("routerError.reload")}
          </Button>
        </div>
      )}
      <FileInfoViewer {...props} failed />
    </div>
  );
}

/**
 * Catches a viewer that does not load (chunk missing, network down) or throws during render, and shows the file info
 * with download instead: the detail page with versions, metadata and files stays usable. A boundary does not catch
 * errors in event handlers; the viewer handles those itself.
 */
class ViewerBoundary extends Component<
  ViewerProps & { children: ReactNode; onRetry: () => void },
  { error?: Error }
> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { asset, version, onRetry } = this.props;
    // A render error would be the same on the next try; only a chunk that did not arrive may still arrive.
    return (
      <ViewerFailed
        asset={asset}
        version={version}
        onRetry={isChunkError(error) ? onRetry : undefined}
      />
    );
  }
}

/** Viewer area of the detail page; each viewer is only loaded when needed. */
export function Viewer(props: ViewerProps) {
  // Each new attempt starts with a new boundary and a new attempt to load the chunk.
  const [attempt, setAttempt] = useState(0);
  const Picked = pickViewer(props);
  return (
    // On a version switch the viewer starts over instead of keeping state or errors of the previous version. The ID
    // instead of the number where available: two assets often have the same version number.
    <ViewerBoundary
      key={`${props.version.id ?? props.version.number}/${attempt}`}
      {...props}
      onRetry={() => {
        retryViewer(props);
        setAttempt(attempt + 1);
      }}
    >
      <Suspense fallback={placeholderOf(props)}>
        <Picked {...props} />
      </Suspense>
    </ViewerBoundary>
  );
}

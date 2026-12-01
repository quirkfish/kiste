import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import { useAssetSource } from "@/components/asset-detail/asset-source-context";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { MODEL_STAGE_SIZE, StageSkeleton } from "@/components/asset-detail/viewer-ui";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { ErrorState } from "@/components/states";
import { hardError } from "@/lib/errors";
import { directFormat, modelSource } from "@/lib/model-source";

// three.js sits behind this import only: without a model to show (e.g. `.blend` without a preview) it is never loaded.
const ModelDisplay = lazy(() => import("@/components/asset-detail/model-display"));

const placeholder = (stage: string) => <StageSkeleton size={stage} />;

/**
 * 3D viewer of the detail page (F-31): a glTF, OBJ or STL main file directly, otherwise the supplied `preview-glb`
 * preview (F-82), without it the file info. The renditions are only needed when the main file is none of these. If
 * their query fails, the error message with "Try again" is shown: otherwise it would look as if there were no
 * preview.
 */
export default function ModelViewer({
  asset,
  version,
  compact,
}: ViewerProps & { compact?: boolean }) {
  // The shape of the stage, so nothing jumps while loading: that of the page or of the preview.
  const stage = compact ? "h-64" : MODEL_STAGE_SIZE;
  const direct = directFormat(version) !== undefined;
  const assetSource = useAssetSource(asset, version);
  const renditions = useQuery({ ...assetSource.renditions(), enabled: !direct });
  if (!direct && renditions.isPending) return placeholder(stage);
  if (hardError(renditions)) {
    return <ErrorState error={renditions.error} onRetry={() => renditions.refetch()} />;
  }

  const source = modelSource(assetSource, version, renditions.data);
  if (!source) return <FileInfoViewer asset={asset} version={version} />;
  return (
    <Suspense fallback={placeholder(stage)}>
      <ModelDisplay asset={asset} version={version} source={source} compact={compact} />
    </Suspense>
  );
}

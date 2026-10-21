import { isGltf } from "@kiste/core";
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import { useAssetSource } from "@/components/asset-detail/asset-source-context";
import { useModelShare } from "@/components/asset-detail/model-share";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { MODEL_STAGE_SIZE } from "@/components/asset-detail/viewer-ui";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { ErrorState } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import { hardError } from "@/lib/errors";
import { modelSource } from "@/lib/model-source";
import { mainFile } from "@/lib/version-info";

// three.js steckt erst hinter diesem Import: Ohne Modell zum Zeigen (etwa `.blend` ohne Vorschau) wird er nie geladen.
const ModelDisplay = lazy(() => import("@/components/asset-detail/model-display"));

const placeholder = (stage: string) => <Skeleton className={`${stage} w-full`} />;

/**
 * 3D-Viewer der Detailseite (F-31): ein glTF als Hauptdatei direkt, sonst die mitgelieferte Vorschau
 * `preview-glb` (F-82), ohne sie die Dateiinfo. Die Renditions werden nur gebraucht, wenn die Hauptdatei kein
 * glTF ist. Scheitert ihre Abfrage, steht die Fehlermeldung mit „Erneut versuchen“ da: Sonst sähe es aus, als gäbe es
 * keine Vorschau.
 */
export default function ModelViewer({
  asset,
  version,
  compact,
}: ViewerProps & { compact?: boolean }) {
  const file = mainFile(version);
  const share = useModelShare();
  // Die Form der Bühne, damit beim Laden nichts springt: neben anderen die der Karte, sonst die der Seite oder der Vorschau.
  const stage = share?.stageClassName ?? (compact ? "h-64" : MODEL_STAGE_SIZE);
  const direct = !!file && isGltf(file);
  const assetSource = useAssetSource(asset, version);
  const renditions = useQuery({ ...assetSource.renditions(), enabled: !direct });
  if (!direct && renditions.isPending) return placeholder(stage);
  if (hardError(renditions)) {
    return <ErrorState error={renditions.error} onRetry={() => renditions.refetch()} />;
  }

  const source = modelSource(assetSource, version, renditions.data);
  if (!source) return share?.fallback ?? <FileInfoViewer asset={asset} version={version} />;
  return (
    <Suspense fallback={placeholder(stage)}>
      <ModelDisplay asset={asset} version={version} source={source} compact={compact} />
    </Suspense>
  );
}

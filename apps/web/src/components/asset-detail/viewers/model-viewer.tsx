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
import { directFormat, modelSource } from "@/lib/model-source";

// three.js steckt erst hinter diesem Import: Ohne Modell zum Zeigen (etwa `.blend` ohne Vorschau) wird er nie geladen.
const ModelDisplay = lazy(() => import("@/components/asset-detail/model-display"));

const placeholder = (stage: string) => <Skeleton className={`${stage} w-full`} />;

/**
 * 3D-Viewer der Detailseite (F-31): ein glTF, OBJ oder STL als Hauptdatei direkt, sonst die mitgelieferte Vorschau
 * `preview-glb` (F-82), ohne sie die Dateiinfo. Die Renditions werden nur gebraucht, wenn die Hauptdatei keins davon
 * ist. Scheitert ihre Abfrage, steht die Fehlermeldung mit „Erneut versuchen“ da: Sonst sähe es aus, als gäbe es
 * keine Vorschau.
 */
export default function ModelViewer({
  asset,
  version,
  compact,
}: ViewerProps & { compact?: boolean }) {
  const share = useModelShare();
  // Die Form der Bühne, damit beim Laden nichts springt: neben anderen die der Karte, sonst die der Seite oder der Vorschau.
  const stage = share?.stageClassName ?? (compact ? "h-64" : MODEL_STAGE_SIZE);
  const direct = directFormat(version) !== undefined;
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

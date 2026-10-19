import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import { renditionsQuery } from "@/api";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { STAGE_SIZE } from "@/components/asset-detail/viewer-ui";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { Skeleton } from "@/components/ui/skeleton";
import { isGltf, modelSource } from "@/lib/model-source";
import { mainFile } from "@/lib/version-info";

// three.js steckt erst hinter diesem Import: Ohne Modell zum Zeigen (etwa `.blend` ohne Vorschau) wird er nie geladen.
const ModelDisplay = lazy(() => import("@/components/asset-detail/model-display"));

const placeholder = <Skeleton className={`${STAGE_SIZE} w-full`} />;

/**
 * 3D-Viewer der Detailseite (F-31): ein glTF als Hauptdatei direkt, sonst die mitgelieferte Vorschau
 * `preview-glb` (F-82), ohne sie die Dateiinfo. Die Renditions werden nur gebraucht, wenn die Hauptdatei kein
 * glTF ist.
 */
export default function ModelViewer({ asset, version }: ViewerProps) {
  const file = mainFile(version);
  const direct = !!file && isGltf(file);
  const renditions = useQuery({ ...renditionsQuery(asset.id, version.number), enabled: !direct });
  if (!direct && renditions.isPending) return placeholder;

  const source = modelSource(asset, version, renditions.data);
  if (!source) return <FileInfoViewer asset={asset} version={version} />;
  return (
    <Suspense fallback={placeholder}>
      <ModelDisplay asset={asset} version={version} source={source} />
    </Suspense>
  );
}

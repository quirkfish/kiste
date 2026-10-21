import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useAssetSource } from "@/components/asset-detail/asset-source-context";
import { ImageDisplay } from "@/components/asset-detail/image-display";
import { previewOf, versionImage } from "@/components/asset-detail/version-image";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { STAGE_SIZE } from "@/components/asset-detail/viewer-ui";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { usePins } from "@/components/pins/pins-provider";
import { Skeleton } from "@/components/ui/skeleton";

/** Bild der Version in voller Auflösung; die Vorschau steht beim ersten Anzeigen fest und wechselt nicht mehr mit. */
function VersionImage({ asset, version, preview }: ViewerProps & { preview: string | undefined }) {
  // Ein später erzeugtes Thumbnail würde das laufende Laden des Originals abbrechen.
  const [previewSrc] = useState(preview);
  const pins = usePins();
  const source = versionImage(useAssetSource(asset, version), asset, version, previewSrc);
  if (!source) return <FileInfoViewer asset={asset} version={version} />;
  return <ImageDisplay {...source} pins={pins} />;
}

/**
 * Bild-Viewer der Detailseite (F-30): PNG, JPEG, WebP, GIF und SVG mit Zoom, 1:1-Ansicht und Schachbrett.
 * Wartet auf die Renditions, damit ein großes Original nicht geladen wird, bevor das Thumbnail bekannt ist.
 */
export default function ImageViewer({ asset, version }: ViewerProps) {
  const source = useAssetSource(asset, version);
  const renditions = useQuery(source.renditions());
  if (renditions.isPending) return <Skeleton className={`${STAGE_SIZE} w-full`} />;
  return (
    <VersionImage asset={asset} version={version} preview={previewOf(source, renditions.data)} />
  );
}

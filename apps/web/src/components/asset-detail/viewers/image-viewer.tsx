import type { RenditionList } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { blobUrl, fileUrl, renditionsQuery } from "@/api";
import { ImageDisplay } from "@/components/asset-detail/image-display";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { STAGE_SIZE } from "@/components/asset-detail/viewer-ui";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { Skeleton } from "@/components/ui/skeleton";
import { imageSize, isSvg, viewableImage } from "@/lib/version-info";

/** Das Thumbnail, das vor dem Original erscheint (`thumb-1024`: scharf genug zum Einpassen, klein genug zum schnellen Laden). */
const previewOf = (renditions?: RenditionList) => {
  const rendition = renditions?.items.find((item) => item.kind === "thumb-1024");
  return rendition && blobUrl(rendition.sha256);
};

/** Bild der Version in voller Auflösung; die Vorschau steht beim ersten Anzeigen fest und wechselt nicht mehr mit. */
function VersionImage({ asset, version, preview }: ViewerProps & { preview: string | undefined }) {
  const file = viewableImage(version);
  // Ein später erzeugtes Thumbnail würde das laufende Laden des Originals abbrechen.
  const [previewSrc] = useState(preview);
  if (!file) return <FileInfoViewer asset={asset} version={version} />;
  const vector = isSvg(file.mime);
  const size = imageSize(version);

  return (
    <ImageDisplay
      src={fileUrl(asset.id, version.number, file.path)}
      // SVG ist klein und skaliert verlustfrei: Ein gerastertes Thumbnail davor wäre nur ein Flackern.
      previewSrc={vector ? undefined : previewSrc}
      width={size?.width}
      height={size?.height}
      alt={asset.name}
      vector={vector}
    />
  );
}

/**
 * Bild-Viewer der Detailseite (F-30): PNG, JPEG, WebP, GIF und SVG mit Zoom, 1:1-Ansicht und Schachbrett.
 * Wartet auf die Renditions, damit ein großes Original nicht geladen wird, bevor das Thumbnail bekannt ist.
 */
export default function ImageViewer({ asset, version }: ViewerProps) {
  const renditions = useQuery(renditionsQuery(asset.id, version.number));
  if (renditions.isPending) return <Skeleton className={`${STAGE_SIZE} w-full`} />;
  return <VersionImage asset={asset} version={version} preview={previewOf(renditions.data)} />;
}

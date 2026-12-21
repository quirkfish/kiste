import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAssetSource } from "@/components/asset-detail/asset-source-context";
import { ImageDisplay } from "@/components/asset-detail/image-display";
import { previewOf, versionImage } from "@/components/asset-detail/version-image";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { STAGE_SIZE, StageSkeleton } from "@/components/asset-detail/viewer-ui";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { usePins } from "@/components/pins/pins-provider";
import { SpriteViewer } from "@/components/sprite/sprite-viewer";
import { stageName } from "@/lib/candidates";
import { isSheetImage } from "@/lib/sprite-sheet";
import { viewableImage } from "@/lib/version-info";

/** The version's image at full resolution; the preview is fixed on first display and does not change afterwards. */
function VersionImage({ asset, version, preview }: ViewerProps & { preview: string | undefined }) {
  // A thumbnail generated later would abort the running load of the original.
  const [previewSrc] = useState(preview);
  const pins = usePins();
  const { t } = useTranslation();
  const source = versionImage(
    useAssetSource(asset, version),
    asset,
    version,
    previewSrc,
    stageName(t, asset, version),
  );
  if (!source) return <FileInfoViewer asset={asset} version={version} />;
  return <ImageDisplay {...source} pins={pins} />;
}

/**
 * Image viewer of the detail page (F-30): PNG, JPEG, WebP, GIF and SVG with zoom, 1:1 view and checkerboard; a raster
 * image with `metadata.spritesheet` as a flipbook (`SpriteViewer`, which also lets you add a grid afterwards).
 * Waits for the renditions so a large original is not loaded before the thumbnail is known.
 */
export default function ImageViewer({ asset, version }: ViewerProps) {
  const source = useAssetSource(asset, version);
  const renditions = useQuery(source.renditions());
  if (renditions.isPending) return <StageSkeleton size={STAGE_SIZE} />;
  const image = (
    <VersionImage asset={asset} version={version} preview={previewOf(source, renditions.data)} />
  );
  const file = viewableImage(version);
  if (!file || !isSheetImage(version)) return image;
  return (
    <SpriteViewer asset={asset} version={version} src={source.fileUrl(file.path)} image={image} />
  );
}

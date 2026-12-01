import { useQuery } from "@tanstack/react-query";
import { useAssetSource } from "@/components/asset-detail/asset-source-context";
import TextDisplay from "@/components/asset-detail/text-display";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { STAGE_SIZE } from "@/components/asset-detail/viewer-ui";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { ErrorState } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import type { SourceFile } from "@/lib/asset-source";
import { hardError } from "@/lib/errors";
import { fileTextQuery, looksBinary } from "@/lib/file-text";
import { mainFile } from "@/lib/version-info";

function TextFile({ asset, version, file }: ViewerProps & { file: SourceFile }) {
  const query = useQuery(fileTextQuery(useAssetSource(asset, version), file));
  if (hardError(query)) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (!query.data) return <Skeleton className={`${STAGE_SIZE} w-full`} />;
  // No text contains a NUL byte: it is a binary file, e.g. an asset someone set to "Text".
  if (looksBinary(query.data.text)) return <FileInfoViewer asset={asset} version={version} />;
  return <TextDisplay asset={asset} version={version} file={file} {...query.data} />;
}

/**
 * Text viewer of the detail page (F-32): text, Markdown, JSON, YAML and Godot resources with highlighting. Only loads
 * the beginning of the main file (at most 1 MB, via range request); the rest is left to the download.
 */
export default function TextViewer({ asset, version }: ViewerProps) {
  const file = mainFile(version);
  if (!file) return <FileInfoViewer asset={asset} version={version} />;
  return <TextFile asset={asset} version={version} file={file} />;
}

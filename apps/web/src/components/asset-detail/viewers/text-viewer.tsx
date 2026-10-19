import type { VersionFile } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import TextDisplay from "@/components/asset-detail/text-display";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { STAGE_SIZE } from "@/components/asset-detail/viewer-ui";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { ErrorState } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import { hardError } from "@/lib/errors";
import { fileTextQuery, looksBinary } from "@/lib/file-text";
import { mainFile } from "@/lib/version-info";

function TextFile({ asset, version, file }: ViewerProps & { file: VersionFile }) {
  const query = useQuery(fileTextQuery(asset.id, version.number, file));
  if (hardError(query)) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (!query.data) return <Skeleton className={`${STAGE_SIZE} w-full`} />;
  // Ein NUL-Byte steht in keinem Text: Es ist eine Binärdatei, etwa ein Asset, das jemand auf „Text“ gestellt hat.
  if (looksBinary(query.data.text)) return <FileInfoViewer asset={asset} version={version} />;
  return <TextDisplay asset={asset} version={version} file={file} {...query.data} />;
}

/**
 * Text-Viewer der Detailseite (F-32): Text, Markdown, JSON, YAML und Godot-Ressourcen mit Hervorhebung. Lädt nur den
 * Anfang der Hauptdatei (höchstens 1 MB, per Range-Request); der Rest bleibt dem Download.
 */
export default function TextViewer({ asset, version }: ViewerProps) {
  const file = mainFile(version);
  if (!file) return <FileInfoViewer asset={asset} version={version} />;
  return <TextFile asset={asset} version={version} file={file} />;
}

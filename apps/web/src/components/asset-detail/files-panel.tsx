import type { Asset, Rendition, Version } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { DownloadIcon, ExternalLinkIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { blobUrl, fileUrl, renditionsQuery } from "@/api";
import { Panel } from "@/components/asset-detail/panel";
import { ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { hardError } from "@/lib/errors";
import { formatBytes } from "@/lib/format";
import { noticeOf, noticeText } from "@/lib/notices";

/** Renditions of the version (thumbnails etc.) with their generation state. */
function Renditions({ asset, version }: { asset: Asset; version: Version }) {
  const { t, i18n } = useTranslation();
  const renditions = useQuery(renditionsQuery(asset.id, version.number));

  if (renditions.isPending) return <Skeleton className="h-8" />;
  if (hardError(renditions)) {
    return <ErrorState error={renditions.error} onRetry={() => renditions.refetch()} />;
  }
  const { status, items } = renditions.data;
  const error = noticeOf(renditions.data.error);
  return (
    <div className="grid gap-2">
      <h3 className="font-medium text-sm">{t("assetDetail.files.renditions")}</h3>
      {items.length === 0 && status !== "pending" && status !== "failed" && (
        <p className="text-muted-foreground text-sm">{t("assetDetail.files.noRenditions")}</p>
      )}
      {items.length > 0 && (
        <ul className="grid gap-1.5">
          {items.map((rendition: Rendition) => (
            <li key={rendition.kind} className="flex items-center gap-2 text-sm">
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-xs">{rendition.kind}</p>
                <p className="text-muted-foreground text-xs">
                  {t(`assetDetail.files.source.${rendition.source}`)} ·{" "}
                  {formatBytes(rendition.size, i18n.resolvedLanguage)}
                </p>
              </div>
              <Button asChild variant="ghost" size="icon-sm">
                <a
                  href={blobUrl(rendition.sha256)}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={t("assetDetail.files.openRendition", { kind: rendition.kind })}
                >
                  <ExternalLinkIcon />
                </a>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {status === "pending" && (
        <p role="status" className="text-muted-foreground text-sm">
          {t("assetDetail.files.pending")}
        </p>
      )}
      {status === "failed" && (
        <p role="alert" className="text-destructive text-sm">
          {t("assetDetail.files.failed")}
          {error && <span className="block break-words text-xs">{noticeText(t, error)}</span>}
        </p>
      )}
    </div>
  );
}

/** Files of the shown version with size and download, with the renditions below. */
export function FilesPanel({ asset, version }: { asset: Asset; version: Version }) {
  const { t, i18n } = useTranslation();
  return (
    <Panel title={t("assetDetail.files.title")}>
      <ul className="grid gap-1.5">
        {version.files.map((file) => (
          <li key={file.path} className="flex items-center gap-2 text-sm">
            <div className="min-w-0 flex-1">
              <p className="break-all font-mono text-xs">{file.path}</p>
              <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground text-xs">
                {file.role === "main" && <Badge>{t("assetDetail.files.main")}</Badge>}
                {file.mime} · {formatBytes(file.size, i18n.resolvedLanguage)}
              </p>
            </div>
            <Button asChild variant="ghost" size="icon-sm">
              <a
                href={fileUrl(asset.id, version.number, file.path)}
                download
                aria-label={t("assetDetail.files.downloadFile", { path: file.path })}
              >
                <DownloadIcon />
              </a>
            </Button>
          </li>
        ))}
      </ul>
      <Renditions asset={asset} version={version} />
    </Panel>
  );
}

import { DownloadIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { TYPE_ICONS } from "@/components/asset-badges";
import { useAssetSource } from "@/components/asset-detail/asset-source-context";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";
import { mainFile } from "@/lib/version-info";

/**
 * Rückfall für alles, wofür es keinen Viewer gibt: Dateiinfo und Download der Hauptdatei (F-33). Mit `failed`
 * gibt es einen Viewer, er ist aber ausgefallen: Dann steht der Hinweis „noch keine Vorschau“ nicht dabei, den der
 * Hinweis auf den Ausfall sonst widerspräche.
 */
export default function FileInfoViewer({
  asset,
  version,
  failed,
}: ViewerProps & { failed?: boolean }) {
  const { t, i18n } = useTranslation();
  const source = useAssetSource(asset, version);
  const file = mainFile(version);
  const Icon = TYPE_ICONS[asset.type];

  return (
    <div className="grid min-h-64 place-items-center rounded-xl border bg-secondary/40 p-6">
      <div className="grid min-w-0 max-w-full justify-items-center gap-2 text-center">
        <Icon className="size-12 text-muted-foreground" aria-hidden />
        {file && (
          <>
            <p className="max-w-full break-all font-medium">{file.path}</p>
            <p className="text-muted-foreground text-sm">
              {file.mime} · {formatBytes(file.size, i18n.resolvedLanguage)}
            </p>
            <Button asChild className="mt-2">
              <a href={source.fileUrl(file.path)} download>
                <DownloadIcon />
                {t("assetDetail.download")}
              </a>
            </Button>
          </>
        )}
        {!failed && <p className="text-muted-foreground text-xs">{t("assetDetail.noPreview")}</p>}
      </div>
    </div>
  );
}

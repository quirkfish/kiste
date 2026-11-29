import type { Asset, Version } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { projectsQuery } from "@/api";
import { InGameBadge, StatusBadge } from "@/components/asset-badges";
import { AssetActions } from "@/components/asset-detail/asset-actions";
import { AssetTags } from "@/components/asset-detail/asset-tags";
import { AssetTitle } from "@/components/asset-detail/asset-title";
import { TrashNotice } from "@/components/asset-detail/trash-controls";
import { NeededBadge } from "@/components/needed/needed-badge";
import { RoleNotice } from "@/components/role-notice";
import { StatusActions } from "@/components/status/status-actions";
import { Badge } from "@/components/ui/badge";
import { supersededBy } from "@/lib/version-checks";

/**
 * Kopf der Detailseite: Projekt, Name und Beschreibung (direkt bearbeitbar), Typ, Status der angezeigten
 * Version (bei einem abgelösten Zwischenstand mit „überholt durch v<n>“) mit den Aktionen am Status (Prüfung, Freigabe,
 * Verwerfen), Tags und die Aktionen am Asset. Was die Rolle im
 * Projekt nicht erlaubt, fehlt; für Betrachter und Kommentatoren erklärt das der Rollenhinweis.
 */
export function AssetHeader({
  asset,
  version,
  onUpload,
}: {
  asset: Asset;
  version?: Version;
  /** Die Datei, die jemand als neue Version wählt. */
  onUpload: (files: File[]) => void;
}) {
  const { t } = useTranslation();
  const projects = useQuery(projectsQuery);
  const superseded = version && supersededBy(asset, version);
  const projectName =
    projects.data?.find((project) => project.slug === asset.projectSlug)?.name ?? asset.projectSlug;

  return (
    <header className="grid min-w-0 gap-3">
      <Link
        to="/p/$project"
        params={{ project: asset.projectSlug }}
        className="inline-flex w-fit items-center gap-0.5 text-muted-foreground text-sm hover:underline max-lg:min-h-11"
      >
        <ChevronLeftIcon className="size-4" aria-hidden />
        {projectName}
      </Link>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <AssetTitle asset={asset} />
        <AssetActions asset={asset} version={version?.number} onUpload={onUpload} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge>{t(`assets.type.${asset.type}`)}</Badge>
        {version && <StatusBadge status={version.status} />}
        {superseded !== undefined && (
          <span className="text-muted-foreground text-xs">
            {t("assetDetail.versions.superseded", { number: superseded })}
          </span>
        )}
        <InGameBadge usage={asset.usage} currentVersion={asset.currentVersion} />
        <NeededBadge purpose={asset.needed?.purpose ?? null} />
        {asset.deletedAt ? (
          <Badge className="bg-destructive/10 text-destructive">{t("trash.badge")}</Badge>
        ) : (
          asset.archivedAt && <Badge>{t("assets.archived")}</Badge>
        )}
        {version && (
          <span className="text-muted-foreground text-xs">
            {t("assetDetail.shown", {
              number: version.number,
              context: version.number === asset.currentVersion ? "current" : undefined,
            })}
          </span>
        )}
      </div>
      <TrashNotice asset={asset} />
      <RoleNotice project={asset.projectSlug} />
      {version && <StatusActions asset={asset} version={version} />}
      <AssetTags asset={asset} />
    </header>
  );
}

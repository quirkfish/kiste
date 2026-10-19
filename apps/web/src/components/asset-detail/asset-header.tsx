import { type Asset, unwrap, type Version } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { client, projectsQuery } from "@/api";
import { StatusBadge } from "@/components/asset-badges";
import { AssetActions } from "@/components/asset-detail/asset-actions";
import { AssetTags } from "@/components/asset-detail/asset-tags";
import { EditableText } from "@/components/asset-detail/editable-text";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";
import { StatusActions } from "@/components/status/status-actions";
import { Badge } from "@/components/ui/badge";

/**
 * Kopf der Detailseite: Projekt, Name und Beschreibung (direkt bearbeitbar), Typ, Status der angezeigten
 * Version mit den Aktionen am Status (Prüfung, Freigabe, Verwerfen), Tags und die Aktionen am Asset.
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
  const update = useAssetUpdate();
  const projects = useQuery(projectsQuery);
  const projectName =
    projects.data?.find((project) => project.slug === asset.projectSlug)?.name ?? asset.projectSlug;

  // Nur der geänderte Wert geht an den Server, der Slug bleibt: So halten bestehende Links.
  const patch = async (body: { name: string } | { description: string }) =>
    update(
      unwrap(await client.api.PATCH("/assets/{id}", { params: { path: { id: asset.id } }, body })),
    );

  return (
    <header className="grid min-w-0 gap-3">
      <Link
        to="/p/$project"
        params={{ project: asset.projectSlug }}
        className="inline-flex w-fit items-center gap-0.5 text-muted-foreground text-sm hover:underline"
      >
        <ChevronLeftIcon className="size-4" aria-hidden />
        {projectName}
      </Link>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="grid min-w-0 flex-1 basis-80 gap-1">
          <EditableText
            value={asset.name}
            label={t("assetDetail.name")}
            editLabel={t("assetDetail.editName")}
            maxLength={200}
            required
            onSave={(name) => patch({ name })}
          >
            <h1 className="break-words font-semibold text-2xl">{asset.name}</h1>
          </EditableText>
          <EditableText
            value={asset.description}
            label={t("assetDetail.description")}
            editLabel={t("assetDetail.editDescription")}
            multiline
            maxLength={10_000}
            onSave={(description) => patch({ description })}
          >
            {asset.description ? (
              <p className="max-w-prose whitespace-pre-line break-words text-muted-foreground">
                {asset.description}
              </p>
            ) : (
              <p className="text-muted-foreground/70 text-sm italic">
                {t("assetDetail.noDescription")}
              </p>
            )}
          </EditableText>
        </div>
        <AssetActions asset={asset} onUpload={onUpload} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge>{t(`assets.type.${asset.type}`)}</Badge>
        {version && <StatusBadge status={version.status} />}
        {asset.archivedAt && <Badge>{t("assets.archived")}</Badge>}
        {version && (
          <span className="text-muted-foreground text-xs">
            {t("assetDetail.shown", {
              number: version.number,
              context: version.number === asset.currentVersion ? "current" : undefined,
            })}
          </span>
        )}
      </div>
      {version && <StatusActions asset={asset} version={version} />}
      <AssetTags asset={asset} />
    </header>
  );
}

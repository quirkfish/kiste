import type { Asset } from "@kiste/api";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { assetQuery, versionsQuery } from "@/api";
import { AssetHeader } from "@/components/asset-detail/asset-header";
import { ChecksPanel } from "@/components/asset-detail/checks-panel";
import { FilesPanel } from "@/components/asset-detail/files-panel";
import { InGamePanel } from "@/components/asset-detail/in-game-panel";
import { MetadataPanel } from "@/components/asset-detail/metadata-panel";
import { OrientationEditProvider } from "@/components/asset-detail/model-orientation";
import { RunsPanel } from "@/components/asset-detail/runs-panel";
import { VersionList } from "@/components/asset-detail/version-list";
import { Viewer } from "@/components/asset-detail/viewer";
import { CommentsPanel } from "@/components/comments/comments-panel";
import { GuestLinksPanel } from "@/components/guest-links/guest-links-panel";
import { PinsProvider } from "@/components/pins/pins-provider";
import { SpriteEditProvider } from "@/components/sprite/sprite-edit";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { FileDropZone } from "@/components/uploads/file-input";
import { NewVersionDialog } from "@/components/uploads/new-version-dialog";
import { useCan } from "@/lib/can";
import { hardError } from "@/lib/errors";
import { previousVersion } from "@/lib/version-checks";

/**
 * Detailseite eines Assets: Kopf, darunter der Viewer und die Panels (Versionen, im Spiel, Läufe, Kommentare, Selbstprüfung,
 * Metadaten, Dateien und ab Bearbeiter die Gast-Links).
 * Auf dem Handy steht der Viewer oben und die Panels folgen darunter (die Kommentare zuerst), ab `lg` liegen sie
 * daneben.
 * `requested` ist die Version aus der Adresse; ohne sie gilt die aktuelle. Eine Datei, die auf die Seite
 * gezogen oder gewählt wird, wird nach Rückfrage nach einer Notiz eine neue Version; das braucht die Rolle Bearbeiter.
 * Ohne sie bleibt die Drop-Zone eingehängt (sonst öffnete der Browser die Datei), meldet aber nur, dass es nicht geht.
 */
export function AssetDetail({ asset, requested }: { asset: Asset; requested?: number }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const versions = useQuery(versionsQuery(asset.id));
  const number = requested ?? asset.currentVersion;
  const shown = versions.data?.find((version) => version.number === number);
  // Das Asset lädt beim Öffnen neu, die Liste der Versionen bleibt 30 s gültig: Hat jemand (Agent, CLI, eine andere Person)
  // inzwischen eine Version angelegt, kennt die Liste sie noch nicht, obwohl das Asset auf sie zeigt. Fehlt die gewünschte
  // Version in einer Liste, die älter ist als das Asset, lädt die Seite sie neu, statt „Version N gibt es nicht“ zu melden.
  // Scheitert das Neuladen, bleibt es bei der Meldung (kein Dauerlauf von Anfragen).
  const assetLoadedAt =
    queryClient.getQueryState(assetQuery(asset.projectSlug, asset.slug).queryKey)?.dataUpdatedAt ??
    0;
  const outdated =
    number !== null &&
    versions.data !== undefined &&
    !shown &&
    !versions.isError &&
    versions.dataUpdatedAt < assetLoadedAt;
  const { isFetching, refetch } = versions;
  useEffect(() => {
    if (outdated && !isFetching) void refetch();
  }, [outdated, isFetching, refetch]);
  const mayWrite = useCan(asset.projectSlug, "write");
  const [newVersion, setNewVersion] = useState<File | null>(null);
  const pick = ([file]: File[]) => file && setNewVersion(file);

  return (
    <div className="grid gap-4">
      <FileDropZone
        single
        readOnly={!mayWrite}
        onFiles={pick}
        label={t("uploads.dropVersion", { asset: asset.name })}
      />
      {mayWrite && (
        <NewVersionDialog asset={asset} file={newVersion} onClose={() => setNewVersion(null)} />
      )}
      <AssetHeader asset={asset} version={shown} onUpload={pick} />
      {/* Viewer und Kommentare teilen die verorteten Kommentare (Marker, Punkt setzen, gewählter Thread). */}
      <PinsProvider asset={asset} shown={shown}>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="min-w-0">
            {versions.isPending || outdated ? (
              <LoadingState rows={1} rowClassName="aspect-video" />
            ) : hardError(versions) ? (
              <ErrorState error={versions.error} onRetry={() => versions.refetch()} />
            ) : shown ? (
              <SpriteEditProvider asset={asset} shown={shown}>
                <OrientationEditProvider asset={asset} shown={shown}>
                  <Viewer asset={asset} version={shown} />
                </OrientationEditProvider>
              </SpriteEditProvider>
            ) : number === null ? (
              <EmptyState
                title={t("assetDetail.noVersions")}
                hint={t("assetDetail.noVersionsHint")}
              />
            ) : (
              <EmptyState title={t("assetDetail.versionNotFound", { number })}>
                {asset.currentVersion !== null && (
                  <Button asChild variant="outline">
                    <Link
                      to="/p/$project/a/$asset"
                      params={{ project: asset.projectSlug, asset: asset.slug }}
                      search={{ v: undefined }}
                    >
                      {t("assetDetail.showCurrent")}
                    </Link>
                  </Button>
                )}
              </EmptyState>
            )}
          </div>
          {versions.data && versions.data.length > 0 && (
            <div className="grid min-w-0 gap-4">
              <VersionList asset={asset} versions={versions.data} shown={shown?.number ?? null} />
              {/* Wo es im Spiel steht, je Verbraucher (ADR 0026); nie im Spiel nichts. */}
              <InGamePanel asset={asset} />
              {/* Die Sets, deren Ziel das Asset ist (ADR 0021); ohne Läufe nichts. */}
              {asset.kind === "asset" && <RunsPanel asset={asset} />}
              {/* Auf dem Handy gleich unter dem Viewer, daneben nach den Versionen. */}
              {shown && (
                <CommentsPanel
                  asset={asset}
                  versions={versions.data}
                  shown={shown}
                  className="order-first lg:order-none"
                />
              )}
              {shown && (
                <ChecksPanel
                  asset={asset}
                  version={shown}
                  previous={previousVersion(versions.data, shown.number)}
                />
              )}
              {shown && <MetadataPanel version={shown} />}
              {shown && <FilesPanel asset={asset} version={shown} />}
              {/* Ab Bearbeiter, auch archiviert: Links ansehen und widerrufen. */}
              {mayWrite && asset.kind === "asset" && <GuestLinksPanel asset={asset} />}
            </div>
          )}
        </div>
      </PinsProvider>
    </div>
  );
}

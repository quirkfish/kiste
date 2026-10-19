import type { Asset } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { assetQuery } from "@/api";
import { ErrorState, LoadingState, NotFound } from "@/components/states";
import { isNotFound } from "@/lib/errors";

/**
 * Lädt das Asset unter `projekt-slug/asset-slug` und zeigt währenddessen den Ladezustand, bei einer unbekannten
 * Adresse die 404-Seite, sonst den Fehler; mit dem Asset ruft es `children` auf. Schlägt nur das Auffrischen fehl
 * (`isError` trotz Daten), bleibt die Seite mit dem letzten Stand stehen.
 */
export function AssetLoader({
  project,
  slug,
  children,
}: {
  project: string;
  slug: string;
  children: (asset: Asset) => ReactNode;
}) {
  const asset = useQuery(assetQuery(project, slug));

  if (asset.isPending) return <LoadingState rows={2} />;
  if (asset.isError && !asset.data) {
    return isNotFound(asset.error) ? (
      <NotFound />
    ) : (
      <ErrorState error={asset.error} onRetry={() => asset.refetch()} />
    );
  }
  return children(asset.data);
}

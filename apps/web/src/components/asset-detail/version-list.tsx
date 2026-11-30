import { type Asset, unwrap, type Version } from "@kiste/api";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { client, statusChangesQuery } from "@/api";
import { StatusBadge } from "@/components/asset-badges";
import { ChecksBadge } from "@/components/asset-detail/checks-panel";
import { Panel } from "@/components/asset-detail/panel";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";
import { VersionByline, VersionNote } from "@/components/asset-detail/version-byline";
import { FormError } from "@/components/form";
import { useShortcuts } from "@/components/shortcuts";
import { StatusHistory } from "@/components/status/status-history";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { compareSearch } from "@/lib/asset-compare";
import { versionSearch } from "@/lib/asset-version";
import { useCan } from "@/lib/can";
import { hardError } from "@/lib/errors";
import { neighbour } from "@/lib/status";
import { cn } from "@/lib/utils";
import { supersededBy } from "@/lib/version-checks";

/** So viele Versionen lassen sich zum Vergleich wählen. */
const COMPARE_COUNT = 2;

/**
 * Versionen des Assets, neueste zuerst (F-11): Ein Klick zeigt sie an (`?v=`), „Als aktuell markieren“
 * macht eine ältere wieder zur aktuellen (F-12); nichts wird gelöscht. Zwei Versionen lassen sich ankreuzen
 * und vergleichen (F-13). Unter jeder Version steht der Verlauf ihrer Statuswechsel (F-52); `j` und `k` zeigen die
 * vorige und die nächste Version. „Als aktuell markieren“ gibt es ab der Rolle Bearbeiter. Je Version stehen die
 * Zusammenfassung ihrer Selbstprüfung und bei Zwischenständen, die eine neuere aktuelle Version abgelöst hat, „überholt
 * durch v<n>“.
 */
export function VersionList({
  asset,
  versions,
  shown,
}: {
  asset: Asset;
  versions: Version[];
  /** Nummer der angezeigten Version. */
  shown: number | null;
}) {
  const { t } = useTranslation();
  const update = useAssetUpdate();
  const navigate = useNavigate();
  const statusChanges = useQuery(statusChangesQuery(asset.id));
  const mayWrite = useCan(asset.projectSlug, "write");
  // Die zum Vergleich angekreuzten Versionsnummern; ist das Maximum erreicht, sind die übrigen gesperrt.
  const [chosen, setChosen] = useState<number[]>([]);
  const toggle = (number: number) =>
    setChosen((old) => (old.includes(number) ? old.filter((n) => n !== number) : [...old, number]));
  const comparable = versions.length >= COMPARE_COUNT;
  const [first, second] = chosen;
  const makeCurrent = useMutation({
    mutationFn: async (number: number) =>
      unwrap(
        await client.api.POST("/assets/{id}/versions/{n}/make-current", {
          params: { path: { id: asset.id, n: number } },
        }),
      ),
    onSuccess: update,
  });

  function show(step: -1 | 1) {
    const number = shown === null ? undefined : neighbour(versions, shown, step);
    if (number === undefined) return;
    void navigate({
      to: "/p/$project/a/$asset",
      params: { project: asset.projectSlug, asset: asset.slug },
      search: (prev) => versionSearch(prev, number),
    });
  }
  useShortcuts([
    { key: "j", description: "assetDetail.versions.shortcutPrevious", handler: () => show(-1) },
    { key: "k", description: "assetDetail.versions.shortcutNext", handler: () => show(1) },
  ]);

  return (
    <Panel title={t("assetDetail.versions.title")}>
      <FormError error={makeCurrent.error} scope="assetDetail" />
      <FormError error={hardError(statusChanges) ? statusChanges.error : null} scope="status" />
      <ol className="grid gap-1.5">
        {[...versions].reverse().map((version) => {
          const isShown = version.number === shown;
          const isCurrent = version.number === asset.currentVersion;
          const superseded = supersededBy(asset, version);
          return (
            <li
              key={version.id}
              className={cn("grid gap-1 rounded-lg border p-2 text-sm", isShown && "bg-secondary")}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                {comparable && (
                  // Am Handy ist das Label die Tippfläche (44 px), das Kästchen bleibt klein.
                  <label className="grid size-5 place-items-center max-lg:size-11">
                    <input
                      type="checkbox"
                      className="size-5 accent-primary"
                      checked={chosen.includes(version.number)}
                      disabled={!chosen.includes(version.number) && chosen.length >= COMPARE_COUNT}
                      aria-label={t("assetDetail.versions.select", { number: version.number })}
                      onChange={() => toggle(version.number)}
                    />
                  </label>
                )}
                <Link
                  to="/p/$project/a/$asset"
                  params={{ project: asset.projectSlug, asset: asset.slug }}
                  search={{ v: version.number, tab: "versions" }}
                  // Steht `?v=` schon in der Adresse, setzt der Router selbst `aria-current="page"`.
                  aria-current={isShown ? "true" : undefined}
                  className="inline-flex font-medium hover:underline max-lg:min-h-11 max-lg:items-center"
                >
                  {t("assetDetail.versions.number", { number: version.number })}
                </Link>
                {isCurrent && <Badge>{t("assetDetail.versions.current")}</Badge>}
                <StatusBadge status={version.status} />
                {asset.usage.versions.includes(version.number) && (
                  <Badge className="bg-status-approved text-status-approved-fg">
                    {t("assets.inGame.in")}
                  </Badge>
                )}
                {superseded !== undefined && (
                  <span className="text-muted-foreground text-xs">
                    {t("assetDetail.versions.superseded", { number: superseded })}
                  </span>
                )}
                <ChecksBadge version={version} />
                {!isCurrent && mayWrite && (
                  <Button
                    variant="outline"
                    size="xs"
                    className="ml-auto"
                    disabled={makeCurrent.isPending}
                    aria-label={t("assetDetail.versions.makeCurrentLabel", {
                      number: version.number,
                    })}
                    onClick={() => makeCurrent.mutate(version.number)}
                  >
                    {t("assetDetail.versions.makeCurrent")}
                  </Button>
                )}
              </div>
              <VersionByline version={version} />
              <VersionNote version={version} />
              <StatusHistory
                changes={(statusChanges.data ?? []).filter((c) => c.version === version.number)}
              />
            </li>
          );
        })}
      </ol>
      {comparable &&
        (first !== undefined && second !== undefined ? (
          <Button asChild variant="outline" size="sm" className="justify-self-start">
            <Link
              to="/p/$project/a/$asset/compare"
              params={{ project: asset.projectSlug, asset: asset.slug }}
              search={compareSearch(first, second)}
            >
              {t("assetDetail.versions.compare", compareSearch(first, second))}
            </Link>
          </Button>
        ) : (
          <p className="text-muted-foreground text-xs">{t("assetDetail.versions.compareHint")}</p>
        ))}
    </Panel>
  );
}

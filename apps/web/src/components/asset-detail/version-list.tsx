import { type Asset, unwrap, type Version } from "@kiste/api";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { BotIcon, UserIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { client } from "@/api";
import { StatusBadge } from "@/components/asset-badges";
import { Panel } from "@/components/asset-detail/panel";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";
import { FormError } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";

/** Wer die Version angelegt hat; Mensch und Agent unterscheiden sich durch Symbol und Text. */
function Creator({ creator }: { creator: Version["creator"] }) {
  const { t } = useTranslation();
  if (!creator) return <span>{t("assetDetail.versions.creatorUnknown")}</span>;
  const Icon = creator.kind === "agent" ? BotIcon : UserIcon;
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{creator.name}</span>
      <span className="sr-only">({t(`assetDetail.versions.kind.${creator.kind}`)})</span>
    </span>
  );
}

/**
 * Versionen des Assets, neueste zuerst (F-11): Ein Klick zeigt sie an (`?v=`), „Als aktuell markieren“
 * macht eine ältere wieder zur aktuellen (F-12); nichts wird gelöscht.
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
  const { t, i18n } = useTranslation();
  const update = useAssetUpdate();
  const makeCurrent = useMutation({
    mutationFn: async (number: number) =>
      unwrap(
        await client.api.POST("/assets/{id}/versions/{n}/make-current", {
          params: { path: { id: asset.id, n: number } },
        }),
      ),
    onSuccess: update,
  });

  return (
    <Panel title={t("assetDetail.versions.title")}>
      <FormError error={makeCurrent.error} scope="assetDetail" />
      <ol className="grid gap-1.5">
        {[...versions].reverse().map((version) => {
          const isShown = version.number === shown;
          const isCurrent = version.number === asset.currentVersion;
          return (
            <li
              key={version.id}
              className={cn("grid gap-1 rounded-lg border p-2 text-sm", isShown && "bg-muted")}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <Link
                  to="/p/$project/a/$asset"
                  params={{ project: asset.projectSlug, asset: asset.slug }}
                  search={{ v: version.number }}
                  // Steht `?v=` schon in der Adresse, setzt der Router selbst `aria-current="page"`.
                  aria-current={isShown ? "true" : undefined}
                  className="font-medium hover:underline"
                >
                  {t("assetDetail.versions.number", { number: version.number })}
                </Link>
                {isCurrent && <Badge>{t("assetDetail.versions.current")}</Badge>}
                <StatusBadge status={version.status} />
                {!isCurrent && (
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
              <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-muted-foreground text-xs">
                <Creator creator={version.creator} />
                <time dateTime={version.createdAt}>
                  {formatDateTime(version.createdAt, i18n.resolvedLanguage)}
                </time>
              </p>
              {version.note && (
                <p className="max-h-20 overflow-y-auto whitespace-pre-line break-words text-xs">
                  {version.note}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

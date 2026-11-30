import type { Asset, Version } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon, Gamepad2Icon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { projectsQuery } from "@/api";
import { STATUS_ICONS, STATUS_STYLES, TYPE_ICONS } from "@/components/asset-badges";
import { AssetMenu } from "@/components/asset-detail/asset-menu";
import { AssetName } from "@/components/asset-detail/asset-title";
import { TrashNotice } from "@/components/asset-detail/trash-controls";
import { RoleNotice } from "@/components/role-notice";
import { StatusActions } from "@/components/status/status-actions";
import { HangTag } from "@/components/ui/hang-tag";
import { supersededBy } from "@/lib/version-checks";
import { formatSize, imageSize, modelStats } from "@/lib/version-info";

/**
 * Der schlanke Kopf der Asset-Seite (ADR 0029): Zurück zum Projekt, der Name (bearbeitbar), Anhänger für Typ und Maße,
 * Status der angezeigten Version (mit „überholt durch v<n>“ bei einem abgelösten Zwischenstand), Zustand im Spiel und
 * die Version; rechts die Aktionen am Status (Freigeben `A`, Verwerfen `R`, Zur Prüfung) und das Menü „…“ mit dem
 * Seltenen. Die Besetzungszustände (Neu, Wartet auf dich) stehen hier nicht. Darunter, wenn es sie gibt, der Hinweis zum
 * Papierkorb und der zur Rolle. Beschreibung und Tags stehen im Reiter „Details“.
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
  return (
    <header className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <ProjectBackLink project={asset.projectSlug} />
        <div className="flex min-w-0 flex-1 basis-72 flex-wrap items-center gap-x-3 gap-y-1.5">
          {/* Höchstens zwei Zeilen, damit Bühne und Versionsleiste im Fenster bleiben; beim Bearbeiten steht er ganz da. */}
          <AssetName asset={asset} className="line-clamp-2 text-xl lg:text-2xl" />
          <AssetTags asset={asset} version={version} />
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {version && <StatusActions asset={asset} version={version} />}
          <AssetMenu asset={asset} version={version?.number} onUpload={onUpload} />
        </div>
      </div>
      <TrashNotice asset={asset} />
      <RoleNotice project={asset.projectSlug} />
    </header>
  );
}

/** Zurück zur Projektseite, beschriftet mit dem Namen des Projekts („‹ Kritzel“); auch auf der Seite eines Sets. */
export function ProjectBackLink({ project }: { project: string }) {
  const projects = useQuery(projectsQuery);
  const name = projects.data?.find((p) => p.slug === project)?.name ?? project;
  return (
    <Link
      to="/p/$project"
      params={{ project }}
      className="inline-flex w-fit max-w-full items-center gap-0.5 text-muted-foreground text-sm hover:underline max-lg:min-h-11"
    >
      <ChevronLeftIcon className="size-4 shrink-0" aria-hidden />
      <span className="truncate">{name}</span>
    </Link>
  );
}

/** Die Anhänger im Kopf: Typ und Maße, Status, Zustand im Spiel, Archiv oder Papierkorb, Version. */
function AssetTags({ asset, version }: { asset: Asset; version?: Version }) {
  const { t, i18n } = useTranslation();
  const TypeIcon = TYPE_ICONS[asset.type];
  const size = version && dimensions(version, i18n.resolvedLanguage);
  const superseded = version && supersededBy(asset, version);
  const StatusIcon = version && STATUS_ICONS[version.status];
  const context = version && version.number === asset.currentVersion ? "current" : undefined;
  return (
    <ul aria-label={t("assetPage.tags")} className="flex min-w-0 flex-wrap items-center gap-1.5">
      <li>
        <HangTag>
          <TypeIcon aria-hidden />
          {t(`assets.type.${asset.type}`)}
          {size && ` · ${size}`}
        </HangTag>
      </li>
      {version && StatusIcon && (
        <li>
          <HangTag className={STATUS_STYLES[version.status]}>
            <StatusIcon aria-hidden />
            {t(`assets.status.${version.status}`)}
          </HangTag>
        </li>
      )}
      <InGameTag asset={asset} />
      {asset.deletedAt ? (
        <li>
          <HangTag className="bg-destructive/10 text-destructive">{t("trash.badge")}</HangTag>
        </li>
      ) : (
        asset.archivedAt && (
          <li>
            <HangTag>{t("assets.archived")}</HangTag>
          </li>
        )
      )}
      {version && (
        <li>
          {/* Kurz im Bild („v2 · aktuell“), ausgeschrieben für Screenreader. */}
          <HangTag>
            <span aria-hidden>{t("assetPage.version", { number: version.number, context })}</span>
            <span className="sr-only">
              {t("assetDetail.shown", { number: version.number, context })}
            </span>
          </HangTag>
        </li>
      )}
      {superseded !== undefined && (
        <li className="text-muted-foreground text-xs">
          {t("assetDetail.versions.superseded", { number: superseded })}
        </li>
      )}
    </ul>
  );
}

/**
 * Der Zustand im Spiel (ADR 0023, 0028), wenn er etwas sagt: im Spiel (mit den Versionen, wenn eines zurückliegt, und
 * „lokal geändert“), nicht mehr im Spiel, gebraucht für einen Zweck. Nie im Spiel und nicht gebraucht: nichts.
 */
function InGameTag({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const { usage, currentVersion, needed } = asset;
  const tags = [];
  if (usage.state === "in_game") {
    const behind = currentVersion !== null && usage.versions.some((n) => n !== currentVersion);
    tags.push(
      <HangTag key="game" tone="game">
        <Gamepad2Icon aria-hidden />
        {behind
          ? t("assets.inGame.uses", { versions: usage.versions.map((n) => `v${n}`).join(", ") })
          : t("assets.inGame.in")}
        {usage.modified && ` · ${t("assets.inGame.modified")}`}
      </HangTag>,
    );
  } else if (usage.state === "left_game") {
    tags.push(
      <HangTag key="left" tone="left">
        {t("assets.inGame.left")}
      </HangTag>,
    );
  }
  if (needed) {
    tags.push(
      <HangTag key="need" tone="need">
        {t("assetPage.neededFor", { purpose: needed.purpose })}
      </HangTag>,
    );
  }
  return tags.map((tag) => <li key={tag.key}>{tag}</li>);
}

/** Die Maße der Version, wenn sie bekannt sind: Bild in Pixeln, Modell in Metern (bzw. cm, mm). */
function dimensions(version: Version, locale?: string): string | undefined {
  const image = imageSize(version);
  if (image) {
    const number = new Intl.NumberFormat(locale);
    return `${number.format(image.width)} × ${number.format(image.height)} px`;
  }
  const { size } = modelStats(version);
  return size && formatSize(size, locale);
}

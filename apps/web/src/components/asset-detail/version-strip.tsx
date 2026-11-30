import type { Asset, Version } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { FilePickerButton } from "@/components/uploads/file-input";
import { versionSearch } from "@/lib/asset-version";
import { useCan } from "@/lib/can";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Die Versionsleiste unter der Bühne (ADR 0029): alle Versionen als Streifen, neueste zuerst, zum schnellen Wechseln
 * (`?v=`, der offene Reiter bleibt). Jede trägt Nummer, „aktuell“, Ersteller und Datum; die angezeigte ist hervorgehoben.
 * Am Ende „Neue Version hochladen“ (ab Bearbeiter). Die vollständige Liste mit Vergleich, „Als aktuell markieren“ und
 * Statusverlauf steht im Reiter „Versionen“. Am Handy scrollt der Streifen waagerecht.
 */
export function VersionStrip({
  asset,
  versions,
  shown,
  onUpload,
}: {
  asset: Asset;
  versions: readonly Version[];
  shown: number | null;
  onUpload: (files: File[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const mayWrite = useCan(asset.projectSlug, "write");
  const list = useRef<HTMLOListElement>(null);
  // Die gezeigte Version kommt in den sichtbaren Teil des Streifens, beim Laden und bei jedem Wechsel. Nur der Streifen
  // scrollt (`scrollLeft`), nie die Seite: `scrollIntoView` zöge auch sie mit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shown` löst aus, gelesen wird das markierte Element im DOM
  useEffect(() => {
    const strip = list.current;
    const item = strip?.querySelector<HTMLElement>("[data-shown]");
    if (!strip || !item) return;
    const left = item.offsetLeft;
    const right = left + item.offsetWidth;
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (right > strip.scrollLeft + strip.clientWidth)
      strip.scrollLeft = right - strip.clientWidth;
  }, [shown]);
  return (
    <nav aria-label={t("assetPage.strip")} className="min-w-0">
      {/* `relative`: Bezugspunkt für `offsetLeft` der Einträge. */}
      <ol ref={list} className="relative flex items-center gap-2 overflow-x-auto p-0.5 max-lg:pb-1">
        {[...versions].reverse().map((version) => {
          const isShown = version.number === shown;
          const isCurrent = version.number === asset.currentVersion;
          return (
            <li key={version.id} className="shrink-0" data-shown={isShown || undefined}>
              <Link
                to="/p/$project/a/$asset"
                params={{ project: asset.projectSlug, asset: asset.slug }}
                search={(prev) => versionSearch(prev, version.number)}
                aria-current={isShown ? "true" : undefined}
                className={cn(
                  "inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-button border bg-card px-3 text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring max-lg:min-h-11",
                  // Die gewählte trägt die Projektfarbe (`data-crate` der Seite, ADR 0029), ohne sie die Primärfarbe.
                  isShown &&
                    "border-transparent bg-[var(--crate,var(--primary))] text-[var(--crate-ink,var(--primary-foreground))] hover:bg-[var(--crate,var(--primary))]",
                )}
              >
                <span className="font-semibold">v{version.number}</span>
                {isCurrent && <span>{t("assetDetail.versions.current")}</span>}
                <span className={cn(!isShown && "text-muted-foreground")}>
                  {version.creator && `${version.creator.name} · `}
                  <time dateTime={version.createdAt}>
                    {formatDate(version.createdAt, i18n.resolvedLanguage)}
                  </time>
                </span>
              </Link>
            </li>
          );
        })}
        {mayWrite && (
          <li className="shrink-0">
            <FilePickerButton onFiles={onUpload} className="border-dashed">
              <PlusIcon />
              {t("uploads.chooseVersion")}
            </FilePickerButton>
          </li>
        )}
      </ol>
    </nav>
  );
}

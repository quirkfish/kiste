import type { Asset, Version } from "@quirkfish/kiste-api";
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
 * The version strip below the stage (ADR 0029): all versions as a strip, newest first, for quick switching (`?v=`, the
 * open tab stays). Each shows number, "current", creator and date; the displayed one is highlighted. At the end
 * "Upload new version" (editor and up). The full list with comparison, "Mark as current" and status history is in the
 * "Versions" tab. On phones the strip scrolls horizontally.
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
  // Scroll the shown version into the visible part of the strip, on load and on every switch. Only the strip scrolls
  // (`scrollLeft`), never the page: `scrollIntoView` would drag the page along.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shown` triggers it; the marked element is read from the DOM
  useEffect(() => {
    const strip = list.current;
    const item = strip?.querySelector<HTMLElement>("[data-shown]");
    if (!strip || !item) return;
    const reveal = () => {
      const left = item.offsetLeft;
      const right = left + item.offsetWidth;
      if (left < strip.scrollLeft) strip.scrollLeft = left;
      else if (right > strip.scrollLeft + strip.clientWidth)
        strip.scrollLeft = right - strip.clientWidth;
    };
    reveal();
    // The layout can still change after the first paint (the web font arrives and widens the entries, the column
    // narrows): then the shown entry would be cut off at the edge again.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    observer.observe(item);
    return () => observer.disconnect();
  }, [shown]);
  return (
    <nav aria-label={t("assetPage.strip")} className="min-w-0">
      {/* `relative`: reference point for the entries' `offsetLeft`. */}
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
                  // The selected one carries the project color (`data-crate` of the page, ADR 0029), otherwise the primary color.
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

import type { Asset, Version } from "@quirkfish/kiste-api";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StatusBadge } from "@/components/asset-badges";
import { CompareSlider } from "@/components/asset-detail/compare-slider";
import { MetadataDiff } from "@/components/asset-detail/metadata-diff";
import { useVersion } from "@/components/asset-detail/use-version";
import { VersionByline, VersionNote } from "@/components/asset-detail/version-byline";
import { Viewer } from "@/components/asset-detail/viewer";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { hardError, isNotFound } from "@/lib/errors";
import { viewableImage } from "@/lib/version-info";

const MODES = ["side", "slider"] as const;
type Mode = (typeof MODES)[number];

/**
 * One side of the comparison: version number, date, creator and note, below (side by side) the viewer of this
 * version. The viewers are the same as on the detail page.
 */
function Side({ asset, version, viewer }: { asset: Asset; version: Version; viewer: boolean }) {
  const { t } = useTranslation();
  const heading = useId();
  // Viewers name themselves after the asset. Add the version number per side, otherwise both would have the same name.
  const name = t("compare.versionName", { name: asset.name, number: version.number });
  const named = useMemo(() => ({ ...asset, name }), [asset, name]);

  return (
    <section aria-labelledby={heading} className="grid min-w-0 gap-2">
      <div className="grid gap-1 rounded-lg border p-2 text-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          <h2 id={heading} className="font-medium">
            {t("assetDetail.versions.number", { number: version.number })}
          </h2>
          {version.number === asset.currentVersion && (
            <Badge>{t("assetDetail.versions.current")}</Badge>
          )}
          <StatusBadge status={version.status} />
        </div>
        <VersionByline version={version} />
        <VersionNote version={version} />
      </div>
      {viewer && <Viewer asset={named} version={version} />}
    </section>
  );
}

/** Both versions are loaded: their sides, for images the slider as a second view, plus the metadata differences. */
function Compared({ asset, a, b }: { asset: Asset; a: Version; b: Version }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>("side");
  // The slider only exists when both versions are images the browser can display.
  const slidable = !!viewableImage(a) && !!viewableImage(b);
  const slider = slidable && mode === "slider";

  return (
    <div className="grid gap-4">
      {slidable && (
        <SegmentedControl
          label={t("compare.mode.label")}
          options={MODES.map((one) => ({ value: one, label: t(`compare.mode.${one}`) }))}
          value={mode}
          onChange={setMode}
          className="justify-self-start"
        />
      )}
      {/* Stacked on phones, side by side from `lg`. */}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Side asset={asset} version={a} viewer={!slider} />
        <Side asset={asset} version={b} viewer={!slider} />
      </div>
      {slider && <CompareSlider asset={asset} a={a} b={b} />}
      <MetadataDiff a={a} b={b} />
    </div>
  );
}

/** Loads the two versions individually (not the list of all with their metadata) and shows loading state or error. */
function Versions({ asset, a, b }: { asset: Asset; a: number; b: number }) {
  const { t } = useTranslation();
  const first = useVersion(asset.id, a);
  const second = useVersion(asset.id, b);

  // If only a refresh fails, the comparison stays with the last state (`hardError`).
  const failed = hardError(first)
    ? { query: first, number: a }
    : hardError(second)
      ? { query: second, number: b }
      : undefined;
  if (failed) {
    return isNotFound(failed.query.error) ? (
      <EmptyState title={t("assetDetail.versionNotFound", { number: failed.number })} />
    ) : (
      <ErrorState error={failed.query.error} onRetry={() => failed.query.refetch()} />
    );
  }
  if (!first.data || !second.data) return <LoadingState rows={1} rowClassName="aspect-video" />;
  // Different versions start from scratch (view, slider) instead of keeping state from the previous ones.
  return (
    <Compared
      key={`${first.data.id}/${second.data.id}`}
      asset={asset}
      a={first.data}
      b={second.data}
    />
  );
}

/**
 * Comparison of two versions of an asset (F-13): `a` and `b` are the version numbers from the URL.
 * If one is missing or both are equal, the page asks for a selection in the version list.
 */
export function VersionCompare({ asset, a, b }: { asset: Asset; a?: number; b?: number }) {
  const { t } = useTranslation();

  return (
    <div className="grid gap-4">
      <header className="grid min-w-0 gap-2">
        <Link
          to="/p/$project/a/$asset"
          params={{ project: asset.projectSlug, asset: asset.slug }}
          search={{ v: undefined }}
          className="inline-flex w-fit items-center gap-0.5 text-muted-foreground text-sm hover:underline"
        >
          <ChevronLeftIcon className="size-4" aria-hidden />
          {t("compare.back", { name: asset.name })}
        </Link>
        <h1 className="break-words font-semibold text-2xl">
          {t("compare.title", { name: asset.name })}
        </h1>
      </header>
      {a === undefined || b === undefined ? (
        <EmptyState title={t("compare.choose")} hint={t("compare.chooseHint")}>
          {/* The selection is made in the version list of the detail page. */}
          <Button asChild variant="outline">
            <Link
              to="/p/$project/a/$asset"
              params={{ project: asset.projectSlug, asset: asset.slug }}
              search={{ v: undefined }}
            >
              {t("compare.chooseAction")}
            </Link>
          </Button>
        </EmptyState>
      ) : (
        <Versions asset={asset} a={a} b={b} />
      )}
    </div>
  );
}

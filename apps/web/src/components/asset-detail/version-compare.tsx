import type { Asset, Version } from "@kiste/api";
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
import { hardError, isNotFound } from "@/lib/errors";
import { viewableImage } from "@/lib/version-info";

const MODES = ["side", "slider"] as const;
type Mode = (typeof MODES)[number];

/**
 * Eine Seite des Vergleichs: Versionsnummer, Datum, Ersteller und Notiz, darunter (nebeneinander) der Viewer
 * dieser Version. Die Viewer sind dieselben wie auf der Detailseite. `as` ist die Ebene der Überschrift mit der
 * Versionsnummer (der Eingang setzt sie unter den Namen des Eintrags). Mit `bare` steht nur der Viewer da, die Überschrift
 * bleibt für Screenreader (das Handy: Der Umschalter nennt die Version, das Bild bekommt den Platz).
 */
export function Side({
  asset,
  version,
  viewer,
  bare = false,
  as: Heading = "h2",
}: {
  asset: Asset;
  version: Version;
  viewer: boolean;
  bare?: boolean;
  as?: "h2" | "h3";
}) {
  const { t } = useTranslation();
  const heading = useId();
  // Die Viewer benennen sich nach dem Asset. Je Seite mit der Versionsnummer, sonst trügen beide denselben Namen.
  const name = t("compare.versionName", { name: asset.name, number: version.number });
  const named = useMemo(() => ({ ...asset, name }), [asset, name]);

  return (
    <section aria-labelledby={heading} className="grid min-w-0 gap-2">
      {bare ? (
        <Heading id={heading} className="sr-only">
          {t("assetDetail.versions.number", { number: version.number })}
        </Heading>
      ) : (
        <div className="grid gap-1 rounded-lg border p-2 text-sm">
          <div className="flex flex-wrap items-center gap-1.5">
            <Heading id={heading} className="font-medium">
              {t("assetDetail.versions.number", { number: version.number })}
            </Heading>
            {version.number === asset.currentVersion && (
              <Badge>{t("assetDetail.versions.current")}</Badge>
            )}
            <StatusBadge status={version.status} />
          </div>
          <VersionByline version={version} />
          <VersionNote version={version} />
        </div>
      )}
      {viewer && <Viewer asset={named} version={version} />}
    </section>
  );
}

/** Beide Versionen sind geladen: ihre Seiten, bei Bildern der Schieberegler als zweite Ansicht, dazu die Metadaten-Unterschiede. */
function Compared({ asset, a, b }: { asset: Asset; a: Version; b: Version }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>("side");
  // Den Schieberegler gibt es nur, wenn beide Versionen Bilder sind, die der Browser darstellt.
  const slidable = !!viewableImage(a) && !!viewableImage(b);
  const slider = slidable && mode === "slider";

  return (
    <div className="grid gap-4">
      {slidable && (
        <fieldset className="flex min-w-0 flex-wrap gap-1.5">
          <legend className="sr-only">{t("compare.mode.label")}</legend>
          {MODES.map((one) => (
            <Button
              key={one}
              variant={mode === one ? "default" : "outline"}
              size="sm"
              aria-pressed={mode === one}
              onClick={() => setMode(one)}
            >
              {t(`compare.mode.${one}`)}
            </Button>
          ))}
        </fieldset>
      )}
      {/* Auf dem Handy untereinander, ab `lg` nebeneinander. */}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Side asset={asset} version={a} viewer={!slider} />
        <Side asset={asset} version={b} viewer={!slider} />
      </div>
      {slider && <CompareSlider asset={asset} a={a} b={b} />}
      <MetadataDiff a={a} b={b} />
    </div>
  );
}

/** Lädt die beiden Versionen einzeln (nicht die Liste aller mit ihren Metadaten) und zeigt Ladezustand oder Fehler. */
function Versions({ asset, a, b }: { asset: Asset; a: number; b: number }) {
  const { t } = useTranslation();
  const first = useVersion(asset.id, a);
  const second = useVersion(asset.id, b);

  // Schlägt nur das Auffrischen fehl, bleibt der Vergleich mit dem letzten Stand stehen (`hardError`).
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
  // Mit anderen Versionen beginnt alles neu (Ansicht, Schieberegler), statt Zustand der vorigen zu behalten.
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
 * Vergleich zweier Versionen eines Assets (F-13): `a` und `b` sind die Versionsnummern aus der Adresse.
 * Fehlt eine oder sind beide gleich, bittet die Seite um die Auswahl in der Versionsliste.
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
          {/* Die Auswahl steht in der Versionsliste der Detailseite. */}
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

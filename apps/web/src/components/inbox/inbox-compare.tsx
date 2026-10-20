import type { Asset, Version } from "@kiste/api";
import { useTranslation } from "react-i18next";
import { CompareSlider } from "@/components/asset-detail/compare-slider";
import { Side } from "@/components/asset-detail/version-compare";
import { Segmented } from "@/components/sets/segmented";
import { viewableImage } from "@/lib/version-info";

/** Die Ansichten: nebeneinander, der Schieberegler (nur bei zwei Bildern) und nur die neue Version. */
export type CompareMode = "side" | "slider" | "only";

/**
 * Vorher und Nachher: die vorige Version `a` und die neue `b` des Eintrags, mit denselben Seiten, Viewern und demselben
 * Schieberegler wie die Vergleichsseite des Assets. Dazu „nur v(n)“, wenn der Vergleich stört. Gibt es keine vorige
 * Version, steht nur die neue da. Den Schieberegler gibt es nur, wenn beide Versionen Bilder sind, die der Browser zeigt;
 * ist er gewählt und es geht nicht, gilt „nebeneinander“.
 */
export function InboxCompare({
  asset,
  a,
  b,
  mode,
  onModeChange,
}: {
  asset: Asset;
  a: Version | undefined;
  b: Version;
  mode: CompareMode;
  onModeChange: (mode: CompareMode) => void;
}) {
  const { t } = useTranslation();
  const slidable = a !== undefined && !!viewableImage(a) && !!viewableImage(b);
  const shown: CompareMode =
    a === undefined ? "only" : mode === "slider" && !slidable ? "side" : mode;
  const modes: CompareMode[] =
    a === undefined ? [] : slidable ? ["side", "slider", "only"] : ["side", "only"];

  return (
    <section aria-label={t("inbox.compare.region")} className="grid gap-2">
      {modes.length > 0 && (
        <Segmented
          label={t("compare.mode.label")}
          value={shown}
          onChange={onModeChange}
          className="max-md:[&_button]:h-11"
          options={modes.map((one) => ({
            value: one,
            label:
              one === "only"
                ? t("inbox.compare.only", { number: b.number })
                : t(`compare.mode.${one}`),
          }))}
        />
      )}
      <div className="grid gap-3.5 rounded-xl bg-muted p-3.5">
        {shown === "only" || a === undefined ? (
          <Side asset={asset} version={b} viewer as="h3" />
        ) : (
          // Auf dem Handy untereinander, ab `lg` nebeneinander; im Schieberegler stehen nur die Köpfe, das Bild darunter.
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <Side asset={asset} version={a} viewer={shown === "side"} as="h3" />
            <Side asset={asset} version={b} viewer={shown === "side"} as="h3" />
          </div>
        )}
        {shown === "slider" && a !== undefined && <CompareSlider asset={asset} a={a} b={b} />}
      </div>
    </section>
  );
}

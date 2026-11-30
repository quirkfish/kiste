import type { Asset, Version } from "@kiste/api";
import { useTranslation } from "react-i18next";
import { CompareSlider } from "@/components/asset-detail/compare-slider";
import { Side } from "@/components/asset-detail/version-compare";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useWide } from "@/lib/hooks";
import { viewableImage } from "@/lib/version-info";

/**
 * Die Ansichten: nebeneinander, der Schieberegler (nur bei zwei Bildern) und nur die neue Version. Dazu `previous`, nur
 * die vorige Version: Das gibt es am Handy, wo man die Versionen nacheinander ansieht (`Version n−1 | Version n | Vergleich`).
 */
export type CompareMode = "side" | "slider" | "only" | "previous";

/**
 * Vorher und Nachher: die vorige Version `a` und die neue `b` des Eintrags, mit denselben Seiten, Viewern und demselben
 * Schieberegler wie die Vergleichsseite des Assets. Dazu „nur v(n)“, wenn der Vergleich stört. Gibt es keine vorige
 * Version, steht nur die neue da. Den Schieberegler gibt es nur, wenn beide Versionen Bilder sind, die der Browser zeigt;
 * ist er gewählt und es geht nicht, gilt „nebeneinander“.
 *
 * Am Handy (unter `lg`) zeigt ein Umschalter je eine Ansicht: die vorige Version, die neue (sie beginnt) oder den Vergleich
 * (der Schieberegler, sonst untereinander); das Bild steht ohne Rahmen da. Ohne `mode` gilt, was zum Gerät passt.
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
  mode: CompareMode | undefined;
  onModeChange: (mode: CompareMode) => void;
}) {
  const { t } = useTranslation();
  const wide = useWide();
  const slidable = a !== undefined && !!viewableImage(a) && !!viewableImage(b);
  const compared = slidable ? "slider" : "side";
  // Was gilt: am Rechner nebeneinander, am Handy die neue Version; `previous` kennt nur das Handy, `slider` nur das Bild.
  const wanted = mode ?? (wide ? "side" : "only");
  const shown: CompareMode =
    a === undefined
      ? "only"
      : wanted === "previous"
        ? wide
          ? "side"
          : "previous"
        : wanted === "slider" && !slidable
          ? "side"
          : wanted;
  const name = (number: number) => t("assetDetail.versions.number", { number });
  const options: { value: CompareMode; label: string }[] =
    a === undefined
      ? []
      : wide
        ? [
            { value: "side", label: t("compare.mode.side") },
            ...(slidable ? [{ value: "slider" as const, label: t("compare.mode.slider") }] : []),
            { value: "only", label: t("inbox.compare.only", { number: b.number }) },
          ]
        : [
            { value: "previous", label: name(a.number) },
            { value: "only", label: name(b.number) },
            { value: compared, label: t("inbox.compare.compare") },
          ];
  // Am Handy ist „Vergleich“ gewählt, wenn eine der beiden Ansichten mit zwei Versionen gilt.
  const pressed = !wide && (shown === "side" || shown === "slider") ? compared : shown;

  return (
    <section aria-label={t("inbox.compare.region")} className="grid gap-2">
      {options.length > 0 && (
        <SegmentedControl
          label={t("compare.mode.label")}
          value={pressed}
          onChange={onModeChange}
          className="max-lg:w-full max-lg:[&>button]:flex-1"
          options={options}
        />
      )}
      <div className="grid gap-3.5 rounded-xl bg-secondary p-3.5 max-lg:bg-transparent max-lg:p-0">
        {shown === "only" || a === undefined ? (
          <Side asset={asset} version={b} viewer bare={!wide} as="h3" />
        ) : shown === "previous" ? (
          <Side asset={asset} version={a} viewer bare as="h3" />
        ) : (
          // Auf dem Handy untereinander, ab `lg` nebeneinander; im Schieberegler stehen nur die Köpfe, das Bild darunter.
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <Side asset={asset} version={a} viewer={shown === "side"} bare={!wide} as="h3" />
            <Side asset={asset} version={b} viewer={shown === "side"} bare={!wide} as="h3" />
          </div>
        )}
        {shown === "slider" && a !== undefined && <CompareSlider asset={asset} a={a} b={b} />}
      </div>
    </section>
  );
}

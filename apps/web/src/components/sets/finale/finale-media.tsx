import type { Asset, Candidate } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { type Ref, useState } from "react";
import { useTranslation } from "react-i18next";
import { blobUrl } from "@/api";
import { ImageDisplay } from "@/components/asset-detail/image-display";
import { type ModelShare, ModelShareProvider } from "@/components/asset-detail/model-share";
import type { SharedImageView } from "@/components/asset-detail/use-image-view";
import { previewOf, versionImage } from "@/components/asset-detail/version-image";
import { Viewer } from "@/components/asset-detail/viewer";
import type { PointHandle } from "@/components/pins/pins-provider";
import { usePins } from "@/components/pins/pins-provider";
import { Skeleton } from "@/components/ui/skeleton";
import { type AssetSource, sessionSource } from "@/lib/asset-source";
import { isModel } from "@/lib/model-source";
import { viewableImage } from "@/lib/version-info";

/**
 * Form der Bühne in einer Karte: im Verhältnis 4:3 (so sind die Bilder eines Laufs meist), bei breiten Karten nicht höher
 * als der Bildschirm erlaubt. Die Karten stehen so auf einer Höhe, und die Bühne wächst mit der Breite der Karte.
 */
export const CARD_STAGE = "aspect-[4/3] max-h-[min(55dvh,32rem)] min-h-40 w-full";

/** Was die 3D-Ansichten der Karten teilen: die Kamera, der Turntable, Drahtgitter und Licht (die Karte fügt Bühne und Werkzeug hinzu). */
export type FinaleModelView = Omit<ModelShare, "name" | "stageClassName" | "fallback" | "toolRef">;

/** Bild der Karte in voller Auflösung; die Vorschau steht beim ersten Anzeigen fest und wechselt nicht mehr mit. */
function CardImage({
  source: assetSource,
  set,
  candidate,
  preview,
  shared,
  toolRef,
}: {
  source: AssetSource;
  set: Asset;
  candidate: Candidate;
  preview: string | undefined;
  shared?: SharedImageView;
  toolRef?: Ref<PointHandle>;
}) {
  const { t } = useTranslation();
  const [previewSrc] = useState(preview);
  const pins = usePins();
  const source = versionImage(
    assetSource,
    set,
    candidate,
    previewSrc,
    t("sets.candidate", { number: candidate.number }),
  );
  if (!source) return null;
  return (
    <ImageDisplay
      {...source}
      pins={pins}
      shared={shared}
      toolRef={toolRef}
      compact
      stageClassName={CARD_STAGE}
    />
  );
}

/**
 * Die Vorschau eines Kandidaten in einer Karte des Finales: ein Bild über den Bild-Viewer, mit gekoppeltem Zoom und
 * Ausschnitt (`shared`) und dem Werkzeug für Punkte (`usePins`, `toolRef`); ein 3D-Modell im Viewer der Detailseite, mit
 * gemeinsamer Kamera, gemeinsamem Turntable, Drahtgitter und Licht (`model`) und demselben Werkzeug; alles andere (Text) im
 * Viewer der Detailseite. Wartet wie `ImageViewer` auf die Renditions, damit kein großes Original vor dem Thumbnail lädt.
 */
export function FinaleMedia({
  set,
  candidate,
  shared,
  model,
  toolRef,
}: {
  set: Asset;
  candidate: Candidate;
  shared?: SharedImageView;
  model: FinaleModelView;
  toolRef?: Ref<PointHandle>;
}) {
  const { t } = useTranslation();
  const image = viewableImage(candidate) !== undefined;
  const source = sessionSource(set.id, candidate.number);
  const renditions = useQuery({ ...source.renditions(), enabled: image });
  if (!image) {
    const viewer = <Viewer asset={set} version={candidate} />;
    if (!isModel(set, candidate)) return viewer;
    const name = t("sets.candidate", { number: candidate.number });
    // Ohne glTF und ohne 3D-Vorschau (`preview-glb`) gibt es nichts zu drehen: Dann steht das Thumbnail da, wenn es eines gibt.
    const fallback = candidate.thumbnailSha256 ? (
      <img
        src={blobUrl(candidate.thumbnailSha256)}
        alt={name}
        className={cn(CARD_STAGE, "rounded-xl border bg-muted/40 object-contain")}
      />
    ) : undefined;
    return (
      <ModelShareProvider value={{ ...model, name, stageClassName: CARD_STAGE, fallback, toolRef }}>
        {viewer}
      </ModelShareProvider>
    );
  }
  if (renditions.isPending) return <Skeleton className={`${CARD_STAGE} w-full`} />;
  return (
    <CardImage
      source={source}
      set={set}
      candidate={candidate}
      preview={previewOf(source, renditions.data)}
      shared={shared}
      toolRef={toolRef}
    />
  );
}

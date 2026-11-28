import type { Asset, Version } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { ChevronsLeftRightIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { renditionsQuery } from "@/api";
import { ImageDisplay } from "@/components/asset-detail/image-display";
import { previewOf, versionImage } from "@/components/asset-detail/version-image";
import { STAGE_SIZE } from "@/components/asset-detail/viewer-ui";
import { Skeleton } from "@/components/ui/skeleton";
import { sessionSource } from "@/lib/asset-source";
import { positionAt, type Rect, splitX, stepPosition } from "@/lib/compare-slider";

/**
 * Die Trennlinie über dem Bildrahmen: ein Regler (`role="slider"`), den Maus, Finger und Tasten verschieben
 * (Pfeile ±1 %, Bild auf/ab ±10 %, Pos1/Ende). `position` ist der Anteil der sichtbaren Bildfläche `rect` (Pixel
 * des Rahmens): Die Linie wandert nur über das Bild, nicht über den leeren Rand daneben, und jeder Schritt
 * ändert, was zu sehen ist. Ragt das Bild über den Rahmen hinaus, ist `rect` der ganze Rahmen. Links der Linie
 * ist Version `a` zu sehen. Ohne `rect` (Rahmen noch nicht gemessen) gibt es noch nichts zu bedienen. Auf dem
 * Handy gehört dem Griff nur das waagerechte Wischen (`touch-pan-y`); senkrecht scrollt die Seite, auch über ihm.
 */
function Divider({
  position,
  rect,
  onChange,
  a,
  b,
}: {
  position: number;
  rect: Rect | undefined;
  onChange: (position: number) => void;
  a: number;
  b: number;
}) {
  const { t } = useTranslation();
  const frame = useRef<HTMLDivElement>(null);
  // Abstand zwischen Zeiger und Linie beim Greifen, solange gezogen wird; sonst springt die Linie unter den Zeiger.
  const grab = useRef<number | null>(null);
  const percent = Math.round(position * 100);
  if (!rect) return null;

  /** Die Stelle des Zeigers im Rahmen, in Pixeln von dessen linker Kante. */
  const xOf = (clientX: number) => clientX - (frame.current?.getBoundingClientRect().left ?? 0);
  const move = (clientX: number) => {
    const next = positionAt(xOf(clientX) - (grab.current ?? 0), rect);
    if (next !== undefined) onChange(next);
  };
  const release = () => {
    grab.current = null;
  };
  const label = "absolute rounded bg-background/85 px-1.5 py-0.5 text-foreground text-xs shadow-sm";
  const [left, top] = [rect.left + 8, rect.top + 8];

  return (
    <div ref={frame} className="pointer-events-none absolute inset-0">
      <span aria-hidden className={label} style={{ left, top }}>
        {t("assetDetail.versions.number", { number: a })}
      </span>
      <span
        aria-hidden
        className={`${label} -translate-x-full`}
        style={{ left: rect.left + rect.width - 8, top }}
      >
        {t("assetDetail.versions.number", { number: b })}
      </span>
      {/* Die Trefferfläche ist breiter als die Linie, damit ein Finger sie trifft. */}
      <div
        role="slider"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-label={t("compare.slider.label", { a, b })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={t("compare.slider.value", { a, b, left: percent, right: 100 - percent })}
        className="group pointer-events-auto absolute inset-y-0 w-11 -translate-x-1/2 cursor-ew-resize touch-pan-y outline-none"
        style={{ left: splitX(position, rect) }}
        onPointerDown={(event) => {
          // Maus: nur die linke Taste; Touch und Stift haben keine „falsche“ Taste.
          if (event.pointerType === "mouse" && event.button !== 0) return;
          // Der Rahmen würde sonst das Bild verschieben.
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          grab.current = xOf(event.clientX) - splitX(position, rect);
        }}
        onPointerMove={(event) => {
          if (grab.current !== null) move(event.clientX);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onKeyDown={(event) => {
          // Browser-Kürzel bleiben dem Browser.
          if (event.ctrlKey || event.metaKey || event.altKey) return;
          const next = stepPosition(position, event.key);
          if (next === undefined) return;
          // Die Pfeile würden sonst auch das Bild im Rahmen verschieben.
          event.preventDefault();
          event.stopPropagation();
          onChange(next);
        }}
      >
        <span
          aria-hidden
          className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgb(0_0_0/0.4)]"
        />
        <span
          aria-hidden
          className="absolute top-1/2 left-1/2 grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border bg-background text-foreground shadow-md group-focus-visible:ring-3 group-focus-visible:ring-ring/50"
        >
          <ChevronsLeftRightIcon className="size-4" />
        </span>
      </div>
    </div>
  );
}

/** Das Asset, so weit der Vergleich es liest (die Seite des Assets und der Durchgang geben es so). */
type CompareAsset = Pick<Asset, "id" | "name">;

function Images({
  asset,
  a,
  b,
  previews,
}: {
  asset: CompareAsset;
  a: Version;
  b: Version;
  previews: [string | undefined, string | undefined];
}) {
  const { t } = useTranslation();
  const [position, setPosition] = useState(0.5);
  // Wie im Bild-Viewer: Ein später erzeugtes Thumbnail würde das laufende Laden des Originals abbrechen.
  const [[previewA, previewB]] = useState(previews);
  const name = (version: Version) =>
    t("compare.versionName", { name: asset.name, number: version.number });
  const first = versionImage(sessionSource(asset.id, a.number), asset, a, previewA, name(a));
  const second = versionImage(sessionSource(asset.id, b.number), asset, b, previewB, name(b));
  if (!first || !second) return null;

  return (
    <ImageDisplay {...first} overlay={second} split={position}>
      {(visible) => (
        <Divider
          position={position}
          rect={visible}
          onChange={setPosition}
          a={a.number}
          b={b.number}
        />
      )}
    </ImageDisplay>
  );
}

/**
 * Schieberegler-Vergleich zweier Bild-Versionen (F-13): beide Bilder liegen übereinander, links der Trennlinie
 * ist `a` zu sehen, rechts `b`. Sie teilen Zoom und Lage und haben dieselbe Anzeigegröße. Wartet wie der
 * Bild-Viewer auf die Renditions, damit kein großes Original vor seinem Thumbnail geladen wird. Beginnt mit
 * `key` neu, wenn sich eine der Versionen ändert.
 */
export function CompareSlider({ asset, a, b }: { asset: CompareAsset; a: Version; b: Version }) {
  const first = useQuery(renditionsQuery(asset.id, a.number));
  const second = useQuery(renditionsQuery(asset.id, b.number));
  if (first.isPending || second.isPending) return <Skeleton className={`${STAGE_SIZE} w-full`} />;
  return (
    <Images
      asset={asset}
      a={a}
      b={b}
      previews={[
        previewOf(sessionSource(asset.id, a.number), first.data),
        previewOf(sessionSource(asset.id, b.number), second.data),
      ]}
    />
  );
}

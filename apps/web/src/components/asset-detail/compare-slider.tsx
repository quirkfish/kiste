import type { Asset, Version } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { ChevronsLeftRightIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { renditionsQuery } from "@/api";
import { ImageDisplay } from "@/components/asset-detail/image-display";
import { previewOf, versionImage } from "@/components/asset-detail/version-image";
import type { ViewerVersion } from "@/components/asset-detail/viewer";
import { STAGE_SIZE, StageSkeleton } from "@/components/asset-detail/viewer-ui";
import { sessionSource } from "@/lib/asset-source";
import { positionAt, type Rect, splitX, stepPosition } from "@/lib/compare-slider";

/** One side of the comparison for the slider. */
type Side = { number: number; name?: string };

/**
 * The divider over the image frame: a slider (`role="slider"`) moved by mouse, finger and keys (arrows ±1 %, Page
 * Up/Down ±10 %, Home/End). `position` is the fraction of the visible image area `rect` (frame pixels): the line moves
 * only across the image, not across the empty margin beside it, so every step changes what is visible. If the image
 * overflows the frame, `rect` is the whole frame. Version `a` is visible left of the line. Without `rect` (frame not
 * measured yet) there is nothing to operate. On phones the handle owns only horizontal swipes (`touch-pan-y`);
 * vertical swipes scroll the page, even over it.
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
  /** The two sides: version number and, where it is not "Version n", a name of its own ("Before · v2", "#3"). */
  a: Side;
  b: Side;
}) {
  const { t } = useTranslation();
  const chip = (side: Side) =>
    side.name ?? t("assetDetail.versions.number", { number: side.number });
  const named = a.name !== undefined || b.name !== undefined;
  const spoken = { a: named ? chip(a) : a.number, b: named ? chip(b) : b.number };
  const frame = useRef<HTMLDivElement>(null);
  // Offset between pointer and line when grabbed, kept while dragging; otherwise the line would jump under the pointer.
  const grab = useRef<number | null>(null);
  const percent = Math.round(position * 100);
  if (!rect) return null;

  /** The pointer's position in the frame, in pixels from its left edge. */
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
        {chip(a)}
      </span>
      <span
        aria-hidden
        className={`${label} -translate-x-full`}
        style={{ left: rect.left + rect.width - 8, top }}
      >
        {chip(b)}
      </span>
      {/* The hit area is wider than the line so a finger can hit it. */}
      <div
        role="slider"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-label={t(named ? "compare.slider.labelNamed" : "compare.slider.label", spoken)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={t(named ? "compare.slider.valueNamed" : "compare.slider.value", {
          ...spoken,
          left: percent,
          right: 100 - percent,
        })}
        className="group pointer-events-auto absolute inset-y-0 w-11 -translate-x-1/2 cursor-ew-resize touch-pan-y outline-none"
        style={{ left: splitX(position, rect) }}
        onPointerDown={(event) => {
          // Mouse: left button only; touch and pen have no "wrong" button.
          if (event.pointerType === "mouse" && event.button !== 0) return;
          // Otherwise the frame would pan the image.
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
          // Browser shortcuts stay with the browser.
          if (event.ctrlKey || event.metaKey || event.altKey) return;
          const next = stepPosition(position, event.key);
          if (next === undefined) return;
          // Otherwise the arrows would also pan the image in the frame.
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
          className="absolute top-1/2 left-1/2 grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border bg-background text-foreground shadow-md group-focus-visible:ring-3 group-focus-visible:ring-ring"
        >
          <ChevronsLeftRightIcon className="size-4" />
        </span>
      </div>
    </div>
  );
}

/** The asset, as far as the comparison reads it (as the asset page and the pass provide it). */
type CompareAsset = Pick<Asset, "id" | "name">;

/** A version in the comparison: one of the asset's or a candidate of a set (whose files live under the set's ID). */
type CompareVersion = Pick<Version, "number"> & ViewerVersion;

/**
 * The sides of the comparison: `b` belongs to `bAsset` (default: `asset`), e.g. a candidate next to the target's
 * current version on a set's page. `names` replaces the side names ("Version 2") on the slider and, without `bAlt`, the
 * right side's alt text; `bAlt` gives it its own when the short name alone says nothing ("#3").
 */
type CompareProps = {
  asset: CompareAsset;
  a: CompareVersion;
  b: CompareVersion;
  bAsset?: CompareAsset;
  names?: { a: string; b: string };
  bAlt?: string;
};

function Images({
  asset,
  a,
  b,
  bAsset = asset,
  names,
  bAlt,
  previews,
}: CompareProps & { previews: [string | undefined, string | undefined] }) {
  const { t } = useTranslation();
  const [position, setPosition] = useState(0.5);
  // As in the image viewer: a thumbnail generated later would abort the ongoing load of the original.
  const [[previewA, previewB]] = useState(previews);
  const alt = (owner: CompareAsset, version: CompareVersion) =>
    t("compare.versionName", { name: owner.name, number: version.number });
  const first = versionImage(sessionSource(asset.id, a.number), asset, a, previewA, alt(asset, a));
  const second = versionImage(
    sessionSource(bAsset.id, b.number),
    bAsset,
    b,
    previewB,
    bAlt ?? names?.b ?? alt(bAsset, b),
  );
  if (!first || !second) return null;

  return (
    <ImageDisplay {...first} overlay={second} split={position}>
      {(visible) => (
        <Divider
          position={position}
          rect={visible}
          onChange={setPosition}
          a={{ number: a.number, name: names?.a }}
          b={{ number: b.number, name: names?.b }}
        />
      )}
    </ImageDisplay>
  );
}

/**
 * Slider comparison of two image versions (F-13): both images lie on top of each other, `a` is visible left of the
 * divider, `b` to the right. They share zoom and position and have the same display size. Like the image viewer it
 * waits for the renditions so no large original loads before its thumbnail. Restarts via `key` when either version
 * changes.
 */
export function CompareSlider(props: CompareProps) {
  const { asset, a, b, bAsset = asset } = props;
  const first = useQuery(renditionsQuery(asset.id, a.number));
  const second = useQuery(renditionsQuery(bAsset.id, b.number));
  if (first.isPending || second.isPending) return <StageSkeleton size={STAGE_SIZE} />;
  return (
    <Images
      {...props}
      previews={[
        previewOf(sessionSource(asset.id, a.number), first.data),
        previewOf(sessionSource(bAsset.id, b.number), second.data),
      ]}
    />
  );
}

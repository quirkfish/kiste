// Building blocks shared by the viewers. A separate file so that no viewer chunk pulls in another.

import { type ComponentProps, type RefObject, useLayoutEffect } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Stage } from "@/components/ui/stage";
import { WIDE } from "@/lib/hooks";
import { cn } from "@/lib/utils";

/**
 * Marker for the element that carries the stage height (in `STAGE_SIZE`, `MODEL_STAGE_SIZE`, `STAGE_MAX_SIZE`); has no
 * rule of its own. `useStageFit` uses it to find what part of the measured area goes to the stage.
 */
export const STAGE_FIT = "stage-fit";
/**
 * Size of the frame: tall enough to view, but never taller than the screen. A page that has to fit more next to the
 * stage into one window on desktop (pass, asset page, set page) feeds `--stage-height` from the layout
 * (`useStageFit`).
 */
export const STAGE_SIZE = `${STAGE_FIT} h-[var(--stage-height,min(70dvh,48rem))] min-h-72 lg:min-h-40`;
/**
 * Size of the 3D stage. From `md` like `STAGE_SIZE`; below that lower: on phones the stage fills the full width, and a
 * finger on it rotates the model (in every direction) instead of scrolling the page. For the page to remain scrollable,
 * there must be room next to the stage, i.e. above and below. 40 % of the height (at 375 × 812: 325 px; the header takes
 * 56 px, the remaining ~430 px are for the toolbar and the panels below) leaves more than half the screen free for
 * swiping and is tall enough to judge the model; at 70 % barely 190 px would remain. The lower bound (16 rem) keeps the
 * stage usable in a low window, the upper bound (24 rem) limits it in a tall but still narrow one.
 */
export const MODEL_STAGE_SIZE = `${STAGE_FIT} h-[min(40dvh,24rem)] min-h-64 md:h-[var(--stage-height,min(70dvh,48rem))] md:min-h-72 lg:min-h-40`;
/**
 * On phones (below `lg`) the stage takes the shape of the content instead of the fixed height of `STAGE_SIZE`: a 4:3
 * image or a portrait video does not sit in a much taller or flatter stage between empty bands. The ratio comes from
 * the caller as `--stage-ratio` (`"<width> / <height>"`, CSSOM); the height stays bounded.
 */
export const STAGE_HUG =
  "max-lg:aspect-(--stage-ratio) max-lg:h-auto max-lg:max-h-[min(70dvh,48rem)] max-lg:min-h-40";
/** Like `STAGE_SIZE`, but only as an upper bound: for content that is as tall as it is (text) and then scrolls. */
export const STAGE_MAX_SIZE = `${STAGE_FIT} max-h-[var(--stage-height,min(70dvh,48rem))]`;

/**
 * Classes of the area for `useStageFit` on desktop: if the viewer needs more than the area (the stage is at its minimum
 * height, or it shows a form such as the sprite sheet grid), the area scrolls instead of running under bars and
 * buttons. The 4 px padding (with an equal negative margin) keeps focus rings at the edge visible.
 */
export const STAGE_SLOT = "lg:-m-1 lg:overflow-y-auto lg:p-1";

/**
 * The height the stage gets for a measured area: the area minus what the content needs besides the stage (toolbar,
 * video controls, version strip). `content` is the height of the content, `stage` that of the stage within it; their
 * difference does not depend on the stage height, so the calculation does not oscillate.
 */
export const fitStageHeight = (slot: number, content: number, stage: number) =>
  Math.max(0, Math.floor(slot - (content - stage)));

/**
 * Feeds `--stage-height` on desktop (from `lg`) from the layout instead of fixed offsets: `slot` is an area whose height
 * is determined by the layout alone (in a window-height column, what remains next to header, bars and buttons, with
 * `h-0 basis-0 grow` and a minimum height, never from the content; `STAGE_SLOT`), `content` is the content inside it
 * at its natural height. The stage (the element with `STAGE_FIT`) gets what remains next to the rest of the content.
 * Measured when the area changes and when the viewer swaps its stage (it loads lazily); without a stage and on phones
 * the default of `STAGE_SIZE` applies.
 */
export function useStageFit(
  slot: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
  active = true,
) {
  useLayoutEffect(() => {
    const outer = slot.current;
    const inner = content.current;
    if (!outer || !inner || !active) return;
    // What was measured last: stage, height of the area and height of everything except the stage.
    let last: { stage: Element; slot: number; chrome: number } | undefined;
    const fit = () => {
      const stage = inner.querySelector(`.${STAGE_FIT}`);
      // Below `lg` the area switches its classes and with them its size: the `ResizeObserver` reports that.
      if (!stage || !(window.matchMedia?.(WIDE).matches ?? true)) {
        outer.style.removeProperty("--stage-height");
        last = undefined;
        return;
      }
      const { paddingTop, paddingBottom } = getComputedStyle(outer);
      const slotHeight =
        outer.clientHeight - Number.parseFloat(paddingTop) - Number.parseFloat(paddingBottom);
      const contentHeight = inner.getBoundingClientRect().height;
      const stageHeight = stage.getBoundingClientRect().height;
      const chrome = contentHeight - stageHeight;
      // If only the rest grows around a stage that is already in place (a hint while placing a pin, the sprite grid
      // form), the stage stays as it is and the area scrolls: the image does not jump under the pointer.
      // Recalculate for a new stage (the viewer has loaded), a different area height and when the rest shrinks.
      if (
        last &&
        last.stage === stage &&
        Math.abs(last.slot - slotHeight) < 1 &&
        chrome >= last.chrome
      ) {
        return;
      }
      last = { stage, slot: slotHeight, chrome };
      const next = `${fitStageHeight(slotHeight, contentHeight, stageHeight)}px`;
      if (outer.style.getPropertyValue("--stage-height") !== next) {
        outer.style.setProperty("--stage-height", next);
      }
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(fit);
    resize.observe(outer);
    resize.observe(inner);
    const mutation = new MutationObserver(fit);
    mutation.observe(inner, { childList: true, subtree: true });
    return () => {
      resize.disconnect();
      mutation.disconnect();
      outer.style.removeProperty("--stage-height");
    };
  }, [slot, content, active]);
}

/**
 * Toolbar button; `label` is name and tooltip, `hint` the matching key. With `pressed` it is a toggle: the state is in
 * `aria-pressed` and shows as a filled button. With `atLimit` it has nothing left to do (zoom is at its limit) but keeps
 * focus: `aria-disabled` instead of `disabled`, which would lose focus as soon as the button itself reaches the limit.
 * It looks disabled and does nothing on click, Enter and Space; screen readers say "unavailable". When pressed it does
 * not shift down by a pixel like an active button (`!`, because the base button sets it with higher specificity).
 */
export function ToolButton({
  label,
  hint,
  pressed,
  atLimit,
  className,
  onClick,
  ...props
}: { label: string; hint?: string; pressed?: boolean; atLimit?: boolean } & Omit<
  ComponentProps<typeof Button>,
  "aria-label" | "aria-pressed"
>) {
  return (
    <Button
      type="button"
      variant={pressed ? "default" : "outline"}
      size="icon-sm"
      aria-label={label}
      aria-pressed={pressed}
      aria-disabled={atLimit || undefined}
      title={hint ? `${label} (${hint})` : label}
      className={cn(atLimit && "cursor-default opacity-50 hover:bg-card", className)}
      onClick={atLimit ? undefined : onClick}
      {...props}
    />
  );
}

/**
 * Placeholder for a stage while its viewer or its data load: already the dark stage at the size it will have
 * (`size`, e.g. `STAGE_SIZE`), with a muted pulse inside. That way no light area flashes in the light theme, and the
 * page does not jump.
 */
export function StageSkeleton({ size }: { size: string }) {
  return (
    <Stage data-slot="stage-skeleton" aria-busy className={cn(size, "w-full")}>
      <Skeleton className="size-full rounded-none" />
    </Stage>
  );
}

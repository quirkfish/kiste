import type { Asset, Candidate, Version } from "@quirkfish/kiste-api";
import { LayoutGridIcon } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CompareSlider } from "@/components/asset-detail/compare-slider";
import { MetadataPanel } from "@/components/asset-detail/metadata-panel";
import { OrientationEditProvider } from "@/components/asset-detail/model-orientation";
import { VersionByline } from "@/components/asset-detail/version-byline";
import { Viewer } from "@/components/asset-detail/viewer";
import { STAGE_SLOT, useStageFit } from "@/components/asset-detail/viewer-ui";
import { CommentsPanel } from "@/components/comments/comments-panel";
import { Pins, PinsProvider } from "@/components/pins/pins-provider";
import { CandidateBadges, Kbd } from "@/components/sets/candidate-badges";
import { SpriteEditProvider } from "@/components/sprite/sprite-edit";
import { Button } from "@/components/ui/button";
import type { CandidateState } from "@/lib/candidates";
import { fileName } from "@/lib/candidates";
import { useFocusOnMount } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { seedOf, viewableImage } from "@/lib/version-info";

/**
 * "Before" on a set's page: the target's current version, to hold a candidate against. `name` appears on the image and
 * in the line above the stage ("Before · v2").
 */
export type SetBefore = { target: { id: string; name: string }; version: Version; name: string };

/**
 * What is on the stage: the candidate in the asset page's viewer (with the set's points, sprite and orientation), or
 * with `before` the comparison. If both are images the browser can show, it is the slider (Before on the left, the
 * candidate on the right, F-13); otherwise "Before" stands alone on the stage without points (`Pins` empty): neither the
 * candidate's markers nor "Place a point".
 */
function CandidateStage({
  set,
  candidate,
  candidates,
  before,
}: {
  set: Asset;
  candidate: Candidate;
  candidates: readonly Candidate[];
  before?: SetBefore;
}) {
  const { t } = useTranslation();
  if (before) {
    if (viewableImage(before.version) && viewableImage(candidate)) {
      return (
        <CompareSlider
          key={`${before.version.id}/${candidate.id}`}
          asset={before.target}
          a={before.version}
          b={candidate}
          bAsset={set}
          names={{ a: before.name, b: `#${candidate.number}` }}
          bAlt={t("sets.origin.candidate", { number: candidate.number, name: set.name })}
        />
      );
    }
    // No points: the candidate's do not belong on the target, and a new point would be stored on the candidate with a
    // position in the target.
    return (
      <Pins.Provider value={null}>
        <Viewer asset={{ ...before.target, type: set.type }} version={before.version} />
      </Pins.Provider>
    );
  }
  return (
    <SpriteEditProvider asset={set} shown={candidate} candidates={candidates}>
      <OrientationEditProvider asset={set} shown={candidate}>
        <Viewer asset={set} version={candidate} />
      </OrientationEditProvider>
    </SpriteEditProvider>
  );
}

/**
 * Large view of a candidate (F-21, F-23; ADR 0029, section 5): at the top the way back to the contact sheet (Esc), the
 * heading, the badges (agent's favorite, picked, kept), file name, seed and provenance; below, on the left the stage
 * with the candidate (or the comparison with "Before"), on the right `facts` (the set's details), metadata and the
 * comments with points on this candidate; under both, across the full width, `bar` (filmstrip and verdict keys, so
 * they fit in one row). On phones everything is in one column with `bar` last so it can stick to the bottom edge. When
 * the view comes from the grid (`focusHeading`), its heading takes focus: the tile that had it is gone, and the screen
 * reader reads where focus is now.
 */
export function CandidateView({
  set,
  candidate,
  candidates,
  state,
  target,
  before,
  facts,
  bar,
  focusHeading = false,
  onBack,
}: {
  set: Asset;
  candidate: Candidate;
  /** All candidates of the set (for the versions in the comments area and the total count). */
  candidates: readonly Candidate[];
  state: CandidateState;
  /** The set's target as `project/asset`, for the pick's link ("Picked", before a decision the favorite). */
  target: string | null;
  /** With "Before" the comparison is on the stage. */
  before?: SetBefore;
  /** At the top of the right column, above the metadata: the set's details (desktop). */
  facts?: ReactNode;
  /** Below the stage and right column: filmstrip and verdict keys; as a child of the grid it places itself (`lg:col-span-2`). */
  bar?: ReactNode;
  /** Focus moves to the heading on mount (only the first render's value counts). */
  focusHeading?: boolean;
  /** Back to the grid (Esc). */
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnMount(focusHeading, heading);
  const seed = seedOf(candidate);
  const name = fileName(candidate);
  const stageSlot = useRef<HTMLDivElement>(null);
  const stageContent = useRef<HTMLDivElement>(null);
  useStageFit(stageSlot, stageContent);

  return (
    // On phones without boxes of its own (`contents`): the bar then sticks within the frame of the whole page, not just
    // below this view's header. In landscape the grid's edge would otherwise hold it too low (it is taller than the space below).
    <div
      data-slot="candidate-view"
      className="grid min-w-0 gap-3 max-lg:contents lg:flex lg:flex-1 lg:flex-col"
    >
      {/* On desktop one row where the width allows: back, heading, badges, file name, seed and provenance. On phones
          two rows as before (`contents`). */}
      <div className="min-w-0 max-lg:contents lg:flex lg:items-center lg:gap-x-4">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 lg:shrink-0">
          <Button type="button" variant="outline" aria-keyshortcuts="Escape" onClick={onBack}>
            <LayoutGridIcon />
            {/* On phones only the icon: the space belongs to the title. */}
            <span className="max-md:sr-only">{t("sets.single.back")}</span>
            <Kbd>Esc</Kbd>
          </Button>
          {/* `tabIndex={-1}`: focusable by script, not in the tab order; no outline, it is not a control. */}
          <h2 ref={heading} tabIndex={-1} className="type-row-title outline-none">
            {t("sets.single.title", { number: candidate.number, total: candidates.length })}
          </h2>
          <CandidateBadges candidate={candidate} state={state} target={target} />
        </div>
        {/* Single-line on desktop: a long file name is truncated (in full in `title` and for screen readers) instead
            of wrapping the line and shrinking the stage. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-sm lg:flex-1 lg:flex-nowrap lg:justify-end">
          {name && (
            <p title={name} className="mono text-muted-foreground lg:min-w-0 lg:truncate">
              {name}
            </p>
          )}
          {seed && (
            <p className="lg:shrink-0 lg:whitespace-nowrap">
              <span className="text-muted-foreground">{t("assetDetail.metadata.fact.seed")} </span>
              <span className="font-medium font-mono">{seed}</span>
            </p>
          )}
          <div className="lg:shrink-0 lg:whitespace-nowrap">
            <VersionByline version={candidate} />
          </div>
        </div>
      </div>
      <PinsProvider asset={set} shown={candidate}>
        {/* On desktop this grid fills the space below the header (`basis-0 grow`): on the left the stage with the rest
            next to the "Before" line and toolbar (`useStageFit`), on the right details, metadata and comments, which
            scroll inside it; below, the bar across both columns.
            Neither column contributes to the height (`h-0 min-h-full`), so it never derives from the content. The stage
            row is at least 15 rem tall (toolbar, "Before" line and 10 rem of stage); below that the page scrolls instead
            of the stage sliding under the bar. */}
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-4 max-lg:contents lg:grow lg:basis-0 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[minmax(15rem,1fr)_auto]">
          <div ref={stageSlot} className={cn("min-w-0 lg:h-0 lg:min-h-full", STAGE_SLOT)}>
            <div ref={stageContent} className="grid min-w-0 gap-2">
              {before && (
                <p data-slot="set-before" className="text-muted-foreground text-sm">
                  {t("sets.before.showing", {
                    before: before.name,
                    target: before.target.name,
                    number: candidate.number,
                  })}
                </p>
              )}
              <CandidateStage
                set={set}
                candidate={candidate}
                candidates={candidates}
                before={before}
              />
            </div>
          </div>
          {/* In landscape with little height the filmstrip follows the stage right away; details and comments after it. */}
          <div className="grid min-w-0 content-start gap-4 lg:relative lg:-mx-1 lg:h-0 lg:min-h-full lg:overflow-y-auto lg:px-1 lg:pb-1 max-lg:[@media(max-height:30rem)]:order-1">
            {facts}
            <MetadataPanel version={candidate} />
            {/* With `key`: a comment in progress belongs to this candidate, not to the next one you page to. */}
            <CommentsPanel key={candidate.id} asset={set} versions={candidates} shown={candidate} />
          </div>
          {/* A direct child of the grid, not wrapped: only then does it stick to the bottom on phones (`sticky` works in the grid). */}
          {bar}
        </div>
      </PinsProvider>
    </div>
  );
}

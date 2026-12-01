import { useTranslation } from "react-i18next";
import type { CastEntry } from "@/lib/cast";
import { useWide } from "@/lib/hooks";
import {
  markLabel,
  type PassMarks,
  type ProgressTone,
  progressTally,
  progressTone,
} from "@/lib/pass";
import { cn } from "@/lib/utils";

/**
 * The verdict colours (ADR 0029, section 5): confirmed green, re-picked signal blue, none fit red, commented yellow, open
 * neutral. `colors.test.ts` checks that they stand out from the workspace and the card (3:1).
 */
const TONES: Record<ProgressTone, string> = {
  confirmed: "bg-state-game-fg",
  repicked: "bg-signal",
  none: "bg-destructive",
  commented: "bg-state-attn-fg",
  open: "bg-border",
};

/**
 * Up to this many assets each gets its own segment with a jump; beyond that the segments would be narrower than about
 * 6 px, and hundreds of tab stops would precede the content (a first pass can easily have 250 assets).
 */
export const PROGRESS_BUTTONS = 40;

/** From this many pieces on they have no gap: a 1 px gap would be wider than the piece. */
const GAPLESS = 120;

/**
 * The pass progress (ADR 0029, section 5): up to `PROGRESS_BUTTONS` assets and in the wide view one segment per asset in
 * its verdict's colour, the current one outlined, a click jumps there (`onJump`); beyond that and on phones (below `lg`,
 * an 8 px segment is no target for a finger) a strip of equal-width pieces without jumping, the current one in the
 * project colour (`bg-crate`, the page's `data-crate`) and taller. The strip is hidden from screen readers; the counter
 * below names the numbers ("27 confirmed · 1 re-picked · 4 rejected · 8 commented · 240 open"), verdicts only with a
 * count above 0. `index` -1: no current one (at the end).
 */
export function ProgressStrip({
  entries,
  marks,
  index,
  onJump,
}: {
  entries: readonly CastEntry[];
  marks: PassMarks;
  index: number;
  onJump: (index: number) => void;
}) {
  const { t } = useTranslation();
  const wide = useWide();
  const jump = wide && entries.length <= PROGRESS_BUTTONS;
  const tally = progressTally(entries, marks);
  return (
    <div data-slot="pass-progress" className="grid min-w-0 gap-1.5">
      {jump ? (
        <nav aria-label={t("pass.progressLabel")} className="flex h-6 gap-0.5">
          {entries.map((entry, i) => {
            const mark = marks.get(entry.assetId);
            const tone = progressTone(mark);
            return (
              <button
                key={entry.assetId}
                type="button"
                data-mark={tone}
                aria-current={i === index ? "step" : undefined}
                aria-label={t("pass.jump", {
                  name: entry.name,
                  state: mark && tone !== "open" ? markLabel(t, mark) : t("pass.open"),
                })}
                onClick={() => onJump(i)}
                className={cn(
                  "min-w-0 max-w-10 flex-1 rounded-[3px] outline-none focus-visible:ring-3 focus-visible:ring-ring",
                  TONES[tone],
                  i === index && "ring-2 ring-foreground ring-offset-2 ring-offset-muted",
                )}
              />
            );
          })}
        </nav>
      ) : (
        <div
          aria-hidden
          data-slot="pass-progress-bar"
          className={cn("flex h-3 min-w-0 lg:h-4", entries.length < GAPLESS && "gap-px")}
        >
          {entries.map((entry, i) => {
            const tone = progressTone(marks.get(entry.assetId));
            return (
              <span
                key={entry.assetId}
                data-mark={tone}
                data-current={i === index ? "" : undefined}
                className={cn(
                  "min-w-0 flex-1 rounded-[1px]",
                  i === index ? "scale-y-150 bg-crate" : TONES[tone],
                )}
              />
            );
          })}
        </div>
      )}
      <p
        data-slot="pass-tally"
        className="relative flex flex-wrap gap-x-4 gap-y-0.5 text-muted-foreground text-xs"
      >
        {tally.map(({ tone, count }, i) => (
          <span key={tone} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2 rounded-[2px]", TONES[tone])} />
            {i > 0 && <span className="sr-only"> · </span>}
            {t(`pass.tally.${tone}`, { count })}
          </span>
        ))}
      </p>
    </div>
  );
}

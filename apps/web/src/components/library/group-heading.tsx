import { useTranslation } from "react-i18next";
import { formatDay } from "@/lib/format";
import type { TimeGroup } from "@/lib/time-groups";
import { cn } from "@/lib/utils";

/**
 * Hits scroll below the sticky heading, so whatever scrolls a hit or its link into view must keep this much distance
 * (`scroll-margin-top`).
 */
export const BELOW_HEADING = "scroll-mt-10";

/**
 * The surface around the groups: its own stacking context, so the headings lie above everything in the tiles
 * (checkbox, "Play") but below the selection bar and the preview.
 */
export const GROUPS = "isolate";

/**
 * Heading of a time group: "This morning", "Yesterday evening", "Friday, December 18", with the number of hits once it
 * is certain. It sticks to the top edge of the page's surface; the negative offset is the surface's padding (`main` in
 * `_app.tsx`).
 */
export function GroupHeading({
  group,
  id,
  columns,
  className,
}: {
  group: TimeGroup;
  id: string;
  /** Inside the hit table: the heading is a row whose only cell spans this many columns. */
  columns?: number;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const { label } = group;
  return (
    <div
      {...(columns !== undefined && { role: "row" })}
      className={cn("sticky -top-4 z-20 lg:-top-6", className)}
      data-time-group={group.key}
    >
      <div
        {...(columns !== undefined && { role: "cell", "aria-colspan": columns })}
        className="flex items-baseline gap-2"
      >
        <h2 id={id} className="font-semibold text-sm">
          {"part" in label
            ? t(`library.group.${label.day}.${label.part}`)
            : formatDay(group.iso, i18n.resolvedLanguage)}
        </h2>
        {group.count !== undefined && (
          <span className="text-muted-foreground text-xs tabular-nums">
            {t("library.group.count", { count: group.count })}
          </span>
        )}
      </div>
    </div>
  );
}

import { StarIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { Stage } from "@/components/ui/stage";
import { cn } from "@/lib/utils";

/** A frame in the filmstrip: a variant (version, candidate) with preview and number. */
export type FilmstripItem = {
  /** Unique within the strip; returned with `onSelect` and set as `data-item`. */
  id: string;
  /** What is shown large on the frame: the candidate number or a short key ("B"). */
  number: string;
  /** Small below it, e.g. the version ("v2"); optional. */
  caption?: string;
  /** The accessible name ("Candidate 2", "Before · v2"); the strip does not add favorite and selection to the name. */
  name: string;
  /** The preview (thumbnail, waveform); the strip gives it a 56 × 42 px box. */
  preview?: ReactNode;
  /** The agent's favorite: yellow badge with a star. If it belongs in the name, the caller includes it in `name`. */
  favorite?: boolean;
  /** The selected frame: white border and `aria-pressed`. */
  selected?: boolean;
  disabled?: boolean;
  /** The key for `aria-keyshortcuts` (`1`, `b`); the caller handles it. */
  keys?: string;
};

/**
 * The filmstrip (ADR 0029, section 5): the variants as a dark bar with sprocket holes top and bottom, each frame with a
 * number (Bricolage, 75 % width) and preview, the agent's favorite with a yellow badge, the selected one with a white
 * border. Many frames scroll horizontally; the selected one is scrolled into view.
 *
 * Interaction: every frame is a toggle (`aria-pressed`) and its own tab stop; selection by click, Enter or Space
 * (`onSelect`). The strip does not claim the arrow keys (no radio group like `SegmentedControl`): in the pass they page
 * through the assets (F-113). Shortcuts like `1`–`9` are handled by the caller and named in `keys`.
 *
 * The contract is narrow so the set page can use it too: entries, `onSelect`, a group name and `children` for whatever
 * follows the frames in the strip (e.g. a link).
 */
export function Filmstrip({
  label,
  items,
  onSelect,
  children,
  className,
}: {
  /** The group name ("Variants"). */
  label: string;
  items: readonly FilmstripItem[];
  onSelect: (id: string) => void;
  children?: ReactNode;
  className?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const selected = items.find((item) => item.selected)?.id;
  // Scroll the selected frame into view (selected with a digit, outside the visible part), horizontally only.
  useEffect(() => {
    const box = scroller.current;
    if (!box || selected === undefined) return;
    const cell = box.querySelector<HTMLElement>(`[data-item="${CSS.escape(selected)}"]`);
    if (!cell) return;
    const left = cell.offsetLeft - box.offsetLeft;
    if (left < box.scrollLeft || left + cell.offsetWidth > box.scrollLeft + box.clientWidth) {
      box.scrollTo?.({ left: left - (box.clientWidth - cell.offsetWidth) / 2 });
    }
  }, [selected]);
  return (
    <Stage
      role="group"
      aria-label={label}
      data-slot="filmstrip"
      surface="film"
      className={cn("film-perforation min-w-0 rounded-[18px]", className)}
    >
      {/* `relative`: otherwise an `sr-only` inside the scroller would widen the page. */}
      <div
        ref={scroller}
        className="relative flex min-w-0 items-center gap-1.5 overflow-x-auto px-3 py-[17px] [scrollbar-width:thin] max-lg:py-3"
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            data-item={item.id}
            aria-label={item.name}
            aria-pressed={item.selected ?? false}
            aria-keyshortcuts={item.keys}
            disabled={item.disabled}
            onClick={() => onSelect(item.id)}
            className={cn(
              "relative flex h-14 shrink-0 items-center gap-2 rounded-[3px] border bg-card pr-1.5 pl-2.5 text-stage-foreground outline-none transition-colors duration-80 hover:bg-accent focus-visible:outline-solid focus-visible:outline-3 focus-visible:outline-ring focus-visible:outline-offset-2 disabled:opacity-50 max-lg:h-11",
              item.selected && "border-stage-foreground ring-1 ring-stage-foreground",
            )}
          >
            <span aria-hidden className="grid min-w-4 justify-items-center leading-none">
              <span className="font-bold font-heading text-[17px] tracking-[0.06em] [font-stretch:75%]">
                {item.number}
              </span>
              {item.caption && (
                <span className="mt-0.5 font-mono text-[10px] text-stage-muted-foreground">
                  {item.caption}
                </span>
              )}
            </span>
            <span className="relative grid h-[42px] w-14 place-items-center overflow-hidden rounded-[2px] bg-secondary text-stage-muted-foreground max-lg:h-8 max-lg:w-[43px]">
              {item.preview}
            </span>
            {item.favorite && (
              <span
                aria-hidden
                data-slot="filmstrip-favorite"
                className="absolute top-0.5 right-0.5 grid h-4 place-items-center rounded-[2px] bg-stage-favorite px-1 text-stage-favorite-foreground"
              >
                <StarIcon className="size-2.5 fill-current" />
              </span>
            )}
          </button>
        ))}
        {children}
      </div>
    </Stage>
  );
}

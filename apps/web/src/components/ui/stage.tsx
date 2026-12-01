import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * The stage (ADR 0029, section 5): the dark neutral surface for everything that judges content (image, 3D, video,
 * audio, comparison, sprite), the same in both themes. The `stage` class in `index.css` redefines the semantic tokens
 * in the subtree (text, muted, line, ring, cards, fills, signal), so building blocks inside need no variants of their
 * own. Dark surfaces arise only here.
 *
 * Size and position are set by the caller (`className`): the size does not depend on the content (fixed height or
 * fixed ratio). If the stage itself is interactive (`role="application"`, `tabIndex`), it shows focus as a ring in
 * `stage-ring` on the inside edge: outside it would sit on the shell, where it would be too faint in the light theme,
 * and an inset shadow would lie beneath the content. With `asChild` the single child (e.g. a button) carries the stage;
 * `Slot` only appends the child's own classes instead of merging them with `cn`. To replace a stage class (surface,
 * radius), pass it as `className` to `Stage`, not to the child.
 *
 * `surface="film"` is the filmstrip's surface (`stage-film`, one step lighter than the stage); otherwise `stage`.
 */
function Stage({
  className,
  asChild = false,
  surface = "stage",
  ...props
}: React.ComponentProps<"div"> & { asChild?: boolean; surface?: "stage" | "film" }) {
  const Comp = asChild ? Slot.Root : "div";
  return (
    <Comp
      data-slot="stage"
      className={cn(
        "stage relative overflow-clip rounded-tile border text-foreground outline-none focus-visible:outline-solid focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ring",
        surface === "film" ? "bg-stage-film" : "bg-stage",
        className,
      )}
      {...props}
    />
  );
}

export { Stage };

import type { ReactNode, Ref } from "react";
import { useWide } from "@/lib/hooks";
import { cn } from "@/lib/utils";

/**
 * A bottom sheet while the page has its phone layout (below `lg`, also in landscape): the content sticks to the bottom
 * edge, padded around notch and home indicator (`env(safe-area-inset-*)`), and a scrim darkens the page behind it.
 * From `lg` it is just a block where it stands; the content never moves elsewhere, so its state survives rotating the
 * device. It does not trap focus, and a tap on the scrim does not close it: the content is a form that takes focus
 * itself and closes with "Cancel" (a tap outside would make a half-written text disappear).
 */
export function PhoneSheet({
  id,
  label,
  className,
  ref,
  children,
}: {
  /** For `aria-controls` of the button that opens the sheet. */
  id?: string;
  /** The sheet's name for screen readers; omitted on desktop, where it is not a sheet (the form inside has its own). */
  label: string;
  className?: string;
  ref?: Ref<HTMLFieldSetElement>;
  children: ReactNode;
}) {
  const wide = useWide();
  return (
    <>
      {/* A tap on the scrim does not take focus from the form either: after a touch the browser sends a `mousedown` to
          that spot, and the scrim is already there if the sheet was opened by the same touch (one point in the image). */}
      <div
        aria-hidden
        className="fixed inset-0 z-40 bg-black/40 lg:hidden"
        onMouseDown={(event) => event.preventDefault()}
      />
      <fieldset
        ref={ref}
        id={id}
        aria-label={wide ? undefined : label}
        className={cn(
          "m-0 min-w-0 border-0 p-0 max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-50 max-lg:max-h-[85dvh] max-lg:overflow-y-auto max-lg:rounded-t-xl max-lg:border-t max-lg:bg-card max-lg:pt-4 max-lg:pr-[max(1rem,env(safe-area-inset-right))] max-lg:pb-[max(1rem,env(safe-area-inset-bottom))] max-lg:pl-[max(1rem,env(safe-area-inset-left))] max-lg:shadow-2xl",
          className,
        )}
      >
        {children}
      </fieldset>
    </>
  );
}

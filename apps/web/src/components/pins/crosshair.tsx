/** Rounded to hundredths: pixel values like `488.00000000000006` do not belong in the stylesheet. */
const round = (value: number) => Math.round(value * 100) / 100;

/**
 * The keyboard crosshair when placing a point: two lines across the frame (image, 3D stage) in the selection colour
 * with a light and a dark edge. `at` is in frame pixels.
 */
export function Crosshair({ at }: { at: { x: number; y: number } }) {
  const line =
    "pointer-events-none absolute bg-signal shadow-[0_0_0_1px_var(--color-signal-foreground)]";
  return (
    <>
      <span aria-hidden className={`${line} inset-y-0 w-px`} style={{ left: round(at.x) }} />
      <span aria-hidden className={`${line} inset-x-0 h-px`} style={{ top: round(at.y) }} />
    </>
  );
}

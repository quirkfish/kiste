/** Auf Hundertstel gerundet: Pixelwerte wie `488.00000000000006` gehören nicht ins Stylesheet. */
const round = (value: number) => Math.round(value * 100) / 100;

/**
 * Das Fadenkreuz der Tastatur beim Setzen eines Punktes: zwei Linien über den Rahmen (Bild, 3D-Bühne) in der Farbe der
 * Auswahl mit hellem und dunklem Rand. `at` sind Pixel des Rahmens.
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

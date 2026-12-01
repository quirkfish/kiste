import { CameraIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { PinDot } from "@/components/pins/pin-marker";
import { usePins } from "@/components/pins/pins-provider";
import { anchorWhere, type Pin, pinPlace } from "@/lib/pins";

/**
 * Header of an anchored thread in the panel: its marker's number and its location in mono (`x 0.61 · y 0.56`, for text
 * `lines 12–14` with the start of the marked text, on a model `Hull_Aft · x 1.24 y 0.31 z −0.40 m` and the hint that
 * the camera is saved). If the thread belongs to the displayed version (`shown`), it is
 * a button that moves focus to its marker: the way back from the list to the spot for keyboard and screen readers.
 * Threads of other versions have no marker there.
 */
export function PinHead({ pin, shown }: { pin: Pin; shown: number }) {
  const { t, i18n } = useTranslation();
  const pins = usePins();
  const { anchor, number, thread } = pin;
  const { root } = thread;
  const text = anchor.kind === "lines" ? anchor.quote?.split("\n")[0] : undefined;
  const content = (
    <>
      <PinDot number={number} state={root.state === "resolved" ? "resolved" : "open"} size="sm" />
      <span className="mono">{anchorWhere(t, anchor, i18n.resolvedLanguage)}</span>
    </>
  );
  const row = "flex w-fit max-w-full items-center gap-2 text-muted-foreground text-xs";

  return (
    <div className="grid gap-1">
      {pins && root.version === shown ? (
        <button
          type="button"
          aria-label={t(`pins.show_${anchor.kind}`, { place: pinPlace(t, pin) })}
          className={`${row} -ml-1 rounded-md p-1 hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring max-lg:min-h-11`}
          onClick={() => pins.select(root.id, "marker")}
        >
          {content}
        </button>
      ) : (
        <p className={row}>{content}</p>
      )}
      {text && <p className="mono truncate text-muted-foreground text-xs">{text}</p>}
      {anchor.kind === "surface" && (
        // A click on the marker or the header moves back there; there is no snippet (no snapshot).
        <p className="flex items-center gap-1 text-muted-foreground text-xs">
          <CameraIcon aria-hidden className="size-3" />
          {t("pins.cameraSaved")}
        </p>
      )}
    </div>
  );
}

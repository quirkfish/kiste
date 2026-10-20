import { type ComponentProps, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { PinMarker } from "@/components/pins/pin-marker";
import { usePins } from "@/components/pins/pins-provider";
import { type Pin, pinLabel } from "@/lib/pins";

/**
 * Der Marker eines verorteten Threads, verknüpft mit seinem Thread im Panel (F-53): ein Klick wählt den Thread und holt
 * den Fokus dorthin, Überfahren und Fokus heben ihn dort hervor, und die Kopfzeile des Threads holt den Fokus hierher.
 * Name und Zustand folgen dem Thread. Bild, Text und das 3D-Modell setzen ihn nur an seine Stelle (`className`,
 * `style`) und reichen weitere Ereignisse durch; sie brauchen keine eigene Marker-Logik. Außerhalb eines
 * `PinsProvider` gibt es nichts zu verknüpfen: Dann zeigt er sich nicht.
 */
export function ThreadMarker({
  pin,
  size,
  className,
  style,
  onPointerDown,
  onFocus,
}: { pin: Pin } & Pick<
  ComponentProps<typeof PinMarker>,
  "size" | "className" | "style" | "onPointerDown" | "onFocus"
>) {
  const { t } = useTranslation();
  const pins = usePins();
  const button = useRef<HTMLButtonElement>(null);
  const { id, state } = pin.thread.root;
  const selection = pins?.selected;
  useEffect(() => {
    if (selection?.id !== id || selection.focus !== "marker") return;
    button.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    button.current?.focus({ preventScroll: true });
  }, [selection, id]);
  if (!pins) return null;

  return (
    <PinMarker
      ref={button}
      number={pin.number}
      label={pinLabel(t, pin)}
      state={state === "resolved" ? "resolved" : "open"}
      size={size}
      selected={selection?.id === id}
      active={selection?.id === id || pins.hovered === id}
      className={className}
      style={style}
      onPointerDown={onPointerDown}
      onClick={() => pins.select(id, "thread")}
      onPointerEnter={() => pins.hover(id)}
      onPointerLeave={() => pins.hover(null)}
      onFocus={(event) => {
        pins.hover(id);
        onFocus?.(event);
      }}
      onBlur={() => pins.hover(null)}
    />
  );
}

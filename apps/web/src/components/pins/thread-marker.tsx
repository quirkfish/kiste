import { type ComponentProps, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { PinMarker } from "@/components/pins/pin-marker";
import { usePins } from "@/components/pins/pins-provider";
import { type Pin, pinLabel } from "@/lib/pins";

/**
 * An anchored thread's marker, linked to its thread in the panel (F-53): a click selects the thread and moves focus
 * there, hover and focus highlight it there, and the thread's header brings focus here. Name and state follow the
 * thread. Image, text and the 3D model only place it (`className`, `style`) and pass further events through; they need
 * no marker logic of their own. Outside a `PinsProvider` there is nothing to link: then it does not render.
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

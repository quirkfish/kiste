// Marker für verortete Kommentare (F-53): ein runder Knopf mit der Nummer des Threads. Offen in der Signalfarbe,
// erledigt grün mit Haken (Statusfarben der Seitenleiste), ein Geisterpunkt früherer Versionen gestrichelt. Bild, Text
// und das 3D-Modell setzen ihn an ihre Stelle (Position und Größe der Fläche bestimmen sie); Gestalt und Namen
// teilen sie sich hier.

import { CheckIcon } from "lucide-react";
import type { ComponentProps, CSSProperties } from "react";
import { cn } from "@/lib/utils";

export type PinLook = {
  /** Offen oder erledigt; der Marker eines Geisterpunkts hat den Zustand seines Threads. */
  state: "open" | "resolved";
  /** Ein Punkt einer früheren Version: gestrichelt und nur lesbar. */
  ghost?: boolean;
  /** Der Thread ist gewählt oder überfahren: größer, mit Ring. */
  active?: boolean;
  /** `md` liegt auf dem Bild, `sm` steht in der Kopfzeile eines Threads, `xs` im Ausschnitt. */
  size?: "md" | "sm" | "xs";
};

const SIZE = {
  md: "size-7 text-xs",
  sm: "size-5 border text-[11px]",
  xs: "size-4 border text-[9px]",
} as const;

/**
 * Gestalt des Markers. Die Farben sind die Tokens der Seite, jeweils ein Paar aus Fläche und Rand, das sich vom
 * Bild abhebt: hell auf dunkel, dunkel auf hell (die Themes tauschen die Paare).
 */
export function pinClass({ state, ghost, active, size = "md" }: PinLook) {
  const open = state === "open";
  return cn(
    "relative inline-flex shrink-0 select-none items-center justify-center rounded-full border-2 font-semibold tabular-nums leading-none shadow-md",
    SIZE[size],
    ghost
      ? cn(
          "border-dashed bg-card/90 text-foreground",
          open ? "border-signal" : "border-status-approved-fg",
        )
      : open
        ? "border-signal-foreground bg-signal text-signal-foreground"
        : "border-status-approved-fg bg-status-approved text-status-approved-fg",
    active && "z-10 scale-125 ring-4 ring-ring/50",
  );
}

/** Der Haken eines erledigten Markers, an dessen oberer rechter Ecke. */
const Done = () => (
  <span
    aria-hidden
    className="absolute -top-1.5 -right-1.5 grid size-3.5 place-items-center rounded-full bg-status-approved-fg text-status-approved"
  >
    <CheckIcon className="size-2.5" strokeWidth={3.5} />
  </span>
);

/**
 * Der Marker als Knopf: `label` ist sein Name (Nummer und Anfang des Kommentars, nicht nur eine Zahl), `selected`
 * sein Zustand als Schalter (der Thread im Panel ist gewählt; ohne Angabe ist er keiner), `active` die Hervorhebung
 * auch beim Überfahren, `tag` eine kleine Aufschrift darunter (die Version eines Geisterpunkts). Ort und Anordnung legt
 * der Aufrufer über `className` und `style` fest.
 */
export function PinMarker({
  number,
  label,
  state,
  ghost,
  active,
  size,
  selected,
  tag,
  className,
  ...props
}: PinLook & {
  number: number;
  label: string;
  selected?: boolean;
  tag?: string;
} & Omit<ComponentProps<"button">, "children" | "aria-label" | "aria-pressed" | "title">) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={selected}
      title={label}
      data-active={active || undefined}
      data-state={state}
      className={cn(
        pinClass({ state, ghost, active, size }),
        "cursor-pointer outline-none transition-transform hover:scale-110 focus-visible:ring-4 focus-visible:ring-ring motion-reduce:transition-none",
        // Am Handy (unter `lg`) ist die Tippfläche 44 px groß, auch wenn der Punkt kleiner ist: ein unsichtbares Quadrat um ihn.
        "max-lg:before:absolute max-lg:before:top-1/2 max-lg:before:left-1/2 max-lg:before:size-11 max-lg:before:-translate-x-1/2 max-lg:before:-translate-y-1/2 max-lg:before:content-['']",
        className,
      )}
      {...props}
    >
      {number}
      {state === "resolved" && <Done />}
      {tag && (
        <span
          aria-hidden
          className="absolute top-full left-1/2 mt-0.5 -translate-x-1/2 rounded-sm bg-card/90 px-1 font-medium text-[9px] text-foreground leading-tight"
        >
          {tag}
        </span>
      )}
    </button>
  );
}

/**
 * Der Marker ohne Bedienung (im Ausschnitt eines Threads, als vorläufiger Punkt): nur ein Bild, kein Knopf. Mit `label`
 * hat er einen Namen für Screenreader, ohne ist er reine Zierde.
 */
export function PinDot({
  number,
  label,
  className,
  style,
  ...look
}: PinLook & { number: number; label?: string; className?: string; style?: CSSProperties }) {
  const shared = { "data-state": look.state, className: cn(pinClass(look), className), style };
  const content = (
    <>
      {number}
      {look.state === "resolved" && look.size !== "xs" && <Done />}
    </>
  );
  return label ? (
    <span role="img" aria-label={label} {...shared}>
      {content}
    </span>
  ) : (
    <span aria-hidden {...shared}>
      {content}
    </span>
  );
}

import { type KeyboardEvent, type ReactNode, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type SegmentedOption<T extends string> = {
  value: T;
  label: ReactNode;
  title?: string;
  disabled?: boolean;
};

const NEXT: Record<string, 1 | -1> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * Der Umschalter (ADR 0029): einer aus wenigen Werten (Typ, Ansicht, Status, Kachelgröße) statt einer nativen
 * Auswahl, also eine Radiogruppe: die Gruppe `radiogroup` mit dem Namen `label`, jeder Eintrag `radio` mit
 * `aria-checked`; der gewählte steht erhaben in der Rinne. Tab erreicht nur den gewählten Eintrag, Pfeile und Pos1/Ende
 * wählen sofort den nächsten, vorigen, ersten oder letzten (übersprungen werden gesperrte). Unter `lg` ist jeder Eintrag
 * 44 px hoch (Regel des Buttons).
 */
export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  const group = useRef<HTMLDivElement>(null);
  const enabled = options.filter((option) => !option.disabled);
  // Ist kein Wert gewählt (oder der gewählte gesperrt), erreicht Tab die erste freie Schaltfläche.
  const focusable = enabled.some((option) => option.value === value) ? value : enabled[0]?.value;

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const at = enabled.findIndex((option) => option.value === focusable);
    const step = NEXT[event.key];
    const index =
      step !== undefined
        ? (at + step + enabled.length) % enabled.length
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? enabled.length - 1
            : undefined;
    const target = index === undefined ? undefined : enabled[index];
    if (!target) return;
    // Die Taste gehört dem Umschalter, nicht den Kürzeln der Seite (`ignoresShortcuts` übergeht sie dann).
    event.preventDefault();
    if (target.value !== value) onChange(target.value);
    const position = options.indexOf(target);
    group.current?.querySelectorAll<HTMLButtonElement>(":scope > button")[position]?.focus();
  }

  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cn(
        "inline-flex min-w-0 flex-wrap gap-0.5 rounded-row bg-secondary p-1 dark:bg-background",
        className,
      )}
    >
      {options.map((option) => {
        const pressed = option.value === value;
        return (
          <Button
            key={option.value}
            type="button"
            size="sm"
            variant="ghost"
            role="radio"
            aria-checked={pressed}
            disabled={option.disabled}
            tabIndex={option.value === focusable ? 0 : -1}
            title={option.title}
            onClick={() => onChange(option.value)}
            className="rounded-button px-3 text-muted-foreground hover:bg-card/60 aria-checked:bg-card aria-checked:text-foreground aria-checked:shadow-edge"
          >
            {option.label}
          </Button>
        );
      })}
    </div>
  );
}

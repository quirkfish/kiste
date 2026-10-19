import { cn } from "cn";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

/**
 * Auswahl unter wenigen Werten als Schaltergruppe (Filter, Kachelgröße): Jede Schaltfläche ist ein Schalter mit
 * `aria-pressed`, die gewählte ist ausgefüllt. `label` benennt die Gruppe.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: readonly { value: T; label: ReactNode; title?: string }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <fieldset
      className={cn("inline-flex min-w-0 flex-wrap gap-1 rounded-lg border p-0.5", className)}
    >
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <Button
          key={option.value}
          type="button"
          size="sm"
          variant={option.value === value ? "default" : "ghost"}
          aria-pressed={option.value === value}
          title={option.title}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </Button>
      ))}
    </fieldset>
  );
}

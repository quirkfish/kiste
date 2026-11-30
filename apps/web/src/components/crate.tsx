import { PROJECT_COLORS, type ProjectColor } from "@kiste/core";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type CrateSize = "xs" | "sm" | "md" | "lg" | "xl";

/** Maße je Größe: Kiste, Rundung (oben weiter als unten), Boden als innerer Schatten, Griffschlitz (`before:`). */
const SIZES: Record<CrateSize, string> = {
  xs: "h-3.5 w-[18px] rounded-[5px] shadow-[inset_0_-3px_0_rgb(0_0_0/0.16)] before:top-[3px] before:h-0.5 before:w-2 before:rounded-[1px]",
  sm: "h-[19px] w-6 rounded-[6px] shadow-[inset_0_-4px_0_rgb(0_0_0/0.16)] before:top-1 before:h-[3px] before:w-2.5 before:rounded-[2px]",
  md: "h-6 w-[30px] rounded-t-[8px] rounded-b-[7px] shadow-[inset_0_-6px_0_rgb(0_0_0/0.16)] before:top-[5px] before:h-1 before:w-3 before:rounded-[3px]",
  lg: "h-12 w-[58px] rounded-t-[16px] rounded-b-[14px] shadow-[inset_0_-11px_0_rgb(0_0_0/0.16)] before:top-2.5 before:h-[7px] before:w-6 before:rounded-[5px]",
  xl: "h-[66px] w-20 rounded-t-[22px] rounded-b-[19px] shadow-[inset_0_-15px_0_rgb(0_0_0/0.16)] before:top-3.5 before:h-[9px] before:w-8 before:rounded-[6px]",
};

const isProjectColor = (color: string | null | undefined): color is ProjectColor =>
  (PROJECT_COLORS as readonly string[]).includes(color ?? "");

/**
 * Die Kiste (ADR 0029, Abschnitt 3): das Gesicht eines Projekts in seiner Farbe, mit Griffschlitz und Boden. Sie ist
 * Wegweiser, nicht Information: Der Name steht daneben, deshalb ist sie für Screenreader ausgeblendet. Ohne oder mit
 * unbekanntem Schlüssel steht sie neutral (auch innerhalb eines Elements mit `data-crate`, dessen Farbe sie nicht erbt).
 */
export function Crate({
  color,
  size = "md",
  className,
}: {
  color?: string | null;
  size?: CrateSize;
  className?: string;
}) {
  const known = isProjectColor(color);
  return (
    <span
      aria-hidden
      data-slot="crate"
      data-crate={known ? color : undefined}
      data-size={size}
      className={cn(
        "relative inline-block shrink-0 before:absolute before:left-1/2 before:-translate-x-1/2 before:bg-black/30 before:content-['']",
        known ? "bg-crate" : "bg-muted-foreground/45",
        SIZES[size],
        className,
      )}
    />
  );
}

/**
 * Die Form einer Zahl als Pille (Seitenleiste, „Durchgang starten · n“): 20 px hoch, 11,5 px fett, schrumpft nie.
 * Getönt wird sie mit einem Ton wie `CRATE_COUNT`.
 */
export const COUNT_PILL =
  "mono inline-flex h-5 min-w-6 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-[7px] font-semibold text-[11.5px] tabular-nums";

/**
 * Der Ton einer Zahl auf der Projektfarbe (ADR 0029, Abschnitt 3): umgekehrt, Fläche `crate-ink`, Schrift `crate`. Der
 * Kontrast ist so genau der Grundwert der Farbe (≥ 4,5:1, `colors.test.ts`); eine mit Schwarz abgedunkelte Projektfarbe
 * unter `crate-ink` fiel bei teal, brick und moss unter 4,5:1. Ohne `data-crate` darüber bleibt die Pille ohne Fläche in
 * der Schrift ihrer Umgebung.
 */
export const CRATE_COUNT = "bg-crate-ink text-crate";

/** Eine Zahl auf einer Fläche in Projektfarbe, etwa in der Taste `crate`. */
export function CrateCount({ children }: { children: ReactNode }) {
  return <span className={cn(COUNT_PILL, CRATE_COUNT)}>{children}</span>;
}

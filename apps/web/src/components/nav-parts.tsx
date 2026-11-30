// Bausteine der Seitenleiste (ADR 0029, Abschnitt 1 und 4), die Hauptnavigation und Projekte teilen.
import { useLocation } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { COUNT_PILL, CRATE_COUNT } from "@/components/crate";
import { navScope } from "@/lib/nav";
import { cn } from "@/lib/utils";

/** Was jede Zeile der Seitenleiste hat: auf dem Handy mindestens 44 px hoch, Fokusring, Text abgeschnitten statt umbrochen. */
const NAV_ROW = cn(
  "group flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-button px-2.5 text-left font-semibold text-sm",
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
);

/**
 * Start und Bibliothek: am Rechner 42 px hoch; der aktuelle Eintrag (`aria-current`) liegt als helle Fläche mit Kante auf
 * dem Grund. Als Link und als Knopf zu verwenden.
 */
export const NAV_ITEM = cn(
  NAV_ROW,
  "text-sidebar-foreground/80 hover:bg-accent hover:text-foreground lg:min-h-[42px]",
  "aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-edge aria-[current=page]:ring-1 aria-[current=page]:ring-border",
);

/**
 * Ein Projekt (ADR 0029, Abschnitt 3 und 4): eine Fläche, leicht in Projektfarbe getönt, mit Kante darunter; das aktuelle
 * (`aria-current`) ganz in Projektfarbe mit `--crate-ink`. Die Farbe setzt `data-crate` am Eintrag; ohne bekannte Farbe
 * steht die Zeile neutral.
 */
export const PROJECT_ITEM = cn(
  NAV_ROW,
  "gap-3 pr-3 pl-[11px] text-foreground lg:min-h-[50px]",
  "bg-[color-mix(in_oklab,var(--crate,var(--muted-foreground))_15%,var(--secondary))] shadow-edge [--tw-shadow-color:color-mix(in_oklab,var(--crate,var(--muted-foreground))_38%,var(--edge))]",
  "hover:bg-[color-mix(in_oklab,var(--crate,var(--muted-foreground))_28%,var(--secondary))]",
  "aria-[current=page]:bg-[var(--crate,var(--card))] aria-[current=page]:text-[var(--crate-ink,var(--foreground))] aria-[current=page]:[--tw-shadow-color:color-mix(in_oklab,var(--crate,var(--edge))_58%,black)]",
);

/**
 * Eine leise Zeile ohne Fläche, wie „n leere Projekte“. Sie markiert sich nicht: Zeigt sie auf den Start, setzt der Router
 * dort zwar `aria-current` (richtig, es ist die Seite), die Markierung trägt aber „Start“ oben.
 */
export const QUIET_ITEM = cn(
  NAV_ROW,
  "font-medium text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground lg:min-h-[34px]",
);

/** Überschrift einer Gruppe der Seitenleiste. */
export const NAV_LABEL = "px-3 pt-2 pb-1.5 font-semibold text-muted-foreground text-xs";

/** Gruppe der Seitenleiste als eigene Navigation, benannt nach ihrer Überschrift. */
export function NavSection({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <nav aria-labelledby={id}>
      <h2 id={id} className={NAV_LABEL}>
        {label}
      </h2>
      {children}
    </nav>
  );
}

/** Der Eintrag der Seitenleiste, der zur aktuellen Adresse gehört (siehe `navScope`). */
export function useNavScope() {
  const { pathname, search } = useLocation();
  return navScope(pathname, search as Record<string, unknown>);
}

/**
 * Eine Zahl als Marke am Eintrag der Seitenleiste; bei 0 oder solange sie fehlt, steht nichts da. Mit `label` steht es
 * dahinter („3 neu“). Dunkel (`calm` aus) ruft: die „Fragen an dich“ am Start; sonst ist sie zurückhaltend im Ton „neu“,
 * wie „n neu“ an den Projekten, und auf der Fläche des aktuellen Projekts (`onCrate`) umgekehrt in dessen Farbe, wie die
 * Zahl in „Durchgang starten · n“ (`CRATE_COUNT`). Sie schrumpft nie, auch nicht dreistellig: Abgeschnitten wird der
 * Name daneben.
 */
export function Count({
  value,
  calm,
  onCrate = false,
  label,
}: {
  value: number | undefined;
  calm: boolean;
  /** Steht auf der Fläche in Projektfarbe (das aktuelle Projekt). */
  onCrate?: boolean;
  label?: string;
}) {
  if (!value) return null;
  return (
    <span
      className={cn(
        COUNT_PILL,
        "ml-auto",
        !calm
          ? "bg-primary text-primary-foreground"
          : onCrate
            ? CRATE_COUNT
            : "bg-state-new text-state-new-fg",
      )}
    >
      {label ? (
        <>
          <span className="sr-only">,</span>
          {` ${value} ${label}`}
        </>
      ) : (
        value
      )}
    </span>
  );
}

// Bausteine der Seitenleiste, die Hauptnavigation, Projekte und Agenten teilen.
import { useLocation } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { navScope, workshopScope } from "@/lib/nav";
import { cn } from "@/lib/utils";

/**
 * Eine Zeile der Seitenleiste: auf dem Handy mindestens 44 px hoch, am Rechner 36 px. Der aktuelle Eintrag
 * (`aria-current`) liegt hell auf dem Grund. Als Link und als Knopf zu verwenden.
 */
export const NAV_ITEM = cn(
  "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left font-medium text-sidebar-foreground text-sm lg:min-h-9",
  "focus-visible:outline-2 focus-visible:outline-ring",
  "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
  "aria-[current=page]:bg-card aria-[current=page]:font-semibold aria-[current=page]:text-foreground aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-sidebar-border",
);

/** Überschrift einer Gruppe der Seitenleiste. */
export const NAV_LABEL =
  "px-2.5 pb-1.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide";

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

/** Der Eintrag der Werkstatt, der zur aktuellen Adresse gehört (siehe `workshopScope`). */
export function useWorkshopScope() {
  const { pathname, search } = useLocation();
  return workshopScope(pathname, search as Record<string, unknown>);
}

/**
 * Eine Zahl als Marke am Eintrag der Seitenleiste; bei 0 oder solange sie fehlt, steht nichts da. Mit `label` steht es
 * dahinter („3 neu“). Dunkel (`calm` aus) ruft: „Wartet auf dich“; sonst ist sie zurückhaltend, wie „Wartet auf Agenten“ und
 * „n neu“ an den Projekten.
 */
export function Count({
  value,
  calm,
  label,
}: {
  value: number | undefined;
  calm: boolean;
  label?: string;
}) {
  if (!value) return null;
  return (
    <span
      className={cn(
        "mono ml-auto inline-flex h-5 min-w-[22px] shrink-0 items-center justify-center whitespace-nowrap rounded-full px-[7px] font-semibold text-xs",
        calm ? "bg-sidebar-border text-foreground" : "bg-primary text-primary-foreground",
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

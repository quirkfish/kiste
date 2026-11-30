import { cn } from "cn";
import type * as React from "react";

/** Platzhalter beim Laden: eine Tönung der Schrift, damit er auf jeder Fläche sichtbar ist (Seitenleiste, Arbeitsfläche, Karte). */
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn("animate-pulse rounded-lg bg-foreground/8", className)}
      {...props}
    />
  );
}

export { Skeleton };

import { type ReactNode, useId } from "react";
import { cn } from "@/lib/utils";

/** Abschnitt neben dem Viewer: Überschrift und Inhalt in einem Rahmen. */
export function Panel({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cn("grid min-w-0 gap-3 rounded-xl border p-3", className)}
    >
      <h2 id={id} className="font-medium text-sm">
        {title}
      </h2>
      {children}
    </section>
  );
}

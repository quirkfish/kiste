import { type ReactNode, useId } from "react";

/** Abschnitt neben dem Viewer: Überschrift und Inhalt in einem Rahmen. */
export function Panel({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid min-w-0 gap-3 rounded-xl border p-3">
      <h2 id={id} className="font-medium text-sm">
        {title}
      </h2>
      {children}
    </section>
  );
}

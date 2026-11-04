import type { SearchHit } from "@kiste/api";
import { cn } from "cn";
import { useTranslation } from "react-i18next";

/**
 * Die Wahl eines Sets in Listen (Bibliothek, Suche, Vorschau, Sets eines Projekts; ADR 0020): „Gewählt: #3“, ohne Wahl
 * nichts. Nach „Keiner passt“ (`decision` `none`) bleibt die Wahl gespeichert, aber ihre Version ist verworfen: dann
 * „Verworfen: #3“, wie die Kachel des Sets. Die Zahl der Kandidaten steht dort schon als Marke oder Text; Markierungen
 * zählen nicht mehr.
 */
export function SetPick({
  pick,
  decision,
  className,
}: {
  pick: number | null;
  decision: SearchHit["decision"];
  className?: string;
}) {
  const { t } = useTranslation();
  if (pick === null) return null;
  return (
    <p data-slot="set-pick" className={cn("text-muted-foreground text-xs", className)}>
      {t(decision === "none" ? "sets.summary.rejected" : "sets.summary.pick", { number: pick })}
    </p>
  );
}

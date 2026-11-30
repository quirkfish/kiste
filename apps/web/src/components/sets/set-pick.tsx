import type { SearchHit } from "@kiste/api";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/**
 * Die Wahl eines Sets in Listen (Bibliothek, Suche, Vorschau, Sets eines Projekts; ADR 0020, ADR 0021). „Gewählt: #3“
 * erst nach einer Entscheidung eines Menschen; vorher ist die Wahl der Favorit des Agenten, dann „Favorit des Agenten:
 * #3“. Nach „Keiner passt“ (`decision` `none`) bleibt die Wahl gespeichert, aber ihre Version ist verworfen: dann
 * „Verworfen: #3“, wie die Kachel des Sets. Ohne Wahl nichts. `favorite` (die Läufe eines Assets) nennt nach einer
 * Entscheidung auch einen Favoriten, der nicht die Wahl ist: „Gewählt: #3 · Favorit des Agenten: #1“. Die Zahl der
 * Kandidaten steht dort schon als Marke oder Text.
 */
export function SetPick({
  pick,
  decision,
  favorite = null,
  className,
}: {
  pick: number | null;
  decision: SearchHit["decision"];
  favorite?: number | null;
  className?: string;
}) {
  const { t } = useTranslation();
  if (pick === null) return null;
  const choice =
    decision === null
      ? t("sets.summary.favorite", { number: pick })
      : t(decision === "none" ? "sets.summary.rejected" : "sets.summary.pick", { number: pick });
  // Ohne Entscheidung ist die Wahl der Favorit; er steht schon da.
  const other =
    decision !== null && favorite !== null && favorite !== pick
      ? t("sets.summary.favorite", { number: favorite })
      : null;
  return (
    <p data-slot="set-pick" className={cn("text-muted-foreground text-xs", className)}>
      {other === null ? choice : `${choice} · ${other}`}
    </p>
  );
}

import type { SearchHit } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { setHitsQuery } from "@/api";
import { CARD_GRID } from "@/components/asset-card";
import { SetHitCard } from "@/components/sets/set-hit-card";
import { type AssetSearch, changeAssetSearch } from "@/lib/asset-search";

/**
 * Zeile „Kandidaten-Sets“ über den Treffern der Suche über alle Projekte: Die Suche liefert ohne `kind` nur Assets, aber ein
 * Prompt oder Name findet auch Sets. Die Zeile zeigt die ersten Treffer und den Link „Alle Sets zeigen“, der den Filter
 * „Art“ setzt (dann sind die Sets die Treffer selbst). Ohne Set-Treffer (und solange sie laden oder scheitern) steht
 * nichts da; die Asset-Treffer darunter hängen nicht davon ab. `projectName` gibt den Namen des Projekts zum Treffer.
 */
export function SetHitRow({
  search,
  projectName,
}: {
  search: AssetSearch;
  projectName: (hit: SearchHit) => string;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const hits = useQuery(setHitsQuery(search));
  if (!hits.data || hits.data.length === 0) return null;

  return (
    <section aria-labelledby={titleId} className="mb-6 grid gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={titleId} className="font-medium">
          {t("sets.title")}
        </h2>
        <Link
          to="/search"
          search={changeAssetSearch(search, { kind: "candidate_set" })}
          className="text-sm underline"
        >
          {t("sets.showAll")}
        </Link>
      </div>
      <ul className={CARD_GRID}>
        {hits.data.map((hit) => (
          <SetHitCard key={hit.id} hit={hit} projectName={projectName(hit)} heading="h3" />
        ))}
      </ul>
    </section>
  );
}

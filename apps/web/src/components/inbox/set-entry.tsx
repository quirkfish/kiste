import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { setSummaryQuery } from "@/api";
import { DetailHeader, type DetailProps, TurnBand } from "@/components/inbox/detail-parts";
import { EntryPreview } from "@/components/inbox/inbox-list";
import { OutcomeBand } from "@/components/sets/outcome-band";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/**
 * Ein Kandidaten-Set im Eingang: die Zähler (Kandidaten, ohne Urteil, Favoriten, verworfen, übernommen) und der Knopf
 * „Kontaktabzug öffnen“. Das Sichten, das Finale und der Ausgang eines Laufs geschehen dort. Die Zähler liefert der Eintrag
 * (`counts`). Steht das Set bei „Wartet auf Agenten“, weil der Benutzer einen Ausgang festgehalten hat (Grund `outcome`),
 * zeigt das Detail dessen Einzelheiten (Art, Basis, Gründe, Notiz, „Zurücknehmen“): Dafür liest es das Set (eine Anfrage).
 */
export function SetEntry({ entry, side, position, onMove, onBack }: DetailProps) {
  const { t } = useTranslation();
  const { counts } = entry;
  const outcome = useQuery({
    ...setSummaryQuery(entry.assetId),
    enabled: entry.reasons.includes("outcome"),
  }).data?.outcome;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="grid gap-3 px-6 pt-[18px] pb-4 max-lg:px-4">
        <DetailHeader
          entry={entry}
          position={position}
          onMove={onMove}
          onBack={onBack}
          chips={<Badge>{t("inbox.setLabel")}</Badge>}
        />
        <TurnBand entry={entry} side={side} />
        {outcome && (
          <OutcomeBand setId={entry.assetId} project={entry.projectSlug} outcome={outcome} />
        )}
        <section className="flex flex-wrap items-start gap-5 rounded-xl border p-4">
          <EntryPreview entry={entry} className="size-32" />
          <div className="grid min-w-0 content-start gap-2">
            {counts && (
              <>
                <p className="font-semibold">{t("sets.count", { count: counts.total })}</p>
                <p className="mono text-sm">
                  {t("sets.progress", {
                    open: counts.none,
                    favorite: counts.favorite,
                    rejected: counts.rejected,
                  })}
                </p>
                {counts.promoted > 0 && (
                  <p className="text-muted-foreground text-sm">
                    {t("sets.promotedCount", { count: counts.promoted })}
                  </p>
                )}
              </>
            )}
            <Button asChild className="mt-1 w-fit">
              <Link
                to="/p/$project/sets/$set"
                params={{ project: entry.projectSlug, set: entry.slug }}
                search={{ c: undefined, mark: undefined, size: undefined }}
              >
                {t("inbox.set.open")}
              </Link>
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}

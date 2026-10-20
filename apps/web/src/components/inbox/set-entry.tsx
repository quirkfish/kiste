import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { DetailHeader, type DetailProps, TurnBand } from "@/components/inbox/detail-parts";
import { EntryPreview } from "@/components/inbox/inbox-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/**
 * Ein Kandidaten-Set im Eingang: die Zähler (Kandidaten, ohne Urteil, Favoriten, verworfen, übernommen) und der Knopf
 * „Kontaktabzug öffnen“. Das Sichten selbst geschieht dort; Finale und Ausgang eines Laufs folgen mit M4.5-13. Die Zähler
 * liefert der Eintrag (`counts`), das Detail stellt keine eigene Anfrage.
 */
export function SetEntry({ entry, side, position, onMove, onBack }: DetailProps) {
  const { t } = useTranslation();
  const { counts } = entry;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="grid gap-3 px-6 pt-[18px] pb-4 max-md:px-4">
        <DetailHeader
          entry={entry}
          position={position}
          onMove={onMove}
          onBack={onBack}
          chips={<Badge>{t("inbox.setLabel")}</Badge>}
        />
        <TurnBand entry={entry} side={side} />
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
            <Button asChild className="mt-1 w-fit max-lg:h-11">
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

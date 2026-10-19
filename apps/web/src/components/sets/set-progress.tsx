import type { CandidateSet } from "@kiste/api";
import { useTranslation } from "react-i18next";

/** Anteil von `part` an `total` in Prozent für die Breite eines Balkenabschnitts. */
const percent = (part: number, total: number) => (total === 0 ? 0 : (part / total) * 100);

/**
 * Fortschritt der Sichtung eines Sets: ein Balken (favorisiert, verworfen, Rest offen) und derselbe Stand als Text, dazu die
 * Zahl der übernommenen. Der Balken ist nur Zierde; der Text steht für alle.
 */
export function SetProgress({ counts }: { counts: CandidateSet["counts"] }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-1">
      <div aria-hidden className="flex h-1.5 overflow-hidden rounded-full bg-muted">
        <span
          className="bg-amber-500"
          style={{ width: `${percent(counts.favorite, counts.total)}%` }}
        />
        <span
          className="bg-red-400"
          style={{ width: `${percent(counts.rejected, counts.total)}%` }}
        />
      </div>
      <p className="text-muted-foreground text-xs">
        {t("sets.progress", {
          open: counts.none,
          favorite: counts.favorite,
          rejected: counts.rejected,
        })}
        {counts.promoted > 0 && ` · ${t("sets.promotedCount", { count: counts.promoted })}`}
      </p>
    </div>
  );
}

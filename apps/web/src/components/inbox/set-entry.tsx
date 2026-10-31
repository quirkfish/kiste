import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AssetLoader } from "@/components/asset-detail/asset-loader";
import { DetailHeader, type DetailProps, TurnBand } from "@/components/inbox/detail-parts";
import { ContactSheet } from "@/components/sets/contact-sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { CandidateSearch } from "@/lib/candidates";

/**
 * Ein Kandidaten-Set im Eingang: Die Kandidaten stehen direkt im Detail, sichten und entscheiden geht hier (`ContactSheet`).
 * Filter und Kachelgröße gelten nur für diesen Eintrag; die Einzelansicht und alles Übrige (Name ändern, verschieben,
 * archivieren) sind auf der Seite des Sets. Nach einer Entscheidung rückt der nächste Eintrag nach.
 */
export function SetEntry({
  entry,
  side,
  position,
  onMove,
  onBack,
  onDone,
}: DetailProps & { onDone: (ref: string, message: string, advance: boolean) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [search, setSearch] = useState<CandidateSearch>({});
  const params = { project: entry.projectSlug, set: entry.slug };

  return (
    // Wie `main` auf der Seite des Sets: Die Entscheidungsleiste rechnet mit diesem Rand.
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] lg:px-6 lg:pt-[18px]">
      <DetailHeader
        entry={entry}
        position={position}
        onMove={onMove}
        onBack={onBack}
        chips={<Badge>{t("inbox.setLabel")}</Badge>}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link
              to="/p/$project/sets/$set"
              params={params}
              search={{ c: undefined, mark: undefined, size: undefined }}
            >
              {t("inbox.set.open")}
            </Link>
          </Button>
        }
      />
      <TurnBand entry={entry} side={side} />
      <AssetLoader project={entry.projectSlug} slug={entry.slug}>
        {(set) => (
          <ContactSheet
            set={set}
            search={search}
            onSearchChange={(next) =>
              next.c === undefined
                ? setSearch(next)
                : void navigate({ to: "/p/$project/sets/$set", params, search: next })
            }
            // Keine Ansage über den Eingang: Der Hinweis nach der Entscheidung sagt es schon (`DecisionFlash`).
            inbox={{ onDecided: () => onDone(entry.ref, "", true) }}
          />
        )}
      </AssetLoader>
    </div>
  );
}

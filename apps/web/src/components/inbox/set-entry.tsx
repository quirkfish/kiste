import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AssetLoader } from "@/components/asset-detail/asset-loader";
import {
  ArchiveEntryButton,
  DetailHeader,
  type DetailProps,
  TurnBand,
} from "@/components/inbox/detail-parts";
import { SetView } from "@/components/sets/set-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { CandidateSearch } from "@/lib/candidates";

/**
 * Ein Kandidaten-Set im Eingang: Die Kandidaten stehen direkt im Detail, wählen geht hier (`SetView`, ADR 0020). Die
 * Kachelgröße gilt nur für diesen Eintrag; die Einzelansicht und alles Übrige (Name ändern, verschieben, archivieren) sind
 * auf der Seite des Sets. Nach Passt, Nehmen und Keiner passt blendet der Eingang das Set aus, solange die Entscheidung
 * zurückgehalten wird, und der nächste Eintrag rückt nach; „Rückgängig“ führt zu diesem Eintrag zurück.
 */
export function SetEntry({ entry, side, position, onMove, onBack, onArchived }: DetailProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const router = useRouter();
  const [search, setSearch] = useState<CandidateSearch>({});
  const params = { project: entry.projectSlug, set: entry.slug };
  const returnTo = () => {
    const url = new URL(router.state.location.href, window.location.origin);
    url.searchParams.set("entry", entry.ref);
    return `${url.pathname}${url.search}`;
  };

  return (
    // Wie `main` auf der Seite des Sets: Die Leiste unten rechnet mit diesem Rand.
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] lg:px-6 lg:pt-[18px]">
      <DetailHeader
        entry={entry}
        position={position}
        onMove={onMove}
        onBack={onBack}
        chips={<Badge>{t("inbox.setLabel")}</Badge>}
        actions={
          <>
            <ArchiveEntryButton entry={entry} onArchived={onArchived} />
            <Button asChild variant="outline" size="sm">
              <Link
                to="/p/$project/sets/$set"
                params={params}
                search={{ c: undefined, size: undefined }}
              >
                {t("inbox.set.open")}
              </Link>
            </Button>
          </>
        }
      />
      <TurnBand entry={entry} side={side} />
      <AssetLoader project={entry.projectSlug} slug={entry.slug}>
        {(set) => (
          <SetView
            set={set}
            search={search}
            onSearchChange={(next) =>
              next.c === undefined
                ? setSearch(next)
                : void navigate({ to: "/p/$project/sets/$set", params, search: next })
            }
            inbox
            returnTo={returnTo}
          />
        )}
      </AssetLoader>
    </div>
  );
}

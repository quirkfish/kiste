import type { Asset, AssetRun } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { assetRunsQuery } from "@/api";
import { Panel } from "@/components/asset-detail/panel";
import { RawBadge } from "@/components/sets/raw-badge";
import { SetPick } from "@/components/sets/set-pick";

/**
 * Wahl und Favorit eines Laufs wie in Listen (`SetPick`, nach einer Entscheidung mit einem abweichenden Favoriten). Ohne
 * Wahl „Noch keine Wahl“, nach „Keiner passt“ ohne Wahl „Entschieden: keiner passt“.
 */
function RunChoice({ run }: { run: AssetRun }) {
  const { t } = useTranslation();
  if (run.pick !== null) {
    return <SetPick pick={run.pick} decision={run.decision} favorite={run.favorite} />;
  }
  return (
    <p className="text-muted-foreground text-xs">
      {t(run.decision === "none" ? "sets.decided.none" : "assetDetail.runs.noPick")}
    </p>
  );
}

/**
 * Ein Lauf: der Name als Link auf die Seite des Sets (dort „Nehmen“, also zwei Klicks zum Umentscheiden), die Zahl der
 * Kandidaten, Wahl und Favorit und bei einem Rohmaterial-Set die Marke. Der Lauf der aktuellen Version liest sich
 * „Aus Set _Name_ · 3 weitere Kandidaten“; ohne weitere Kandidaten entfällt die Zahl.
 */
export function RunItem({ run }: { run: AssetRun }) {
  const { t } = useTranslation();
  const others = run.candidates - 1;
  const link = (
    <Link
      to="/p/$project/sets/$set"
      params={{ project: run.projectSlug, set: run.slug }}
      className="break-words font-medium hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
    >
      {run.name}
    </Link>
  );
  return (
    <li className="grid min-w-0 gap-1">
      <p className="min-w-0 text-sm">
        {run.current ? (
          <>
            {t("assetDetail.runs.from")} {link}
            {others > 0 && ` · ${t("assetDetail.runs.others", { count: others })}`}
          </>
        ) : (
          link
        )}
      </p>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
        {!run.current && <p>{t("sets.count", { count: run.candidates })}</p>}
        <RunChoice run={run} />
        {run.raw && <RawBadge />}
      </div>
    </li>
  );
}

/**
 * Die Läufe des Assets (ADR 0021, „Das Asset zeigt seine Läufe“): die aktiven Sets im selben Projekt mit Kandidaten, deren
 * Ziel es ist. Der Lauf, aus dessen Wahl die aktuelle Version stammt, steht zuerst, die übrigen neueste zuerst (so liefert
 * sie der Server). Während des Ladens, bei einem Fehler und ohne Läufe entfällt der Bereich: Er ist ein Weg zurück zum
 * Set, keine Auskunft, auf die man wartet.
 */
export function RunsPanel({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const runs = useQuery(assetRunsQuery(asset.id));
  if (!runs.data || runs.data.length === 0) return null;
  return (
    <Panel title={t("assetDetail.runs.title")}>
      <ul className="grid gap-3">
        {runs.data.map((run) => (
          <RunItem key={run.id} run={run} />
        ))}
      </ul>
    </Panel>
  );
}

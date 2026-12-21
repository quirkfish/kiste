import type { Asset, AssetRun } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { assetRunsQuery } from "@/api";
import { Panel } from "@/components/asset-detail/panel";
import { RawBadge } from "@/components/sets/raw-badge";
import { SetPick } from "@/components/sets/set-pick";

/**
 * Pick and favourite of a run as in lists (`SetPick`, after a decision with a different favourite). Without a pick "No
 * pick yet", after "None fits" without a pick "Decided: none fits".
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
 * A run: the name as a link to the set's page (with "Take" there, so two clicks to change the decision), the number of
 * candidates, pick and favourite, and for a raw set the badge. The run of the current version reads "From set _name_ ·
 * 3 more candidates"; without further candidates the number is omitted.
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
 * The asset's runs (ADR 0021, "The asset shows its runs"): the active sets in the same project with candidates that
 * target it. The run whose pick produced the current version comes first, the others newest first (as the server
 * returns them). While loading, on an error and without runs the section is omitted: it is a way back to the set, not
 * information anyone waits for.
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

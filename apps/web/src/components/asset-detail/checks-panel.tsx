import type { Asset, Version } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon, ListChecksIcon, MinusIcon, XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAssetSource } from "@/components/asset-detail/asset-source-context";
import { Panel } from "@/components/asset-detail/panel";
import { Badge } from "@/components/ui/badge";
import type { SourceRendition } from "@/lib/asset-source";
import { cn } from "@/lib/utils";
import {
  type Check,
  type CheckChange,
  type CheckComparison,
  checksOf,
  checksSummary,
  compareChecks,
} from "@/lib/version-checks";

/** Wie eine Änderung gegenüber der Vorversion aussieht; `same` bekommt keine Marke. */
const CHANGE_STYLES: Record<Exclude<CheckChange, "same">, string> = {
  fixed: "bg-status-approved text-status-approved-fg",
  broken: "bg-status-rejected text-status-rejected-fg",
  added: "bg-status-review text-status-review-fg",
  removed: "",
};

/** Die Zusammenfassung der Checks einer Version als Marke („9/11“) für die Versionsliste; ohne Checks nichts. */
export function ChecksBadge({ version }: { version: Pick<Version, "metadata"> }) {
  const { t } = useTranslation();
  const checks = checksOf(version.metadata);
  if (!checks) return null;
  const { passed, total } = checksSummary(checks);
  const label = t("assetDetail.checks.summary", { passed, total });
  return (
    <Badge
      className={cn("gap-1", passed < total && "text-status-rejected-fg")}
      title={`${t("assetDetail.checks.title")}: ${label}`}
    >
      <ListChecksIcon className="size-3" aria-hidden />
      <span aria-hidden>
        {passed}/{total}
      </span>
      <span className="sr-only">{`${t("assetDetail.checks.title")}: ${label}`}</span>
    </Badge>
  );
}

/** Beleg eines Checks: Bilder als kleine Vorschau, alles andere als Link; fehlt die Rendition (noch), nur ihr Name. */
function Evidence({
  kind,
  rendition,
  url,
}: {
  kind: string;
  rendition?: SourceRendition;
  url?: string;
}) {
  const { t } = useTranslation();
  if (!rendition || !url) {
    return (
      <p className="text-muted-foreground text-xs">
        {t("assetDetail.checks.evidenceMissing", { kind })}
      </p>
    );
  }
  const label = t("assetDetail.checks.evidence", { kind });
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="grid w-fit gap-1 text-xs hover:underline max-lg:min-h-11 max-lg:content-center"
    >
      {rendition.mime.startsWith("image/") && (
        <img src={url} alt="" className="max-h-24 w-auto rounded border object-contain" />
      )}
      <span>{label}</span>
    </a>
  );
}

function CheckRow({
  row,
  evidence,
}: {
  row: CheckComparison;
  evidence: (kind: string) => { rendition?: SourceRendition; url?: string };
}) {
  const { t } = useTranslation();
  // Ein entfallener Check steht nur in der Vorversion: Er zeigt deren Stand, ausgegraut.
  const check: Check = row.check ?? (row.before as Check);
  const removed = row.change === "removed";
  const Icon = removed ? MinusIcon : check.pass ? CheckIcon : XIcon;
  return (
    <li
      className={cn("grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1", removed && "opacity-70")}
    >
      <Icon
        className={cn(
          "mt-0.5 size-4",
          removed
            ? "text-muted-foreground"
            : check.pass
              ? "text-status-approved-fg"
              : "text-status-rejected-fg",
        )}
        aria-hidden
      />
      <div className="grid min-w-0 gap-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
          <span className="sr-only">
            {removed ? "" : t(check.pass ? "assetDetail.checks.pass" : "assetDetail.checks.fail")}
          </span>
          <span className="break-words font-medium">{check.name}</span>
          {check.value !== undefined && !removed && (
            <span className="break-words text-muted-foreground">{String(check.value)}</span>
          )}
          {row.change !== "same" && (
            <Badge className={CHANGE_STYLES[row.change]}>
              {t(`assetDetail.checks.change.${row.change}`)}
            </Badge>
          )}
        </p>
        {check.detail && !removed && (
          <p className="whitespace-pre-wrap break-words text-muted-foreground text-xs">
            {check.detail}
          </p>
        )}
        {check.rendition && !removed && (
          <Evidence kind={check.rendition} {...evidence(check.rendition)} />
        )}
      </div>
    </li>
  );
}

function ChecksList({
  asset,
  version,
  checks,
  previous,
}: {
  asset: Asset;
  version: Version;
  checks: Check[];
  previous?: { number: number; checks: Check[] };
}) {
  const { t } = useTranslation();
  const source = useAssetSource(asset, version);
  // Die Renditions nur, wenn ein Check eine als Beleg nennt.
  const renditions = useQuery({
    ...source.renditions(),
    enabled: checks.some((check) => check.rendition !== undefined),
  });
  const evidence = (kind: string) => {
    const rendition = renditions.data?.items.find((item) => item.kind === kind);
    return { rendition, url: rendition && source.renditionUrl(rendition) };
  };
  const rows: CheckComparison[] = previous
    ? compareChecks(checks, previous.checks)
    : checks.map((check) => ({ name: check.name, change: "same", check }));
  const { passed, total } = checksSummary(checks);
  const counts = new Map<CheckChange, number>();
  for (const row of rows) counts.set(row.change, (counts.get(row.change) ?? 0) + 1);
  const changes = (["fixed", "broken", "added", "removed"] as const).filter((c) => counts.get(c));

  return (
    <Panel title={t("assetDetail.checks.title")}>
      <p className="font-medium text-sm">{t("assetDetail.checks.summary", { passed, total })}</p>
      {previous && (
        <p className="text-muted-foreground text-xs">
          {t("assetDetail.checks.compared", { number: previous.number })}
          {changes.length === 0
            ? `: ${t("assetDetail.checks.unchanged")}`
            : `: ${changes
                .map(
                  (change) => `${counts.get(change)} ${t(`assetDetail.checks.change.${change}`)}`,
                )
                .join(" · ")}`}
        </p>
      )}
      <ul className="grid gap-2">
        {rows.map((row) => (
          <CheckRow
            key={`${row.change === "removed" ? "-" : "+"}${row.name}`}
            row={row}
            evidence={evidence}
          />
        ))}
      </ul>
    </Panel>
  );
}

/**
 * Panel „Selbstprüfung“: Was der Agent an der angezeigten Version geprüft hat (`metadata.checks`), mit Zusammenfassung,
 * Status, Wert, Erläuterung und der Beleg-Rendition. Hat die Vorversion Checks, ist jeder Check gegen sie markiert (neu
 * bestanden, neu gescheitert, neu), entfallene stehen am Ende. Ohne Checks kein Panel. Alles als Text, nie als HTML.
 */
export function ChecksPanel({
  asset,
  version,
  previous,
}: {
  asset: Asset;
  version: Version;
  /** Die Vorversion (nächstkleinere Nummer), falls es eine gibt. */
  previous?: Version;
}) {
  const checks = checksOf(version.metadata);
  if (!checks) return null;
  const before = previous && checksOf(previous.metadata);
  return (
    <ChecksList
      asset={asset}
      version={version}
      checks={checks}
      previous={previous && before ? { number: previous.number, checks: before } : undefined}
    />
  );
}

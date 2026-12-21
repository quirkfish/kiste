import type { Asset } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { assetUsageQuery } from "@/api";
import { Panel } from "@/components/asset-detail/panel";
import { usageLabel } from "@/lib/cast";

/**
 * Where the asset is in the game (ADR 0026, item 4): the rows from `GET /assets/{id}/usage` per consumer (by name, open
 * ones first within, like the server), each row with path, version and since/until when. The consumer precedes the path
 * if it is not called `default` or the rows name several consumers. Never in game, while loading and on an error the
 * section is omitted: the badge in the header already says the state.
 */
export function InGamePanel({ asset }: { asset: Asset }) {
  const { t, i18n } = useTranslation();
  const usage = useQuery({
    ...assetUsageQuery(asset.id),
    enabled: asset.usage.state !== "never",
  });
  if (asset.usage.state === "never" || !usage.data || usage.data.length === 0) return null;
  const rows = [...usage.data].sort((a, b) => a.consumer.localeCompare(b.consumer));
  const several = new Set(rows.map((row) => row.consumer)).size > 1;
  const date = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "numeric" }).format(
      new Date(iso),
    );
  return (
    <Panel title={t("assetDetail.inGame.title")}>
      <ul className="grid gap-2">
        {rows.map((row) => (
          <li key={`${row.consumer}/${row.path}/${row.since}`} className="grid min-w-0 gap-0.5">
            <code className="break-all font-mono text-xs">
              {usageLabel(row.path, row.consumer, several)}
            </code>
            <p className="text-muted-foreground text-xs">
              {row.until === null
                ? t("assetDetail.inGame.since", { version: row.version, date: date(row.since) })
                : t("assetDetail.inGame.until", { version: row.version, date: date(row.until) })}
              {row.modified && ` · ${t("assets.inGame.modified")}`}
            </p>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

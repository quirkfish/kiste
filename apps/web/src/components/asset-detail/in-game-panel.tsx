import type { Asset } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { assetUsageQuery } from "@/api";
import { Panel } from "@/components/asset-detail/panel";
import { usageLabel } from "@/lib/cast";

/**
 * Wo das Asset im Spiel steht (ADR 0026, Nr. 4): die Zeilen aus `GET /assets/{id}/usage` je Verbraucher (nach Name, darin
 * offene zuerst wie der Server), je Zeile Pfad, Version und seit bzw. bis wann. Der Verbraucher steht vor dem Pfad, wenn er
 * nicht `default` heißt oder die Zeilen mehrere Verbraucher nennen. Nie im Spiel, beim Laden und bei einem Fehler entfällt
 * der Bereich: Die Marke im Kopf sagt den Zustand schon.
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

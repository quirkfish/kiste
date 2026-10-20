import { BotIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/copy-button";
import { type AssetSearch, agentCommand } from "@/lib/asset-search";

/**
 * Die Agent-Sicht: der gleichwertige Befehl der CLI zur Suche (`kiste search …`), kopierbar. Er folgt dem Zustand der Suche
 * und fragt dasselbe wie die Oberfläche. Filter, die die CLI nicht kennt, stehen als Hinweis darunter, nicht im Befehl.
 */
export function AgentView({ search, project }: { search: AssetSearch; project?: string }) {
  const { t } = useTranslation();
  const { command, unsupported } = agentCommand(search, project);
  return (
    <section
      aria-label={t("library.agent.label")}
      className="grid gap-1.5 rounded-lg bg-muted px-3 py-2"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span
          aria-hidden
          className="grid size-5 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground"
        >
          <BotIcon className="size-3" />
        </span>
        <span className="text-muted-foreground text-sm">{t("library.agent.intro")}</span>
        <code className="mono min-w-0 break-all text-xs">{command}</code>
        <span className="ml-auto">
          <CopyButton text={command} label={t("library.agent.copy")} />
        </span>
      </div>
      {unsupported.length > 0 && (
        <p className="text-muted-foreground text-xs">
          {t("library.agent.unsupported", {
            filters: unsupported.map((key) => t(`assets.filters.${key}`)).join(", "),
          })}
        </p>
      )}
    </section>
  );
}

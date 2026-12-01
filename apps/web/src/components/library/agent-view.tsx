import { BotIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/copy-button";
import { type AssetSearch, agentCommand } from "@/lib/asset-search";

/**
 * The agent view: the equivalent CLI search command (`kiste search …`), copyable. It follows the search state and asks
 * the same as the UI. Filters the CLI does not know are listed as a hint below, not in the command.
 */
export function AgentView({ search }: { search: AssetSearch }) {
  const { t } = useTranslation();
  const { command, unsupported } = agentCommand(search);
  return (
    <section
      aria-label={t("library.agent.label")}
      className="grid gap-1.5 rounded-lg bg-secondary px-3 py-2"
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

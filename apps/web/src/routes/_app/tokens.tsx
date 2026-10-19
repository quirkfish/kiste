import { createFileRoute } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { TokenDialog } from "@/components/tokens/token-dialog";
import { TokenList } from "@/components/tokens/token-list";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_app/tokens")({ component: TokensPage });

/** „Meine Tokens“ (F-74): persönliche API-Tokens für CLI und MCP, für jeden angemeldeten Menschen. */
function TokensPage() {
  const { t } = useTranslation();

  return (
    <div className="max-w-3xl">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="font-semibold text-2xl">{t("tokens.title")}</h1>
        <TokenDialog>
          <Button className="ml-auto">
            <PlusIcon />
            {t("tokens.new")}
          </Button>
        </TokenDialog>
      </div>
      <p className="mb-4 text-muted-foreground text-sm">{t("tokens.intro")}</p>
      <TokenList label={t("tokens.list.label")} />
    </div>
  );
}

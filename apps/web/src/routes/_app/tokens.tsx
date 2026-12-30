import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { PlugIcon, PlusIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { meQuery } from "@/api";
import { ConnectDialog } from "@/components/agents/connect-dialog";
import { TokenDialog } from "@/components/tokens/token-dialog";
import { TokenList } from "@/components/tokens/token-list";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_app/tokens")({ component: TokensPage });

/** "My tokens" (F-74): personal API tokens for CLI and scripts, for every signed-in person. */
function TokensPage() {
  const { t } = useTranslation();
  const isAdmin = useQuery(meQuery).data?.isAdmin ?? false;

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
      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border p-3 text-sm">
        <p className="min-w-0 flex-1 basis-60">
          {t(isAdmin ? "tokens.agentHint" : "tokens.agentHintMember")}
        </p>
        {isAdmin && (
          <ConnectDialog>
            <Button variant="outline" size="sm">
              <PlugIcon />
              {t("connect.open")}
            </Button>
          </ConnectDialog>
        )}
      </div>
      <TokenList label={t("tokens.list.label")} />
    </div>
  );
}

import type { Agent } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { PlugIcon, PlusIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { agentsQuery } from "@/api";
import { AgentCard } from "@/components/agents/agent-card";
import { AgentDialog } from "@/components/agents/agent-dialog";
import { ConnectDialog } from "@/components/agents/connect-dialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { hardError } from "@/lib/errors";

/** Agents (F-73), admins only: the admin area's gate (`admin.tsx`) shows everyone else the 404 page. */
export const Route = createFileRoute("/_app/admin/agents")({ component: AgentsPage });

function AgentsPage() {
  const { t } = useTranslation();
  const agents = useQuery(agentsQuery);

  return (
    <div className="max-w-3xl">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="font-semibold text-2xl">{t("agents.title")}</h1>
        <div className="ml-auto flex flex-wrap gap-2">
          <AgentDialog>
            <Button variant="outline">
              <PlusIcon />
              {t("agents.new")}
            </Button>
          </AgentDialog>
          <ConnectDialog>
            <Button>
              <PlugIcon />
              {t("connect.open")}
            </Button>
          </ConnectDialog>
        </div>
      </div>
      <p className="mb-4 text-muted-foreground text-sm">{t("agents.intro")}</p>
      {agents.isPending ? (
        <LoadingState />
      ) : hardError(agents) ? (
        <ErrorState error={agents.error} onRetry={() => agents.refetch()} />
      ) : (
        <AgentList agents={agents.data} />
      )}
    </div>
  );
}

function AgentList({ agents }: { agents: Agent[] }) {
  const { t } = useTranslation();
  if (agents.length === 0) {
    return <EmptyState title={t("agents.empty")} hint={t("agents.emptyHint")} />;
  }
  return (
    <ul className="grid gap-3" aria-label={t("agents.list")}>
      {agents.map((agent) => (
        <AgentCard key={agent.id} agent={agent} />
      ))}
    </ul>
  );
}

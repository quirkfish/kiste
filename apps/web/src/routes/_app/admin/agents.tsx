import type { Agent } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { agentsQuery } from "@/api";
import { AgentCard } from "@/components/agents/agent-card";
import { AgentDialog } from "@/components/agents/agent-dialog";
import { EmptyState, ErrorState, LoadingState, NotFound } from "@/components/states";
import { Button } from "@/components/ui/button";
import { hardError } from "@/lib/errors";

/**
 * Agenten (F-73), nur für Admins. Alle anderen bekommen die 404-Seite, als gäbe es sie nicht; der Menüeintrag fehlt dann
 * auch. Das sichert nichts ab, das tut der Server (403 `admin_required`), es erspart nur die Anfrage und einen toten Link.
 */
export const Route = createFileRoute("/_app/admin/agents")({
  beforeLoad: ({ context }) => {
    if (!context.me.isAdmin) throw notFound();
  },
  notFoundComponent: NotFound,
  component: AgentsPage,
});

function AgentsPage() {
  const { t } = useTranslation();
  const agents = useQuery(agentsQuery);

  return (
    <div className="max-w-3xl">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="font-semibold text-2xl">{t("agents.title")}</h1>
        <AgentDialog>
          <Button className="ml-auto">
            <PlusIcon />
            {t("agents.new")}
          </Button>
        </AgentDialog>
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
